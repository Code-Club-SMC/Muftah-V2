import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { customers, distributorDiscountGroupMembers, distributorRateGroupMembers, invoices, invoiceItems } from "@/db/schemas/sales-schema";
import { requireSalesViewMiddleware, requireSalesManageMiddleware } from "@/lib/middlewares";
import { z } from "zod";
import { count, like, or, SQL, sql, eq, gt, lt, and, sum as drizzleSum, desc as drizzleDesc, asc as drizzleAsc, gte, lte, isNotNull } from "drizzle-orm";
import { parseISO, isValid } from "date-fns";
import { createId } from "@paralleldrive/cuid2";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { leavesRateGroups } from "@/lib/sales/rate-groups";
import { nextDistributorAccountNumber } from "./distributor-account-number.server";

// ── Shared sort config ─────────────────────────────────────────────────────
const customerSortFields = {
  name: customers.name,
  totalSale: customers.totalSale,
  outstandingAmount: customers.outstandingAmount,
  createdAt: customers.createdAt,
} as const;

const normalizeOptionalText = (value: string | undefined) => {
  const normalized = value?.trim();
  return normalized ? normalized : null;
};

const normalizeRequiredText = (value: string) => value.trim();

const normalizeDecimalString = (
  value: string | undefined,
  fallback = "0",
) => {
  const normalized = value?.trim();
  if (!normalized) return fallback;
  const numeric = Number(normalized);
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new Error("Numeric values must be valid positive numbers.");
  }
  return numeric.toString();
};

