import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PERMISSION_DEFINITIONS, SYSTEM_ROLE_SEEDS } from "@/lib/rbac";

const source = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");

/** Splits a server function file into each exported server function's source. */
function serverFns(path: string) {
  return Object.fromEntries(
    source(path)
      .split(/(?=export const \w+Fn = createServerFn)/)
      .slice(1)
      .map((chunk) => [chunk.match(/export const (\w+Fn)/)![1], chunk]),
  );
}

describe("ledger adjustment server functions", () => {
  const sales = serverFns("server-functions/sales/ledger-adjustments-fn.ts");
  const finance = serverFns("server-functions/finance/ledger-adjustment-approvals-fn.ts");

  it("adds the Record ledger adjustments permission and gives it to admin and finance manager", () => {
    const definition = PERMISSION_DEFINITIONS.find((item) => item.key === "sales.ledger-adjustments.manage");
    expect(definition?.label).toBe("Record ledger adjustments");
    for (const slug of ["admin", "finance-manager"]) {
      const role = SYSTEM_ROLE_SEEDS.find((item) => item.slug === slug)!;
      expect(role.permissionKeys).toContain("sales.ledger-adjustments.manage");
    }
  });

  it("guards recording, editing, deleting and the voucher with the new permission", () => {
    for (const name of [
      "recordLedgerAdjustmentFn",
      "editLedgerAdjustmentFn",
      "deleteLedgerAdjustmentFn",
      "getLedgerAdjustmentVoucherFn",
    ]) {
      expect(sales[name], name).toContain("requireLedgerAdjustmentsManageMiddleware");
    }
    expect(sales.listCustomerLedgerAdjustmentsFn).toContain("requireSalesViewMiddleware");
  });

  it("guards approving, rejecting and the waiting list with Approve incoming money", () => {
    for (const name of ["approveLedgerAdjustmentFn", "rejectLedgerAdjustmentFn", "listWaitingLedgerAdjustmentsFn"]) {
      expect(finance[name], name).toContain("requirePaymentVerificationMiddleware");
    }
  });

  it("writes every change to the activity log with the amount and reason", () => {
    const mutations = {
      recordLedgerAdjustmentFn: sales.recordLedgerAdjustmentFn,
      editLedgerAdjustmentFn: sales.editLedgerAdjustmentFn,
      deleteLedgerAdjustmentFn: sales.deleteLedgerAdjustmentFn,
      approveLedgerAdjustmentFn: finance.approveLedgerAdjustmentFn,
      rejectLedgerAdjustmentFn: finance.rejectLedgerAdjustmentFn,
    };
    for (const [name, body] of Object.entries(mutations)) {
      expect(body, name).toContain("logActivityQuiet(");
      expect(body, name).toContain("describeLedgerAdjustment(");
      expect(body, name).toContain("ledgerAdjustmentMetadata(");
      expect(body, name).toContain("db.transaction(");
    }
    expect(sales.deleteLedgerAdjustmentFn).toContain("row.deleteReason");
    expect(finance.rejectLedgerAdjustmentFn).toContain("row.rejectionReason");
  });

  it("passes the super admin exemption to approval", () => {
    expect(source("server-functions/finance/ledger-adjustment-approvals-fn.ts")).toContain('permissions.has("*")');
  });
});

describe("distributor account numbers", () => {
  it("gives a new distributor the next number wherever a distributor is created", () => {
    const customersFn = source("server-functions/sales/customers-fn.ts");
    expect(customersFn).toMatch(/customerType === "distributor" \? await nextDistributorAccountNumber\(tx\)/);
    expect(customersFn).toMatch(/updates\.customerType === "distributor"[\s\S]*accountNumber == null[\s\S]*nextDistributorAccountNumber\(tx\)/);
    expect(source("server-functions/sales/invoice-posting-service.ts")).toMatch(
      /newCustomerType === "distributor" \? await nextDistributorAccountNumber\(tx\)/,
    );
  });

  it("prints the stored number and no longer makes one from the name", () => {
    const print = source("components/sales/ledger-print-export.tsx");
    expect(print).toContain("customerInfo?.accountNumber");
    expect(print).not.toContain("334000409");
    expect(print).not.toContain('replace(/[^0-9]/g, "")');
  });
});
