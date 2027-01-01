import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  requireIntegrityAlertsMiddleware,
  requireIntegrityCheckMiddleware,
  requireManufacturingViewMiddleware,
} from "@/lib/middlewares";
import * as repo from "@/lib/cartons/carton.repository";
import { notInArray } from "drizzle-orm";

export const getCartonByIdFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(z.object({ cartonId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const carton = await repo.findCartonById(data.cartonId);
    if (!carton) {
      throw new Error("Carton not found");
    }
    return carton;
  });

export const getCartonsByBatchFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(z.object({ packagingAllocationId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    const { recipes } = await import("@/db/schemas/inventory-schema");
    const { eq } = await import("drizzle-orm");

    const cartonsData = await repo.findCartonsByProductionRunId(data.packagingAllocationId);
    
    if (cartonsData.length === 0) return [];
    
    const recipeId = cartonsData[0].recipeId;
    const [recipe] = await db
      .select({ fillAmount: recipes.fillAmount, fillUnit: recipes.fillUnit })
      .from(recipes)
      .where(eq(recipes.id, recipeId));

    return cartonsData.map((c) => ({
      ...c,
      weightAmount: recipe?.fillAmount ? Number(recipe.fillAmount) * c.currentPacks : 0,
      weightUnit: recipe?.fillUnit || "g",
    }));
  });

export const getBatchKpisFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(z.object({ packagingAllocationId: z.string().min(1) }))
  .handler(async ({ data }) => {
    return repo.getBatchKpis(data.packagingAllocationId);
  });

export const getCartonAuditLogFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(z.object({
    cartonId: z.string().min(1),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }))
  .handler(async ({ data }) => {
    const [logs, total] = await Promise.all([
      repo.findAdjustmentLogsByCartonId(data.cartonId, {
        limit: data.limit,
        offset: (data.page - 1) * data.limit,
      }),
      repo.countAdjustmentLogsByCartonId(data.cartonId),
    ]);

    return {
      data: logs,
      meta: {
        total,
        page: data.page,
        limit: data.limit,
        totalPages: Math.ceil(total / data.limit),
      },
    };
  });

export const getBatchAuditLogFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(z.object({
    packagingAllocationId: z.string().min(1),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }))
  .handler(async ({ data }) => {
    const [logs, total] = await Promise.all([
      repo.findAdjustmentLogsByBatchId(data.packagingAllocationId, {
        limit: data.limit,
        offset: (data.page - 1) * data.limit,
      }),
      repo.countAdjustmentLogsByBatchId(data.packagingAllocationId),
    ]);

    return {
      data: logs,
      meta: {
        total,
        page: data.page,
        limit: data.limit,
        totalPages: Math.ceil(total / data.limit),
      },
    };
  });

export const getIntegrityAlertsFn = createServerFn()
  .middleware([requireIntegrityAlertsMiddleware])
  .inputValidator(z.object({}))
  .handler(async () => {
    return repo.findOpenIntegrityAlerts();
  });

export const runIntegrityCheckFn = createServerFn()
  .middleware([requireIntegrityCheckMiddleware])
  .inputValidator(z.object({ batchId: z.string().optional() }))
  .handler(async ({ data }) => {
    const { runIntegrityCheck } = await import("@/lib/cartons/carton-extended.service");
    return runIntegrityCheck(data.batchId);
  });

export const updateIntegrityAlertFn = createServerFn()
  .middleware([requireIntegrityAlertsMiddleware])
  .inputValidator(z.object({
    alertId: z.string().min(1),
    status: z.enum(["ACKNOWLEDGED", "RESOLVED"]),
    resolution: z.string().max(500).optional(),
  }))
  .handler(async ({ data, context }) => {
    return repo.updateIntegrityAlertById(data.alertId, {
      status: data.status,
      resolvedBy: data.status === "RESOLVED" ? context.session.user.id : undefined,
      resolvedAt: data.status === "RESOLVED" ? new Date() : undefined,
      resolution: data.resolution ?? null,
    });
  });

export const getCartonsByRecipeFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(
    z.object({
      recipeId: z.string().min(1),
      warehouseId: z.string().optional(),
      status: z.string().optional(),
      sku: z.string().optional(),
      batchId: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(100),
    }),
  )
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    const { cartons } = await import("@/db/schemas/manufacturing-schema");
    const { recipes } = await import("@/db/schemas/inventory-schema");
    const { eq, and, sql } = await import("drizzle-orm");

    const conditions = [eq(cartons.recipeId, data.recipeId)];
    if (data.warehouseId) {
      conditions.push(eq(cartons.warehouseId, data.warehouseId));
    }
    if (data.status === "IN_STOCK") {
      // Cartons still on a floor: everything except dispatched, retired and emptied ones.
      conditions.push(notInArray(cartons.status, ["DISPATCHED", "RETIRED", "ARCHIVED"]));
    } else if (data.status && data.status !== "ALL") {
      conditions.push(eq(cartons.status, data.status));
    }
    if (data.sku) {
      const { ilike, or, eq } = await import("drizzle-orm");
      conditions.push(ilike(cartons.sku, `%${data.sku}%`));
    }
      const { or } = await import("drizzle-orm");
    if (data.batchId) {
      conditions.push(or(eq(cartons.packagingAllocationId, data.batchId), eq(cartons.productionRunId, data.batchId))!);
    }

    // Get total count for pagination
    const [totalRes] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(cartons)
      .where(and(...conditions));

    const total = totalRes?.count || 0;

    // Fetch paginated data
    const cartonsData = await db.query.cartons.findMany({
      where: and(...conditions),
      orderBy: (c, { desc }) => [desc(c.createdAt)],
      limit: data.limit,
      offset: (data.page - 1) * data.limit,
    });

    if (cartonsData.length === 0) {
      return {
        data: [],
        meta: {
          total,
          page: data.page,
          limit: data.limit,
          totalPages: Math.ceil(total / data.limit),
        },
      };
    }

    const [recipe] = await db
      .select({ fillAmount: recipes.fillAmount, fillUnit: recipes.fillUnit })
      .from(recipes)
      .where(eq(recipes.id, data.recipeId));

    const formattedData = cartonsData.map((c) => ({
      ...c,
      weightAmount: recipe?.fillAmount
        ? Number(recipe.fillAmount) * c.currentPacks
        : 0,
      weightUnit: recipe?.fillUnit || "g",
    }));

    return {
      data: formattedData,
      meta: {
        total,
        page: data.page,
        limit: data.limit,
        totalPages: Math.ceil(total / data.limit),
      },
    };
  });

