import {
  boolean,
  check,
  decimal,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  time,
  timestamp,
  date,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import type { PayslipCommissionBreakdown } from "@/lib/order-booker/recovery-commission";
import { createId } from "@paralleldrive/cuid2";
import {
  type AllowanceConfig,
  type BasicSalaryDeductionPolicy,
  type AttendanceDeductionAdjustments,
  DEFAULT_BASIC_SALARY_DEDUCTION_POLICY,
  STANDARD_ALLOWANCES,
} from "@/lib/types/hr-types";

import {
  TIME_EXCEPTION_KINDS,
  TIME_EXCEPTION_STATUSES,
  type TimeExceptionHistoryEntry,
} from "@/lib/attendance/time-exceptions";

import { user } from "./auth-schema";
import { transactions, wallets } from "./finance-schema";
import { SALARY_PAYMENT_KINDS, SALARY_PAYMENT_STATUSES } from "@/lib/hr/salary-payments";

const timestamps = {
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
};

export const HR_PAYROLL_SETTINGS_SINGLETON_ID = "default";

// --- HR PAYROLL SETTINGS ---
export const hrPayrollSettings = pgTable("hr_payroll_settings", {
  id: text("id").primaryKey().default(HR_PAYROLL_SETTINGS_SINGLETON_ID),
  attendanceGraceMinutes: integer("attendance_grace_minutes").default(15).notNull(),
  basicSalaryDeductionPolicy: jsonb("basic_salary_deduction_policy")
    .$type<BasicSalaryDeductionPolicy>()
    .default(DEFAULT_BASIC_SALARY_DEDUCTION_POLICY)
    .notNull(),
  updatedBy: text("updated_by").references(() => user.id),
  ...timestamps,
});

// --- ENUMS ---
export const employeeStatusEnum = pgEnum("employee_status", [
  "active",
  "on_leave",
  "terminated",
  "resigned",
  "pending_deletion",
]);

export const employmentTypeEnum = pgEnum("employment_type", [
  "full_time",
  "part_time",
  "contract",
  "intern",
]);

export const attendanceStatusEnum = pgEnum("attendance_status", [
  "present",
  "absent",
  "leave",
  "holiday",
]);

export const leaveTypeEnum = pgEnum("leave_type", [
  "sick",
  "annual",
  "special",
  "compensatory",
]);

// --- EMPLOYEES ---
export const employees = pgTable("employees", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: text("user_id").references(() => user.id),

  // Identity
  employeeCode: text("employee_code").notNull().unique(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  cnic: text("cnic"),
  phone: text("phone"),
  address: text("address"),

  // Job Details
  designation: text("designation").notNull(),
  department: text("department"),
  status: employeeStatusEnum("status").default("active").notNull(),
  employmentType: employmentTypeEnum("employment_type")
    .default("full_time")
    .notNull(),
  joiningDate: date("joining_date").notNull(),

  // Payment Info
  bankName: text("bank_name"),
  bankAccountNumber: text("bank_account_number"),

  // Base Calculation Fields
  standardDutyHours: integer("standard_duty_hours").default(8).notNull(),
  shifts: jsonb("shifts")
    .$type<{ start: string; end: string }[]>()
    .default([])
    .notNull(),
  basicSalary: decimal("basic_salary", {
    precision: 12,
    scale: 2,
  }).default("0"),

  /**
   * Weekly rest days — days of week this employee does NOT work.
   * Stored as an array of integers: 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat.
   *
   * Default [0]  → Sunday off only   (most factory/field staff)
   * Common [0,6] → Sat + Sun off     (office staff)
   * Empty  []    → No fixed rest day (rare: security / rotating shifts)
   *
   * Used by the payslip engine to:
   *   1. Exclude rest days from Total Job Days (fixing the 28-day bug).
   *   2. Prevent rest-day attendance entries from inflating/deflating any
   *      summary count (present, absent, unmarked, Bradford Factor).
   *   3. Drive the "Unmarked Days" alarm — rest days are never flagged as missing.
   */
  restDays: jsonb("rest_days")
    .$type<number[]>()
    .default([0])
    .notNull(),

  // JSON configured flexible allowances
  allowanceConfig: jsonb("allowance_config")
    .$type<AllowanceConfig[]>()
    .default(STANDARD_ALLOWANCES),

  basicSalaryDeductionPolicyOverrideEnabled: boolean(
    "basic_salary_deduction_policy_override_enabled",
  )
    .default(false)
    .notNull(),
  basicSalaryDeductionPolicyOverride: jsonb(
    "basic_salary_deduction_policy_override",
  ).$type<BasicSalaryDeductionPolicy>(),

  // Leave & Attendance Tracking
  annualLeaveBalance: integer("annual_leave_balance").default(14),
  annualLeaveAllowance: integer("annual_leave_allowance").default(14), // total yearly entitlement cap
  leaveYearStart: date("leave_year_start"), // tracks which year current leave balance belongs to
  sickLeaveBalance: integer("sick_leave_balance").default(10),
  compensatoryHoursBalance: decimal("compensatory_hours_balance", { precision: 6, scale: 2 }).default("0"),

  // Sales & logistics roles
  isOrderBooker: boolean("is_order_booker").default(false).notNull(),
  isSalesman: boolean("is_salesman").default(false).notNull(),
  isDriver: boolean("is_driver").default(false).notNull(),

  ...timestamps,
});

// --- SALARY REVISIONS (Historical salary & allowance tracking) ---
export const salaryRevisions = pgTable("salary_revisions", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),
  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id, { onDelete: "cascade" }),
  revisionDate: date("revision_date").notNull(),
  basicSalary: decimal("basic_salary", { precision: 12, scale: 2 }).notNull(),
  allowanceConfig: jsonb("allowance_config").$type<AllowanceConfig[]>().notNull(),
  reason: text("reason").notNull(),
  changedById: text("changed_by_id").references(() => user.id),
  ...timestamps,
}, (table) => ({
  employeeDateIdx: index("idx_salary_revisions_employee_date").on(table.employeeId, table.revisionDate),
}));

