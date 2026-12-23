import { db } from "@/db";
import { employees, payslips, payrolls, attendance, bradfordAuditLog } from "@/db/schemas/hr-schema";
import {
  requireHrManageMiddleware,
  requireHrViewMiddleware,
} from "@/lib/middlewares";
import { z } from "zod";
import { eq, and, sql, desc, asc, inArray, gte, lte } from "drizzle-orm";
import {
  format,
  parseISO,
  subMonths,
  eachDayOfInterval,
} from "date-fns";
import { createServerFn } from "@tanstack/react-start";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { payrollMonthLabel } from "@/lib/hr/salary-payments";
import { ESTIMATED_WORKING_DAYS } from "@/lib/types/hr-types";
import {
  generateEmployeePayslipCore,
  simulateEmployeePayslipCore,
  syncPayrollTotal,
} from "./core";
import {
  getCycleForPayoutMonth,
  getPayrollPeriodForMonthKey,
} from "@/lib/payroll-cycle";
import { loadRegisterPayments, type RegisterSlipPayment } from "./salary-payments.server";
import { LOCKED_PAYROLL_MESSAGE, payrollAcceptsPayslipChanges } from "@/lib/hr/salary-payments";
import { findUnresolvedDeviceAttendanceDates } from "@/lib/attendance/device-import/payroll.server";

// ── Helper ─────────────────────────────────────────────────────────────────

/**
 * Given a cycle date range, an employee's restDays array, and their
 * attendance records, returns the three per-employee readiness fields.
 *
 * "Unmarked days" = working days that have already elapsed (up to today)
 * with zero attendance record — rest days and holidays are excluded.
 */
function computeEmployeeReadiness(
  startDate: string,
  endDate: string,
  restDays: number[],
  empRecords: {
    date: string;
    status: string;
    overtimeStatus: string | null;
    overtimeHours: string | null;
    leaveApprovalStatus: string | null;
  }[],
): {
  unmarkedDays: number;
  hasPendingOvertimeApprovals: boolean;
  hasPendingLeaveApprovals: boolean;
} {
  const today = format(new Date(), "yyyy-MM-dd");

  // Build set of dates that have a record (any status)
  const recordedDates = new Set(empRecords.map((r) => r.date));

  // Build set of holiday dates
  const holidayDates = new Set(
    empRecords.filter((r) => r.status === "holiday").map((r) => r.date),
  );

  // Working days that have elapsed = not a rest day, not a holiday, not in future
  const allDays = eachDayOfInterval({
    start: parseISO(startDate),
    end: parseISO(endDate),
  });

  const elapsedWorkingDays = allDays.filter((d) => {
    const dateStr = format(d, "yyyy-MM-dd");
    return (
      dateStr <= today &&
      !restDays.includes(d.getDay()) &&
      !holidayDates.has(dateStr)
    );
  });

  const unmarkedDays = elapsedWorkingDays.filter(
    (d) => !recordedDates.has(format(d, "yyyy-MM-dd")),
  ).length;

  const hasPendingOvertimeApprovals = empRecords.some(
    (r) =>
      r.overtimeStatus === "pending" &&
      parseFloat(r.overtimeHours || "0") > 0,
  );

  const hasPendingLeaveApprovals = empRecords.some(
    (r) => r.leaveApprovalStatus === "pending",
  );

  return { unmarkedDays, hasPendingOvertimeApprovals, hasPendingLeaveApprovals };
}

// ── Main Fn ────────────────────────────────────────────────────────────────

