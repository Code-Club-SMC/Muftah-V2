import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  attendance,
  compensatoryCashOuts,
  compensatoryLedger,
  employees,
  attendanceTimeExceptions,
  payrolls,
} from "@/db/schemas/hr-schema";
import { requireHrManageMiddleware, requireHrViewMiddleware } from "@/lib/middlewares";
import {
  invalidateDeviceAttendanceChanges,
  lockAttendancePayrollWrites,
} from "@/lib/attendance/device-import/payroll.server";
import { adjustCompensatoryReservation } from "@/lib/attendance/compensatory-reservation.server";
import { getOvertimeStandardDutyHours } from "@/lib/attendance/overtime-request";
import { maxCoverHours } from "@/lib/attendance/compensatory-bank";
import { nowPKTDate } from "@/lib/attendance/time";
import { lockEmployeePunchWrites } from "./punch-write-lock";

const hoursSchema = z
  .number()
  .finite()
  .min(0)
  .max(999)
  .transform((value) => Math.round(value * 100) / 100);

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Applies banked hours to one short present day. Pass "max" to cover as much of the
 * unpaid short time as the bank allows. Call while holding the attendance/payroll lock.
 * Returns the hours now covering the day, or throws when the day cannot be covered.
 */
async function coverAttendanceDay(
  tx: Tx,
  attendanceId: string,
  hours: number | "max",
  actorId: string,
) {
  const row = await tx.query.attendance.findFirst({
    where: eq(attendance.id, attendanceId),
  });
  if (!row) throw new Error("Attendance record not found.");
  await lockEmployeePunchWrites(tx, row.employeeId);
  const employee = await tx.query.employees.findFirst({
    where: eq(employees.id, row.employeeId),
  });
  if (!employee) throw new Error("Employee not found.");
  if (employee.isSalesman || employee.isDriver || employee.isOrderBooker)
    throw new Error("Banked hours can only cover standard punch attendance.");
  if (row.status !== "present")
    throw new Error("Banked hours can only cover a present day that is short.");

  const currentCover = Number(row.compensatoryHoursUsed || "0");
  const timeExceptions = await tx.query.attendanceTimeExceptions.findMany({
    where: eq(attendanceTimeExceptions.attendanceId, row.id),
    columns: { kind: true, minutes: true, status: true },
  });
  const limit = maxCoverHours({
    timeExceptions,
    standardHours: getOvertimeStandardDutyHours(row.date, employee),
    dutyHours: Number(row.dutyHours || "0"),
    balance: Number(employee.compensatoryHoursBalance || "0"),
    currentCover,
  });
  const target = hours === "max" ? limit : hours;
  if (target > limit + 0.001)
    throw new Error(`Only ${limit}h can be applied to this day.`);
  if (hours === "max" && target <= currentCover) return { row, hours: currentCover, changed: false };

  await invalidateDeviceAttendanceChanges(tx, row.employeeId, [row.date]);
  await adjustCompensatoryReservation(
    tx,
    row.employeeId,
    row.compensatoryHoursUsed,
    target.toFixed(2),
    {
      kind: "bank_cover",
      attendanceId: row.id,
      attendanceDate: row.date,
      actorId,
    },
  );
  const [updated] = await tx
    .update(attendance)
    .set({ compensatoryHoursUsed: target.toFixed(2), updatedAt: new Date() })
    .where(eq(attendance.id, row.id))
    .returning();
  return { row: updated, hours: target, changed: true };
}

/**
 * Spend banked hours on a short present day (undertime, or rejected late/early minutes).
 * Payroll adds the covered hours to the day's worked hours. Passing 0 removes the cover.
 */
export const applyCompensatoryCoverFn = createServerFn({ method: "POST" })
  .middleware([requireHrManageMiddleware])
  .inputValidator(z.object({ attendanceId: z.string().min(1), hours: hoursSchema }))
  .handler(async ({ data, context }) =>
    db.transaction(async (tx) => {
      await lockAttendancePayrollWrites(tx);
      const result = await coverAttendanceDay(tx, data.attendanceId, data.hours, context.session.user.id);
      return result.row;
    }),
  );

/**
 * Covers many short days from the bank at once, oldest day first, each as far as the
 * employee's remaining balance allows. Days that cannot be covered are skipped, not failed:
 * not present, a missing punch, locked payroll, nothing unpaid, or an empty bank.
 */
export const applyCompensatoryCoverBulkFn = createServerFn({ method: "POST" })
  .middleware([requireHrManageMiddleware])
  .inputValidator(z.object({ attendanceIds: z.array(z.string().min(1)).min(1).max(500) }))
  .handler(async ({ data, context }) =>
    db.transaction(async (tx) => {
      await lockAttendancePayrollWrites(tx);
      const rows = await tx.query.attendance.findMany({
        where: inArray(attendance.id, [...new Set(data.attendanceIds)]),
        columns: { id: true, employeeId: true, date: true, checkIn: true, checkOut: true },
      });
      // Sorted so two concurrent bulk covers take employee locks in the same order.
      for (const employeeId of [...new Set(rows.map((row) => row.employeeId))].sort())
        await lockEmployeePunchWrites(tx, employeeId);
      const dates = rows.map((row) => row.date).sort();
      const locked = dates.length
        ? await tx.query.payrolls.findMany({
            where: and(
              lte(payrolls.startDate, dates.at(-1)!),
              gte(payrolls.endDate, dates[0]),
              inArray(payrolls.status, ["approved", "paid"]),
            ),
            columns: { startDate: true, endDate: true },
          })
        : [];

      let covered = 0;
      let hours = 0;
      for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
        // Open or broken punch days are not really short yet.
        if (!row.checkIn || !row.checkOut) continue;
        if (locked.some((p) => p.startDate <= row.date && p.endDate >= row.date)) continue;
        try {
          const before = await tx.query.attendance.findFirst({
            where: eq(attendance.id, row.id),
            columns: { compensatoryHoursUsed: true },
          });
          const result = await coverAttendanceDay(tx, row.id, "max", context.session.user.id);
          if (!result.changed) continue;
          covered += 1;
          hours += result.hours - Number(before?.compensatoryHoursUsed || "0");
        } catch {
          // A day that cannot be covered is skipped; the rest still go ahead.
        }
      }
      return {
        covered,
        hours: Math.round(hours * 100) / 100,
        skipped: new Set(data.attendanceIds).size - covered,
      };
    }),
  );

