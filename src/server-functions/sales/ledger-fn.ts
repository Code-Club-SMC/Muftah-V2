import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  lt,
  lte,
  ne,
  or,
} from "drizzle-orm";
import { endOfDay, format, isValid, parseISO } from "date-fns";
import { z } from "zod";
import { db } from "@/db";
import {
  customerRefunds,
  distributorLedgerAdjustments,
  ledgerExportAuditLog,
  payments,
  salesmen,
  salesReturns,
  slipRecords,
} from "@/db/schemas/sales-erp-schema";
import { customers, invoices } from "@/db/schemas/sales-schema";
import { employees } from "@/db/schemas/hr-schema";
import type {
  DistributorLedgerResponse,
  LedgerEntry,
  LedgerSummary,
  SalesmanLedgerResponse,
} from "@/lib/ledger-types";
import { requireSalesViewMiddleware } from "@/lib/middlewares";
import { returnMoneyEvents } from "@/lib/sales/returns/return-lifecycle";
import { roundMoney } from "@/lib/sales/settlement/money";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

const ledgerQuerySchema = z.object({
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  page: z.number().int().positive().default(DEFAULT_PAGE),
  limit: z.number().int().positive().max(MAX_LIMIT).default(DEFAULT_LIMIT),
  search: z.string().optional(),
  sortBy: z.literal("date").optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  typeFilter: z.enum(["all", "invoice", "payment", "return", "refund", "adjustment"]).optional(),
  includeFullEntries: z.boolean().optional(),
  exportType: z.enum(["view", "print", "csv", "pdf"]).optional(),
});

type LedgerQuery = z.infer<typeof ledgerQuerySchema>;

function safeNumber(value: string | number | null | undefined) {
  if (value == null) return 0;
  const number = typeof value === "string" ? Number.parseFloat(value) : value;
  return Number.isFinite(number) ? number : 0;
}

function parseDateInput(value?: string) {
  if (!value) return null;
  const parsed = parseISO(value);
  return isValid(parsed) ? parsed : null;
}

function buildDateConditions(
  dateFrom?: string,
  dateTo?: string,
  dateField: any = invoices.date,
) {
  const conditions: any[] = [];
  const fromDate = parseDateInput(dateFrom);
  const toDate = parseDateInput(dateTo);
  if (fromDate) conditions.push(gte(dateField, fromDate));
  if (toDate) conditions.push(lte(dateField, endOfDay(toDate)));
  return conditions;
}

function customerCondition(
  customerIds: string[],
  column:
    | typeof invoices.customerId
    | typeof payments.customerId
    | typeof salesReturns.customerId
    | typeof customerRefunds.customerId
    | typeof slipRecords.customerId
    | typeof distributorLedgerAdjustments.customerId,
) {
  return customerIds.length === 1
    ? eq(column, customerIds[0])
    : inArray(column, customerIds);
}

// Same-day order: invoices, returns, payments, refunds, then adjustments.
const LEDGER_KIND_RANK = { invoice: 0, return: 1, payment: 2, refund: 3, adjustment: 4 } as const;

