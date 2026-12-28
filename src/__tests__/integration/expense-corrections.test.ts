import { createId } from "@paralleldrive/cuid2";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db, expenses, transactions, wallets } from "@/db";
import {
  categoryFieldOptions,
  categoryFields,
  expenseCategories,
  expenseEdits,
  expenseFieldValues,
} from "@/db/schemas/finance-schema";
import {
  EXPENSE_AUTO_LOCK_MESSAGE,
  EXPENSE_VOIDED_MESSAGE,
  OVERDRAW_CONFIRM_REQUIRED,
} from "@/lib/finance/expense-corrections";
import { createExpenseFn } from "@/server-functions/finance-fn";
import { approveExpenseFn, rejectExpenseFn, updateExpenseFn, voidExpenseFn } from "@/server-functions/finance/expense-corrections-fn";
import { EXPENSE_DAY, expenseFixture } from "./expense-fixture";

// Only HTTP/session transport is bypassed; validators, handlers and SQL are real.
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => {
  let validator: { parse: (data: unknown) => unknown } | undefined;
  const builder = {
    middleware: () => builder,
    inputValidator: (schema: typeof validator) => { validator = schema; return builder; },
    handler: (handler: (input: unknown) => unknown) => (input: { data?: unknown; context: unknown }) =>
      handler({ ...input, data: validator ? validator.parse(input.data) : input.data }),
  };
  return builder;
} }));
vi.mock("@/lib/middlewares", () => ({ requireFinanceManageMiddleware: {}, requireFinanceViewMiddleware: {}, requireSuperAdminMiddleware: {}, requireExpenseApproveMiddleware: {}, requireExpenseListMiddleware: {} }));
vi.mock("@/lib/activity-logger.server", () => ({ logActivityQuiet: vi.fn() }));

type Fixture = Awaited<ReturnType<typeof expenseFixture>>;

const record = async (f: Fixture, amount: number, extra: Record<string, unknown> = {}) =>
  (await createExpenseFn({
    data: { categoryId: f.fuel.id, amount, walletId: f.cash.id, expenseDate: EXPENSE_DAY, ...extra },
    context: f.context,
  } as never)) as { id: string };

/** Recorded by the accountant and approved by the manager, so its money has left the account. */
const recordApproved = async (f: Fixture, amount: number, extra: Record<string, unknown> = {}) => {
  const created = await record(f, amount, extra);
  await f.approve(created.id, true);
  return created;
};

const reject = async (f: Fixture, expenseId: string, reason = "Wrong amount", context: unknown = f.approverContext) =>
  rejectExpenseFn({ data: { expenseId, reason }, context } as never);

const edit = async (f: Fixture, expenseId: string, changes: Record<string, unknown>) =>
  updateExpenseFn({
    data: { expenseId, categoryId: f.fuel.id, amount: 5000, walletId: f.cash.id, expenseDate: EXPENSE_DAY, ...changes },
    context: f.context,
  } as never) as Promise<{ changed: boolean }>;

const voidIt = async (f: Fixture, expenseId: string, reason = "Entered twice") =>
  voidExpenseFn({ data: { expenseId, reason }, context: f.context } as never);

const corrections = async (f: Fixture, expenseId: string) =>
  (await f.moves(expenseId))
    .filter((m) => m.description)
    .map((m) => [m.type, m.amount, m.walletId, m.description])
    .sort();

const editLog = async (expenseId: string) =>
  db.select().from(expenseEdits).where(eq(expenseEdits.expenseId, expenseId));