// --- ATTENDANCE ---
export const attendance = pgTable(
  "attendance",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    employeeId: text("employee_id")
      .notNull()
      .references(() => employees.id),

    date: date("date").notNull(),

    // Daily summary derived from punch history or manual HR entry.
    checkIn: time("check_in"),
    checkOut: time("check_out"),

    // Calculated/Manual Overrides
    dutyHours: decimal("duty_hours", { precision: 5, scale: 2 }).default("0"),
    overtimeHours: decimal("overtime_hours", {
      precision: 5,
      scale: 2,
    }).default("0"),

    // Status
    status: attendanceStatusEnum("status").notNull().default("present"),
    isLate: boolean("is_late").default(false),
    isNightShift: boolean("is_night_shift").default(false),

    // Overtime Approval
    overtimeStatus: text("overtime_status").default("pending"),
    overtimeRemarks: text("overtime_remarks"),
    overtimeCompensationMethod: text("overtime_compensation_method", { enum: ["payout", "comp_off"] }).default("payout"),
    compensatoryHoursUsed: decimal("compensatory_hours_used", { precision: 5, scale: 2 }).default("0"),

    // Early Departure
    earlyDepartureStatus: text("early_departure_status").default("none"),
    checkOutReason: text("check_out_reason"),

    // Per-shift violation detail (multi-shift late/early detection)
    shiftViolations: jsonb("shift_violations").$type<{
      shiftIndex: number;
      late: boolean;
      earlyDeparture: boolean;
      lateMinutes?: number | null;
      earlyMinutes?: number | null;
      expectedIn?: string;
      actualIn?: string;
      expectedOut?: string;
      actualOut?: string;
    }[]>(),

    // Leave
    isApprovedLeave: boolean("is_approved_leave").default(false),
    leaveApprovalStatus: text("leave_approval_status").default("none"),
    leaveType: leaveTypeEnum("leave_type"),

    // Data source
    entrySource: text("entry_source").default("manual"),

    notes: text("notes"),

    // Order-booker daily field report snapshot
    areaVisited: text("area_visited"),
    isCompanyVehicle: boolean("is_company_vehicle").default(false),
    paymentMode: text("payment_mode").$type<"per_km">(),
    distanceKm: decimal("distance_km", { precision: 8, scale: 2 }).default("0"),
    perKmRate: decimal("per_km_rate", { precision: 8, scale: 2 }).default("0"),
    petrolAmount: decimal("petrol_amount", { precision: 10, scale: 2 }).default("0"),
    saleAmount: decimal("sale_amount", { precision: 12, scale: 2 }).default("0"),
    recoveryAmount: decimal("recovery_amount", { precision: 12, scale: 2 }).default("0"),
    returnAmount: decimal("return_amount", { precision: 12, scale: 2 }).default("0"),
    shopType: text("shop_type").$type<"old" | "new">(),
    slipNumbers: text("slip_numbers"),

    ...timestamps,
  },
  (table) => ({
    employeeDateIdx: uniqueIndex("attendance_employee_date_idx").on(
      table.employeeId,
      table.date,
    ),
  }),
);

