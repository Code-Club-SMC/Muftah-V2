import { eq, sql } from "drizzle-orm";
import { creditNoteCounters } from "@/db/schemas/sales-erp-schema";
import { DISTRIBUTOR_ACCOUNT_COUNTER_ID } from "@/lib/sales/ledger-adjustments";
import type { SalesTransaction } from "./settlement-service";

type Writer = Pick<SalesTransaction, "insert" | "update">;

/**
 * Takes the next distributor account number. The counter only goes up, so a deleted
 * distributor's number is never given out again. Call it inside the transaction that
 * creates the distributor; the counter row lock keeps two new distributors apart.
 */
export async function nextDistributorAccountNumber(tx: Writer): Promise<number> {
  await tx
    .insert(creditNoteCounters)
    .values({ id: DISTRIBUTOR_ACCOUNT_COUNTER_ID, lastNumber: 0 })
    .onConflictDoNothing();
  const [counter] = await tx
    .update(creditNoteCounters)
    .set({ lastNumber: sql`${creditNoteCounters.lastNumber} + 1`, updatedAt: new Date() })
    .where(eq(creditNoteCounters.id, DISTRIBUTOR_ACCOUNT_COUNTER_ID))
    .returning({ lastNumber: creditNoteCounters.lastNumber });
  return counter.lastNumber;
}