// ═══════════════════════════════════════════════════════════════════════════
// CREATE CUSTOMER
// ═══════════════════════════════════════════════════════════════════════════
export const createCustomerFn = createServerFn()
  .middleware([requireSalesManageMiddleware])
  .inputValidator((input: any) =>
    z.object({
      name: z.string().min(1, "Name is required"),
      mobileNumber: z.string().optional(),
      cnic: z.string().optional(),
      address: z.string().optional(),
      city: z.string().optional(),
      state: z.string().optional(),
      bankAccount: z.string().optional(),
      customerType: z.enum(["distributor", "retailer", "shopkeeper", "wholesaler"]).default("retailer"),
      defaultMargin: z.string().optional(),
      creditLimit: z.string().optional(),
      creditHold: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const [inserted] = await db.transaction(async (tx) => tx
      .insert(customers)
      .values({
        id: createId(),
        accountNumber:
          data.customerType === "distributor" ? await nextDistributorAccountNumber(tx) : null,
        name: normalizeRequiredText(data.name),
        mobileNumber: normalizeOptionalText(data.mobileNumber),
        cnic: normalizeOptionalText(data.cnic),
        address: normalizeOptionalText(data.address),
        city: normalizeOptionalText(data.city),
        state: normalizeOptionalText(data.state),
        bankAccount: normalizeOptionalText(data.bankAccount),
        customerType: data.customerType,
        defaultMargin: normalizeDecimalString(data.defaultMargin, "0"),
        creditLimit: normalizeDecimalString(data.creditLimit, "0"),
        creditHold: data.creditHold ?? false,
      })
      .returning());

    logActivityQuiet({
      module: "sales",
      action: "created",
      entityType: "customer",
      entityId: inserted.id,
      entityLabel: inserted.name,
      actorId: context.authContext.session.user.id,
      actorName: context.authContext.session.user.name,
      description: `Created customer ${inserted.name}`,
    });

    return inserted;
  });

// ═══════════════════════════════════════════════════════════════════════════
// GET CUSTOMERS (extended with advanced filters)
// ═══════════════════════════════════════════════════════════════════════════
export const getCustomersFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: any) =>
    z
      .object({
        page: z.number().int().positive().default(1),
        limit: z.number().int().positive().default(10),
        search: z.string().optional(),
        customerType: z.enum(["distributor", "retailer"]).optional(),
        city: z.string().optional(),
        outstandingOnly: z.boolean().default(false),
        sortBy: z.enum(["name", "totalSale", "outstandingAmount", "createdAt"]).default("createdAt"),
        sortOrder: z.enum(["asc", "desc"]).default("desc"),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const offset = (data.page - 1) * data.limit;
    const conditions: SQL[] = [];

    if (data.search) {
      conditions.push(
        or(
          like(customers.name, `%${data.search}%`),
          like(customers.mobileNumber, `%${data.search}%`),
          like(customers.city, `%${data.search}%`),
        )!,
      );
    }

    if (data.customerType) {
      conditions.push(eq(customers.customerType, data.customerType));
    }

    if (data.city) {
      conditions.push(eq(customers.city, data.city));
    }

    if (data.outstandingOnly) {
      conditions.push(gt(customers.outstandingAmount, "0"));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [total] = await db
      .select({ value: count() })
      .from(customers)
      .where(whereClause);

    const sortColumn = customerSortFields[data.sortBy] ?? customers.createdAt;

    const dataQuery = await db.query.customers.findMany({
      where: whereClause,
      limit: data.limit,
      offset: offset,
      orderBy: data.sortOrder === "asc"
        ? [drizzleAsc(sortColumn)]
        : [drizzleDesc(sortColumn)],
    });

    return {
      data: dataQuery,
      total: total.value,
      pageCount: Math.ceil(Number(total.value) / data.limit),
    };
  });

export const getAllCustomersFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .handler(async () => {
    return await db.query.customers.findMany({
      orderBy: (customers, { asc }) => [asc(customers.name)],
    });
  });

// ═══════════════════════════════════════════════════════════════════════════
// GET CUSTOMER STATS (aggregate KPIs)
// ═══════════════════════════════════════════════════════════════════════════
export const getCustomerStatsFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: any) =>
    z.object({
      dateFrom: z.string().optional(),
      dateTo: z.string().optional(),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const [countResult] = await db
      .select({ value: count() })
      .from(customers);

    const revenueConditions: SQL[] = [];
    if (data.dateFrom) {
      const from = parseISO(data.dateFrom);
      if (isValid(from)) revenueConditions.push(gte(invoices.date, from));
    }
    if (data.dateTo) {
      const to = parseISO(data.dateTo);
      if (isValid(to)) revenueConditions.push(lte(invoices.date, to));
    }
    const [totalSalesResult] = await db
      .select({ value: drizzleSum(invoices.totalPrice) })
      .from(invoices)
      .where(revenueConditions.length > 0 ? and(...revenueConditions) : undefined);

    const [totalOutstandingResult] = await db
      .select({ value: drizzleSum(customers.outstandingAmount) })
      .from(customers)
      .where(gt(customers.outstandingAmount, "0"));

    const [outstandingCountResult] = await db
      .select({ value: count() })
      .from(customers)
      .where(gt(customers.outstandingAmount, "0"));

    const [totalCustomerCreditResult] = await db
      .select({ value: drizzleSum(customers.creditBalance) })
      .from(customers);

    const [creditCountResult] = await db
      .select({ value: count() })
      .from(customers)
      .where(gt(customers.creditBalance, "0"));

    return {
      totalCustomers: Number(countResult.value) || 0,
      totalSalesRevenue: Number(totalSalesResult.value) || 0,
      totalOutstanding: Number(totalOutstandingResult.value) || 0,
      customersWithOutstanding: Number(outstandingCountResult.value) || 0,
      totalCustomerCredit: Number(totalCustomerCreditResult.value) || 0,
      customersWithCredit: Number(creditCountResult.value) || 0,
    };
  });