export const getMonthlyPayrollTableFn = createServerFn()
  .middleware([requireHrViewMiddleware])
  .inputValidator(
    z.object({
      month: z.string(), // YYYY-MM
      limit: z.number().default(7),
      offset: z.number().default(0),
    }),
  )
  .handler(async ({ data }) => {
    const { month, limit, offset } = data;

    const monthDate = parseISO(`${month}-01`);
    const { startDate, endDate } = getPayrollPeriodForMonthKey(month);

    // ── Payroll record for this month ──────────────────────────────────
    const payroll = await db.query.payrolls.findFirst({
      where: eq(payrolls.month, `${month}-01`),
    });

    // ── Paginated active employees (includes restDays via schema) ──────
    const allEmployees = await db.query.employees.findMany({
      where: eq(employees.status, "active"),
      limit,
      offset,
      orderBy: [asc(employees.employeeCode)],
    });

    // ── Total active count ─────────────────────────────────────────────
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)` })
      .from(employees)
      .where(eq(employees.status, "active"));

    // ── Existing payslips for this payroll ─────────────────────────────
    let existingPayslips: Record<string, any> = {};
    if (payroll) {
      const payslipsList = await db.query.payslips.findMany({
        where: eq(payslips.payrollId, payroll.id),
      });
      payslipsList.forEach((p) => {
        existingPayslips[p.employeeId] = p;
      });
    }

    // ── Salary payments for this payroll (all pages) ───────────────────
    const registerPayments = payroll
      ? await loadRegisterPayments(db, payroll.id)
      : {
          byEmployee: new Map<string, RegisterSlipPayment>(),
          summary: { slipCount: 0, paidCount: 0, paidTotal: "0.00", remainingTotal: "0.00" },
          payable: [],
        };

    // ── Last-month missed payslip check ────────────────────────────────
    const lastMonthStr = format(subMonths(monthDate, 1), "yyyy-MM");
    const lastMonthPayroll = await db.query.payrolls.findFirst({
      where: eq(payrolls.month, `${lastMonthStr}-01`),
    });
    const lastMonthPayslips: Record<string, boolean> = {};
    if (lastMonthPayroll) {
      const list = await db.query.payslips.findMany({
        where: eq(payslips.payrollId, lastMonthPayroll.id),
        columns: { employeeId: true },
      });
      list.forEach((p) => (lastMonthPayslips[p.employeeId] = true));
    }

    // ── Batch-fetch attendance for ALL paginated employees in one query ─
    // This is critical — avoids N+1 (one query per employee).
    const employeeIds = allEmployees.map((e) => e.id);

    const allAttendanceRecords =
      employeeIds.length > 0
        ? await db
          .select({
            employeeId: attendance.employeeId,
            date: attendance.date,
            status: attendance.status,
            overtimeStatus: attendance.overtimeStatus,
            overtimeHours: attendance.overtimeHours,
            leaveApprovalStatus: attendance.leaveApprovalStatus,
          })
          .from(attendance)
          .where(
            and(
              inArray(attendance.employeeId, employeeIds),
              gte(attendance.date, startDate),
              lte(attendance.date, endDate),
            ),
          )
        : [];

    // Group records by employeeId for O(1) lookup
    const attendanceByEmployee = allAttendanceRecords.reduce(
      (acc, rec) => {
        if (!acc[rec.employeeId]) acc[rec.employeeId] = [];
        acc[rec.employeeId].push(rec);
        return acc;
      },
      {} as Record<string, typeof allAttendanceRecords>,
    );

    // ── KPI stats (whole dataset, not just page) ───────────────────────
    // Total monthly payroll obligation = basic salary + sum of monthly
    // allowance amounts (allowance_config is JSONB: [{ amount: number }, ...]).
    // The per-row allowance sum is computed in SQL via jsonb_array_elements
    // to avoid N+1 fetches and to keep the aggregate accurate.
    const totalStats = await db
      .select({
        totalBasic: sql<string>`sum(CAST(${employees.basicSalary} AS numeric) + COALESCE((SELECT SUM((elem->>'amount')::numeric * CASE WHEN elem->>'payBasis' = 'perDay' THEN ${ESTIMATED_WORKING_DAYS}::numeric ELSE 1 END) FROM jsonb_array_elements(${employees.allowanceConfig}) AS elem), 0))`,
      })
      .from(employees)
      .where(eq(employees.status, "active"));

    const generatedStats = await db
      .select({
        totalGenerated: sql<string>`sum(CAST(${payslips.netSalary} AS numeric))`,
        count: sql<number>`count(*)`,
      })
      .from(payslips)
      .where(payroll ? eq(payslips.payrollId, payroll.id) : sql`1=0`);

    const pendingGrossStats = await db
      .select({
        totalPending: sql<string>`sum(CAST(${employees.basicSalary} AS numeric) + COALESCE((SELECT SUM((elem->>'amount')::numeric * CASE WHEN elem->>'payBasis' = 'perDay' THEN ${ESTIMATED_WORKING_DAYS}::numeric ELSE 1 END) FROM jsonb_array_elements(${employees.allowanceConfig}) AS elem), 0))`,
      })
      .from(employees)
      .leftJoin(
        payslips,
        and(
          eq(payslips.employeeId, employees.id),
          payroll ? eq(payslips.payrollId, payroll.id) : sql`1=0`,
        ),
      )
      .where(
        and(eq(employees.status, "active"), sql`${payslips.id} IS NULL`),
      );

    // ── Build table rows ───────────────────────────────────────────────
    const tableData = allEmployees.map((emp) => {
      const payslip = existingPayslips[emp.id];
      const isEligible = emp.joiningDate <= endDate;
      const missedLastMonth = lastMonthPayroll && !lastMonthPayslips[emp.id];

      // Per-employee rest days — default [0] (Sunday) if not set
      const restDays: number[] = (emp.restDays as number[] | null) ?? [0];

      const empRecords = attendanceByEmployee[emp.id] ?? [];

      const { unmarkedDays, hasPendingOvertimeApprovals, hasPendingLeaveApprovals } =
        computeEmployeeReadiness(startDate, endDate, restDays, empRecords);

      return {
        id: emp.id,
        employeeCode: emp.employeeCode,
        firstName: emp.firstName,
        lastName: emp.lastName,
        designation: emp.designation,
        department: emp.department,
        joiningDate: emp.joiningDate,
        basicSalary: emp.basicSalary,

        // Payroll status
        hasPayslip: !!payslip,
        payslipId: payslip?.id,
        netSalary: payslip?.netSalary,
        status: payroll?.status || "pending",
        payment: payslip ? registerPayments.byEmployee.get(emp.id) ?? null : null,

        isEligible,
        missedLastMonth,

        // ── Per-employee readiness ──────────────────────────────────
        unmarkedDays,
        hasPendingOvertimeApprovals,
        hasPendingLeaveApprovals,
      };
    });

    return {
      period: { startDate, endDate },
      employees: tableData,
      payrollId: payroll?.id,
      payrollStatus: payroll?.status,
      activeCount: count,
      totalEmployees: count,
      totalSalaryBudget: totalStats[0]?.totalBasic || "0",
      totalNetProcessed: generatedStats[0]?.totalGenerated || "0",
      totalPendingGross: pendingGrossStats[0]?.totalPending || "0",
      payslipsGeneratedCount: generatedStats[0]?.count || 0,
      paymentSummary: registerPayments.summary,
      payableSlips: registerPayments.payable,
    };
  });

// ── Preview Payslip ────────────────────────────────────────────────────────

const attendanceAdjustmentsSchema = z
  .object({
    waiveAll: z.boolean().optional(),
    waiveAbsent: z.boolean().optional(),
    waiveUndertime: z.boolean().optional(),
    waiveSpecialLeave: z.boolean().optional(),
    waiveSickLeave: z.boolean().optional(),
    waiveAnnualLeave: z.boolean().optional(),
    waiveUnapprovedLeave: z.boolean().optional(),
    customDeductions: z
      .object({
        absent: z.number().optional(),
        undertime: z.number().optional(),
        specialLeave: z.number().optional(),
        sickLeave: z.number().optional(),
        annualLeave: z.number().optional(),
        unapprovedLeave: z.number().optional(),
      })
      .optional(),
    exemptedDates: z
      .object({
        absent: z.array(z.string()).optional(),
        undertime: z.array(z.string()).optional(),
        lateArrival: z.array(z.string()).optional(),
        earlyLeaving: z.array(z.string()).optional(),
        specialLeave: z.array(z.string()).optional(),
        annualLeave: z.array(z.string()).optional(),
        sickLeave: z.array(z.string()).optional(),
        unapprovedLeave: z.array(z.string()).optional(),
      })
      .optional(),
  })
  .optional();

export const previewEmployeePayslipFn = createServerFn()
  .middleware([requireHrViewMiddleware])
  .inputValidator(
    z.object({
      employeeId: z.string(),
      month: z.string(),
      manualDeductions: z
        .array(z.object({ description: z.string(), amount: z.number() }))
        .optional(),
      additionalAmounts: z
        .object({
          overtimeAmount: z.number().optional(),
          nightShiftAllowance: z.number().optional(),
          incentiveAmount: z.number().optional(),
          commissionAmount: z.number().optional(),
          bonusAmount: z.number().optional(),
          advanceDeduction: z.number().optional(),
          taxDeduction: z.number().optional(),
          overtimeMultiplier: z.number().optional(),
        })
        .optional(),
      arrears: z
        .object({
          arrearsAmount: z.number(),
          arrearsFromMonths: z.array(z.string()),
        })
        .optional(),
      earlyCutoffDate: z.string().optional(),
      attendanceAdjustments: attendanceAdjustmentsSchema,
    }),
  )
  .handler(async ({ data }) => {
    const { employeeId, month } = data;
    const payrollPeriod = getPayrollPeriodForMonthKey(month);

    const employeeData = await db.query.employees.findFirst({
      where: eq(employees.id, employeeId),
    });
    if (!employeeData) throw new Error("Employee not found");

    let effectiveAdjustments = data.attendanceAdjustments;
    if (effectiveAdjustments === undefined) {
      const currentPayroll = await db.query.payrolls.findFirst({
        where: eq(payrolls.month, payrollPeriod.month),
      });
      if (currentPayroll) {
        const existingSlip = await db.query.payslips.findFirst({
          where: and(
            eq(payslips.payrollId, currentPayroll.id),
            eq(payslips.employeeId, employeeId),
          ),
        });
        if (existingSlip?.attendanceAdjustments) {
          effectiveAdjustments = existingSlip.attendanceAdjustments;
        }
      }
    }

    const simulation = await simulateEmployeePayslipCore({
      employeeId,
      payrollId: "preview",
      payrollPeriod,
      deductionConfig: {
        manualDeductions: data.manualDeductions || [],
        deductConveyanceOnLeave: true,
      },
      additionalAmounts: data.additionalAmounts || {},
      arrears: data.arrears,
      earlyCutoffDate: data.earlyCutoffDate,
      attendanceAdjustments: effectiveAdjustments,
      ignorePastUnmarkedDays: true,
    });

    // Saving is refused while any of these remain, so show them up front.
    const unresolvedAttendanceDates = await findUnresolvedDeviceAttendanceDates(
      db,
      employeeId,
      payrollPeriod.startDate,
      data.earlyCutoffDate ?? payrollPeriod.endDate,
    );

    // ── 8. Check missed cycles (12-month lookback) ──────────────────────────
    const monthDate = parseISO(`${month}-01`);
    const lookbackMonths = 12;
    const missedCycles: { monthKey: string; label: string; amount: number }[] = [];

    // All previously settled arrears for this employee (to avoid double payment)
    const settledArrears = await db
      .select({ arrearsFromMonths: payslips.arrearsFromMonths })
      .from(payslips)
      .where(
        and(
          eq(payslips.employeeId, employeeId),
          sql`json_array_length(${payslips.arrearsFromMonths}::json) > 0`,
        ),
      );
    const settledSet = new Set<string>();
    settledArrears.forEach((row) => {
      (row.arrearsFromMonths as string[] || []).forEach((m) => settledSet.add(m));
    });

    for (let i = 1; i <= lookbackMonths; i++) {
      const d = subMonths(monthDate, i);
      const year = d.getFullYear();
      const month = d.getMonth() + 1;
      const cycle = getCycleForPayoutMonth(year, month);
      const key = cycle.payoutMonthKey;

      if (settledSet.has(key) || employeeData.joiningDate > cycle.cycleEnd) continue;

      const payrollRec = await db.query.payrolls.findFirst({
        where: eq(payrolls.month, `${key}-01`),
      });

      let hasSlip = false;
      if (payrollRec) {
        const slip = await db.query.payslips.findFirst({
          where: and(eq(payslips.payrollId, payrollRec.id), eq(payslips.employeeId, employeeId)),
        });
        hasSlip = !!slip;
      }
      if (!hasSlip) {
        missedCycles.push({
          monthKey: key,
          label: cycle.slipLabel,
          amount: parseFloat(employeeData.basicSalary || "0"),
        });
      }
    }

    return {
      ...simulation.calculation,
      attendanceAdjustments: effectiveAdjustments ?? simulation.calculation.attendanceAdjustments ?? {},
      netSalary: simulation.totalNetWithArrears,
      yearlyBradfordScore: simulation.yearlyBradfordScore,
      arrearsAmount: simulation.arrearsAmount,
      arrearsFromMonths: simulation.arrearsFromMonths,
      carriedForwardDeficit: simulation.carriedForwardDeficit,
      previousDeficit: simulation.previousDeficit,
      compCashOut: simulation.compCashOut,
      commissionBreakdown: simulation.commissionBreakdown,
      salaryRevision: simulation.salaryRevision,
      missedCycles,
      unresolvedAttendanceDates,
      advanceProcessRecords: simulation.advanceProcessRecords,
    };
  });

// ── Save Payslip ───────────────────────────────────────────────────────────
export const saveEmployeePayslipFn = createServerFn()
  .middleware([requireHrManageMiddleware])
  .inputValidator(
    z.object({
      employeeId: z.string(),
      month: z.string(),
      deductionConfig: z.any(),
      additionalAmounts: z.any(),
      arrears: z
        .object({
          arrearsAmount: z.number(),
          arrearsFromMonths: z.array(z.string()),
        })
        .optional(),
      earlyCutoffDate: z.string().optional(),
      ignorePastUnmarkedDays: z.boolean().optional(),
      attendanceAdjustments: attendanceAdjustmentsSchema,
      remarks: z.string().optional(),
      bonusReason: z.string().max(200).optional(),
    })
    .refine(
      (d) => !(Number(d.additionalAmounts?.bonusAmount ?? 0) > 0) || !!d.bonusReason?.trim(),
      { message: "Enter a reason for the bonus", path: ["bonusReason"] },
    ),
  )
  .handler(async ({ data, context }) => {
    const { employeeId, month, deductionConfig, additionalAmounts, arrears, remarks, bonusReason, attendanceAdjustments } = data;
    const payrollPeriod = getPayrollPeriodForMonthKey(month);

    let payroll = await db.query.payrolls.findFirst({
      where: eq(payrolls.month, payrollPeriod.month),
    });

    if (payroll && !payrollAcceptsPayslipChanges(payroll.status)) {
      throw new Error(LOCKED_PAYROLL_MESSAGE);
    }

    const payrollCreated = !payroll;
    if (!payroll) {
      const [newPayroll] = await db
        .insert(payrolls)
        .values({
          month: payrollPeriod.month,
          startDate: payrollPeriod.startDate,
          endDate: payrollPeriod.endDate,
          status: "draft",
          totalAmount: "0",
        })
        .returning();
      payroll = newPayroll;
    }

    const result = await generateEmployeePayslipCore(
      {
        employeeId,
        payrollId: payroll.id,
        payrollPeriod,
        deductionConfig,
        additionalAmounts,
        arrears,
        attendanceAdjustments,
        earlyCutoffDate: data.earlyCutoffDate,
        ignorePastUnmarkedDays: data.ignorePastUnmarkedDays,
        remarks,
        bonusReason,
      },
      context.session.user.id,
    );

    const payrollTotalAmount = await syncPayrollTotal(db, payroll.id);

    const employee = await db.query.employees.findFirst({
      where: eq(employees.id, employeeId),
      columns: { firstName: true, lastName: true },
    });
    const employeeName = employee ? `${employee.firstName} ${employee.lastName}` : employeeId;
    const label = payrollMonthLabel(payroll.month);
    const actor = { actorId: context.session.user.id, actorName: context.session.user.name };
    if (payrollCreated) {
      await logActivityQuiet({
        module: "hr",
        action: "created",
        entityType: "payroll_cycle",
        entityId: payroll.id,
        entityLabel: `Payroll ${label}`,
        ...actor,
        description: `Created payroll for ${label}`,
      });
    }
    await logActivityQuiet({
      module: "hr",
      action: "generated",
      entityType: "payslip",
      entityId: result.id,
      entityLabel: employeeName,
      ...actor,
      description: `Saved ${label} payslip for ${employeeName} — net PKR ${Number(result.netSalary ?? 0).toLocaleString()}`,
      metadata: { payrollId: payroll.id, employeeId, netSalary: result.netSalary, arrearsAmount: result.arrearsAmount, payrollTotalAmount },
    });

    return {
      ...result,
      payrollTotalAmount,
    };
  });
// ── Employee Payroll History ───────────────────────────────────────────────
// Handles two filter modes:
//   "last12" → rolling 12-month window (default)
//   "year"   → full calendar year
export const getEmployeePayrollHistoryFn = createServerFn()
  .middleware([requireHrViewMiddleware])
  .inputValidator(
    z.object({
      employeeId: z.string(),
      filterMode: z.enum(["last12", "year"]).default("last12"),
      year: z.number().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { employeeId, filterMode } = data;

    // ── Compute date window ────────────────────────────────────────────────
    let windowStart: string;
    let windowEnd: string;

    if (filterMode === "last12") {
      const now = new Date();
      windowEnd = format(now, "yyyy-MM-dd");
      windowStart = format(subMonths(now, 12), "yyyy-MM-dd");
    } else {
      const selectedYear = data.year || new Date().getFullYear();
      windowStart = `${selectedYear}-01-01`;
      windowEnd = `${selectedYear}-12-31`;
    }

    // ── Employee ───────────────────────────────────────────────────────────
    const employeeData = await db.query.employees.findFirst({
      where: eq(employees.id, employeeId),
    });

    // ── Payroll IDs within the window ──────────────────────────────────────
    // payrolls.month is stored as a date column (yyyy-MM-dd first-of-month)
    // so a simple gte/lte range covers the selected window correctly.
    const payrollsInWindow = await db
      .select({ id: payrolls.id })
      .from(payrolls)
      .where(
        and(
          gte(payrolls.month, windowStart),
          lte(payrolls.month, windowEnd),
        ),
      );

    const payrollIds = payrollsInWindow.map((p) => p.id);

    // ── Payslips ───────────────────────────────────────────────────────────
    const history =
      payrollIds.length > 0
        ? await db.query.payslips.findMany({
          where: and(
            eq(payslips.employeeId, employeeId),
            inArray(payslips.payrollId, payrollIds),
          ),
          with: {
            payroll: true,
            employee: {
              columns: {
                id: true,
                employeeCode: true,
                firstName: true,
                lastName: true,
                designation: true,
                cnic: true,
                bankName: true,
                bankAccountNumber: true,
              },
            },
          },
          orderBy: [desc(payslips.createdAt)],
        })
        : [];

    // ── Bradford audit logs (same window) ─────────────────────────────────
    const auditLogs = await db.query.bradfordAuditLog.findMany({
      where: and(
        eq(bradfordAuditLog.employeeId, employeeId),
        gte(bradfordAuditLog.performedAt, new Date(`${windowStart}T00:00:00Z`)),
        lte(bradfordAuditLog.performedAt, new Date(`${windowEnd}T23:59:59Z`)),
      ),
      with: {
        performer: {
          columns: { name: true },
        },
        payslip: {
          columns: { payrollId: true },
          with: {
            payroll: {
              columns: { month: true },
            },
          },
        },
      },
      orderBy: [desc(bradfordAuditLog.performedAt)],
    });

    return {
      employee: employeeData,
      history,
      auditLogs,
      filterMode,
      appliedYear: data.year,
      windowStart,
      windowEnd,
    };
  });