// --- LATE / EARLY APPROVAL ITEMS ---
// One row per shift per kind. Recompute keeps them in sync with punches; HR decides them.
export const attendanceTimeExceptions = pgTable(
  "attendance_time_exceptions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    attendanceId: text("attendance_id")
      .notNull()
      .references(() => attendance.id, { onDelete: "cascade" }),
    employeeId: text("employee_id")
      .notNull()
      .references(() => employees.id),
    date: date("date").notNull(),
    shiftIndex: integer("shift_index").notNull(),
    kind: text("kind", { enum: TIME_EXCEPTION_KINDS }).notNull(),
    minutes: integer("minutes").notNull(),
    status: text("status", { enum: TIME_EXCEPTION_STATUSES }).notNull().default("pending"),
    note: text("note"),
    decidedBy: text("decided_by").references(() => user.id),
    decidedAt: timestamp("decided_at"),
    history: jsonb("history").$type<TimeExceptionHistoryEntry[]>().default([]).notNull(),
    ...timestamps,
  },
  (table) => ({
    attendanceItemIdx: uniqueIndex("attendance_time_exceptions_item_idx").on(
      table.attendanceId,
      table.shiftIndex,
      table.kind,
    ),
    statusDateIdx: index("attendance_time_exceptions_status_date_idx").on(table.status, table.date),
    employeeDateIdx: index("attendance_time_exceptions_employee_date_idx").on(table.employeeId, table.date),
  }),
);

// --- ATTENDANCE PUNCH LEDGER ---
export const attendancePunches = pgTable(
  "attendance_punches",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    employeeId: text("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    attendanceDate: date("attendance_date").notNull(),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    source: text("source", {
      enum: ["qr_terminal", "manual", "offline_excel", "device_import"],
    })
      .default("qr_terminal")
      .notNull(),
    terminalUserId: text("terminal_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    offlineImportRowId: text("offline_import_row_id"),
    offlineImportIdentity: text("offline_import_identity"),
    ...timestamps,
  },
  (table) => ({
    employeeDateIdx: index("idx_attendance_punches_employee_date").on(
      table.employeeId,
      table.attendanceDate,
    ),
    dateIdx: index("idx_attendance_punches_date").on(table.attendanceDate),
    timestampIdx: index("idx_attendance_punches_timestamp").on(table.timestamp),
    offlineIdentityIdx: uniqueIndex("attendance_punches_offline_identity_idx")
      .on(table.offlineImportIdentity)
      .where(sql`${table.offlineImportIdentity} IS NOT NULL`),
  }),
);

// --- ATTENDANCE SCAN ATTEMPTS ---
export const attendanceScanAttempts = pgTable(
  "attendance_scan_attempts",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    employeeId: text("employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    payload: text("payload").notNull(),
    reason: text("reason").notNull(),
    message: text("message").notNull(),
    terminalUserId: text("terminal_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (table) => ({
    employeeIdx: index("idx_attendance_scan_attempts_employee").on(
      table.employeeId,
    ),
    timestampIdx: index("idx_attendance_scan_attempts_timestamp").on(
      table.timestamp,
    ),
  }),
);

// --- PAYROLLS ---
export const payrolls = pgTable(
  "payrolls",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),

    month: date("month").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),

    status: text("status").default("draft"),

    totalAmount: decimal("total_amount", { precision: 15, scale: 2 }).default("0"),

    processedBy: text("processed_by").references(() => user.id),

    walletId: text("wallet_id"),
    paidAt: timestamp("paid_at"),

    ...timestamps,
  },
  (table) => ({
    monthIdx: uniqueIndex("payrolls_month_idx").on(table.month),
  }),
);