// ═══════════════════════════════════════════════════════════════════════════
// GET CUSTOMER LEDGER (customer detail + invoice history)
// ═══════════════════════════════════════════════════════════════════════════
export const getCustomerLedgerFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator((input: any) =>
    z.object({
      customerId: z.string(),
      page: z.number().int().positive().default(1),
      limit: z.number().int().positive().default(10),
      dateFrom: z.string().optional(),
      dateTo: z.string().optional(),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const offset = (data.page - 1) * data.limit;

    const customer = await db.query.customers.findFirst({
      where: eq(customers.id, data.customerId),
    });

    if (!customer) {
      throw new Error("Customer not found");
    }

    // Build date-scoped invoice WHERE clause
    const invoiceConditions: SQL[] = [eq(invoices.customerId, data.customerId)];
    if (data.dateFrom) {
      const from = parseISO(data.dateFrom);
      if (isValid(from)) invoiceConditions.push(gte(invoices.date, from));
    }
    if (data.dateTo) {
      const to = parseISO(data.dateTo);
      if (isValid(to)) invoiceConditions.push(lte(invoices.date, to));
    }
    const invoiceWhereClause = and(...invoiceConditions);

    const [totalResult] = await db
      .select({ value: count() })
      .from(invoices)
      .where(invoiceWhereClause);

    const customerInvoices = await db.query.invoices.findMany({
      where: invoiceWhereClause,
      with: { warehouse: true },
      limit: data.limit,
      offset,
      orderBy: [drizzleDesc(invoices.date)],
    });

    // Period aggregates (date-scoped)
    const [aggResult] = await db
      .select({
        periodRevenue: drizzleSum(invoices.totalPrice),
        periodPaidAmount: drizzleSum(invoices.paidAmount),
        periodOutstandingAmount: drizzleSum(invoices.outstandingAmount),
      })
      .from(invoices)
      .where(invoiceWhereClause);

    const [periodProfitResult] = await db
      .select({
        revenue: sql<number>`COALESCE(SUM(${invoiceItems.amount}), 0)`,
        cogs: sql<number>`COALESCE(SUM(${invoiceItems.costOfGoodsSold}), 0)`,
      })
      .from(invoiceItems)
      .innerJoin(invoices, eq(invoiceItems.invoiceId, invoices.id))
      .where(invoiceWhereClause);

    const [lifetimeProfitResult] = await db
      .select({
        revenue: sql<number>`COALESCE(SUM(${invoiceItems.amount}), 0)`,
        cogs: sql<number>`COALESCE(SUM(${invoiceItems.costOfGoodsSold}), 0)`,
      })
      .from(invoiceItems)
      .innerJoin(invoices, eq(invoiceItems.invoiceId, invoices.id))
      .where(eq(invoices.customerId, data.customerId));

    // Overdue count — all-time, NOT date-scoped
    const [overdueResult] = await db
      .select({ value: count() })
      .from(invoices)
      .where(and(
        eq(invoices.customerId, data.customerId),
        lt(invoices.paymentDueDate, new Date()),
        gt(invoices.outstandingAmount, "0"),
      ));

    // Next due date — all-time, NOT date-scoped
    const nextDueRow = await db.query.invoices.findFirst({
      where: and(
        eq(invoices.customerId, data.customerId),
        gt(invoices.outstandingAmount, "0"),
        isNotNull(invoices.paymentDueDate),
      ),
      orderBy: [drizzleAsc(invoices.paymentDueDate)],
      columns: { paymentDueDate: true },
    });

    const periodProfit = (Number(periodProfitResult?.revenue) || 0) - (Number(periodProfitResult?.cogs) || 0);
    const lifetimeProfit = (Number(lifetimeProfitResult?.revenue) || 0) - (Number(lifetimeProfitResult?.cogs) || 0);

    return {
      customer,
      invoices: customerInvoices,
      total: Number(totalResult.value),
      pageCount: Math.ceil(Number(totalResult.value) / data.limit),
      periodRevenue: Number(aggResult.periodRevenue) || 0,
      periodPaidAmount: Number(aggResult.periodPaidAmount) || 0,
      periodOutstandingAmount: Number(aggResult.periodOutstandingAmount) || 0,
      periodProfit,
      lifetimeProfit,
      overdueInvoices: Number(overdueResult.value) || 0,
      nextDueDate: nextDueRow?.paymentDueDate ?? null,
    };
  });

// ═══════════════════════════════════════════════════════════════════════════
// UPDATE CUSTOMER
// ═══════════════════════════════════════════════════════════════════════════
export const updateCustomerFn = createServerFn()
  .middleware([requireSalesManageMiddleware])
  .inputValidator((input: any) =>
    z.object({
      id: z.string(),
      name: z.string().min(1).optional(),
      address: z.string().optional(),
      mobileNumber: z.string().optional(),
      cnic: z.string().optional(),
      city: z.string().optional(),
      state: z.string().optional(),
      bankAccount: z.string().optional(),
      customerType: z.enum(["distributor", "retailer", "shopkeeper", "wholesaler"]).optional(),
      defaultMargin: z.string().optional(),
      creditLimit: z.string().optional(),
      creditHold: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { id, ...updates } = data;
    const sanitizedUpdates: Record<string, unknown> = {};

    if (updates.name !== undefined) {
      const name = normalizeRequiredText(updates.name);
      if (!name) throw new Error("Name cannot be empty.");
      // Orders and invoices look customers up by name, so two of one type must not share it.
      const current = await db.query.customers.findFirst({
        where: eq(customers.id, id),
        columns: { customerType: true },
      });
      const clash = current && await db.query.customers.findFirst({
        where: and(
          sql`lower(${customers.name}) = lower(${name})`,
          eq(customers.customerType, updates.customerType ?? current.customerType),
          sql`${customers.id} <> ${id}`,
        ),
        columns: { id: true },
      });
      if (clash) throw new Error(`Another ${updates.customerType ?? current?.customerType} is already named "${name}".`);
      sanitizedUpdates.name = name;
    }
    if (updates.address !== undefined) {
      sanitizedUpdates.address = normalizeOptionalText(updates.address);
    }
    if (updates.mobileNumber !== undefined) {
      sanitizedUpdates.mobileNumber = normalizeOptionalText(updates.mobileNumber);
    }
    if (updates.cnic !== undefined) {
      sanitizedUpdates.cnic = normalizeOptionalText(updates.cnic);
    }
    if (updates.city !== undefined) {
      sanitizedUpdates.city = normalizeOptionalText(updates.city);
    }
    if (updates.state !== undefined) {
      sanitizedUpdates.state = normalizeOptionalText(updates.state);
    }
    if (updates.bankAccount !== undefined) {
      sanitizedUpdates.bankAccount = normalizeOptionalText(updates.bankAccount);
    }
    if (updates.customerType !== undefined) {
      sanitizedUpdates.customerType = updates.customerType;
    }
    if (updates.defaultMargin !== undefined) {
      sanitizedUpdates.defaultMargin = normalizeDecimalString(updates.defaultMargin, "0");
    }
    if (updates.creditLimit !== undefined) {
      sanitizedUpdates.creditLimit = normalizeDecimalString(updates.creditLimit, "0");
    }
    if (updates.creditHold !== undefined) {
      sanitizedUpdates.creditHold = updates.creditHold;
    }

    const [updated] = await db.transaction(async (tx) => {
      // A customer that becomes a distributor gets the next account number, once.
      if (updates.customerType === "distributor") {
        const [current] = await tx
          .select({ accountNumber: customers.accountNumber })
          .from(customers)
          .where(eq(customers.id, id))
          .for("update");
        if (current && current.accountNumber == null) {
          sanitizedUpdates.accountNumber = await nextDistributorAccountNumber(tx);
        }
      }
      return tx
        .update(customers)
        .set(sanitizedUpdates)
        .where(eq(customers.id, id))
        .returning();
    });

    if (!updated) {
      throw new Error("Customer not found");
    }
    if (updates.customerType !== undefined && leavesRateGroups(updates.customerType)) {
      await db.delete(distributorRateGroupMembers).where(eq(distributorRateGroupMembers.customerId, id));
      await db.delete(distributorDiscountGroupMembers).where(eq(distributorDiscountGroupMembers.customerId, id));
    }

    return updated;
  });