function startOfDayTime(d: Date): number {
  const date = new Date(d);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function filterAndSortEntries(entries: LedgerEntry[], query: LedgerQuery) {
  let result = [...entries];
  if (query.typeFilter && query.typeFilter !== "all") {
    result = result.filter((entry) => entry.type === query.typeFilter);
  }
  if (query.search?.trim()) {
    const term = query.search.trim().toLowerCase();
    result = result.filter((entry) => {
      if (entry.customerName?.toLowerCase().includes(term)) return true;
      if (entry.type === "invoice") {
        return (
          entry.invoiceNumber.toLowerCase().includes(term) ||
          entry.warehouseName?.toLowerCase().includes(term) ||
          entry.remarks?.toLowerCase().includes(term) ||
          entry.items.some((item) => item.pack.toLowerCase().includes(term))
        );
      }
      if (entry.type === "return") {
        return (
          entry.invoiceNumber.toLowerCase().includes(term) ||
          String(entry.returnNumber).includes(term) ||
          entry.reason.toLowerCase().includes(term) ||
          entry.notes?.toLowerCase().includes(term) ||
          (entry.creditNoteNumber ? entry.creditNoteNumber.toLowerCase().includes(term) : false)
        );
      }
      if (entry.type === "adjustment") {
        return (
          entry.number.toLowerCase().includes(term) ||
          entry.reason.toLowerCase().includes(term) ||
          entry.direction.includes(term)
        );
      }
      if (entry.type === "refund") {
        return (
          (entry.creditNoteNumber ? entry.creditNoteNumber.toLowerCase().includes(term) : false) ||
          entry.walletName?.toLowerCase().includes(term) ||
          entry.notes?.toLowerCase().includes(term) ||
          entry.reverseReason?.toLowerCase().includes(term)
        );
      }
      return (
        entry.invoiceNumber.toLowerCase().includes(term) ||
        entry.reference?.toLowerCase().includes(term) ||
        entry.method.toLowerCase().includes(term) ||
        entry.walletName?.toLowerCase().includes(term) ||
        entry.chequeNumber?.toLowerCase().includes(term) ||
        entry.chequeBank?.toLowerCase().includes(term) ||
        entry.notes?.toLowerCase().includes(term)
      );
    });
  }

  // Ledger must stay chronological by calendar date, with Invoices preceding Payments on the same day.
  const order = query.sortOrder === "desc" ? -1 : 1;
  const kindRank = LEDGER_KIND_RANK;
  result.sort((a, b) => {
    const dayDiff = startOfDayTime(a.date) - startOfDayTime(b.date);
    if (dayDiff !== 0) return dayDiff * order;
    const kindDiff = kindRank[a.type] - kindRank[b.type];
    if (kindDiff !== 0) return kindDiff * order;
    const timeDiff = a.date.getTime() - b.date.getTime();
    if (timeDiff !== 0) return timeDiff * order;
    return a.id.localeCompare(b.id) * order;
  });
  return result;
}

async function logLedgerAccess(params: {
  userId: string;
  userName: string;
  userEmail?: string;
  entityType: string;
  entityId: string;
  entityName: string;
  exportType: string;
  periodFrom?: Date;
  periodTo?: Date;
  entryCount: number;
}) {
  try {
    const headers = getRequestHeaders() as unknown as Record<
      string,
      string | undefined
    >;
    await db.insert(ledgerExportAuditLog).values({
      userId: params.userId,
      userName: params.userName,
      userEmail: params.userEmail ?? null,
      entityType: params.entityType,
      entityId: params.entityId,
      entityName: params.entityName,
      exportType: params.exportType,
      periodFrom: params.periodFrom ?? null,
      periodTo: params.periodTo ?? null,
      entryCount: params.entryCount,
      ipAddress: headers["x-forwarded-for"] ?? headers["x-real-ip"] ?? null,
      userAgent: headers["user-agent"] ?? null,
    });
  } catch (error) {
    console.error("[Ledger Audit] Failed to log access:", error);
  }
}

async function buildLedger(customerIds: string[], query: LedgerQuery) {
  if (customerIds.length === 0) {
    const summary: LedgerSummary = {
      openingBalance: 0,
      closingBalance: 0,
      periodTotalSales: 0,
      periodPayments: 0,
      periodReturns: 0,
      periodTotalProfit: 0,
      invoiceCount: 0,
      paymentCount: 0,
      periodAdjustmentDebits: 0,
      periodAdjustmentCredits: 0,
      adjustmentCount: 0,
    };
    return { entries: [] as LedgerEntry[], summary };
  }

  const fromDate = parseDateInput(query.dateFrom);
  const toDate = parseDateInput(query.dateTo);
  const throughDate = toDate ? endOfDay(toDate) : null;
  // Load through the end, with no lower bound: opening needs older receipts,
  // and a void in this period can belong to a receipt from an older period.
  const returnRows = await db.query.salesReturns.findMany({
    where: and(
      customerCondition(customerIds, salesReturns.customerId),
      inArray(salesReturns.status, ["completed", "voided"]),
      throughDate
        ? or(
            lte(salesReturns.completedAt, throughDate),
            lte(salesReturns.voidedAt, throughDate),
          )
        : undefined,
    ),
    with: {
      invoice: { columns: { invoiceNumber: true } },
      stockTraces: { columns: { kind: true, totalCost: true } },
    },
  });
  const returnEvents = returnRows.flatMap((row) =>
    returnMoneyEvents(row).map((event) => ({
      row,
      ...event,
      id: `${row.id}:${event.kind}`,
      signedAmount: event.kind === "return" ? event.amount : -event.amount,
      signedProfit: (event.kind === "return" ? 1 : -1) * (event.amount - event.cost),
    })),
  );
  const periodReturnEvents = returnEvents.filter(
    (event) =>
      (!fromDate || event.date >= fromDate) &&
      (!throughDate || event.date <= throughDate),
  );

  const refundRows = await db.query.customerRefunds.findMany({
    where: and(
      customerCondition(customerIds, customerRefunds.customerId),
      throughDate ? lte(customerRefunds.refundDate, throughDate) : undefined,
    ),
    with: {
      wallet: { columns: { name: true } },
    },
    orderBy: [
      asc(customerRefunds.refundDate),
      asc(customerRefunds.createdAt),
      asc(customerRefunds.id),
    ],
  });
  const refundEvents = refundRows.flatMap((row) => {
    const events: Array<{
      kind: "refund" | "refund_reversal";
      date: Date;
      amount: number;
      row: typeof row;
    }> = [
      {
        kind: "refund",
        date: row.refundDate,
        amount: safeNumber(row.amount),
        row,
      },
    ];
    if (row.status === "reversed" && row.reversedAt) {
      events.push({
        kind: "refund_reversal",
        date: row.reversedAt,
        amount: safeNumber(row.amount),
        row,
      });
    }
    return events;
  });
  const periodRefundEvents = refundEvents.filter(
    (event) =>
      (!fromDate || event.date >= fromDate) &&
      (!throughDate || event.date <= throughDate),
  );

  // Adjustments carry a calendar day, compared as YYYY-MM-DD so the server time zone cannot shift them.
  const fromDay = fromDate ? format(fromDate, "yyyy-MM-dd") : null;
  const toDay = toDate ? format(toDate, "yyyy-MM-dd") : null;
  const adjustmentRows = await db.query.distributorLedgerAdjustments.findMany({
    where: and(
      customerCondition(customerIds, distributorLedgerAdjustments.customerId),
      eq(distributorLedgerAdjustments.status, "approved"),
      toDay ? lte(distributorLedgerAdjustments.adjustmentDate, toDay) : undefined,
    ),
    columns: {
      id: true,
      number: true,
      customerId: true,
      direction: true,
      amount: true,
      adjustmentDate: true,
      reason: true,
    },
  });
  const signedAdjustment = (row: (typeof adjustmentRows)[number]) =>
    row.direction === "debit" ? safeNumber(row.amount) : -safeNumber(row.amount);
  const periodAdjustmentRows = adjustmentRows.filter(
    (row) => !fromDay || row.adjustmentDate >= fromDay,
  );

  let openingBalance = 0;
  if (fromDate) {
    const [preInvoices, prePayments] = await Promise.all([
      db.query.invoices.findMany({
        where: and(
          customerCondition(customerIds, invoices.customerId),
          ne(invoices.status, "voided"),
          lt(invoices.date, fromDate),
        ),
        columns: { totalPrice: true },
      }),
      db.query.payments.findMany({
        where: and(
          customerCondition(customerIds, payments.customerId),
          eq(payments.status, "confirmed"),
          ne(payments.method, "customer_credit"),
          lt(payments.effectiveDate, fromDate),
        ),
        columns: { amount: true },
      }),
    ]);

    openingBalance = roundMoney(
      preInvoices.reduce((sum, row) => sum + safeNumber(row.totalPrice), 0) -
        prePayments.reduce((sum, row) => sum + safeNumber(row.amount), 0) -
        returnEvents
          .filter((event) => event.date < fromDate)
          .reduce((sum, event) => sum + event.signedAmount, 0) +
        refundEvents
          .filter((event) => event.date < fromDate)
          .reduce(
            (sum, event) =>
              sum + (event.kind === "refund" ? event.amount : -event.amount),
            0,
          ) +
        adjustmentRows
          .filter((row) => fromDay && row.adjustmentDate < fromDay)
          .reduce((sum, row) => sum + signedAdjustment(row), 0),
    );
  }

  const invoiceConditions = [
    customerCondition(customerIds, invoices.customerId),
    ne(invoices.status, "voided"),
    ...buildDateConditions(query.dateFrom, query.dateTo, invoices.date),
  ];
  const paymentConditions = [
    customerCondition(customerIds, payments.customerId),
    eq(payments.status, "confirmed"),
    ...buildDateConditions(
      query.dateFrom,
      query.dateTo,
      payments.effectiveDate,
    ),
  ];
  const [invoiceRows, paymentRows, slipRows, linkedCustomers] =
    await Promise.all([
      db.query.invoices.findMany({
        where: and(...invoiceConditions),
        with: {
          items: true,
          warehouse: { columns: { name: true } },
          customer: { columns: { name: true } },
        },
        orderBy: [asc(invoices.date), asc(invoices.id)],
      }),
      db.query.payments.findMany({
        where: and(...paymentConditions),
        with: {
          invoice: { columns: { invoiceNumber: true } },
          wallet: { columns: { id: true, name: true, type: true } },
        },
        orderBy: [asc(payments.effectiveDate), asc(payments.id)],
      }),
      db.query.slipRecords.findMany({
        where: customerCondition(customerIds, slipRecords.customerId),
        columns: {
          invoiceId: true,
          recoveryStatus: true,
          outstandingAmount: true,
        },
      }),
      db.query.customers.findMany({
        where: inArray(customers.id, customerIds),
        columns: { id: true, name: true },
      }),
    ]);

  const customerNames = new Map(
    linkedCustomers.map((customer) => [customer.id, customer.name]),
  );
  const salaryEmployeeIds = [
    ...new Set(paymentRows.flatMap((payment) => (payment.expenseEmployeeId ? [payment.expenseEmployeeId] : []))),
  ];
  const salaryEmployees = salaryEmployeeIds.length
    ? await db
        .select({ id: employees.id, firstName: employees.firstName, lastName: employees.lastName })
        .from(employees)
        .where(inArray(employees.id, salaryEmployeeIds))
    : [];
  const employeeNames = new Map(
    salaryEmployees.map((employee) => [employee.id, `${employee.firstName} ${employee.lastName}`.trim()]),
  );
  const slips = new Map(
    slipRows.map((slip) => [slip.invoiceId, slip] as const),
  );
  const timeline: Array<{
    date: Date;
    id: string;
    kind: "invoice" | "return" | "payment" | "refund" | "adjustment";
    index: number;
  }> = [];

  invoiceRows.forEach((row, index) =>
    timeline.push({ date: row.date, id: row.id, kind: "invoice", index }),
  );
  periodReturnEvents.forEach((event, index) =>
    timeline.push({
      date: event.date,
      id: event.id,
      kind: "return",
      index,
    }),
  );
  paymentRows.forEach((row, index) =>
    timeline.push({
      date: row.effectiveDate ?? row.paymentDate,
      id: row.id,
      kind: "payment",
      index,
    }),
  );
  periodRefundEvents.forEach((event, index) =>
    timeline.push({
      date: event.date,
      id: `${event.row.id}:${event.kind}`,
      kind: "refund",
      index,
    }),
  );
  const kindRank = LEDGER_KIND_RANK;
  periodAdjustmentRows.forEach((row, index) =>
    timeline.push({
      date: parseISO(row.adjustmentDate),
      id: row.id,
      kind: "adjustment",
      index,
    }),
  );
  timeline.sort((left, right) => {
    const dayDiff = startOfDayTime(left.date) - startOfDayTime(right.date);
    if (dayDiff !== 0) return dayDiff;
    const kindDiff = kindRank[left.kind] - kindRank[right.kind];
    if (kindDiff !== 0) return kindDiff;
    const timeDiff = left.date.getTime() - right.date.getTime();
    if (timeDiff !== 0) return timeDiff;
    return left.id.localeCompare(right.id);
  });

  const entries: LedgerEntry[] = [];
  let runningBalance = openingBalance;
  for (const event of timeline) {
    if (event.kind === "invoice") {
      const invoice = invoiceRows[event.index];
      const totalPrice = safeNumber(invoice.totalPrice);
      const slip = slips.get(invoice.id);
      runningBalance = roundMoney(runningBalance + totalPrice);
      entries.push({
        type: "invoice",
        id: invoice.id,
        date: invoice.date,
        invoiceNumber: invoice.invoiceNumber,
        warehouseName: invoice.warehouse?.name ?? null,
        totalPrice,
        paidAmount: safeNumber(invoice.paidAmount),
        returnedAmount: safeNumber(invoice.returnedAmount),
        outstandingAmount: safeNumber(invoice.outstandingAmount),
        paymentDueDate: invoice.paymentDueDate,
        paymentStatus: invoice.paymentStatus,
        status: invoice.status,
        runningBalance,
        items: invoice.items,
        expenses: safeNumber(invoice.expenses),
        expensesDescription: invoice.expensesDescription,
        freightDeducted: invoice.freightDeducted,
        remarks: invoice.remarks,
        recoveryStatus: slip?.recoveryStatus ?? null,
        recoveryOutstandingAmount: safeNumber(slip?.outstandingAmount),
        customerName: invoice.customer?.name ?? null,
      });
      continue;
    }

    if (event.kind === "return") {
      const returnEvent = periodReturnEvents[event.index];
      const salesReturn = returnEvent.row;
      const amount = returnEvent.amount;
      runningBalance = roundMoney(runningBalance - returnEvent.signedAmount);
      entries.push({
        type: "return",
        eventKind: returnEvent.kind,
        id: returnEvent.id,
        date: returnEvent.date,
        returnNumber: salesReturn.returnNumber,
        creditNoteNumber: salesReturn.creditNoteNumber,
        invoiceId: salesReturn.invoiceId,
        invoiceNumber: salesReturn.invoice.invoiceNumber,
        amount,
        reason: salesReturn.reason,
        condition: salesReturn.condition,
        status: salesReturn.status,
        notes: salesReturn.notes,
        runningBalance,
        customerName: customerNames.get(salesReturn.customerId) ?? null,
      });
      continue;
    }

    if (event.kind === "payment") {
      const payment = paymentRows[event.index];
      const amount = safeNumber(payment.amount);
      if (payment.method !== "customer_credit") {
        runningBalance = roundMoney(runningBalance - amount);
      }
      entries.push({
        type: "payment",
        id: payment.id,
        date: payment.effectiveDate ?? payment.paymentDate,
        reference: payment.reference ?? payment.chequeNumber,
        method: payment.method,
        expenseType: payment.expenseType ?? null,
        expenseEmployeeName: payment.expenseEmployeeId ? employeeNames.get(payment.expenseEmployeeId) ?? null : null,
        isStoreCreditApplied: payment.method === "customer_credit",
        amount,
        notes: payment.notes,
        runningBalance,
        invoiceId: payment.invoiceId,
        invoiceNumber: payment.invoice.invoiceNumber,
        customerName: customerNames.get(payment.customerId) ?? null,
        walletName: payment.wallet?.name ?? null,
        walletType: payment.wallet?.type ?? null,
        chequeNumber: payment.chequeNumber ?? null,
        chequeBank: payment.chequeBank ?? null,
        chequeDate: payment.chequeDate ?? null,
      });
      continue;
    }

    if (event.kind === "refund") {
      const refEvent = periodRefundEvents[event.index];
      runningBalance = roundMoney(
        refEvent.kind === "refund"
          ? runningBalance + refEvent.amount
          : runningBalance - refEvent.amount,
      );
      entries.push({
        type: "refund",
        eventKind: refEvent.kind,
        id: `${refEvent.row.id}:${refEvent.kind}`,
        date: refEvent.date,
        amount: refEvent.amount,
        creditNoteNumber: refEvent.row.creditNoteNumber,
        walletName: refEvent.row.wallet?.name ?? null,
        notes: refEvent.row.notes,
        reverseReason: refEvent.row.reverseReason,
        runningBalance,
        customerName: customerNames.get(refEvent.row.customerId) ?? null,
      });
      continue;
    }

    if (event.kind === "adjustment") {
      const adjustment = periodAdjustmentRows[event.index];
      runningBalance = roundMoney(runningBalance + signedAdjustment(adjustment));
      entries.push({
        type: "adjustment",
        id: adjustment.id,
        date: event.date,
        number: adjustment.number,
        direction: adjustment.direction,
        amount: safeNumber(adjustment.amount),
        reason: adjustment.reason,
        runningBalance,
        customerName: customerNames.get(adjustment.customerId) ?? null,
      });
      continue;
    }
  }

  const periodTotalSales = roundMoney(
    invoiceRows.reduce((sum, row) => sum + safeNumber(row.totalPrice), 0),
  );
  const nonCreditPaymentRows = paymentRows.filter(
    (row) => row.method !== "customer_credit",
  );
  const periodPayments = roundMoney(
    nonCreditPaymentRows.reduce((sum, row) => sum + safeNumber(row.amount), 0),
  );
  const periodReturns = roundMoney(
    periodReturnEvents.reduce((sum, event) => sum + event.signedAmount, 0),
  );
  const invoiceProfit = invoiceRows.reduce((sum, invoice) => {
    const lineProfit = invoice.items.reduce(
      (itemSum, item) =>
        itemSum + safeNumber(item.amount) - safeNumber(item.costOfGoodsSold),
      0,
    );
    return sum + lineProfit - safeNumber(invoice.invoiceDiscount);
  }, 0);
  const returnedProfit = periodReturnEvents.reduce(
    (sum, event) => sum + event.signedProfit,
    0,
  );

  return {
    entries,
    summary: {
      openingBalance,
      closingBalance: runningBalance,
      periodTotalSales,
      periodPayments,
      periodReturns,
      periodTotalProfit: roundMoney(invoiceProfit - returnedProfit),
      invoiceCount: invoiceRows.length,
      paymentCount: nonCreditPaymentRows.length,
      periodAdjustmentDebits: roundMoney(
        periodAdjustmentRows
          .filter((row) => row.direction === "debit")
          .reduce((sum, row) => sum + safeNumber(row.amount), 0),
      ),
      periodAdjustmentCredits: roundMoney(
        periodAdjustmentRows
          .filter((row) => row.direction === "credit")
          .reduce((sum, row) => sum + safeNumber(row.amount), 0),
      ),
      adjustmentCount: periodAdjustmentRows.length,
    } satisfies LedgerSummary,
  };
}

/**
 * The distributor's ledger balance just before and just after an approved adjustment,
 * for its printed voucher. Null when it is not a ledger line (not approved).
 */
async function getAdjustmentLedgerBalancesImpl(
  customerId: string,
  adjustmentId: string,
  adjustmentDay: string,
): Promise<{ before: number; after: number } | null> {
  const ledger = await buildLedger([customerId], ledgerQuerySchema.parse({ dateTo: adjustmentDay }));
  const entry = ledger.entries.find(
    (item) => item.type === "adjustment" && item.id === adjustmentId,
  );
  if (!entry || entry.type !== "adjustment") return null;
  const signed = entry.direction === "debit" ? entry.amount : -entry.amount;
  return { before: roundMoney(entry.runningBalance - signed), after: entry.runningBalance };
}

// Server-only so the ledger pages, which import this file, keep the database code out of the browser.
export const getAdjustmentLedgerBalances = createServerOnlyFn(getAdjustmentLedgerBalancesImpl);

function paginateLedger(entries: LedgerEntry[], query: LedgerQuery) {
  const filteredEntries = filterAndSortEntries(entries, query);
  const totalEntries = filteredEntries.length;
  const pageCount = Math.max(1, Math.ceil(totalEntries / query.limit));
  const page = Math.min(query.page, pageCount);
  const offset = (page - 1) * query.limit;
  return {
    entries: query.includeFullEntries
      ? filteredEntries
      : filteredEntries.slice(offset, offset + query.limit),
    totalEntries,
    page,
    pageCount,
  };
}

async function getCustomer(customerId: string) {
  const customer = await db.query.customers.findFirst({
    where: eq(customers.id, customerId),
    columns: {
      id: true,
      name: true,
      city: true,
      mobileNumber: true,
      outstandingAmount: true,
      creditBalance: true,
      customerType: true,
      salesmanId: true,
      accountNumber: true,
    },
  });
  if (!customer) throw new Error("Customer not found");
  return customer;
}

function auditContext(context: any) {
  return {
    userId: context.authContext?.session?.user?.id ?? "unknown",
    userName: context.authContext?.session?.user?.name ?? "Unknown",
    userEmail: context.authContext?.session?.user?.email ?? undefined,
  };
}

async function generateCustomerLedger(
  data: LedgerQuery & { customerId: string },
  context: any,
) {
  const customer = await getCustomer(data.customerId);
  const ledger = await buildLedger([customer.id], data);
  const page = paginateLedger(ledger.entries, data);
  const actor = auditContext(context);
  await logLedgerAccess({
    ...actor,
    entityType: customer.customerType,
    entityId: customer.id,
    entityName: customer.name,
    exportType: data.exportType ?? "view",
    periodFrom: parseDateInput(data.dateFrom) ?? undefined,
    periodTo: parseDateInput(data.dateTo) ?? undefined,
    entryCount: page.totalEntries,
  });

  return {
    customer: {
      id: customer.id,
      name: customer.name,
      city: customer.city,
      mobileNumber: customer.mobileNumber,
      outstandingAmount: customer.outstandingAmount,
      creditBalance: customer.creditBalance,
      customerType: customer.customerType,
      accountNumber: customer.accountNumber,
    },
    entries: page.entries,
    summary: ledger.summary,
    generatedAt: new Date().toISOString(),
    generatedBy: actor.userName,
    page: page.page,
    pageCount: page.pageCount,
    totalEntries: page.totalEntries,
  } satisfies DistributorLedgerResponse;
}

export const generateDistributorLedgerFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: unknown) =>
    ledgerQuerySchema
      .extend({ customerId: z.string().min(1, "Customer ID is required") })
      .parse(input),
  )
  .handler(({ data, context }) => generateCustomerLedger(data, context));

export const generateShopkeeperLedgerFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: unknown) =>
    ledgerQuerySchema
      .extend({ customerId: z.string().min(1, "Customer ID is required") })
      .parse(input),
  )
  .handler(({ data, context }) => generateCustomerLedger(data, context));

export const generateSalesmanLedgerFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: unknown) =>
    ledgerQuerySchema
      .extend({ salesmanId: z.string().min(1, "Salesman ID is required") })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const salesman = await db.query.salesmen.findFirst({
      where: eq(salesmen.id, data.salesmanId),
      columns: { id: true, name: true },
    });
    if (!salesman) throw new Error("Salesman not found");

    const linkedCustomers = await db.query.customers.findMany({
      where: eq(customers.salesmanId, data.salesmanId),
      columns: { id: true },
    });
    const ledger = await buildLedger(
      linkedCustomers.map((customer) => customer.id),
      data,
    );
    const page = paginateLedger(ledger.entries, data);
    const actor = auditContext(context);
    await logLedgerAccess({
      ...actor,
      entityType: "salesman",
      entityId: salesman.id,
      entityName: salesman.name,
      exportType: data.exportType ?? "view",
      periodFrom: parseDateInput(data.dateFrom) ?? undefined,
      periodTo: parseDateInput(data.dateTo) ?? undefined,
      entryCount: page.totalEntries,
    });

    return {
      salesman,
      entries: page.entries,
      summary: ledger.summary,
      generatedAt: new Date().toISOString(),
      generatedBy: actor.userName,
      page: page.page,
      pageCount: page.pageCount,
      totalEntries: page.totalEntries,
    } satisfies SalesmanLedgerResponse;
  });

