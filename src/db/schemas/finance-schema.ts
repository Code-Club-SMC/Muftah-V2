import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  decimal,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { chemicals, packagingMaterials } from "./inventory-schema";
import { createId } from "@paralleldrive/cuid2";
import type { ExpenseStatus } from "@/lib/finance/expense-status";
import type { IncomingReceiptKind, IncomingReceiptStatus } from "@/lib/finance/incoming-receipts";

const timestamps = {
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
};

// --- EXPENSE CATEGORIES ---
export const expenseCategories = pgTable(
  "expense_categories",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text("name").notNull().unique(),
    slug: text("slug").notNull().unique(),
    icon: text("icon"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").default(true).notNull(),
    isArchived: boolean("is_archived").default(false).notNull(),
    ...timestamps,
  },
  (table) => ({
    sortIdx: index("expense_categories_sort_idx").on(
      table.sortOrder,
      table.name,
    ),
    activeIdx: index("expense_categories_active_idx").on(
      table.isActive,
      table.isArchived,
    ),
  }),
);

export const categoryFields = pgTable(
  "category_fields",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    categoryId: text("category_id")
      .notNull()
      .references(() => expenseCategories.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    fieldType: text("field_type").notNull(), // text | textarea | number | date | select | boolean
    isRequired: boolean("is_required").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    placeholder: text("placeholder"),
    helperText: text("helper_text"),
    minLength: integer("min_length"),
    maxLength: integer("max_length"),
    minNumber: decimal("min_number", { precision: 12, scale: 2 }),
    maxNumber: decimal("max_number", { precision: 12, scale: 2 }),
    minDate: timestamp("min_date"),
    maxDate: timestamp("max_date"),
    regexPattern: text("regex_pattern"),
    ...timestamps,
  },
  (table) => ({
    categorySortIdx: index("category_fields_category_sort_idx").on(
      table.categoryId,
      table.isActive,
      table.sortOrder,
    ),
    categoryKeyUnique: uniqueIndex("category_fields_category_key_unique").on(
      table.categoryId,
      table.key,
    ),
  }),
);

export const categoryFieldOptions = pgTable(
  "category_field_options",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    fieldId: text("field_id")
      .notNull()
      .references(() => categoryFields.id, { onDelete: "cascade" }),
    value: text("value").notNull(),
    label: text("label").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (table) => ({
    fieldSortIdx: index("category_field_options_field_sort_idx").on(
      table.fieldId,
      table.isActive,
      table.sortOrder,
    ),
    fieldValueUnique: uniqueIndex("category_field_options_field_value_unique").on(
      table.fieldId,
      table.value,
    ),
  }),
);

// --- WALLETS (Cash vs Bank) ---
export const wallets = pgTable("wallets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  balance: decimal("balance", { precision: 15, scale: 2 })
    .notNull()
    .default("0"),
  bankName: text("bank_name"),
  accountNumber: text("account_number"),
  branchName: text("branch_name"),
  iban: text("iban"),
  swiftCode: text("swift_code"),
  accountTitle: text("account_title"),
  ...timestamps,
});

// --- EXPENSE TEMPLATES (one-tap repeats on the Record expense form; never auto-posted) ---
export const expenseTemplates = pgTable(
  "expense_templates",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text("name").notNull(),
    categoryId: text("category_id")
      .notNull()
      .references(() => expenseCategories.id),
    // Null = the amount changes every time (e.g. electricity).
    amount: decimal("amount", { precision: 12, scale: 2 }),
    payee: text("payee"),
    walletId: text("wallet_id").references(() => wallets.id),
    note: text("note"),
    // 1-31; null = no reminder. Months shorter than this day remind on their last day.
    reminderDay: integer("reminder_day"),
    // "YYYY-MM": the reminder is hidden for that one month.
    skippedMonth: text("skipped_month"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    ...timestamps,
  },
  (table) => ({
    activeIdx: index("expense_templates_active_idx").on(table.archivedAt, table.name),
    reminderDayCheck: check(
      "expense_templates_reminder_day_check",
      sql`${table.reminderDay} is null or ${table.reminderDay} between 1 and 31`,
    ),
  }),
);

