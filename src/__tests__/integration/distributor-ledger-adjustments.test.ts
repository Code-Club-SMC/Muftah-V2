import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { customers, db, invoices, payments, user, warehouses } from "@/db";
import {
  customerCreditLots,
  distributorLedgerAdjustments,
  distributorLedgerAdjustmentVersions,
} from "@/db/schemas/sales-erp-schema";
import {
  approveLedgerAdjustment,
  deleteLedgerAdjustment,
  editLedgerAdjustment,
  recordLedgerAdjustment,
  rejectLedgerAdjustment,
} from "@/server-functions/sales/ledger-adjustments.server";
import {
  confirmPendingPayment,
  createInitialPayments,
  reverseConfirmedPayment,
} from "@/server-functions/sales/settlement-service";
import { withRollback } from "./with-rollback";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const at = (day: string) => new Date(`${day}T12:00:00+05:00`);

// A distributor owing Rs 3,000 on one invoice dated 1 Dec. A clerk records, a manager approves.
async function seed(tx: Tx) {
  const id = randomUUID();
  const [clerk, manager] = await tx
    .insert(user)
    .values([
      { id, name: "Clerk", email: `${id}@test.invalid` },
      { id: `m-${id}`, name: "Manager", email: `m-${id}@test.invalid` },
    ])
    .returning();
  const [warehouse] = await tx.insert(warehouses).values({ name: id, address: "T", city: "T", state: "T", latitude: "0", longitude: "0" }).returning();
  const [customer] = await tx
    .insert(customers)
    .values({ name: `Distributor ${id}`, customerType: "distributor", outstandingAmount: "3000.00" })
    .returning();
  const addInvoice = async (total: number, day: string, outstanding = total) => {
    const [row] = await tx.insert(invoices).values({
      customerId: customer.id, invoiceNumber: `INV-${randomUUID()}`, amount: total.toFixed(2), totalPrice: total.toFixed(2),
      outstandingAmount: outstanding.toFixed(2), warehouseId: warehouse.id, performedById: clerk.id,
      date: at(day), paymentDueDate: at("2099-01-01"),
    }).returning();
    return row;
  };
  const inv10 = await addInvoice(3000, "2026-12-01");

  const clerkActor = { id: clerk.id, isSuperAdmin: false };
  const managerActor = { id: manager.id, isSuperAdmin: false };
  const record = (direction: "debit" | "credit", amount: number, adjustmentDate: string, reason = "Old balance") =>
    recordLedgerAdjustment(tx, { customerId: customer.id, actorId: clerk.id, fields: { direction, amount, adjustmentDate, reason } });
  const approve = (id: string) => approveLedgerAdjustment(tx, id, managerActor);

  const state = async () => {
    const [c] = await tx.select().from(customers).where(eq(customers.id, customer.id));
    const [i] = await tx.select().from(invoices).where(eq(invoices.id, inv10.id));
    return { outstanding: c.outstandingAmount, storeCredit: c.creditBalance, invoiceOutstanding: i.outstandingAmount, invoiceStatus: i.paymentStatus };
  };
  const adjustment = async (id: string) =>
    (await tx.select().from(distributorLedgerAdjustments).where(eq(distributorLedgerAdjustments.id, id)))[0];

  return { clerk, manager, customer, inv10, addInvoice, clerkActor, managerActor, record, approve, state, adjustment };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("distributor ledger adjustments", () => {
  it("changes nothing until another person approves, then a debit raises what is owed", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const debit = await f.record("debit", 5000, "2026-12-05");
    expect(debit).toMatchObject({ status: "waiting", openAmount: "0.00" });
    expect(debit.number).toMatch(/^ADJ-\d{4,}$/);
    expect((await f.state()).outstanding).toBe("3000.00");

    await expect(approveLedgerAdjustment(tx, debit.id, f.clerkActor)).rejects.toThrow("recorded yourself");
    const approved = await f.approve(debit.id);

    expect(approved).toMatchObject({ status: "approved", openAmount: "5000.00", reviewedById: f.manager.id });
    expect((await f.state()).outstanding).toBe("8000.00");
    await expect(f.approve(debit.id)).rejects.toThrow("no longer waiting");
  }));

  it("lets a super admin approve their own adjustment", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const debit = await f.record("debit", 100, "2026-12-05");
    await approveLedgerAdjustment(tx, debit.id, { id: f.clerk.id, isSuperAdmin: true });
    expect((await f.state()).outstanding).toBe("3100.00");
  }));

  it("clears INV-10, then ADJ-0001, and keeps the rest as store credit (spec example)", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const debit = await f.record("debit", 5000, "2026-12-05");
    await f.approve(debit.id);
    const credit = await f.record("credit", 10000, "2026-12-10", "Settled dispute");
    const approved = await f.approve(credit.id);

    expect(await f.state()).toEqual({ outstanding: "0.00", storeCredit: "2000.00", invoiceOutstanding: "0.00", invoiceStatus: "paid" });
    expect((await f.adjustment(debit.id)).openAmount).toBe("0.00");

    const [lot] = await tx.select().from(customerCreditLots).where(eq(customerCreditLots.id, approved.creditLotId!));
    expect(lot).toMatchObject({ sourceType: "ledger_adjustment", originalAmount: "5000.00", appliedAmount: "3000.00", remainingAmount: "2000.00" });
    const [payment] = await tx.select().from(payments).where(eq(payments.invoiceId, f.inv10.id));
    expect(payment).toMatchObject({ method: "customer_credit", status: "confirmed", source: "adjustment", amount: "3000.00", recordedById: f.clerk.id, confirmedById: f.manager.id });

    // Its store-credit payment can only be undone through the adjustment.
    await expect(reverseConfirmedPayment(tx, { paymentId: payment.id, actorId: f.manager.id, effectiveDate: new Date(), reason: "x" }))
      .rejects.toThrow("ledger adjustment");
  }));

  it("refuses to undo a debit a credit has cleared, and undoing the credit reopens everything", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const debit = await f.record("debit", 5000, "2026-12-05");
    await f.approve(debit.id);
    const credit = await f.record("credit", 10000, "2026-12-10");
    await f.approve(credit.id);

    await expect(deleteLedgerAdjustment(tx, debit.id, f.clerkActor, "Wrong")).rejects.toThrow(`${credit.number} has cleared part of ${debit.number}`);
    await expect(deleteLedgerAdjustment(tx, credit.id, f.clerkActor, " ")).rejects.toThrow("reason");

    const deleted = await deleteLedgerAdjustment(tx, credit.id, f.clerkActor, "Entered twice");
    expect(deleted).toMatchObject({ status: "deleted", deleteReason: "Entered twice" });
    expect(await f.state()).toEqual({ outstanding: "8000.00", storeCredit: "0.00", invoiceOutstanding: "3000.00", invoiceStatus: "unpaid" });
    expect((await f.adjustment(debit.id)).openAmount).toBe("5000.00");
    const [lot] = await tx.select().from(customerCreditLots).where(eq(customerCreditLots.id, deleted.creditLotId!));
    expect(lot.voidedAt).not.toBeNull();

    await deleteLedgerAdjustment(tx, debit.id, f.clerkActor, "Wrong");
    expect((await f.state()).outstanding).toBe("3000.00");
  }));

  it("refuses to undo a credit whose store credit was used on another invoice", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const credit = await f.record("credit", 5000, "2026-12-10");
    await f.approve(credit.id);
    expect((await f.state()).storeCredit).toBe("2000.00");

    const later = await f.addInvoice(1500, "2026-12-20");
    await tx.update(customers).set({ outstandingAmount: "1500.00" }).where(eq(customers.id, f.customer.id));
    const [use] = await createInitialPayments(tx, {
      invoiceId: later.id, actorId: f.clerk.id, source: "invoice_creation",
      payments: [{ method: "customer_credit", amount: 1500, paymentDate: at("2026-12-20") }],
    });
    await confirmPendingPayment(tx, { paymentId: use.id, actorId: f.manager.id, effectiveDate: at("2026-12-20") });

    await expect(deleteLedgerAdjustment(tx, credit.id, f.clerkActor, "Wrong")).rejects.toThrow(`used on invoice ${later.invoiceNumber}`);
    await expect(editLedgerAdjustment(tx, credit.id, { direction: "credit", amount: 4000, adjustmentDate: "2026-12-10", reason: "x" }, f.clerkActor))
      .rejects.toThrow("Undo that payment first");
  }));

  it("editing an approved adjustment undoes it and waits again; every change is kept", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const debit = await f.record("debit", 5000, "2026-12-05");
    await f.approve(debit.id);

    const edited = await editLedgerAdjustment(tx, debit.id, { direction: "debit", amount: 4000, adjustmentDate: "2026-12-06", reason: "Corrected" }, f.clerkActor);
    expect(edited).toMatchObject({ status: "waiting", amount: "4000.00", openAmount: "0.00", reviewedById: null });
    expect((await f.state()).outstanding).toBe("3000.00");

    await expect(rejectLedgerAdjustment(tx, debit.id, f.managerActor, "")).rejects.toThrow("reason");
    const rejected = await rejectLedgerAdjustment(tx, debit.id, f.managerActor, "No proof");
    expect(rejected).toMatchObject({ status: "rejected", rejectionReason: "No proof" });
    expect((await f.state()).outstanding).toBe("3000.00");

    const back = await editLedgerAdjustment(tx, debit.id, { direction: "debit", amount: 4000, adjustmentDate: "2026-12-06", reason: "Proof attached" }, f.clerkActor);
    expect(back).toMatchObject({ status: "waiting", rejectionReason: null });

    const versions = await tx.select().from(distributorLedgerAdjustmentVersions).where(eq(distributorLedgerAdjustmentVersions.adjustmentId, debit.id));
    expect(versions.map((v) => v.action).sort()).toEqual(["approved", "edited", "edited", "recorded", "rejected"]);
    const firstEdit = versions.find((v) => v.action === "edited" && (v.oldValues as { status: string }).status === "approved")!;
    expect(firstEdit.oldValues).toMatchObject({ amount: "5000.00" });
    expect(firstEdit.newValues).toMatchObject({ amount: "4000.00", status: "waiting" });
  }));

  it("is for distributors only", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const [shop] = await tx.insert(customers).values({ name: "Shop", customerType: "shopkeeper" }).returning();
    await expect(recordLedgerAdjustment(tx, {
      customerId: shop.id, actorId: f.clerk.id, fields: { direction: "debit", amount: 10, adjustmentDate: "2026-12-01", reason: "x" },
    })).rejects.toThrow("distributors only");
  }));
});
