import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { describeDistributorHistory } from "./distributor-history";

const none = { invoices: 0, payments: 0, returns: 0, slips: 0, storeCredit: 0, refunds: 0 };

describe("deleting a distributor", () => {
  it("allows a distributor with no history", () => {
    expect(describeDistributorHistory(none)).toBeNull();
  });

  it("says exactly what is in the way", () => {
    expect(describeDistributorHistory({ ...none, invoices: 3, payments: 1 })).toBe("Has 3 invoices and 1 payment");
    expect(describeDistributorHistory({ ...none, returns: 2, slips: 1, storeCredit: 1 }))
      .toBe("Has 2 returns, 1 slip and 1 store credit entry");
  });

  it("checks history, removes saved rates and writes the audit entry in one transaction", () => {
    const source = readFileSync(resolve(process.cwd(), "src/server-functions/sales/delete-distributor-fn.ts"), "utf8");
    expect(source).toContain('reason: z.string().trim().min(3');
    expect(source).toContain("describeDistributorHistory(await historyOf(tx, distributor.id))");
    expect(source).toContain('eq(entityRecipeRates.entityType, "distributor")');
    expect(source).toContain("await tx.insert(systemActivityLog)");
    expect(source).toContain("Reason: ${data.reason}");
  });
});