// --- EXPENSES ---
export const expenses = pgTable("expenses", {
  id: text("id").primaryKey(),
  description: text("description").notNull(),
  category: text("category").notNull(), // legacy snapshot for backward compatibility
  categoryId: text("category_id")
    .notNull()
    .references(() => expenseCategories.id),
  expenseDate: timestamp("expense_date").defaultNow().notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  slipNumber: text("slip_number"),
  remarks: text("remarks"),
  payee: text("payee"),
  // Set when recorded from a template; how a monthly reminder knows it is paid.
  templateId: text("template_id").references(() => expenseTemplates.id),
  // "manual" = Record expense form (can be edited/voided); "system" = made by another screen.
  origin: text("origin").notNull().default("system"),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: text("voided_by_id").references(() => user.id),
  voidReason: text("void_reason"),
  voidTransactionId: text("void_transaction_id").references(
    (): AnyPgColumn => transactions.id,
  ),
  // Manual expenses wait as "pending" and only move money once approved; "rejected" never does.
  // Existing and system-made expenses are "approved".
  status: text("status").$type<ExpenseStatus>().notNull().default("approved"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewedById: text("reviewed_by_id").references(() => user.id),
  reviewNote: text("review_note"),

  walletId: text("wallet_id")
    .notNull()
    .references(() => wallets.id),
  performedById: text("performed_by_id")
    .notNull()
    .references(() => user.id),
  ...timestamps,
},
  (table) => ({
    categoryDateIdx: index("expenses_category_date_idx").on(
      table.categoryId,
      table.expenseDate,
      table.id,
    ),
    dateIdx: index("expenses_date_idx").on(table.expenseDate),
    walletDateIdx: index("expenses_wallet_date_idx").on(
      table.walletId,
      table.expenseDate,
    ),
    templateDateIdx: index("expenses_template_date_idx").on(table.templateId, table.expenseDate),
    statusIdx: index("expenses_status_idx").on(table.status, table.createdAt),
    statusCheck: check(
      "expenses_status_check",
      sql`${table.status} in ('pending', 'approved', 'rejected')`,
    ),
  }),
);

export const expenseFieldValues = pgTable(
  "expense_field_values",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    expenseId: text("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    fieldId: text("field_id")
      .notNull()
      .references(() => categoryFields.id, { onDelete: "cascade" }),
    valueText: text("value_text"),
    valueNumber: decimal("value_number", { precision: 12, scale: 2 }),
    valueDate: timestamp("value_date"),
    valueBoolean: boolean("value_boolean"),
    valueOptionId: text("value_option_id").references(() => categoryFieldOptions.id),
    ...timestamps,
  },
  (table) => ({
    expenseFieldUnique: uniqueIndex("expense_field_values_expense_field_unique").on(
      table.expenseId,
      table.fieldId,
    ),
    fieldTextIdx: index("expense_field_values_field_text_idx").on(
      table.fieldId,
      table.valueText,
    ),
    fieldNumberIdx: index("expense_field_values_field_number_idx").on(
      table.fieldId,
      table.valueNumber,
    ),
    fieldDateIdx: index("expense_field_values_field_date_idx").on(
      table.fieldId,
      table.valueDate,
    ),
    fieldBooleanIdx: index("expense_field_values_field_boolean_idx").on(
      table.fieldId,
      table.valueBoolean,
    ),
    fieldOptionIdx: index("expense_field_values_field_option_idx").on(
      table.fieldId,
      table.valueOptionId,
    ),
  }),
);

// --- EXPENSE EDITS (who changed what on a manual expense) ---
export const expenseEdits = pgTable(
  "expense_edits",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    expenseId: text("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    editedById: text("edited_by_id")
      .notNull()
      .references(() => user.id),
    changes: jsonb("changes")
      .$type<Array<{ field: string; from: string; to: string }>>()
      .notNull(),
    ...timestamps,
  },
  (table) => ({
    expenseIdx: index("expense_edits_expense_idx").on(table.expenseId, table.createdAt),
  }),
);

// --- TRANSACTIONS (Journal) ---
export const transactions = pgTable(
  "transactions",
  {
    id: text("id").primaryKey(),
    walletId: text("wallet_id")
      .notNull()
      .references(() => wallets.id),

    type: text("type").notNull(), // "credit", "debit"
    amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),

    source: text("source").notNull(), // "Sale", "Expense", "Payroll", "Manual Adjustment"
    referenceId: text("reference_id"), // ID of Invoice, Expense, or Payroll record
    description: text("description"), // e.g. "Correction to expense of 12 Oct 2026"
    effectiveDate: timestamp("effective_date", { withTimezone: true })
      .defaultNow()
      .notNull(),
    reversalOfTransactionId: text("reversal_of_transaction_id").references(
      (): AnyPgColumn => transactions.id,
      { onDelete: "restrict" },
    ),

    performedById: text("performed_by_id")
      .notNull()
      .references(() => user.id),
    ...timestamps,
  },
  (table) => ({
    effectiveDateIdx: index("transactions_effective_date_idx").on(
      table.effectiveDate,
    ),
    reversalUnique: uniqueIndex("transactions_reversal_unique")
      .on(table.reversalOfTransactionId)
      .where(sql`${table.reversalOfTransactionId} is not null`),
  }),
);