describe.skipIf(!process.env.TEST_DATABASE_URL)("approving and rejecting expenses", () => {
  it("takes the money only when another person approves it", async () => {
    const f = await expenseFixture();
    const { id } = await record(f, 5000);
    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");

    await f.approve(id);

    expect(await f.balanceOf(f.cash.id)).toBe("5000.00");
    expect(await corrections(f, id)).toEqual([["debit", "5000.00", f.cash.id, "Approved expense of 12 Oct 2026"]]);
    const row = await f.expense(id);
    expect(row).toMatchObject({ status: "approved", reviewedById: f.approver.id, reviewNote: null });
    expect(row.reviewedAt).toBeInstanceOf(Date);
  });

  it("refuses an approval or rejection by the person who recorded it, unless they are super admin", async () => {
    const f = await expenseFixture();
    const { id } = await record(f, 5000);
    const own = { ...f.context, authContext: { ...f.context.authContext, permissions: new Set(["finance.expenses.approve"]) } };

    await expect(approveExpenseFn({ data: { expenseId: id }, context: own } as never)).rejects.toThrow("recorded yourself");
    await expect(reject(f, id, "Wrong amount", own)).rejects.toThrow("recorded yourself");
    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");

    const superAdmin = { ...f.context, authContext: { ...f.context.authContext, permissions: new Set(["*"]) } };
    await approveExpenseFn({ data: { expenseId: id }, context: superAdmin } as never);
    expect((await f.expense(id)).status).toBe("approved");
  });

  it("asks before an approval takes the account below zero, and allows exactly zero", async () => {
    const f = await expenseFixture("2000.00");
    const { id } = await record(f, 5000);

    await expect(f.approve(id)).rejects.toThrow(OVERDRAW_CONFIRM_REQUIRED);
    expect(await f.balanceOf(f.cash.id)).toBe("2000.00");
    expect((await f.expense(id)).status).toBe("pending");

    await f.approve(id, true);
    expect(await f.balanceOf(f.cash.id)).toBe("-3000.00");

    const g = await expenseFixture("2000.00");
    const exact = await record(g, 2000);
    await g.approve(exact.id);
    expect(await g.balanceOf(g.cash.id)).toBe("0.00");
  });

  it("approves only once, even when two people click at the same moment", async () => {
    const f = await expenseFixture();
    const { id } = await record(f, 5000);

    const results = await Promise.allSettled([f.approve(id), f.approve(id)]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await f.balanceOf(f.cash.id)).toBe("5000.00");
  });

  it("rejects with a reason and no money; editing sends it back for approval", async () => {
    const f = await expenseFixture();
    const { id } = await record(f, 5000);

    await expect(reject(f, id, " ab ")).rejects.toThrow();
    await reject(f, id, "Slip shows Rs 4,500");

    expect(await f.expense(id)).toMatchObject({ status: "rejected", reviewNote: "Slip shows Rs 4,500", reviewedById: f.approver.id });
    expect(await f.moves(id)).toEqual([]);
    await expect(f.approve(id)).rejects.toThrow("no longer waiting");

    await edit(f, id, { amount: 4500 });
    expect(await f.expense(id)).toMatchObject({ status: "pending", reviewNote: null, reviewedById: null });

    await f.approve(id);
    expect(await f.balanceOf(f.cash.id)).toBe("5500.00");
  });

  it("refuses to approve expenses made by other screens, voided ones and unknown ones", async () => {
    const f = await expenseFixture();
    const systemId = createId();
    await db.insert(expenses).values({
      id: systemId, description: "Supplier Purchase: Soda Ash", category: f.fuel.name, categoryId: f.fuel.id,
      amount: "300.00", walletId: f.cash.id, performedById: f.actor.id,
    });
    await expect(f.approve(systemId)).rejects.toThrow("no longer waiting");

    const { id } = await record(f, 100);
    await voidIt(f, id);
    await expect(f.approve(id)).rejects.toThrow("voided");

    await expect(f.approve("missing-expense")).rejects.toThrow("Expense not found");
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("editing and voiding expenses", () => {
  it("editing an approved expense gives its money back and sends it back for approval", async () => {
    const f = await expenseFixture();
    const { id } = await recordApproved(f, 5000);

    expect(await edit(f, id, { amount: 5500, payee: "LESCO", description: "October bill" })).toEqual({ changed: true });

    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
    expect(await f.expense(id)).toMatchObject({
      amount: "5500.00", payee: "LESCO", description: "October bill", status: "pending", reviewedById: null,
    });
    expect(await corrections(f, id)).toEqual([
      ["credit", "5000.00", f.cash.id, "Expense of 12 Oct 2026 edited, back to waiting for approval"],
      ["debit", "5000.00", f.cash.id, "Approved expense of 12 Oct 2026"],
    ]);
    const [log] = await editLog(id);
    expect(log.editedById).toBe(f.actor.id);
    expect(log.changes).toEqual([
      { field: "Amount", from: "Rs 5,000", to: "Rs 5,500" },
      { field: "Paid to", from: "", to: "LESCO" },
      { field: "Note", from: "", to: "October bill" },
    ]);

    await f.approve(id);
    expect(await f.balanceOf(f.cash.id)).toBe("4500.00");
  });

  it("re-approval charges the account the expense was moved to", async () => {
    const f = await expenseFixture();
    const { id } = await recordApproved(f, 5000);

    await edit(f, id, { walletId: f.bank.id });
    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
    expect(await f.balanceOf(f.bank.id)).toBe("50000.00");
    expect((await editLog(id))[0].changes).toEqual([{ field: "Paid from", from: f.cash.name, to: f.bank.name }]);

    await f.approve(id);
    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
    expect(await f.balanceOf(f.bank.id)).toBe("45000.00");
  });

  it("editing a waiting expense moves no money, even past the account balance", async () => {
    const f = await expenseFixture("2000.00");
    const { id } = await record(f, 1000);

    await edit(f, id, { amount: 4000 });

    expect(await f.balanceOf(f.cash.id)).toBe("2000.00");
    expect(await f.moves(id)).toEqual([]);
    expect(await f.expense(id)).toMatchObject({ amount: "4000.00", status: "pending" });
  });

  it("still logs a move between two accounts that share a name", async () => {
    const f = await expenseFixture();
    await db.update(wallets).set({ name: f.cash.name }).where(eq(wallets.id, f.bank.id));
    const { id } = await record(f, 5000);

    expect(await edit(f, id, { walletId: f.bank.id })).toEqual({ changed: true });

    expect((await editLog(id))[0].changes).toEqual([
      { field: "Paid from", from: `${f.cash.name} (${f.cash.id})`, to: `${f.cash.name} (${f.bank.id})` },
    ]);
  });

  it("saves nothing and keeps the approval when nothing changed", async () => {
    const f = await expenseFixture();
    const { id } = await recordApproved(f, 5000);

    expect(await edit(f, id, {})).toEqual({ changed: false });

    expect(await editLog(id)).toEqual([]);
    expect(await f.moves(id)).toHaveLength(1);
    expect((await f.expense(id)).status).toBe("approved");
  });

  it("drops the old category's custom fields when the category changes", async () => {
    const f = await expenseFixture();
    const [vehicle] = await db.insert(categoryFields).values({ categoryId: f.fuel.id, key: "vehicle", label: "Vehicle", fieldType: "text" }).returning();
    const { id } = await record(f, 5000, { fieldValues: [{ fieldId: vehicle.id, fieldType: "text", valueText: "LEA-1234" }] });

    await edit(f, id, { categoryId: f.rent.id });

    expect(await db.select().from(expenseFieldValues).where(eq(expenseFieldValues.expenseId, id))).toEqual([]);
    expect((await editLog(id))[0].changes).toEqual([
      { field: "Category", from: f.fuel.name, to: f.rent.name },
      { field: "Vehicle", from: "LEA-1234", to: "" },
    ]);
  });

  it("keeps values of fields switched off after the expense was recorded", async () => {
    const f = await expenseFixture();
    const [vehicle] = await db.insert(categoryFields).values({ categoryId: f.fuel.id, key: "vehicle", label: "Vehicle", fieldType: "text" }).returning();
    const { id } = await record(f, 5000, { fieldValues: [{ fieldId: vehicle.id, fieldType: "text", valueText: "LEA-1234" }] });
    await db.update(categoryFields).set({ isActive: false }).where(eq(categoryFields.id, vehicle.id));

    await edit(f, id, { amount: 5100 });

    const values = await db.select().from(expenseFieldValues).where(eq(expenseFieldValues.expenseId, id));
    expect(values.map((v) => v.valueText)).toEqual(["LEA-1234"]);
  });

  it("lets an edit keep a category or option that was switched off since, but not pick a new one", async () => {
    const f = await expenseFixture();
    const [kind] = await db.insert(categoryFields).values({ categoryId: f.fuel.id, key: "kind", label: "Kind", fieldType: "select" }).returning();
    const [petrol, diesel] = await db.insert(categoryFieldOptions).values([
      { fieldId: kind.id, value: "petrol", label: "Petrol" },
      { fieldId: kind.id, value: "diesel", label: "Diesel" },
    ]).returning();
    const kindValue = (optionId: string) => [{ fieldId: kind.id, fieldType: "select", valueOptionId: optionId }];
    const { id } = await record(f, 5000, { fieldValues: kindValue(petrol.id) });
    await db.update(categoryFieldOptions).set({ isActive: false }).where(eq(categoryFieldOptions.fieldId, kind.id));
    await db.update(expenseCategories).set({ isActive: false, isArchived: true }).where(eq(expenseCategories.id, f.fuel.id));

    expect(await edit(f, id, { amount: 5100, fieldValues: kindValue(petrol.id) })).toEqual({ changed: true });
    await expect(edit(f, id, { amount: 5100, fieldValues: kindValue(diesel.id) })).rejects.toThrow("invalid option");

    const other = await expenseFixture();
    const { id: otherId } = await record(other, 100);
    await expect(edit(other, otherId, { categoryId: f.fuel.id, amount: 100 })).rejects.toThrow("Please select an active category");
  });

  it("voids an approved expense, returns the money today and blocks further changes", async () => {
    const f = await expenseFixture();
    const { id } = await recordApproved(f, 5000);

    await voidIt(f, id);

    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
    const row = await f.expense(id);
    expect(row).toMatchObject({ voidReason: "Entered twice", voidedById: f.actor.id });
    expect(row.voidedAt).toBeInstanceOf(Date);
    const [voidMove] = await db.select().from(transactions).where(eq(transactions.id, row.voidTransactionId!));
    expect([voidMove.type, voidMove.amount, voidMove.description]).toEqual(["credit", "5000.00", "Void of expense of 12 Oct 2026"]);

    await expect(voidIt(f, id)).rejects.toThrow(EXPENSE_VOIDED_MESSAGE);
    await expect(edit(f, id, { amount: 10 })).rejects.toThrow(EXPENSE_VOIDED_MESSAGE);
    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
  });

  it("voids a waiting or rejected expense without moving money", async () => {
    const f = await expenseFixture();
    const waiting = await record(f, 5000);
    const rejected = await record(f, 700);
    await reject(f, rejected.id);

    await voidIt(f, waiting.id);
    await voidIt(f, rejected.id);

    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
    expect((await f.expense(waiting.id)).voidTransactionId).toBeNull();
    expect(await f.moves(waiting.id)).toEqual([]);
    expect(await f.moves(rejected.id)).toEqual([]);
  });

  it("voiding after edits and re-approval returns exactly what is still taken, to the current account", async () => {
    const f = await expenseFixture();
    const { id } = await recordApproved(f, 5000);
    await edit(f, id, { amount: 7000 });
    await f.approve(id);
    await edit(f, id, { amount: 7000, walletId: f.bank.id });
    await f.approve(id);

    await voidIt(f, id);

    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
    expect(await f.balanceOf(f.bank.id)).toBe("50000.00");
  });

  it("returns money on void even when that account is overdrawn", async () => {
    const f = await expenseFixture("100.00");
    const { id } = await recordApproved(f, 500);
    await voidIt(f, id);
    expect(await f.balanceOf(f.cash.id)).toBe("100.00");
  });

  it("needs a reason to void", async () => {
    const f = await expenseFixture();
    const { id } = await record(f, 5000);
    await expect(voidIt(f, id, "  ")).rejects.toThrow();
    await expect(voidIt(f, id, " ab ")).rejects.toThrow();
    expect((await f.expense(id)).voidedAt).toBeNull();
  });

  it("refuses unknown expenses", async () => {
    const f = await expenseFixture();
    await expect(edit(f, "missing-expense", {})).rejects.toThrow("Expense not found");
    await expect(voidIt(f, "missing-expense")).rejects.toThrow("Expense not found");
  });

  it("refuses to change expenses made by other screens", async () => {
    const f = await expenseFixture();
    const id = createId();
    await db.insert(expenses).values({
      id, description: "Supplier Purchase: Soda Ash", category: f.fuel.name, categoryId: f.fuel.id,
      amount: "300.00", walletId: f.cash.id, performedById: f.actor.id,
    });

    await expect(edit(f, id, { amount: 10 })).rejects.toThrow(EXPENSE_AUTO_LOCK_MESSAGE);
    await expect(voidIt(f, id)).rejects.toThrow(EXPENSE_AUTO_LOCK_MESSAGE);
  });

  it("applies two edits of an approved expense made at the same moment one after the other", async () => {
    const f = await expenseFixture();
    const { id } = await recordApproved(f, 5000);

    await Promise.all([edit(f, id, { amount: 6000 }), edit(f, id, { amount: 7000 })]);

    expect(["6000.00", "7000.00"]).toContain((await f.expense(id)).amount);
    // The money goes back once, not twice.
    expect(await f.balanceOf(f.cash.id)).toBe("10000.00");
  });
});
