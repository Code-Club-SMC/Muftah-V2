import { createId } from "@paralleldrive/cuid2";
import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  decimal,
  pgTable,
  text,
  timestamp,
  integer,
  serial,
  boolean,
  index,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { recipes, warehouses } from "./inventory-schema";
import { user } from "./auth-schema";
import { salesmen, discountRules, orderBookers, orders } from "./sales-erp-schema";
import { offlineSalesInvoiceSlots } from "./offline-sales-schema";

const timestamps = {
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
};

// Public invoice numbers use explicit transactional counters. Internal serial
// columns remain implementation details and never determine customer numbers.
export const invoiceNumberCounters = pgTable(
  "invoice_number_counters",
  {
    kind: text("kind", { enum: ["online", "offline"] }).primaryKey(),
    nextValue: integer("next_value").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "invoice_number_counters_next_value_check",
      sql`${table.nextValue} > 0`,
    ),
    check(
      "invoice_number_counters_kind_check",
      sql`${table.kind} in ('online', 'offline')`,
    ),
  ],
);

export const SALES_SETTINGS_SINGLETON_ID = "default";

// --- SALES SETTINGS (one row) ---
export const salesSettings = pgTable("sales_settings", {
  id: text("id").primaryKey().default(SALES_SETTINGS_SINGLETON_ID),
  // Printed on invoices. Null: invoices print without it.
  companyNtn: text("company_ntn"),
  updatedById: text("updated_by_id").references(() => user.id),
  ...timestamps,
});

// --- DISTRIBUTOR RATE GROUPS (members share one recipe price list) ---
// The list itself is in entity_recipe_rates with entity_type "distributor_group".
export const distributorRateGroups = pgTable(
  "distributor_rate_groups",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text("name").notNull(),
    updatedById: text("updated_by_id").references(() => user.id),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("distributor_rate_groups_name_unique").on(
      sql`lower(${table.name})`,
    ),
  ],
);

// --- CUSTOMERS ---
export const customers = pgTable(
  "customers",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    sNo: serial("s_no"),
    name: text("name").notNull(),
    address: text("address"),
    cnic: text("cnic"),
    city: text("city"),
    state: text("state"),
    bankAccount: text("bank_account"),
    mobileNumber: text("mobile_number"),
    totalSale: decimal("total_sale", { precision: 12, scale: 2 }).default("0"),
    totalPaidAmount: decimal("total_paid_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    outstandingAmount: decimal("outstanding_amount", {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default("0"),
    creditBalance: decimal("credit_balance", {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default("0"),
    weightSaleKg: decimal("weight_sale_kg", { precision: 12, scale: 3 }).default(
      "0",
    ),
    expenses: decimal("expenses", { precision: 12, scale: 2 }).default("0"),
    averagePerKg: decimal("average_per_kg", { precision: 12, scale: 2 }).default(
      "0",
    ),
    averageKgWithExpense: decimal("average_kg_with_expense", {
      precision: 12,
      scale: 2,
    }).default("0"),
    expenseAverage: decimal("expense_average", {
      precision: 12,
      scale: 2,
    }).default("0"),
    customerType: text("customer_type").notNull().default("retailer"), // "distributor" | "retailer" | "shopkeeper" | "wholesaler"
    salesmanId: text("salesman_id").references(() => salesmen.id),
    defaultMargin: decimal("default_margin", { precision: 5, scale: 2 }).default("0"), // distributor default margin %
    creditLimit: decimal("credit_limit", { precision: 12, scale: 2 }).default("0"),
    creditHold: boolean("credit_hold").default(false),
    // Distributors only: 1, 2, 3 in the order they were added, from the "distributor_account"
    // row of credit_note_counters. Never reused, so a printed ledger keeps pointing here.
    accountNumber: integer("account_number"),
    ...timestamps,
  },
  (table) => ({
    accountNumberUnique: uniqueIndex("customers_account_number_unique").on(table.accountNumber),
    creditBalanceNonNegativeCheck: check(
      "customers_credit_balance_nonnegative_check",
      sql`${table.creditBalance} >= 0`,
    ),
  }),
);

// --- RATE GROUP MEMBERS ---
// A distributor can be in several groups, as long as no two of them price the same recipe.
export const distributorRateGroupMembers = pgTable(
  "distributor_rate_group_members",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => distributorRateGroups.id, { onDelete: "cascade" }),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.customerId] }),
    index("distributor_rate_group_members_customer_idx").on(table.customerId),
  ],
);

// --- DISTRIBUTOR DISCOUNT GROUPS (members share one list of free-carton rules) ---
// Separate from rate groups, so joining one for discounts never changes prices.
// The group's rules are copied onto each member's own discount_rules, which invoices read.
export const distributorDiscountGroups = pgTable(
  "distributor_discount_groups",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text("name").notNull(),
    updatedById: text("updated_by_id").references(() => user.id),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("distributor_discount_groups_name_unique").on(
      sql`lower(${table.name})`,
    ),
  ],
);

