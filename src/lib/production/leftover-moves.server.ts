import Big from "big.js";
import { and, inArray, isNull, sql } from "drizzle-orm";
import type { db } from "@/db";
import { batchLeftoverMoves } from "@/db/schemas/production-schema";

type Reader = Pick<typeof db, "select">;
export type LeftoverTotals = { receivedQty: Big; receivedCost: Big; movedQty: Big; movedCost: Big };
const none = (): LeftoverTotals => ({ receivedQty: new Big(0), receivedCost: new Big(0), movedQty: new Big(0), movedCost: new Big(0) });

// Kg and chemical cost each batch received from, and moved to, other batches. Undone moves don't count.
export async function leftoverTotals(reader: Reader, runIds: string[]) {
  const totals = new Map(runIds.map((id) => [id, none()]));
  if (!runIds.length) return totals;
  const live = isNull(batchLeftoverMoves.undoneAt);
  const qty = sql<string>`sum(${batchLeftoverMoves.quantity})`;
  const cost = sql<string>`sum(${batchLeftoverMoves.chemicalCost})`;
  const incoming = await reader.select({ runId: batchLeftoverMoves.toMixingRunId, qty, cost }).from(batchLeftoverMoves)
    .where(and(inArray(batchLeftoverMoves.toMixingRunId, runIds), live)).groupBy(batchLeftoverMoves.toMixingRunId);
  const outgoing = await reader.select({ runId: batchLeftoverMoves.fromMixingRunId, qty, cost }).from(batchLeftoverMoves)
    .where(and(inArray(batchLeftoverMoves.fromMixingRunId, runIds), live)).groupBy(batchLeftoverMoves.fromMixingRunId);
  for (const row of incoming) Object.assign(totals.get(row.runId)!, { receivedQty: new Big(row.qty), receivedCost: new Big(row.cost) });
  for (const row of outgoing) Object.assign(totals.get(row.runId)!, { movedQty: new Big(row.qty), movedCost: new Big(row.cost) });
  return totals;
}

export async function leftoverFor(reader: Reader, runId: string) {
  return (await leftoverTotals(reader, [runId])).get(runId)!;
}