export const getSalesmanSummaryFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: unknown) =>
    z
      .object({
        salesmanId: z.string(),
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const salesman = await db.query.salesmen.findFirst({
      where: eq(salesmen.id, data.salesmanId),
    });
    if (!salesman) throw new Error("Salesman not found");

    const linkedCustomers = await db.query.customers.findMany({
      where: eq(customers.salesmanId, data.salesmanId),
      columns: {
        id: true,
        name: true,
        city: true,
        outstandingAmount: true,
        customerType: true,
        mobileNumber: true,
      },
    });
    if (linkedCustomers.length === 0) {
      return {
        salesman,
        customers: [],
        totalSales: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        invoiceCount: 0,
      };
    }

    const customerIds = linkedCustomers.map((customer) => customer.id);
    const invoiceRows = await db.query.invoices.findMany({
      where: and(
        customerCondition(customerIds, invoices.customerId),
        ne(invoices.status, "voided"),
        ...buildDateConditions(data.dateFrom, data.dateTo, invoices.date),
      ),
      columns: {
        totalPrice: true,
        paidAmount: true,
        outstandingAmount: true,
      },
    });
    const customersWithBalance = linkedCustomers.map((customer) => ({
      ...customer,
      outstandingBalance: safeNumber(customer.outstandingAmount),
    }));

    return {
      salesman,
      customers: customersWithBalance,
      totalSales: invoiceRows.reduce(
        (sum, invoice) => sum + safeNumber(invoice.totalPrice),
        0,
      ),
      paidAmount: invoiceRows.reduce(
        (sum, invoice) => sum + safeNumber(invoice.paidAmount),
        0,
      ),
      outstandingAmount: customersWithBalance.reduce(
        (sum, customer) => sum + customer.outstandingBalance,
        0,
      ),
      invoiceCount: invoiceRows.length,
    };
  });

export const getSalesmanShopLedgerFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: unknown) =>
    ledgerQuerySchema
      .pick({ dateFrom: true, dateTo: true, exportType: true })
      .extend({ salesmanId: z.string(), customerId: z.string() })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const salesman = await db.query.salesmen.findFirst({
      where: eq(salesmen.id, data.salesmanId),
    });
    if (!salesman) throw new Error("Salesman not found");
    const customer = await getCustomer(data.customerId);
    if (customer.salesmanId !== data.salesmanId) {
      throw new Error("This customer is not assigned to the selected salesman");
    }

    const query = ledgerQuerySchema.parse(data);
    const ledger = await buildLedger([customer.id], query);
    const actor = auditContext(context);
    await logLedgerAccess({
      ...actor,
      entityType: "salesman_shop",
      entityId: customer.id,
      entityName: customer.name,
      exportType: data.exportType ?? "view",
      periodFrom: parseDateInput(data.dateFrom) ?? undefined,
      periodTo: parseDateInput(data.dateTo) ?? undefined,
      entryCount: ledger.entries.length,
    });

    return {
      salesman,
      customer,
      entries: ledger.entries,
      ...ledger.summary,
    };
  });