// --- PAYROLL ITEMS (Payslips) ---
export const payslips = pgTable(
  "payslips",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    payrollId: text("payroll_id")
      .notNull()
      .references(() => payrolls.id),
    employeeId: text("employee_id")
      .notNull()
      .references(() => employees.id),
    salaryRevisionId: text("salary_revision_id")
      .references(() => salaryRevisions.id),

  // Attendance Summary
  daysPresent: integer("days_present").default(0),
  daysAbsent: integer("days_absent").default(0),
  daysLeave: integer("days_leave").default(0),
  totalOvertimeHours: decimal("total_overtime_hours", {
    precision: 8,
    scale: 2,
  }).default("0"),
  nightShiftsCount: integer("night_shifts_count").default(0),

  // Earnings
  basicSalary: decimal("basic_salary", { precision: 12, scale: 2 }).notNull(),
  allowanceBreakdown: jsonb("allowance_breakdown")
    .$type<Record<string, number>>()
    .default({}),
  incentiveAmount: decimal("incentive_amount", {
    precision: 12,
    scale: 2,
  }).default("0"),
  commissionAmount: decimal("commission_amount", {
    precision: 12,
    scale: 2,
  }).default("0"),
  overtimeAmount: decimal("overtime_amount", {
    precision: 12,
    scale: 2,
  }).default("0"),
  nightShiftAllowanceAmount: decimal("night_shift_allowance_amount", {
    precision: 12,
    scale: 2,
  }).default("0"),
  bonusAmount: decimal("bonus_amount", { precision: 12, scale: 2 }).default("0"),
  // The name HR gives the bonus (e.g. "Eid Bonus"), printed as is on the payslip. Required when a bonus is entered.
  bonusReason: text("bonus_reason"),

  // Deductions
  absentDeduction: decimal("absent_deduction", {
    precision: 12,
    scale: 2,
  }).default("0"),
  leaveDeduction: decimal("leave_deduction", {
    precision: 12,
    scale: 2,
  }).default("0"),
  notEmployedDeduction: decimal("not_employed_deduction", {
    precision: 12,
    scale: 2,
  }).default("0"),
  advanceDeduction: decimal("advance_deduction", {
    precision: 12,
    scale: 2,
  }).default("0"),
  taxDeduction: decimal("tax_deduction", { precision: 12, scale: 2 }).default("0"),
  otherDeduction: decimal("other_deduction", {
    precision: 12,
    scale: 2,
  }).default("0"),

  // Bradford Factor
  bradfordFactorScore: decimal("bradford_factor_score", {
    precision: 8,
    scale: 2,
  }).default("0"),
  bradfordFactorOverride: decimal("bradford_factor_override", {
    precision: 8,
    scale: 2,
  }),
  bradfordFactorPeriod: text("bradford_factor_period"),
  yearlyBradfordScore: decimal("yearly_bradford_score", {
    precision: 8,
    scale: 2,
  }).default("0"), // cumulative Jan–Dec Bradford score

  // Totals
  grossSalary: decimal("gross_salary", { precision: 12, scale: 2 }).notNull(),
  totalDeductions: decimal("total_deductions", {
    precision: 12,
    scale: 2,
  }).notNull(),
  netSalary: decimal("net_salary", { precision: 12, scale: 2 }).notNull(),

  // Carry-Forward Deficit
  // When deductions exceed earnings, netSalary becomes negative.
  // This field stores the deficit amount that will be carried forward
  // as a priority deduction in the next pay cycle.
  carriedForwardDeficit: decimal("carried_forward_deficit", { precision: 12, scale: 2 }).default("0"),

  // Banked comp-off hours paid out in this payslip (cash-out or final settlement)
  compCashOutHours: decimal("comp_cash_out_hours", { precision: 6, scale: 2 }).default("0").notNull(),
  compCashOutAmount: decimal("comp_cash_out_amount", { precision: 12, scale: 2 }).default("0").notNull(),

  // Commission Breakdown Snapshot
  // Frozen at payroll generation time.
  // Old payslips hold the per-order array: [{ orderId, orderRef, orderDate, orderValue, rate, amount }].
  // New (phase 6) payslips hold { kind: "recovery", paymentsCount, earned, deductions, addedBack, carriedForward, lines }.
  commissionBreakdown: jsonb("commission_breakdown").$type<PayslipCommissionBreakdown>(),

  // Arrears Roll-Forward
  // When a missed prior-cycle salary is included in this slip, these fields
  // record the total arrears amount and which months they originate from.
  // e.g. arrearsFromMonths = ["2026-02", "2026-01"] means two missed months
  // were rolled into this payslip.
  arrearsAmount: decimal("arrears_amount", { precision: 12, scale: 2 }).default("0"),
  arrearsFromMonths: jsonb("arrears_from_months")
    .$type<string[]>()
    .default([]),

  paymentSource: text("payment_source"),
  remarks: text("remarks"),

  // Attendance deductions waivers and overrides (e.g. { waiveAll: true }, { waiveUndertime: true })
  attendanceAdjustments: jsonb("attendance_adjustments")
    .$type<AttendanceDeductionAdjustments>()
    .default({}),

    ...timestamps,
  },
  (table) => ({
    payrollEmployeeIdx: uniqueIndex("payslips_payroll_employee_idx").on(
      table.payrollId,
      table.employeeId,
    ),
  }),
);