export const getRecipeKpisFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(
    z.object({
      recipeId: z.string().min(1),
      warehouseId: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    const { cartons } = await import("@/db/schemas/manufacturing-schema");
    const { recipes } = await import("@/db/schemas/inventory-schema");
    const { eq, and, sql } = await import("drizzle-orm");

    const conditions = [eq(cartons.recipeId, data.recipeId)];
    if (data.warehouseId) {
      conditions.push(eq(cartons.warehouseId, data.warehouseId));
    }

    const [result] = await db
      .select({
        totalCartons: sql<number>`count(*) filter (where status not in ('ARCHIVED', 'RETIRED'))::int`,
        allCartons: sql<number>`count(*)::int`,
        inStockCartons: sql<number>`count(*) filter (where status not in ('ARCHIVED', 'RETIRED', 'DISPATCHED'))::int`,
        inStockPacks: sql<number>`coalesce(sum(current_packs) filter (where status not in ('ARCHIVED', 'RETIRED', 'DISPATCHED')), 0)::int`,
        completeCartons: sql<number>`count(*) filter (where status = 'COMPLETE')::int`,
        partialCartons: sql<number>`count(*) filter (where status = 'PARTIAL')::int`,
        sealedCartons: sql<number>`count(*) filter (where status = 'SEALED')::int`,
        dispatchedCartons: sql<number>`count(*) filter (where status = 'DISPATCHED')::int`,
        onHoldCartons: sql<number>`count(*) filter (where status = 'ON_HOLD')::int`,
        retiredCartons: sql<number>`count(*) filter (where status = 'RETIRED')::int`,
        totalPacks: sql<number>`coalesce(sum(current_packs) filter (where status not in ('ARCHIVED', 'RETIRED')), 0)::int`,
        totalCapacity: sql<number>`coalesce(sum(capacity) filter (where status not in ('ARCHIVED', 'RETIRED')), 0)::int`,
        fillRatePct: sql<number>`round(coalesce(sum(current_packs) filter (where status not in ('ARCHIVED', 'RETIRED')), 0)::numeric / nullif(sum(capacity) filter (where status not in ('ARCHIVED', 'RETIRED')), 0) * 100, 2)`,
      })
      .from(cartons)
      .where(and(...conditions));

    const [recipe] = await db.select({ name: recipes.name, containersPerCarton: recipes.containersPerCarton }).from(recipes).where(eq(recipes.id, data.recipeId));
    return {
      recipeName: recipe?.name ?? null,
      allCartons: Number(result?.allCartons ?? 0),
      inStockCartons: Number(result?.inStockCartons ?? 0),
      inStockPacks: Number(result?.inStockPacks ?? 0),
      totalCartons: Number(result?.totalCartons ?? 0),
      completeCartons: Number(result?.completeCartons ?? 0),
      partialCartons: Number(result?.partialCartons ?? 0),
      sealedCartons: Number(result?.sealedCartons ?? 0),
      dispatchedCartons: Number(result?.dispatchedCartons ?? 0),
      onHoldCartons: Number(result?.onHoldCartons ?? 0),
      retiredCartons: Number(result?.retiredCartons ?? 0),
      totalPacks: Number(result?.totalPacks ?? 0),
      totalCapacity: Number(result?.totalCapacity ?? 0),
      fillRatePct: Number(result?.fillRatePct ?? 0),
      containersPerCarton: Number(recipe?.containersPerCarton ?? 0),
    };
  });

export const getProductionRunsByRecipeFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(
    z.object({
      recipeId: z.string().min(1),
      warehouseId: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    const { cartons } = await import("@/db/schemas/manufacturing-schema");
    const { packagingAllocations, mixingRuns } = await import("@/db/schemas/production-schema");
    const { recipes } = await import("@/db/schemas/inventory-schema");
    const { eq, and, sql } = await import("drizzle-orm");

    const conditions = [
      eq(packagingAllocations.recipeId, data.recipeId),
      notInArray(packagingAllocations.status, ["cancelled"]),
    ];
    if (data.warehouseId) {
      conditions.push(eq(packagingAllocations.warehouseId, data.warehouseId));
    }

    const runs = await db
      .select({
        id: packagingAllocations.id,
        batchId: mixingRuns.batchId,
        status: packagingAllocations.status,
        warehouseId: packagingAllocations.warehouseId,
        recipeId: packagingAllocations.recipeId,
        targetUnits: packagingAllocations.targetContainers,
        targetCartons: packagingAllocations.targetCartons,
        containersPerCarton: recipes.containersPerCarton,
        createdAt: packagingAllocations.createdAt,
      })
      .from(packagingAllocations)
      .innerJoin(mixingRuns, eq(packagingAllocations.mixingRunId, mixingRuns.id))
      .innerJoin(recipes, eq(packagingAllocations.recipeId, recipes.id))
      .where(and(...conditions))
      .orderBy(sql`${packagingAllocations.createdAt} DESC`);

    // Get carton counts per run
    const cartonCounts = await db
      .select({
        packagingAllocationId: cartons.packagingAllocationId,
        count: sql<number>`count(*)::int`,
      })
      .from(cartons)
      .where(
        and(
          eq(cartons.recipeId, data.recipeId),
          ...(
            data.warehouseId
              ? [eq(cartons.warehouseId, data.warehouseId)]
              : []
          ),
        ),
      )
      .groupBy(cartons.packagingAllocationId);

    const cartonCountMap = new Map(
      cartonCounts.map((c) => [c.packagingAllocationId, c.count]),
    );

    const enriched = runs.map((run) => {
      const currentCartons = cartonCountMap.get(run.id) ?? 0;
      const targetUnits = run.targetUnits;
      const targetCartons = run.targetCartons ?? 0;
      const shortfall = Math.max(0, targetCartons - currentCartons);

      return {
        id: run.id,
        batchId: run.batchId,
        status: run.status,
        warehouseId: run.warehouseId,
        targetUnitsPerBatch: targetUnits,
        containersPerCarton: run.containersPerCarton ?? 0,
        targetCartons,
        currentCartons,
        shortfall,
        canAddCartons: false,
        createdAt: run.createdAt,
      };
    });

    return enriched;
  });