// A distributor can be in several groups, as long as no two of them have rules for the same recipe.
export const distributorDiscountGroupMembers = pgTable(
  "distributor_discount_group_members",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => distributorDiscountGroups.id, { onDelete: "cascade" }),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.customerId] }),
    index("distributor_discount_group_members_customer_idx").on(table.customerId),
  ],
);

// "Buy quantity_threshold, get free_units free". A recipe can have several steps (10 get 1, 50 get 7).
export const distributorDiscountGroupRules = pgTable(
  "distributor_discount_group_rules",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => distributorDiscountGroups.id, { onDelete: "cascade" }),
    recipeId: text("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    quantityThreshold: integer("quantity_threshold").notNull(),
    freeUnits: integer("free_units").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "distributor_discount_group_rules_pk",
      columns: [table.groupId, table.recipeId, table.quantityThreshold],
    }),
  ],
);

// --- INVOICES ---
export const invoices = pgTable(
  "invoices",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    sNo: serial("s_no"),
    date: timestamp("date").notNull().defaultNow(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    invoiceNumber: text("invoice_number").notNull(),
    source: text("source", { enum: ["online", "offline_import"] })
      .notNull()
      .default("online"),
    paidAmount: decimal("paid_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    returnedAmount: decimal("returned_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    excessCreditedAmount: decimal("excess_credited_amount", {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default("0"),
    outstandingAmount: decimal("outstanding_amount", {
      precision: 12,
      scale: 2,
    })
      .notNull()
      .default("0"),
    paymentDueDate: timestamp("payment_due_date", { withTimezone: true }),
    paymentStatus: text("payment_status", {
      enum: ["unpaid", "partially_paid", "paid"],
    })
      .notNull()
      .default("unpaid"),
    expenses: decimal("expenses", { precision: 12, scale: 2 }).default("0"),
    expensesDescription: text("expenses_description"),
    // true: freight was paid by the distributor to the transporter. It stays out of
    // the invoice total and is recorded as a Transport payment that lowers the balance.
    // false: older invoices, where freight was added on top of the total.
    freightDeducted: boolean("freight_deducted").notNull().default(false),
    invoiceDiscount: decimal("invoice_discount", { precision: 12, scale: 2 }).default("0"),
    invoiceDiscountDescription: text("invoice_discount_description"),
    amount: decimal("amount", { precision: 12, scale: 2 }).notNull().default("0"),
    totalPrice: decimal("total_price", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    remarks: text("remarks"),

    warehouseId: text("warehouse_id")
      .notNull()
      .references(() => warehouses.id),
    stockWarehouseId: text("stock_warehouse_id").references(() => warehouses.id),
    performedById: text("performed_by_id")
      .notNull()
      .references(() => user.id),
    status: text("status", { enum: ["saved", "voided"] })
      .notNull()
      .default("saved"),
    salesmanId: text("salesman_id").references(() => salesmen.id),
    // Link to a booked order (set when the invoice is generated from an order).
    // Nullable so non-order invoices are unaffected.
    orderId: text("order_id").references(() => orders.id),
    // Denormalized order booker for fast portal queries (recoveries).
    orderBookerId: text("order_booker_id").references(() => orderBookers.id),
    // Explicit callback typing breaks circular schema inference while retaining
    // the foreign key in generated migrations.
    offlineSalesSlotId: text("offline_sales_slot_id").references(
      (): AnyPgColumn => offlineSalesInvoiceSlots.id,
      { onDelete: "restrict" },
    ),
    // Distributor invoices only. P.V No is the distributor's own running number
    // (never resets). M.Bill No is the running number of all distributor
    // invoices in one FBR fiscal year (July to June), stored with that year's
    // starting calendar year (July 2026 - June 2027 is 2026).
    pvNumber: integer("pv_number"),
    mBillNumber: integer("m_bill_number"),
    mBillFiscalYear: integer("m_bill_fiscal_year"),
    ...timestamps,
  },
  (table) => ({
    statusDateIdx: index("idx_invoices_status_date").on(table.status, table.date),
    pvNumberUnique: uniqueIndex("invoices_customer_pv_number_unique")
      .on(table.customerId, table.pvNumber)
      .where(sql`${table.pvNumber} is not null`),
    mBillNumberUnique: uniqueIndex("invoices_fiscal_year_m_bill_number_unique")
      .on(table.mBillFiscalYear, table.mBillNumber)
      .where(sql`${table.mBillNumber} is not null`),
    orderBookerIdx: index("idx_invoices_order_booker").on(table.orderBookerId),
    invoiceNumberUnique: uniqueIndex("invoices_invoice_number_unique").on(
      table.invoiceNumber,
    ),
    orderIdUnique: uniqueIndex("invoices_order_id_unique")
      .on(table.orderId)
      .where(sql`${table.orderId} is not null`),
    offlineSalesSlotUnique: uniqueIndex("invoices_offline_sales_slot_unique")
      .on(table.offlineSalesSlotId)
      .where(sql`${table.offlineSalesSlotId} is not null`),
    excessCreditedNonNegativeCheck: check(
      "invoices_excess_credited_amount_nonnegative_check",
      sql`${table.excessCreditedAmount} >= 0`,
    ),
    settlementAmountsCheck: check(
      "invoices_settlement_amounts_check",
      sql`${table.paidAmount} >= 0 and ${table.returnedAmount} >= 0 and ${table.excessCreditedAmount} >= 0 and ${table.outstandingAmount} >= 0 and ${table.paidAmount} + ${table.returnedAmount} - ${table.excessCreditedAmount} + ${table.outstandingAmount} = ${table.totalPrice}`,
    ),
    sourceCheck: check(
      "invoices_source_check",
      sql`${table.source} in ('online', 'offline_import')`,
    ),
    paymentStatusCheck: check(
      "invoices_payment_status_check",
      sql`${table.paymentStatus} in ('unpaid', 'partially_paid', 'paid')`,
    ),
    lifecycleStatusCheck: check(
      "invoices_lifecycle_status_check",
      sql`${table.status} in ('saved', 'voided')`,
    ),
  }),
);

// --- INVOICE ITEMS ---
export const invoiceItems = pgTable("invoice_items", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => createId()),
  invoiceId: text("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  pack: text("pack").notNull(),
  recipeId: text("recipe_id").references(() => recipes.id), // For stock checks against Finished Goods
  numberOfCartons: integer("number_of_cartons").notNull().default(0),
  quantity: integer("quantity").notNull().default(0), // Loose units
  packsPerCarton: integer("packs_per_carton").notNull().default(0),
  totalWeight: decimal("total_weight", { precision: 12, scale: 3 })
    .notNull()
    .default("0"),
  perCartonPrice: decimal("per_carton_price", { precision: 12, scale: 2 })
    .notNull()
    .default("0"),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull().default("0"),
  discountCartons: integer("discount_cartons").notNull().default(0),
  hsnCode: text("hsn_code").notNull(),
  retailPrice: decimal("retail_price", { precision: 12, scale: 2 })
    .notNull()
    .default("0"),
  margin: decimal("margin", { precision: 12, scale: 2 }).notNull().default("0"),
  tpPrice: decimal("tp_price", { precision: 12, scale: 2 }),
  marginPercent: decimal("margin_percent", { precision: 12, scale: 2 }),
  actualPackSize: integer("actual_pack_size").default(0),
  chargedUnits: integer("charged_units").notNull().default(0),
  dispatchedUnits: integer("dispatched_units").notNull().default(0),
  fillAmountSnapshot: decimal("fill_amount_snapshot", { precision: 12, scale: 3 })
    .notNull()
    .default("0"),
  fillUnitSnapshot: text("fill_unit_snapshot"),
  discountRuleId: text("discount_rule_id").references(() => discountRules.id),
  freeCartons: integer("free_cartons").default(0),
  isPriceOverride: boolean("is_price_override").default(false),
  costOfGoodsSold: decimal("cost_of_goods_sold", { precision: 12, scale: 2 })
    .notNull()
    .default("0"),
  costOfGoodsSoldPerUnit: decimal("cost_of_goods_sold_per_unit", {
    precision: 10,
    scale: 4,
  })
    .notNull()
    .default("0"),
  ...timestamps,
}, (table) => ({
  discountRuleIdx: index("idx_invoice_items_discount_rule").on(table.discountRuleId),
  recipeInvoiceIdx: index("idx_invoice_items_recipe_invoice").on(table.recipeId, table.invoiceId),
}));

// --- RELATIONS ---

export const customersRelations = relations(customers, ({ many }) => ({
  invoices: many(invoices),
}));

export const invoicesRelations = relations(invoices, ({ one, many }) => ({
  customer: one(customers, {
    fields: [invoices.customerId],
    references: [customers.id],
  }),
  salesman: one(salesmen, {
    fields: [invoices.salesmanId],
    references: [salesmen.id],
  }),
  order: one(orders, {
    fields: [invoices.orderId],
    references: [orders.id],
  }),
  orderBooker: one(orderBookers, {
    fields: [invoices.orderBookerId],
    references: [orderBookers.id],
  }),
  items: many(invoiceItems),
  warehouse: one(warehouses, {
    fields: [invoices.warehouseId],
    references: [warehouses.id],
  }),
  performer: one(user, {
    fields: [invoices.performedById],
    references: [user.id],
  }),
}));

export const invoiceItemsRelations = relations(invoiceItems, ({ one }) => ({
  invoice: one(invoices, {
    fields: [invoiceItems.invoiceId],
    references: [invoices.id],
  }),
  recipe: one(recipes, {
    fields: [invoiceItems.recipeId],
    references: [recipes.id],
  }),
  discountRule: one(discountRules, {
    fields: [invoiceItems.discountRuleId],
    references: [discountRules.id],
  }),
}));