// --- SALARY ADVANCES ---
export const salaryAdvances = pgTable("salary_advances", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),
  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id),

  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  date: date("date").notNull(),
  reason: text("reason").notNull(),

  status: text("status").default("pending").notNull(),
  approvedBy: text("approved_by").references(() => user.id),

  walletId: text("wallet_id"),
  paidAt: timestamp("paid_at"),

  // Legacy single-shot deduction (kept for backward compat)
  deductedInPayslipId: text("deducted_in_payslip_id").references(
    () => payslips.id,
  ),

  // Installment plan
  installmentMonths: integer("installment_months").default(1).notNull(), // 1, 3, 6, or 12
  installmentAmount: decimal("installment_amount", { precision: 12, scale: 2 }), // amount / installmentMonths
  installmentsPaid: integer("installments_paid").default(0).notNull(), // how many deducted so far

  ...timestamps,
});

// --- NIGHT SHIFT RATES ---
export const nightShiftRates = pgTable("night_shift_rates", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  year: integer("year").notNull().unique(),
  ratePerNight: decimal("rate_per_night", { precision: 10, scale: 2 }).notNull(),

  remarks: text("remarks"),
  setBy: text("set_by").references(() => user.id),

  ...timestamps,
});

// --- TA/DA RATES ---
export const tadaRates = pgTable("tada_rates", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  employeeId: text("employee_id").references(() => employees.id),
  
  ratePerKm: decimal("rate_per_km", { precision: 8, scale: 2 }).notNull(),

  effectiveFrom: date("effective_from").notNull(),
  remarks: text("remarks"),
  isActive: boolean("is_active").default(true).notNull(),
  setBy: text("set_by").references(() => user.id),

  ...timestamps,
});

// --- TRAVEL LOGS ---
export const travelLogs = pgTable("travel_logs", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id),

  date: date("date").notNull(),
  destination: text("destination").notNull(),
  roundTripKm: decimal("round_trip_km", { precision: 8, scale: 2 }).notNull(),

  rateApplied: decimal("rate_applied", { precision: 8, scale: 2 }).notNull(),
  totalAmount: decimal("total_amount", { precision: 10, scale: 2 }).notNull(),

  purpose: text("purpose"),
  status: text("status").default("pending").notNull(), // "pending" | "approved" | "rejected" | "reimbursed"
  approvedBy: text("approved_by").references(() => user.id),

  // Standalone reimbursement tracking (outside payroll)
  reimbursedAt: timestamp("reimbursed_at"),
  reimbursedBy: text("reimbursed_by").references(() => user.id),
  reimbursedVia: text("reimbursed_via"), // "payroll" | "cash" | "bank_transfer" | "wallet"
  reimbursedAmount: decimal("reimbursed_amount", { precision: 10, scale: 2 }),

  // Payroll linkage (legacy / when reimbursed_via = "payroll")
  paidInPayslipId: text("paid_in_payslip_id").references(() => payslips.id),

  ...timestamps,
});

// --- ADVANCE INSTALLMENTS ---
export const advanceInstallments = pgTable("advance_installments", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  advanceId: text("advance_id")
    .notNull()
    .references(() => salaryAdvances.id),

  payslipId: text("payslip_id")
    .notNull()
    .references(() => payslips.id),

  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  installmentNo: integer("installment_no").notNull(), // 1, 2, 3...

  ...timestamps,
});