// --- INCOMING RECEIPTS ---
// Money coming in from outside a customer invoice (a by-product sale, a supplier refund) waits here
// for approval. Only an approved receipt credits its account.
export const incomingReceipts = pgTable(
  "incoming_receipts",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    kind: text("kind").$type<IncomingReceiptKind>().notNull(),
    status: text("status").$type<IncomingReceiptStatus>().notNull().default("pending"),
    walletId: text("wallet_id")
      .notNull()
      .references(() => wallets.id),
    amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
    description: text("description").notNull(),
    // The by-product sale, supplier return or deleted purchase the money is for.
    referenceId: text("reference_id").notNull(),
    recordedById: text("recorded_by_id")
      .notNull()
      .references(() => user.id),
    reviewedById: text("reviewed_by_id").references(() => user.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    transactionId: text("transaction_id").references(() => transactions.id),
    ...timestamps,
  },
  (table) => ({
    statusIdx: index("incoming_receipts_status_idx").on(table.status, table.createdAt),
    referenceIdx: index("incoming_receipts_reference_idx").on(table.kind, table.referenceId),
    positive: check("incoming_receipts_amount_positive", sql`${table.amount} > 0`),
    kindCheck: check(
      "incoming_receipts_kind_check",
      sql`${table.kind} in ('by_product_sale', 'supplier_return_refund', 'purchase_delete_refund')`,
    ),
    statusCheck: check(
      "incoming_receipts_status_check",
      sql`${table.status} in ('pending', 'approved', 'rejected', 'cancelled')`,
    ),
    approvedHasMoney: check(
      "incoming_receipts_approved_transaction_check",
      sql`(${table.status} = 'approved') = (${table.transactionId} is not null)`,
    ),
  }),
);

// --- BY-PRODUCT SALES (empty containers sold; table name kept from "Other Income") ---
export const otherIncome = pgTable(
  "other_income",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => createId()),
    incomeDate: timestamp("income_date").notNull(),
    itemName: text("item_name").notNull(),
    // By-product key of the sale: one material plus container name and size.
    chemicalId: text("chemical_id").references(() => chemicals.id),
    packagingMaterialId: text("packaging_material_id").references(() => packagingMaterials.id),
    containerName: text("container_name").notNull(),
    containerSize: decimal("container_size", { precision: 12, scale: 3 }).notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 3 }).notNull(),
    unitPrice: decimal("unit_price", { precision: 12, scale: 2 }).notNull(),
    amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
    note: text("note"),
    walletId: text("wallet_id")
      .notNull()
      .references(() => wallets.id),
    // Set when the sale is approved and the money enters the account; null while it waits.
    transactionId: text("transaction_id").references(() => transactions.id),
    performedById: text("performed_by_id")
      .notNull()
      .references(() => user.id),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedById: text("voided_by_id").references(() => user.id),
    voidReason: text("void_reason"),
    voidTransactionId: text("void_transaction_id").references(() => transactions.id),
    ...timestamps,
  },
  (table) => ({
    dateIdx: index("other_income_date_idx").on(table.incomeDate),
    chemicalIdx: index("other_income_chemical_idx").on(table.chemicalId),
    packagingIdx: index("other_income_packaging_idx").on(table.packagingMaterialId),
    positive: check(
      "other_income_positive",
      sql`${table.amount} > 0 and ${table.quantity} > 0 and ${table.unitPrice} > 0`,
    ),
    oneMaterial: check(
      "other_income_one_material",
      sql`(${table.chemicalId} IS NOT NULL) <> (${table.packagingMaterialId} IS NOT NULL)`,
    ),
    wholeQuantity: check("other_income_whole_quantity", sql`${table.quantity} = trunc(${table.quantity})`),
    containerSizePositive: check("other_income_container_size", sql`${table.containerSize} > 0`),
  }),
);

