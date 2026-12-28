import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import {
  batchLeftoverMoves,
  batchPackingReceipts,
  formulas,
  mixingRuns,
  packagingAllocations,
} from "@/db/schemas/production-schema";
import { user } from "@/db/schemas/auth-schema";
import { requireProductionWorkReadMiddleware } from "@/lib/middlewares";
import { hasPermission } from "@/lib/rbac";
import { desc, eq, ilike, and, sql, inArray, gte, lt } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";
import {
  productionDateFields,
  productionDateBounds,
  validateProductionDateRange,
} from "@/lib/production/list-filters";

export const workstationStages = [
  "scheduled",
  "mixing",
  "to_pack",
  "done",
  "closed",
] as const;
export type WorkstationStage = (typeof workstationStages)[number];

// Bulk still waiting to be packed, worked out the same way as the packing screen:
// produced plus leftover received, minus packing jobs, packing loss and leftover moved out.
const remainingBulkSql = sql<string>`(
  coalesce(${mixingRuns.actualBulkProduced}, 0)
  + coalesce((select sum(${batchLeftoverMoves.quantity}) from ${batchLeftoverMoves}
      where ${batchLeftoverMoves.toMixingRunId} = ${mixingRuns.id} and ${batchLeftoverMoves.undoneAt} is null), 0)
  - coalesce((select sum(${packagingAllocations.allocatedBulkQuantity}) from ${packagingAllocations}
      where ${packagingAllocations.mixingRunId} = ${mixingRuns.id} and ${packagingAllocations.status} <> 'cancelled'), 0)
  - coalesce((select sum(${batchPackingReceipts.lossBulk}) from ${batchPackingReceipts}
      where ${batchPackingReceipts.mixingRunId} = ${mixingRuns.id}), 0)
  - coalesce((select sum(${batchLeftoverMoves.quantity}) from ${batchLeftoverMoves}
      where ${batchLeftoverMoves.fromMixingRunId} = ${mixingRuns.id} and ${batchLeftoverMoves.undoneAt} is null), 0)
)`;

const stageCondition: Record<WorkstationStage, SQL> = {
  scheduled: sql`${mixingRuns.status} = 'scheduled'`,
  mixing: sql`${mixingRuns.status} = 'in_progress'`,
  to_pack: sql`(${mixingRuns.status} = 'completed' and ${remainingBulkSql} > 0)`,
  done: sql`(${mixingRuns.status} = 'completed' and ${remainingBulkSql} <= 0)`,
  closed: sql`${mixingRuns.status} in ('failed', 'cancelled')`,
};