// --- SALARY PAYMENTS ---
// One row per money event on a payslip. Linked to payroll + employee, not to the payslip row,
// because Revise deletes and re-inserts the payslip. Rows are never edited for money: a correction
// marks the row reversed and writes a reversal Ledger line.
export const salaryPayments = pgTable(
  "salary_payments",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    payrollId: text("payroll_id").notNull().references(() => payrolls.id),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    kind: text("kind", { enum: SALARY_PAYMENT_KINDS }).notNull(),
    amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
    walletId: text("wallet_id").references(() => wallets.id),
    transactionId: text("transaction_id").references(() => transactions.id),
    advanceId: text("advance_id").references(() => salaryAdvances.id),
    paymentDate: date("payment_date").notNull(),
    status: text("status", { enum: SALARY_PAYMENT_STATUSES }).notNull().default("active"),
    reversalTransactionId: text("reversal_transaction_id").references(() => transactions.id),
    reversalReason: text("reversal_reason"),
    reversedAt: timestamp("reversed_at"),
    reversedById: text("reversed_by_id").references(() => user.id),
    recordedById: text("recorded_by_id").notNull().references(() => user.id),
    ...timestamps,
  },
  (table) => ({
    payrollEmployeeIdx: index("salary_payments_payroll_employee_idx").on(table.payrollId, table.employeeId),
    amountCheck: check("salary_payments_amount_check", sql`${table.amount} > 0`),
    shapeCheck: check(
      "salary_payments_shape_check",
      sql`(${table.kind} in ('payment', 'refund') and ${table.walletId} is not null and ${table.transactionId} is not null and ${table.advanceId} is null)
        or (${table.kind} = 'recovery' and ${table.walletId} is null and ${table.transactionId} is null and ${table.advanceId} is not null)`,
    ),
    reversalCheck: check(
      "salary_payments_reversal_check",
      sql`(${table.status} = 'active' and ${table.reversedAt} is null)
        or (${table.status} = 'reversed' and ${table.reversedAt} is not null and ${table.reversedById} is not null and ${table.reversalReason} is not null)`,
    ),
  }),
);

// --- COMP-OFF CASH-OUTS ---
// Banked hours leave the employee's balance when HR records the cash-out.
// The next generated payslip pays them at the overtime rate and links itself here.
export const compensatoryCashOuts = pgTable("compensatory_cash_outs", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id, { onDelete: "cascade" }),

  hours: decimal("hours", { precision: 6, scale: 2 }).notNull(),
  kind: text("kind", { enum: ["cash_out", "final_settlement"] }).notNull(),
  status: text("status", { enum: ["pending", "cancelled"] }).default("pending").notNull(),
  requestedDate: date("requested_date").notNull(),
  notes: text("notes"),

  paidInPayslipId: text("paid_in_payslip_id").references(() => payslips.id, {
    onDelete: "set null",
  }),
  ratePerHour: decimal("rate_per_hour", { precision: 12, scale: 4 }),
  amount: decimal("amount", { precision: 12, scale: 2 }),

  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),

  ...timestamps,
}, (table) => ({
  employeeIdx: index("idx_comp_cash_outs_employee").on(table.employeeId),
  payslipIdx: index("idx_comp_cash_outs_payslip").on(table.paidInPayslipId),
}));

// --- COMP-OFF BANK HISTORY ---
// One row per change to an employee's banked comp-off hours, newest balance in balance_after.
// Rows are only ever inserted; a reversal is a new row with the opposite sign.
export const COMPENSATORY_LEDGER_REASONS = [
  "opening_balance",
  "overtime_converted",
  "comp_leave_reserved",
  "comp_leave_released",
  "bank_cover_applied",
  "bank_cover_removed",
  "cash_out",
  "cash_out_cancelled",
  "auto_refund",
  "manual_adjustment",
] as const;

export const compensatoryLedger = pgTable("compensatory_ledger", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id, { onDelete: "cascade" }),

  /** Signed: positive adds to the bank, negative takes from it. */
  changeHours: decimal("change_hours", { precision: 6, scale: 2 }).notNull(),
  balanceAfter: decimal("balance_after", { precision: 6, scale: 2 }).notNull(),
  reason: text("reason", { enum: COMPENSATORY_LEDGER_REASONS }).notNull(),

  attendanceId: text("attendance_id").references(() => attendance.id, { onDelete: "set null" }),
  attendanceDate: date("attendance_date"),
  cashOutId: text("cash_out_id").references(() => compensatoryCashOuts.id, { onDelete: "set null" }),
  note: text("note"),

  /** Null when the system made the change (for example punches were edited). */
  actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  employeeCreatedIdx: index("idx_comp_ledger_employee_created").on(table.employeeId, table.createdAt),
}));

// --- BRADFORD FACTOR AUDIT LOG ---
export const bradfordAuditLog = pgTable("bradford_audit_log", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  payslipId: text("payslip_id")
    .notNull()
    .references(() => payslips.id),

  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id),

  computedScore: decimal("computed_score", { precision: 8, scale: 2 }).notNull(),
  overrideScore: decimal("override_score", { precision: 8, scale: 2 }).notNull(),

  reason: text("reason").notNull(),
  performedBy: text("performed_by")
    .notNull()
    .references(() => user.id),

  performedAt: timestamp("performed_at").defaultNow().notNull(),
});