/** Every change to the employee's banked hours, newest first. */
export const listCompensatoryLedgerFn = createServerFn()
  .middleware([requireHrViewMiddleware])
  .inputValidator(z.object({ employeeId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const rows = await db.query.compensatoryLedger.findMany({
      where: eq(compensatoryLedger.employeeId, data.employeeId),
      orderBy: [desc(compensatoryLedger.createdAt), desc(compensatoryLedger.id)],
      limit: 500,
      with: { actor: { columns: { name: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      changeHours: Number(row.changeHours),
      balanceAfter: Number(row.balanceAfter),
      reason: row.reason,
      attendanceDate: row.attendanceDate,
      note: row.note,
      actorName: row.actor?.name ?? null,
    }));
  });

export const listCompensatoryCashOutsFn = createServerFn()
  .middleware([requireHrViewMiddleware])
  .inputValidator(z.object({ employeeId: z.string().min(1) }))
  .handler(async ({ data }) =>
    db.query.compensatoryCashOuts.findMany({
      where: eq(compensatoryCashOuts.employeeId, data.employeeId),
      orderBy: desc(compensatoryCashOuts.createdAt),
      with: {
        payslip: {
          columns: { id: true },
          with: { payroll: { columns: { month: true, status: true } } },
        },
      },
    }),
  );

/**
 * Take banked hours out of the balance now; the next generated payslip pays them.
 * Final settlement always takes the whole remaining balance.
 */
export const createCompensatoryCashOutFn = createServerFn({ method: "POST" })
  .middleware([requireHrManageMiddleware])
  .inputValidator(
    z.object({
      employeeId: z.string().min(1),
      kind: z.enum(["cash_out", "final_settlement"]),
      hours: hoursSchema.optional(),
      notes: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data, context }) =>
    db.transaction(async (tx) => {
      await lockAttendancePayrollWrites(tx);
      await lockEmployeePunchWrites(tx, data.employeeId);
      const employee = await tx.query.employees.findFirst({
        where: eq(employees.id, data.employeeId),
        columns: { compensatoryHoursBalance: true },
      });
      if (!employee) throw new Error("Employee not found.");
      const balance = Number(employee.compensatoryHoursBalance || "0");
      const hours =
        data.kind === "final_settlement" ? balance : (data.hours ?? 0);
      if (hours <= 0)
        throw new Error(
          data.kind === "final_settlement"
            ? "There are no banked hours to settle."
            : "Enter the hours to cash out.",
        );

      const [created] = await tx
        .insert(compensatoryCashOuts)
        .values({
          employeeId: data.employeeId,
          hours: hours.toFixed(2),
          kind: data.kind,
          requestedDate: nowPKTDate(),
          notes: data.notes || null,
          createdBy: context.session.user.id,
        })
        .returning();
      await adjustCompensatoryReservation(tx, data.employeeId, "0", hours.toFixed(2), {
        kind: "cash_out",
        cashOutId: created.id,
        note: data.kind === "final_settlement" ? "Final settlement" : data.notes || null,
        actorId: context.session.user.id,
      });
      return created;
    }),
  );

/** Only cash-outs not yet in a payslip can be cancelled; the hours return to the bank. */
export const cancelCompensatoryCashOutFn = createServerFn({ method: "POST" })
  .middleware([requireHrManageMiddleware])
  .inputValidator(z.object({ id: z.string().min(1) }))
  .handler(async ({ data, context }) =>
    db.transaction(async (tx) => {
      await lockAttendancePayrollWrites(tx);
      const cashOut = await tx.query.compensatoryCashOuts.findFirst({
        where: eq(compensatoryCashOuts.id, data.id),
      });
      if (!cashOut) throw new Error("Cash-out not found.");
      await lockEmployeePunchWrites(tx, cashOut.employeeId);
      const [cancelled] = await tx
        .update(compensatoryCashOuts)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(
          and(
            eq(compensatoryCashOuts.id, data.id),
            eq(compensatoryCashOuts.status, "pending"),
            isNull(compensatoryCashOuts.paidInPayslipId),
          ),
        )
        .returning();
      if (!cancelled)
        throw new Error(
          "This cash-out is already in a payslip. Regenerate or delete that payslip first.",
        );
      await adjustCompensatoryReservation(tx, cashOut.employeeId, cashOut.hours, "0", {
        kind: "cash_out",
        cashOutId: cashOut.id,
        actorId: context.session.user.id,
      });
      return cancelled;
    }),
  );