// --- RELATIONS ---

export const expenseCategoriesRelations = relations(expenseCategories, ({ many }) => ({
  expenses: many(expenses),
  fields: many(categoryFields),
}));

export const categoryFieldsRelations = relations(categoryFields, ({ one, many }) => ({
  category: one(expenseCategories, {
    fields: [categoryFields.categoryId],
    references: [expenseCategories.id],
  }),
  options: many(categoryFieldOptions),
  values: many(expenseFieldValues),
}));

export const categoryFieldOptionsRelations = relations(categoryFieldOptions, ({ one, many }) => ({
  field: one(categoryFields, {
    fields: [categoryFieldOptions.fieldId],
    references: [categoryFields.id],
  }),
  values: many(expenseFieldValues),
}));

export const walletsRelations = relations(wallets, ({ many }) => ({
  expenses: many(expenses),
  transactions: many(transactions),
}));

export const expensesRelations = relations(expenses, ({ one, many }) => ({
  category: one(expenseCategories, {
    fields: [expenses.categoryId],
    references: [expenseCategories.id],
  }),
  wallet: one(wallets, {
    fields: [expenses.walletId],
    references: [wallets.id],
  }),
  performer: one(user, {
    fields: [expenses.performedById],
    references: [user.id],
  }),
  voidedBy: one(user, {
    fields: [expenses.voidedById],
    references: [user.id],
    relationName: "expenseVoidedBy",
  }),
  reviewedBy: one(user, {
    fields: [expenses.reviewedById],
    references: [user.id],
    relationName: "expenseReviewedBy",
  }),
  template: one(expenseTemplates, {
    fields: [expenses.templateId],
    references: [expenseTemplates.id],
  }),
  fieldValues: many(expenseFieldValues),
  edits: many(expenseEdits),
}));

export const expenseTemplatesRelations = relations(expenseTemplates, ({ one, many }) => ({
  category: one(expenseCategories, {
    fields: [expenseTemplates.categoryId],
    references: [expenseCategories.id],
  }),
  wallet: one(wallets, { fields: [expenseTemplates.walletId], references: [wallets.id] }),
  createdBy: one(user, { fields: [expenseTemplates.createdById], references: [user.id] }),
  expenses: many(expenses),
}));

export const expenseEditsRelations = relations(expenseEdits, ({ one }) => ({
  expense: one(expenses, {
    fields: [expenseEdits.expenseId],
    references: [expenses.id],
  }),
  editor: one(user, {
    fields: [expenseEdits.editedById],
    references: [user.id],
  }),
}));

export const expenseFieldValuesRelations = relations(expenseFieldValues, ({ one }) => ({
  expense: one(expenses, {
    fields: [expenseFieldValues.expenseId],
    references: [expenses.id],
  }),
  field: one(categoryFields, {
    fields: [expenseFieldValues.fieldId],
    references: [categoryFields.id],
  }),
  option: one(categoryFieldOptions, {
    fields: [expenseFieldValues.valueOptionId],
    references: [categoryFieldOptions.id],
  }),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  wallet: one(wallets, {
    fields: [transactions.walletId],
    references: [wallets.id],
  }),
  performer: one(user, {
    fields: [transactions.performedById],
    references: [user.id],
  }),
  reversalOf: one(transactions, {
    fields: [transactions.reversalOfTransactionId],
    references: [transactions.id],
    relationName: "transactionReversal",
  }),
}));

export const incomingReceiptsRelations = relations(incomingReceipts, ({ one }) => ({
  wallet: one(wallets, { fields: [incomingReceipts.walletId], references: [wallets.id] }),
  recordedBy: one(user, {
    fields: [incomingReceipts.recordedById],
    references: [user.id],
    relationName: "incomingReceiptRecordedBy",
  }),
  reviewedBy: one(user, {
    fields: [incomingReceipts.reviewedById],
    references: [user.id],
    relationName: "incomingReceiptReviewedBy",
  }),
}));