// --- BRADFORD FACTOR SNAPSHOTS (Monthly frozen attendance summary) ---
export const bradfordSnapshots = pgTable("bradford_snapshots", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),

  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id, { onDelete: "cascade" }),
  payrollId: text("payroll_id")
    .notNull()
    .references(() => payrolls.id, { onDelete: "cascade" }),
  payslipId: text("payslip_id")
    .references(() => payslips.id, { onDelete: "set null" }),

  snapshotYearMonth: text("snapshot_year_month").notNull(), // "YYYY-MM"

  // Raw attendance counts (frozen at close)
  totalAbsences: integer("total_absences").notNull(),
  totalSickLeaves: integer("total_sick_leaves").notNull(),
  totalAnnualLeaves: integer("total_annual_leaves").notNull(),
  totalLateArrivals: integer("total_late_arrivals").notNull(),
  totalEarlyDepartures: integer("total_early_departures").notNull(),
  nightShiftsCount: integer("night_shifts_count").default(0).notNull(),

  // Computed Bradford factor at close
  bradfordFactor: decimal("bradford_factor", { precision: 8, scale: 2 }).notNull(),

  // Attendance detail JSON (array of daily records for audit)
  dailyAttendanceJson: jsonb("daily_attendance_json").$type<{
    date: string;
    status: string;
    isLate: boolean;
    earlyDepartureStatus: string;
    leaveType: string | null;
  }[]>().notNull(),

  // Roll-forward info
  unmarkedDaysAtClose: integer("unmarked_days_at_close").default(0).notNull(),
  remarks: text("remarks"),

  ...timestamps,
}, (table) => ({
  employeeMonthIdx: index("idx_bradford_snapshots_employee_month").on(table.employeeId, table.snapshotYearMonth),
  payrollIdx: index("idx_bradford_snapshots_payroll").on(table.payrollId),
}));

// --- RELATIONS ---
export const employeeRelations = relations(employees, ({ one, many }) => ({
  user: one(user, {
    fields: [employees.userId],
    references: [user.id],
  }),
  attendance: many(attendance),
  attendancePunches: many(attendancePunches),
  attendanceScanAttempts: many(attendanceScanAttempts),
  payslips: many(payslips),
  salaryRevisions: many(salaryRevisions),
}));

export const salaryRevisionRelations = relations(salaryRevisions, ({ one }) => ({
  employee: one(employees, {
    fields: [salaryRevisions.employeeId],
    references: [employees.id],
  }),
  changedBy: one(user, {
    fields: [salaryRevisions.changedById],
    references: [user.id],
  }),
}));

export const attendanceRelations = relations(attendance, ({ one, many }) => ({
  employee: one(employees, {
    fields: [attendance.employeeId],
    references: [employees.id],
  }),
  timeExceptions: many(attendanceTimeExceptions),
}));

export const attendanceTimeExceptionRelations = relations(attendanceTimeExceptions, ({ one }) => ({
  attendance: one(attendance, {
    fields: [attendanceTimeExceptions.attendanceId],
    references: [attendance.id],
  }),
  employee: one(employees, {
    fields: [attendanceTimeExceptions.employeeId],
    references: [employees.id],
  }),
  decidedByUser: one(user, {
    fields: [attendanceTimeExceptions.decidedBy],
    references: [user.id],
  }),
}));

export const attendancePunchRelations = relations(attendancePunches, ({ one }) => ({
  employee: one(employees, {
    fields: [attendancePunches.employeeId],
    references: [employees.id],
  }),
  terminalUser: one(user, {
    fields: [attendancePunches.terminalUserId],
    references: [user.id],
  }),
}));

export const attendanceScanAttemptRelations = relations(
  attendanceScanAttempts,
  ({ one }) => ({
    employee: one(employees, {
      fields: [attendanceScanAttempts.employeeId],
      references: [employees.id],
    }),
    terminalUser: one(user, {
      fields: [attendanceScanAttempts.terminalUserId],
      references: [user.id],
    }),
  }),
);

export const payrollRelations = relations(payrolls, ({ many, one }) => ({
  payslips: many(payslips),
  processor: one(user, {
    fields: [payrolls.processedBy],
    references: [user.id],
  }),
}));