// Batch ID or formula name, anywhere in the text, any case. % and _ are matched as typed.
const batchSearchCondition = (search: string) => {
  const pattern = `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  return sql`(${ilike(mixingRuns.batchId, pattern)} or exists (
    select 1 from ${formulas} where ${formulas.id} = ${mixingRuns.formulaId} and ${ilike(formulas.name, pattern)}))`;
};

// Without a production read permission, a person sees only the batches assigned to them.
const onlyOwnRuns = (permissions: Parameters<typeof hasPermission>[0]) =>
  !hasPermission(permissions, "manufacturing.run.manage") &&
  !hasPermission(permissions, "manufacturing.run.read") &&
  !hasPermission(permissions, "manufacturing.view");

const stageSql = sql<WorkstationStage>`case
  when ${stageCondition.scheduled} then 'scheduled'
  when ${stageCondition.mixing} then 'mixing'
  when ${stageCondition.to_pack} then 'to_pack'
  when ${stageCondition.done} then 'done'
  else 'closed' end`;

// Suggestions while typing in the workstation search: a few matching batches and the tab each sits in.
export const getMixingRunSuggestionsFn = createServerFn()
  .middleware([requireProductionWorkReadMiddleware])
  .inputValidator(z.object({ search: z.string().trim().min(1).max(100) }))
  .handler(async ({ data, context }) => {
    const conditions = [batchSearchCondition(data.search)];
    if (onlyOwnRuns(context.authContext.permissions)) {
      conditions.push(eq(mixingRuns.operatorId, context.session.user.id));
    }
    const rows = await db
      .select({ id: mixingRuns.id, batchId: mixingRuns.batchId, formulaName: formulas.name, stage: stageSql })
      .from(mixingRuns)
      .leftJoin(formulas, eq(mixingRuns.formulaId, formulas.id))
      .where(and(...conditions))
      .orderBy(desc(mixingRuns.createdAt), desc(mixingRuns.id))
      .limit(8);
    return rows;
  });

const getMixingRunsSchema = z
  .object({
    page: z.number().int().positive().default(1),
    limit: z.number().int().positive().max(100).default(10),
    ...productionDateFields,
    search: z.string().optional(),
    status: z
      .enum(["scheduled", "in_progress", "completed", "cancelled", "failed"])
      .optional(),
    statuses: z
      .array(
        z.enum([
          "scheduled",
          "in_progress",
          "completed",
          "cancelled",
          "failed",
        ]),
      )
      .min(1)
      .optional(),
    // Production Workstation tab; also returns how many batches each tab holds.
    stage: z.enum(workstationStages).optional(),
  })
  .superRefine(validateProductionDateRange);

export const getMixingRunsFn = createServerFn()
  .middleware([requireProductionWorkReadMiddleware])
  .inputValidator(getMixingRunsSchema)
  .handler(async ({ data, context }) => {
    const offset = (data.page - 1) * data.limit;

    const conditions = [];

    if (data.search?.trim()) conditions.push(batchSearchCondition(data.search.trim()));

    if (data.status) {
      conditions.push(eq(mixingRuns.status, data.status));
    }
    if (data.statuses) {
      conditions.push(inArray(mixingRuns.status, data.statuses));
    }
    const dates = productionDateBounds(data);
    if (dates.from) conditions.push(gte(mixingRuns.createdAt, dates.from));
    if (dates.to) conditions.push(lt(mixingRuns.createdAt, dates.to));
    if (onlyOwnRuns(context.authContext.permissions)) {
      conditions.push(eq(mixingRuns.operatorId, context.session.user.id));
    }

    // Tab counts ignore the chosen tab but keep search, dates and assignment.
    const baseConditions = [...conditions];
    if (data.stage) conditions.push(stageCondition[data.stage]);

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [countResult] = await db
      .select({
        count: sql<number>`count(*)`,
        active: sql<number>`count(*) filter (where ${mixingRuns.status} in ('scheduled', 'in_progress'))`,
        completed: sql<number>`count(*) filter (where ${mixingRuns.status} = 'completed')`,
        averageYield: sql<
          number | null
        >`avg(100.0 * ${mixingRuns.actualBulkProduced} / nullif(${mixingRuns.targetBulkQuantity}, 0)) filter (where ${mixingRuns.status} = 'completed')`,
      })
      .from(mixingRuns)
      .where(whereClause);

    const total = Number(countResult.count);
    const totalPages = Math.ceil(total / data.limit);

    const results = await db
      .select({
        mixingRun: mixingRuns,
        remainingBulk: remainingBulkSql,
        formula: formulas,
        operator: {
          id: user.id,
          name: user.name,
        },
      })
      .from(mixingRuns)
      .leftJoin(formulas, eq(mixingRuns.formulaId, formulas.id))
      .leftJoin(user, eq(mixingRuns.operatorId, user.id))
      .where(whereClause)
      .orderBy(desc(mixingRuns.createdAt), desc(mixingRuns.id))
      .limit(data.limit)
      .offset(offset);

    let stageCounts: Record<WorkstationStage, number> | undefined;
    if (data.stage) {
      const [counts] = await db
        .select({
          scheduled: sql<number>`count(*) filter (where ${stageCondition.scheduled})`,
          mixing: sql<number>`count(*) filter (where ${stageCondition.mixing})`,
          to_pack: sql<number>`count(*) filter (where ${stageCondition.to_pack})`,
          done: sql<number>`count(*) filter (where ${stageCondition.done})`,
          closed: sql<number>`count(*) filter (where ${stageCondition.closed})`,
        })
        .from(mixingRuns)
        .where(baseConditions.length > 0 ? and(...baseConditions) : undefined);
      stageCounts = Object.fromEntries(
        workstationStages.map((stage) => [stage, Number(counts?.[stage] ?? 0)]),
      ) as Record<WorkstationStage, number>;
    }

    return {
      stageCounts,
      runs: results.map((r) => ({
        ...r.mixingRun,
        remainingBulk: Number(r.remainingBulk ?? 0),
        formulaName: r.formula?.name,
        operatorName: r.operator?.name,
      })),
      kpis: {
        total,
        active: Number(countResult.active),
        completed: Number(countResult.completed),
        completionPercentage: total
          ? (Number(countResult.completed) / total) * 100
          : 0,
        averageYieldPercentage:
          countResult.averageYield == null
            ? null
            : Number(countResult.averageYield),
      },
      pagination: {
        page: data.page,
        limit: data.limit,
        total,
        totalPages,
      },
    };
  });
