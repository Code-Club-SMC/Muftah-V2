import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { employees, salaryAdvances } from "@/db/schemas/hr-schema";
import { wallets, transactions } from "@/db/schemas/finance-schema";
import {
  requireHrManageMiddleware,
  requireHrViewMiddleware,
} from "@/lib/middlewares";
import { z } from "zod";
import { and, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import { advanceBalance, isOverpaidRecovery } from "@/lib/hr/advance-history";
import { createId } from "@paralleldrive/cuid2";
import { logActivityQuiet } from "@/lib/activity-logger.server";

// Every advance with its history: who approved it, the wallet it was given from, each salary cut
// that paid it back (by payroll month), and what is left.
async function advancesWithHistory(where: SQL | undefined, limit: number) {
  const rows = await db.query.salaryAdvances.findMany({
    where,
    with: {
      employee: { columns: { id: true, employeeCode: true, firstName: true, lastName: true, designation: true } },
      approver: { columns: { id: true, name: true } },
      installments: {
        columns: { amount: true, installmentNo: true },
        with: { payslip: { columns: { id: true }, with: { payroll: { columns: { month: true } } } } },
      },
      payslip: { columns: { id: true }, with: { payroll: { columns: { month: true } } } },
    },
    orderBy: (salaryAdvances, { desc }) => [desc(salaryAdvances.createdAt)],
    limit,
  });
  const walletIds = [...new Set(rows.map((row) => row.walletId).filter((id): id is string => !!id))];
  const walletRows = walletIds.length ? await db.select({ id: wallets.id, name: wallets.name }).from(wallets).where(inArray(wallets.id, walletIds)) : [];
  return rows.map(({ installments, payslip, ...row }) => ({
    ...row,
    walletName: walletRows.find((wallet) => wallet.id === row.walletId)?.name ?? null,
    overpaidRecovery: isOverpaidRecovery(row.reason),
    ...advanceBalance({
      amount: row.amount,
      status: row.status,
      installmentMonths: row.installmentMonths,
      installmentAmount: row.installmentAmount,
      cuts: installments.map((cut) => ({ payrollMonth: cut.payslip?.payroll?.month ?? "", amount: cut.amount, installmentNo: cut.installmentNo })),
      legacyCutMonth: payslip?.payroll?.month ?? null,
    }),
  }));
}
export type SalaryAdvanceWithHistory = Awaited<ReturnType<typeof advancesWithHistory>>[number];

/**
 * List all salary advances with their history
 */
export const listSalaryAdvancesFn = createServerFn()
  .middleware([requireHrViewMiddleware])
  .inputValidator(z.object({ limit: z.number().optional().default(50) }))
  .handler(async ({ data }) => advancesWithHistory(undefined, data.limit));

/**
 * One employee's salary advances with their history
 */
export const listEmployeeAdvancesFn = createServerFn()
  .middleware([requireHrViewMiddleware])
  .inputValidator(z.object({ employeeId: z.string().min(1) }))
  .handler(async ({ data }) => advancesWithHistory(eq(salaryAdvances.employeeId, data.employeeId), 500));

/**
 * Request/Create a new salary advance
 */
export const createSalaryAdvanceFn = createServerFn()
  .middleware([requireHrManageMiddleware])
  .inputValidator(
    z.object({
      employeeId: z.string(),
      amount: z.number().positive(),
      date: z.string(), // YYYY-MM-DD
      reason: z.string(),
      installmentMonths: z.number().int().min(1).default(1), // 1, 3, 6, or 12
    }),
  )
  .handler(async ({ data }) => {
    const installmentMonths = data.installmentMonths || 1;
    const installmentAmount = +(data.amount / installmentMonths).toFixed(2);
    const [inserted] = await db
      .insert(salaryAdvances)
      .values({
        employeeId: data.employeeId,
        amount: data.amount.toString(),
        date: data.date,
        reason: data.reason,
        installmentMonths,
        installmentAmount: installmentAmount.toString(),
        installmentsPaid: 0,
      })
      .returning();
    return inserted;
  });


/**
 * Approve a salary advance and debit it from a finance wallet
 */
export const approveSalaryAdvanceFn = createServerFn()
  .middleware([requireHrManageMiddleware])
  .inputValidator(
    z.object({
      advanceId: z.string(),
      walletId: z.string().min(1, "Please select a payment wallet"),
    }),
  )
  .handler(async ({ data, context }) => {
    return await db.transaction(async (tx) => {
      const [advance] = await tx
        .update(salaryAdvances)
        .set({
          status: "approved",
          approvedBy: context.session.user.id,
          walletId: data.walletId,
          paidAt: new Date(),
        })
        .where(
          and(
            eq(salaryAdvances.id, data.advanceId),
            eq(salaryAdvances.status, "pending"),
          ),
        )
        .returning();

      if (!advance) {
        throw new Error("Only pending advances can be approved");
      }
      const advanceAmount = parseFloat(advance.amount);

      const [debitedWallet] = await tx
        .update(wallets)
        .set({
          balance: sql`${wallets.balance} - ${advanceAmount}`,
        })
        .where(
          and(
            eq(wallets.id, data.walletId),
            gte(wallets.balance, advanceAmount.toString()),
          ),
        )
        .returning({
          id: wallets.id,
          name: wallets.name,
        });

      if (!debitedWallet) {
        const wallet = await tx.query.wallets.findFirst({
          where: eq(wallets.id, data.walletId),
        });
        if (!wallet) throw new Error("Wallet not found");

        const currentBalance = parseFloat(wallet.balance || "0");
        throw new Error(
          `Insufficient balance in "${wallet.name}". Available: PKR ${currentBalance.toLocaleString()}, Required: PKR ${advanceAmount.toLocaleString()}`,
        );
      }

      const txnId = createId();
      await tx.insert(transactions).values({
        id: txnId,
        walletId: data.walletId,
        type: "debit",
        amount: advanceAmount.toString(),
        source: "Advance Payment",
        referenceId: data.advanceId,
        performedById: context.session.user.id,
      });

      const employee = await tx.query.employees.findFirst({
        where: eq(employees.id, advance.employeeId),
        columns: { firstName: true, lastName: true },
      });
      const employeeName = employee ? `${employee.firstName} ${employee.lastName}`.trim() : advance.employeeId;

      logActivityQuiet({
        module: "hr",
        action: "approved",
        entityType: "salary_advance",
        actorId: context.session.user.id,
        actorName: context.session.user.name,
        description: `Approved salary advance for employee ${employeeName}`,
      });

      return advance;
    });
  });

/**
 * Reject a salary advance
 */
export const rejectSalaryAdvanceFn = createServerFn()
  .middleware([requireHrManageMiddleware])
  .inputValidator(z.object({ advanceId: z.string() }))
  .handler(async ({ data }) => {
    const [updated] = await db
      .update(salaryAdvances)
      .set({ status: "rejected" })
      .where(
        and(
          eq(salaryAdvances.id, data.advanceId),
          eq(salaryAdvances.status, "pending"),
        ),
      )
      .returning();

    if (!updated) {
      const advance = await db.query.salaryAdvances.findFirst({
        where: eq(salaryAdvances.id, data.advanceId),
      });
      if (!advance) throw new Error("Salary advance not found");
      throw new Error("Only pending advances can be rejected.");
    }

    return updated;
  });

/**
 * Update an existing salary advance (only if pending)
 */
export const updateSalaryAdvanceFn = createServerFn()
  .middleware([requireHrManageMiddleware])
  .inputValidator(
    z.object({
      id: z.string(),
      amount: z.number().positive(),
      reason: z.string(),
      installmentMonths: z.number().int().min(1).default(1),
    }),
  )
  .handler(async ({ data }) => {
    const advance = await db.query.salaryAdvances.findFirst({
      where: eq(salaryAdvances.id, data.id),
    });

    if (!advance) throw new Error("Advance not found");
    if (advance.status !== "pending") {
      throw new Error("Only pending advances can be edited.");
    }

    const installmentMonths = data.installmentMonths || 1;
    const installmentAmount = +(data.amount / installmentMonths).toFixed(2);

    const [updated] = await db
      .update(salaryAdvances)
      .set({
        amount: data.amount.toString(),
        reason: data.reason,
        installmentMonths,
        installmentAmount: installmentAmount.toString(),
      })
      .where(eq(salaryAdvances.id, data.id))
      .returning();

    return updated;
  });