export const payslipRelations = relations(payslips, ({ one }) => ({
  payroll: one(payrolls, {
    fields: [payslips.payrollId],
    references: [payrolls.id],
  }),
  employee: one(employees, {
    fields: [payslips.employeeId],
    references: [employees.id],
  }),
  salaryRevision: one(salaryRevisions, {
    fields: [payslips.salaryRevisionId],
    references: [salaryRevisions.id],
  }),
}));

export const salaryAdvanceRelations = relations(salaryAdvances, ({ one, many }) => ({
  employee: one(employees, {
    fields: [salaryAdvances.employeeId],
    references: [employees.id],
  }),
  payslip: one(payslips, {
    fields: [salaryAdvances.deductedInPayslipId],
    references: [payslips.id],
  }),
  approver: one(user, {
    fields: [salaryAdvances.approvedBy],
    references: [user.id],
  }),
  installments: many(advanceInstallments),
}));

export const advanceInstallmentRelations = relations(advanceInstallments, ({ one }) => ({
  advance: one(salaryAdvances, {
    fields: [advanceInstallments.advanceId],
    references: [salaryAdvances.id],
  }),
  payslip: one(payslips, {
    fields: [advanceInstallments.payslipId],
    references: [payslips.id],
  }),
}));

export const salaryPaymentsRelations = relations(salaryPayments, ({ one }) => ({
  payroll: one(payrolls, { fields: [salaryPayments.payrollId], references: [payrolls.id] }),
  employee: one(employees, { fields: [salaryPayments.employeeId], references: [employees.id] }),
  wallet: one(wallets, { fields: [salaryPayments.walletId], references: [wallets.id] }),
  recordedBy: one(user, { fields: [salaryPayments.recordedById], references: [user.id] }),
  reversedBy: one(user, {
    fields: [salaryPayments.reversedById],
    references: [user.id],
    relationName: "salaryPaymentReversedBy",
  }),
}));

export const bradfordSnapshotRelations = relations(bradfordSnapshots, ({ one }) => ({
  employee: one(employees, {
    fields: [bradfordSnapshots.employeeId],
    references: [employees.id],
  }),
  payroll: one(payrolls, {
    fields: [bradfordSnapshots.payrollId],
    references: [payrolls.id],
  }),
  payslip: one(payslips, {
    fields: [bradfordSnapshots.payslipId],
    references: [payslips.id],
  }),
}));

export const nightShiftRateRelations = relations(nightShiftRates, ({ one }) => ({
  setter: one(user, {
    fields: [nightShiftRates.setBy],
    references: [user.id],
  }),
}));

export const tadaRateRelations = relations(tadaRates, ({ one }) => ({
  employee: one(employees, {
    fields: [tadaRates.employeeId],
    references: [employees.id],
  }),
  setter: one(user, {
    fields: [tadaRates.setBy],
    references: [user.id],
  }),
}));

export const travelLogRelations = relations(travelLogs, ({ one }) => ({
  employee: one(employees, {
    fields: [travelLogs.employeeId],
    references: [employees.id],
  }),
  approver: one(user, {
    fields: [travelLogs.approvedBy],
    references: [user.id],
    relationName: "travelLogApprover",
  }),
  reimbursedByUser: one(user, {
    fields: [travelLogs.reimbursedBy],
    references: [user.id],
    relationName: "travelLogReimbursedBy",
  }),
  payslip: one(payslips, {
    fields: [travelLogs.paidInPayslipId],
    references: [payslips.id],
  }),
}));

export const bradfordAuditLogRelations = relations(bradfordAuditLog, ({ one }) => ({
  payslip: one(payslips, {
    fields: [bradfordAuditLog.payslipId],
    references: [payslips.id],
  }),
  employee: one(employees, {
    fields: [bradfordAuditLog.employeeId],
    references: [employees.id],
  }),
  performer: one(user, {
    fields: [bradfordAuditLog.performedBy],
    references: [user.id],
  }),
}));

export const compensatoryCashOutRelations = relations(compensatoryCashOuts, ({ one }) => ({
  employee: one(employees, {
    fields: [compensatoryCashOuts.employeeId],
    references: [employees.id],
  }),
  payslip: one(payslips, {
    fields: [compensatoryCashOuts.paidInPayslipId],
    references: [payslips.id],
  }),
}));

export const compensatoryLedgerRelations = relations(compensatoryLedger, ({ one }) => ({
  employee: one(employees, {
    fields: [compensatoryLedger.employeeId],
    references: [employees.id],
  }),
  actor: one(user, {
    fields: [compensatoryLedger.actorId],
    references: [user.id],
  }),
}));
