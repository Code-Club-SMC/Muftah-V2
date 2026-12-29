import { createId } from "@paralleldrive/cuid2";
import type { db as rootDb } from "@/db";
import { wallets, transactions } from "@/db/schemas/finance-schema";
import { salaryAdvances } from "@/db/schemas/hr-schema";
import { payments, salesReturns, slipRecords } from "@/db/schemas/sales-erp-schema";
import { customers, invoices } from "@/db/schemas/sales-schema";
import type {
	PaymentInput,
	PaymentMethod,
	PaymentSource,
	PaymentStatus,
	SettlementPayment,
	SettlementTotals,
} from "@/lib/sales/settlement/contracts";
import {
	assertSettlementDueDate,
	calculateSettlement,
} from "@/lib/sales/settlement/math";
import { moneyString, roundMoney } from "@/lib/sales/settlement/money";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import {
	applyCustomerCreditToPayment,
	issuePaymentOverageCredit,
	reclaimInvoiceReturnCreditForPaymentReversal,
	reclaimPaymentOverageCredit,
	restoreCustomerCreditForReversedPayment,
} from "./customer-credit-service";
import { recordInvoiceTimelineEvent } from "./invoice-timeline-log";
import {
	earnCommissionForPayment,
	reverseCommissionForPayment,
} from "./recovery-commission-service";

export type SalesTransaction = Parameters<
	Parameters<typeof rootDb.transaction>[0]
>[0];
export type PaymentRecord = typeof payments.$inferSelect;
type InvoiceRecord = typeof invoices.$inferSelect;

export type InitialPaymentInput =
	| (PaymentInput & { allocationGroupId?: string; notes?: string })
	| ExpenseOffsetPaymentInput;

export type CreateInitialPaymentsInput = {
	invoiceId: string;
	actorId: string;
	source: "invoice_creation" | "offline_import";
	payments: InitialPaymentInput[];
};

export type ExpenseOffsetPaymentInput = {
	method: "expense_offset";
	amount: number;
	paymentDate: Date;
	expenseType: string;
	expenseEmployeeId?: string;
	sourceRecordId?: string;
	allocationGroupId?: string;
	reference?: string;
	notes?: string;
};

export type RecoveryPaymentInput =
	| (PaymentInput & { allocationGroupId?: string; notes?: string })
	| ExpenseOffsetPaymentInput;

export type RecordRecoveryPaymentInput = {
	invoiceId: string;
	actorId: string;
	payment: RecoveryPaymentInput;
};

export type ConfirmPaymentInput = {
	paymentId: string;
	actorId: string;
	effectiveDate: Date;
	/** Super admins may approve money they recorded themselves; nobody else may. */
	actorIsSuperAdmin?: boolean;
};

export type ResolvePaymentInput = {
	paymentId: string;
	actorId: string;
	actorIsSuperAdmin?: boolean;
	resolution: "returned" | "cancelled";
	reason: string;
	paymentDueDate?: Date;
};

export type ReversePaymentInput = {
	paymentId: string;
	/** Only the ledger adjustment that made a payment may reverse it. */
	fromLedgerAdjustment?: boolean;
	actorId: string;
	effectiveDate: Date;
	reason: string;
	paymentDueDate?: Date;
	/** Who carries the booker's commission on this payment. Defaults to the booker. */
	commissionBearer?: "booker" | "company";
};

type PreparedPayment = {
	method: PaymentMethod;
	amount: number;
	walletId: string | null;
	reference: string | null;
	chequeNumber: string | null;
	chequeBank: string | null;
	chequeDate: Date | null;
	expenseType: string | null;
	expenseEmployeeId: string | null;
	paymentDate: Date;
	sourceRecordId: string | null;
	allocationGroupId: string | null;
	notes: string | null;
};

function cleanOptional(value: string | undefined): string | null {
	const cleaned = value?.trim();
	return cleaned ? cleaned : null;
}

function assertValidDate(value: Date, label: string): void {
	if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
		throw new Error(`${label} is invalid`);
	}
}

function preparePayment(input: RecoveryPaymentInput): PreparedPayment {
	if (!Number.isFinite(input.amount)) {
		throw new Error("Payment amount must be greater than zero");
	}
	const amount = roundMoney(input.amount);
	if (amount <= 0) throw new Error("Payment amount must be greater than zero");
	assertValidDate(input.paymentDate, "Payment date");

	if (input.method === "expense_offset") {
		const expenseType = cleanOptional(input.expenseType);
		const sourceRecordId = cleanOptional(input.sourceRecordId);
		const expenseEmployeeId = cleanOptional(input.expenseEmployeeId);
		if (!expenseType) throw new Error("Expense type is required");
		if (expenseType === "salesman_salary" && !expenseEmployeeId && !sourceRecordId) {
			throw new Error("Salesman is required for salary offset");
		}
		if (expenseType !== "salesman_salary" && !sourceRecordId) {
			throw new Error("Payment identity is required for this expense type");
		}
		return {
			method: input.method,
			amount,
			walletId: null,
			reference: cleanOptional(input.reference),
			chequeNumber: null,
			chequeBank: null,
			chequeDate: null,
			expenseType,
			expenseEmployeeId,
			paymentDate: input.paymentDate,
			sourceRecordId,
			allocationGroupId: cleanOptional(input.allocationGroupId),
			notes: cleanOptional(input.notes),
		};
	}

	if (input.method === "customer_credit") {
		return {
			method: input.method,
			amount,
			walletId: null,
			reference: cleanOptional(input.reference),
			chequeNumber: null,
			chequeBank: null,
			chequeDate: null,
			expenseType: null,
			expenseEmployeeId: null,
			paymentDate: input.paymentDate,
			sourceRecordId: cleanOptional(input.sourceRecordId),
			allocationGroupId: cleanOptional(input.allocationGroupId),
			notes: cleanOptional(input.notes),
		};
	}

	const walletId = cleanOptional(input.walletId);
	const reference = cleanOptional(input.reference);
	const chequeNumber = cleanOptional(input.chequeNumber);
	const chequeBank = cleanOptional(input.chequeBank);

	if (!walletId) throw new Error("Destination account is required");
	if (input.method === "bank_transfer" && !reference) {
		throw new Error("Bank reference is required");
	}
	if (input.method === "cheque") {
		if (!chequeNumber) throw new Error("Cheque number is required");
		if (!chequeBank) throw new Error("Cheque bank is required");
		if (!input.chequeDate) throw new Error("Cheque date is required");
		assertValidDate(input.chequeDate, "Cheque date");
	}

	return {
		method: input.method,
		amount,
		walletId,
		reference,
		chequeNumber,
		chequeBank,
		chequeDate: input.chequeDate ?? null,
		expenseType: null,
		expenseEmployeeId: null,
		paymentDate: input.paymentDate,
		sourceRecordId: cleanOptional(input.sourceRecordId),
		allocationGroupId: cleanOptional(input.allocationGroupId),
		notes: cleanOptional(input.notes),
	};
}

async function lockInvoice(
	tx: SalesTransaction,
	invoiceId: string,
): Promise<InvoiceRecord> {
	await tx.execute(
		sql`SELECT ${invoices.id} FROM ${invoices} WHERE ${invoices.id} = ${invoiceId} FOR UPDATE`,
	);

	const invoice = await tx.query.invoices.findFirst({
		where: eq(invoices.id, invoiceId),
	});
	if (!invoice) throw new Error("Invoice not found");
	if (invoice.status === "voided")
		throw new Error("Voided invoice cannot accept payments");
	return invoice;
}

function paymentForMath(payment: {
	amount: string | number;
	method: PaymentMethod;
	status: PaymentStatus;
}): SettlementPayment {
	return {
		amount: Number(payment.amount),
		method: payment.method,
		status: payment.status,
	};
}

async function listSettlementPayments(
	tx: SalesTransaction,
	invoiceId: string,
): Promise<SettlementPayment[]> {
	const rows = await tx.query.payments.findMany({
		where: eq(payments.invoiceId, invoiceId),
		columns: { amount: true, method: true, status: true },
	});
	return rows.map(paymentForMath);
}

async function getReceivedReturnAmount(
	tx: SalesTransaction,
	invoiceId: string,
): Promise<number> {
	const rows = await tx.query.salesReturns.findMany({
		where: and(
			eq(salesReturns.invoiceId, invoiceId),
			eq(salesReturns.status, "completed"),
			isNotNull(salesReturns.completedAt),
		),
		columns: { appliedToInvoiceAmount: true },
	});
	return roundMoney(
		rows.reduce((sum, row) => sum + Number(row.appliedToInvoiceAmount), 0),
	);
}

async function assertWalletType(
	tx: SalesTransaction,
	walletId: string,
	method: Exclude<PaymentMethod, "expense_offset" | "customer_credit">,
): Promise<void> {
	const wallet = await tx.query.wallets.findFirst({
		where: eq(wallets.id, walletId),
		columns: { id: true, type: true },
	});
	if (!wallet) throw new Error("Destination account was not found");

	const expectedType = method === "cash" ? "cash" : "bank";
	if (wallet.type !== expectedType) {
		throw new Error(
			method === "cash"
				? "Cash payment requires a cash account"
				: "Bank transfer or cheque requires a bank account",
		);
	}
}

async function creditWalletForPayment(
	tx: SalesTransaction,
	payment: PaymentRecord,
	actorId: string,
): Promise<void> {
	if (payment.method === "expense_offset" || payment.method === "customer_credit") return;
	if (!payment.walletId || !payment.effectiveDate) {
		throw new Error("Confirmed payment is missing account information");
	}

	const expectedType = payment.method === "cash" ? "cash" : "bank";
	const [wallet] = await tx
		.update(wallets)
		.set({ balance: sql`${wallets.balance} + ${payment.amount}` })
		.where(
			and(eq(wallets.id, payment.walletId), eq(wallets.type, expectedType)),
		)
		.returning({ id: wallets.id });
	if (!wallet) {
		throw new Error(
			expectedType === "cash"
				? "Cash payment requires a cash account"
				: "Bank transfer or cheque requires a bank account",
		);
	}

	await tx.insert(transactions).values({
		id: createId(),
		walletId: payment.walletId,
		type: "credit",
		amount: payment.amount,
		source: "Customer Payment",
		referenceId: payment.id,
		effectiveDate: payment.effectiveDate,
		performedById: actorId,
	});
}

async function insertPayment(
	tx: SalesTransaction,
	invoice: InvoiceRecord,
	actorId: string,
	source: PaymentSource,
	prepared: PreparedPayment,
	creditLotId?: string,
): Promise<PaymentRecord> {
	// Every payment waits for approval; the salary advance of a salary offset is made on approval.
	const status = "pending" as const;
	const [payment] = await tx
		.insert(payments)
		.values({
			id: createId(),
			customerId: invoice.customerId,
			invoiceId: invoice.id,
			amount: moneyString(prepared.amount),
			method: prepared.method,
			status,
			walletId: prepared.walletId,
			reference: prepared.reference,
			chequeNumber: prepared.chequeNumber,
			chequeBank: prepared.chequeBank,
			chequeDate: prepared.chequeDate,
			expenseType: prepared.expenseType,
			expenseEmployeeId: prepared.expenseEmployeeId,
			recordedById: actorId,
			paymentDate: prepared.paymentDate,
			effectiveDate: null,
			source,
			sourceRecordId: prepared.sourceRecordId,
			allocationGroupId: prepared.allocationGroupId,
			confirmedById: null,
			confirmedAt: null,
			notes: prepared.notes,
		})
		.returning();
	if (!payment) throw new Error("Payment could not be recorded");
	if (prepared.method === "customer_credit") {
		await applyCustomerCreditToPayment(tx, {
			customerId: invoice.customerId,
			paymentId: payment.id,
			invoiceId: invoice.id,
			amount: prepared.amount,
			performedById: actorId,
			notes: prepared.notes ?? `Applied to Invoice #${invoice.invoiceNumber ?? invoice.id}`,
			creditLotId,
		});
	}
	return payment;
}

async function validatePreparedWallets(
	tx: SalesTransaction,
	preparedPayments: PreparedPayment[],
): Promise<void> {
	for (const payment of preparedPayments) {
		if (
			payment.method === "expense_offset" ||
			payment.method === "customer_credit" ||
			!payment.walletId
		) {
			continue;
		}
		await assertWalletType(tx, payment.walletId, payment.method);
	}
}

function assertNoDuplicatePayments(preparedPayments: PreparedPayment[]): void {
	const seen = new Set<string>();
	for (const payment of preparedPayments) {
		const identity = JSON.stringify([
			payment.method,
			payment.amount,
			payment.walletId,
			payment.reference,
			payment.chequeNumber,
			payment.chequeBank,
			payment.chequeDate?.toISOString() ?? null,
			payment.paymentDate.toISOString(),
		]);
		if (seen.has(identity))
			throw new Error("Duplicate payment row is not allowed");
		seen.add(identity);
	}
}

async function assertProposedSettlement(
	tx: SalesTransaction,
	invoice: InvoiceRecord,
	newPayments: PreparedPayment[],
): Promise<void> {
	const existing = await listSettlementPayments(tx, invoice.id);
	const proposed = newPayments.map((payment) => ({
		amount: payment.amount,
		method: payment.method,
		status: "pending" as const,
	}));
	const returnedAmount = await getReceivedReturnAmount(tx, invoice.id);
	const netReceivable = roundMoney(
		Math.max(0, Number(invoice.totalPrice) - returnedAmount),
	);
	const existingTotals = calculateSettlement(netReceivable, existing, {
		allowCreditBalance: true,
	});
	const remainingCapacity = roundMoney(
		Math.max(
			0,
			netReceivable - existingTotals.paidAmount - existingTotals.pendingAmount,
		),
	);
	const proposedTotal = roundMoney(
		proposed.reduce((sum, item) => sum + item.amount, 0),
	);
	if (proposedTotal > remainingCapacity) {
		throw new Error("Payments cannot exceed invoice total");
	}
	const combinedTotals = calculateSettlement(
		netReceivable,
		[...existing, ...proposed],
		{ allowCreditBalance: true },
	);
	assertSettlementDueDate(
		{
			...combinedTotals,
			outstandingAmount: Math.max(0, combinedTotals.outstandingAmount),
			payLaterAmount: Math.max(0, combinedTotals.payLaterAmount),
		},
		invoice.paymentDueDate,
	);
}

export async function recalculateInvoiceSettlement(
	tx: SalesTransaction,
	invoiceId: string,
	options?: {
		totalPrice?: number;
		paymentDueDate?: Date | null;
		actorId?: string;
		sourcePaymentId?: string | null;
		reason?: string;
		allowUnapplyOverageOnReturnVoid?: boolean;
	},
): Promise<SettlementTotals> {
	const invoice = await lockInvoice(tx, invoiceId);
	const totalPrice = options?.totalPrice ?? Number(invoice.totalPrice);
	const returnedAmount = await getReceivedReturnAmount(tx, invoice.id);
	const netReceivable = roundMoney(Math.max(0, totalPrice - returnedAmount));
	const paymentDueDate =
		options && "paymentDueDate" in options
			? options.paymentDueDate
			: invoice.paymentDueDate;
	const paymentTotals = calculateSettlement(
		netReceivable,
		await listSettlementPayments(tx, invoice.id),
		{ allowCreditBalance: true },
	);

	const storedOutstanding = roundMoney(Math.max(0, paymentTotals.outstandingAmount));
	const desiredExcess = roundMoney(Math.max(0, -paymentTotals.outstandingAmount));
	const storedPayLater = roundMoney(
		Math.max(0, storedOutstanding - paymentTotals.pendingAmount),
	);
	const totals: SettlementTotals = {
		...paymentTotals,
		totalPrice,
		outstandingAmount: storedOutstanding,
		payLaterAmount: storedPayLater,
	};
	assertSettlementDueDate(totals, paymentDueDate);

	const previousExcess = roundMoney(invoice.excessCreditedAmount ?? 0);
	const excessDelta = roundMoney(desiredExcess - previousExcess);

	if (excessDelta > 0) {
		await issuePaymentOverageCredit(tx, {
			customerId: invoice.customerId,
			sourceInvoiceId: invoice.id,
			sourcePaymentId: options?.sourcePaymentId ?? null,
			amount: excessDelta,
			performedById: options?.actorId ?? invoice.performedById,
		});
	} else if (excessDelta < 0) {
		await reclaimPaymentOverageCredit(tx, {
			invoiceId: invoice.id,
			customerId: invoice.customerId,
			reclaimAmount: roundMoney(-excessDelta),
			reason: options?.reason ?? "Invoice settlement changed",
			performedById: options?.actorId ?? invoice.performedById,
			allowUnapplyApplied: options?.allowUnapplyOverageOnReturnVoid ?? false,
			recalculateInvoice: async (affectedInvoiceId) => {
				await recalculateInvoiceSettlement(tx, affectedInvoiceId, {
					actorId: options?.actorId,
					reason: options?.reason,
				});
			},
			recordTimeline: async (params) => {
				await recordInvoiceTimelineEvent(params as any, tx);
			},
		});
	}

	const paidDelta = roundMoney(totals.paidAmount - Number(invoice.paidAmount));
	const outstandingDelta = roundMoney(
		totals.outstandingAmount - Number(invoice.outstandingAmount),
	);

	await tx
		.update(invoices)
		.set({
			...(options?.totalPrice !== undefined
				? { totalPrice: moneyString(totals.totalPrice) }
				: {}),
			...(options && "paymentDueDate" in options ? { paymentDueDate } : {}),
			paidAmount: moneyString(totals.paidAmount),
			returnedAmount: moneyString(returnedAmount),
			excessCreditedAmount: moneyString(desiredExcess),
			outstandingAmount: moneyString(totals.outstandingAmount),
			paymentStatus: totals.paymentStatus,
		})
		.where(eq(invoices.id, invoice.id));

	await tx
		.update(slipRecords)
		.set({
			invoiceAmount: moneyString(totals.totalPrice),
			paidAmount: moneyString(totals.paidAmount),
			returnedAmount: moneyString(returnedAmount),
			excessCreditedAmount: moneyString(desiredExcess),
			outstandingAmount: moneyString(totals.outstandingAmount),
			status:
				totals.outstandingAmount <= 0
					? "closed"
					: totals.paidAmount > 0
						? "partially_recovered"
						: "open",
			reconciledAt: totals.outstandingAmount <= 0 ? new Date() : null,
			recoveryStatus: totals.outstandingAmount <= 0 ? null : undefined,
			recoveryAssignedToId: totals.outstandingAmount <= 0 ? null : undefined,
			nextFollowUpDate: totals.outstandingAmount <= 0 ? null : undefined,
			lastFollowUpDate: totals.outstandingAmount <= 0 ? null : undefined,
			escalationLevel: totals.outstandingAmount <= 0 ? 0 : undefined,
		})
		.where(eq(slipRecords.invoiceId, invoice.id));

	if (paidDelta !== 0 || outstandingDelta !== 0) {
		await tx
			.update(customers)
			.set({
				totalPaidAmount: sql`${customers.totalPaidAmount} + ${paidDelta}`,
				outstandingAmount: sql`${customers.outstandingAmount} + ${outstandingDelta}`,
			})
			.where(eq(customers.id, invoice.customerId));
	}

	return totals;
}

export async function createInitialPayments(
	tx: SalesTransaction,
	input: CreateInitialPaymentsInput,
): Promise<PaymentRecord[]> {
	const invoice = await lockInvoice(tx, input.invoiceId);
	const existing = await listSettlementPayments(tx, invoice.id);
	if (existing.length > 0) throw new Error("Initial payments already exist");

	const preparedPayments = input.payments.map(preparePayment);
	if (
		input.source === "offline_import" &&
		preparedPayments.some((payment) => !payment.sourceRecordId)
	) {
		throw new Error("Offline payment identity is required");
	}
	assertNoDuplicatePayments(preparedPayments);
	await validatePreparedWallets(tx, preparedPayments);
	await assertProposedSettlement(tx, invoice, preparedPayments);

	const created: PaymentRecord[] = [];
	for (const prepared of preparedPayments) {
		const payment = await insertPayment(
			tx,
			invoice,
			input.actorId,
			input.source,
			prepared,
		);
		created.push(payment);

		await recordInvoiceTimelineEvent(
			{
				invoiceId: invoice.id,
				eventType: "payment",
				title: `Payment waiting for approval: PKR ${payment.amount}`,
				metadata: {
					paymentId: payment.id,
					method: payment.method,
					status: payment.status,
				},
				actorId: input.actorId,
				eventDate: payment.paymentDate,
			},
			tx,
		);
	}

	await recalculateInvoiceSettlement(tx, invoice.id, {
		actorId: input.actorId,
	});
	return created;
}

export type AddPaymentsToInvoiceInput = {
	invoiceId: string;
	actorId: string;
	payments: InitialPaymentInput[];
};

export async function addPaymentsToInvoice(
	tx: SalesTransaction,
	input: AddPaymentsToInvoiceInput,
): Promise<PaymentRecord[]> {
	if (input.payments.length === 0) return [];

	const invoice = await lockInvoice(tx, input.invoiceId);
	const preparedPayments = input.payments.map((payment) => {
		const prepared = preparePayment(payment);
		return {
			...prepared,
			sourceRecordId: prepared.sourceRecordId ?? (
				(prepared.method === "expense_offset" && prepared.expenseType === "salesman_salary") 
					? null 
					: `invoice-edit:${createId()}`
			),
		};
	});
	assertNoDuplicatePayments(preparedPayments);
	await validatePreparedWallets(tx, preparedPayments);
	await assertProposedSettlement(tx, invoice, preparedPayments);

	const created: PaymentRecord[] = [];
	for (const prepared of preparedPayments) {
		const payment = await insertPayment(
			tx,
			invoice,
			input.actorId,
			"invoice_creation",
			prepared,
		);
		created.push(payment);

		await recordInvoiceTimelineEvent(
			{
				invoiceId: invoice.id,
				eventType: "payment",
				title: `Payment waiting for approval: PKR ${payment.amount}`,
				metadata: {
					paymentId: payment.id,
					method: payment.method,
					status: payment.status,
				},
				actorId: input.actorId,
				eventDate: payment.paymentDate,
			},
			tx,
		);
	}

	await recalculateInvoiceSettlement(tx, invoice.id, {
		actorId: input.actorId,
	});
	return created;
}

export async function recordRecoveryPayment(
	tx: SalesTransaction,
	input: RecordRecoveryPaymentInput,
): Promise<PaymentRecord> {
	const invoice = await lockInvoice(tx, input.invoiceId);
	const prepared = preparePayment(input.payment);
	if (!prepared.sourceRecordId && !(prepared.method === "expense_offset" && prepared.expenseType === "salesman_salary")) {
		throw new Error("Payment identity is required");
	}
	await validatePreparedWallets(tx, [prepared]);
	await assertProposedSettlement(tx, invoice, [prepared]);

	const source: PaymentSource =
		prepared.method === "expense_offset" ? "adjustment" : "recovery";
	const payment = await insertPayment(
		tx,
		invoice,
		input.actorId,
		source,
		prepared,
	);
	await recalculateInvoiceSettlement(tx, invoice.id, {
		actorId: input.actorId,
	});
	await recordInvoiceTimelineEvent(
		{
			invoiceId: invoice.id,
			eventType: "payment",
			title: `Recovery waiting for approval: PKR ${payment.amount}`,
			metadata: {
				paymentId: payment.id,
				method: payment.method,
				status: payment.status,
				allocationGroupId: payment.allocationGroupId,
			},
			actorId: input.actorId,
			eventDate: payment.paymentDate,
		},
		tx,
	);
	return payment;
}

/** Store-credit payments made by a ledger adjustment carry this prefix in their source record id. */
export const LEDGER_ADJUSTMENT_PAYMENT_PREFIX = "ledger-adjustment:";

export type SettleInvoiceFromAdjustmentInput = {
	invoiceId: string;
	adjustmentId: string;
	adjustmentNumber: string;
	creditLotId: string;
	amount: number;
	paymentDate: Date;
	/** Who recorded the adjustment; the payment counts as recorded by them. */
	recordedById: string;
	approverId: string;
	approverIsSuperAdmin: boolean;
};

/**
 * An approved credit ledger adjustment pays an open invoice from its own store credit note. The
 * payment is recorded and approved at once, by the adjustment's recorder and approver, through the
 * same path as any other store-credit payment.
 */
export async function settleInvoiceFromLedgerAdjustment(
	tx: SalesTransaction,
	input: SettleInvoiceFromAdjustmentInput,
): Promise<PaymentRecord> {
	const invoice = await lockInvoice(tx, input.invoiceId);
	const prepared = preparePayment({
		method: "customer_credit",
		amount: input.amount,
		paymentDate: input.paymentDate,
		sourceRecordId: `${LEDGER_ADJUSTMENT_PAYMENT_PREFIX}${input.adjustmentId}:${input.invoiceId}:${createId()}`,
		notes: `Ledger adjustment ${input.adjustmentNumber}`,
	});
	await assertProposedSettlement(tx, invoice, [prepared]);
	const pending = await insertPayment(
		tx,
		invoice,
		input.recordedById,
		"adjustment",
		prepared,
		input.creditLotId,
	);
	await recalculateInvoiceSettlement(tx, invoice.id, { actorId: input.approverId });
	return confirmPendingPayment(tx, {
		paymentId: pending.id,
		actorId: input.approverId,
		actorIsSuperAdmin: input.approverIsSuperAdmin,
		effectiveDate: input.paymentDate,
	});
}

/** Nobody approves or rejects money they recorded themselves, except a super admin. */
function assertNotOwnPayment(
	payment: PaymentRecord,
	actorId: string,
	actorIsSuperAdmin = false,
): void {
	if (payment.recordedById === actorId && !actorIsSuperAdmin) {
		throw new Error("You cannot approve or reject a payment you recorded yourself.");
	}
}

function approvedPaymentTitle(payment: PaymentRecord): string {
	switch (payment.method) {
		case "cheque":
			return `Cheque Cleared: PKR ${payment.amount}`;
		case "bank_transfer":
			return `Bank transfer confirmed: PKR ${payment.amount}`;
		case "cash":
			return `Cash approved: PKR ${payment.amount}`;
		case "customer_credit":
			return `Store credit use approved: PKR ${payment.amount}`;
		default:
			return `Expense offset approved: PKR ${payment.amount}`;
	}
}

/**
 * A salary paid by the distributor becomes the salesman's salary advance once the offset is
 * approved. Returns the source record id the payment should keep.
 */
async function createSalaryAdvanceForOffset(
	tx: SalesTransaction,
	payment: PaymentRecord,
	paidAt: Date,
): Promise<string | null> {
	if (
		payment.method !== "expense_offset" ||
		payment.expenseType !== "salesman_salary" ||
		!payment.expenseEmployeeId ||
		payment.sourceRecordId
	) {
		return payment.sourceRecordId;
	}
	const invoice = await tx.query.invoices.findFirst({
		where: eq(invoices.id, payment.invoiceId),
		columns: { id: true, invoiceNumber: true },
	});
	const [{ id: advanceId }] = await tx
		.insert(salaryAdvances)
		.values({
			employeeId: payment.expenseEmployeeId,
			amount: moneyString(Number(payment.amount)),
			date: payment.paymentDate.toISOString().split("T")[0],
			reason: `Salary paid directly by distributor. Reference: Invoice ${invoice?.invoiceNumber ?? payment.invoiceId}`,
			status: "approved",
			paidAt,
		})
		.returning({ id: salaryAdvances.id });
	return advanceId;
}

async function findPaymentOrThrow(
	tx: SalesTransaction,
	paymentId: string,
): Promise<PaymentRecord> {
	const payment = await tx.query.payments.findFirst({
		where: eq(payments.id, paymentId),
	});
	if (!payment) throw new Error("Payment not found");
	return payment;
}

export async function confirmPendingPayment(
	tx: SalesTransaction,
	input: ConfirmPaymentInput,
): Promise<PaymentRecord> {
	assertValidDate(input.effectiveDate, "Effective date");
	const current = await findPaymentOrThrow(tx, input.paymentId);
	assertNotOwnPayment(current, input.actorId, input.actorIsSuperAdmin);
	await lockInvoice(tx, current.invoiceId);
	const now = new Date();
	const sourceRecordId = await createSalaryAdvanceForOffset(tx, current, input.effectiveDate);

	const [changed] = await tx
		.update(payments)
		.set({
			status: "confirmed",
			effectiveDate: input.effectiveDate,
			confirmedById: input.actorId,
			confirmedAt: now,
			sourceRecordId,
		})
		.where(
			and(eq(payments.id, input.paymentId), eq(payments.status, "pending")),
		)
		.returning();
	if (!changed) throw new Error("Payment is no longer pending");

	await creditWalletForPayment(tx, changed, input.actorId);
	await earnCommissionForPayment(tx, changed, input.actorId);
	await recalculateInvoiceSettlement(tx, changed.invoiceId, {
		actorId: input.actorId,
		sourcePaymentId: changed.id,
	});
	await recordInvoiceTimelineEvent(
		{
			invoiceId: changed.invoiceId,
			eventType: "payment",
			title: approvedPaymentTitle(changed),
			metadata: { paymentId: changed.id, method: changed.method },
			actorId: input.actorId,
			eventDate: input.effectiveDate,
		},
		tx,
	);
	return changed;
}

export async function resolvePendingPayment(
	tx: SalesTransaction,
	input: ResolvePaymentInput,
): Promise<PaymentRecord> {
	const reason = cleanOptional(input.reason);
	if (!reason) throw new Error("Resolution reason is required");
	if (input.paymentDueDate) {
		assertValidDate(input.paymentDueDate, "Payment Due Date");
	}

	const current = await findPaymentOrThrow(tx, input.paymentId);
	assertNotOwnPayment(current, input.actorId, input.actorIsSuperAdmin);
	await lockInvoice(tx, current.invoiceId);
	if (input.resolution === "returned" && current.method !== "cheque") {
		throw new Error("Only a cheque can be marked Cheque Returned");
	}

	const now = new Date();
	const [changed] = await tx
		.update(payments)
		.set({
			status: input.resolution,
			resolvedById: input.actorId,
			resolvedAt: now,
			resolutionReason: reason,
		})
		.where(
			and(eq(payments.id, input.paymentId), eq(payments.status, "pending")),
		)
		.returning();
	if (!changed) throw new Error("Payment is no longer pending");

	// Store credit set aside for a rejected payment goes back to the customer.
	if (changed.method === "customer_credit") {
		await restoreCustomerCreditForReversedPayment(tx, {
			paymentId: changed.id,
			invoiceId: changed.invoiceId,
			customerId: changed.customerId,
			performedById: input.actorId,
			reason,
		});
	}

	if (input.paymentDueDate) {
		await tx
			.update(invoices)
			.set({ paymentDueDate: input.paymentDueDate })
			.where(eq(invoices.id, changed.invoiceId));
	}
	await recalculateInvoiceSettlement(tx, changed.invoiceId, {
		actorId: input.actorId,
		reason,
	});

	await recordInvoiceTimelineEvent(
		{
			invoiceId: changed.invoiceId,
			eventType: "payment",
			title:
				input.resolution === "returned"
					? `Cheque Returned: PKR ${changed.amount}`
					: `Payment rejected: PKR ${changed.amount}`,
			description:
				input.resolution === "returned"
					? `Bank did not clear this cheque. ${reason}`
					: reason,
			metadata: {
				paymentId: changed.id,
				resolution: input.resolution,
				reason,
			},
			actorId: input.actorId,
		},
		tx,
	);
	return changed;
}

export async function reverseConfirmedPayment(
	tx: SalesTransaction,
	input: ReversePaymentInput,
): Promise<PaymentRecord> {
	assertValidDate(input.effectiveDate, "Reversal date");
	const reason = cleanOptional(input.reason);
	if (!reason) throw new Error("Reversal reason is required");
	if (input.paymentDueDate) {
		assertValidDate(input.paymentDueDate, "Payment Due Date");
	}

	const current = await findPaymentOrThrow(tx, input.paymentId);
	if (
		current.sourceRecordId?.startsWith(LEDGER_ADJUSTMENT_PAYMENT_PREFIX) &&
		!input.fromLedgerAdjustment
	) {
		throw new Error(
			"This store credit was used by a ledger adjustment. Edit or delete the adjustment instead.",
		);
	}
	if (current.method === "expense_offset") {
		throw new Error(
			"Expense offsets must be reversed from the linked expense workflow",
		);
	}
	const invoice = await lockInvoice(tx, current.invoiceId);
	const now = new Date();
	const [changed] = await tx
		.update(payments)
		.set({
			status: "reversed",
			resolvedById: input.actorId,
			resolvedAt: now,
			resolutionReason: reason,
		})
		.where(
			and(eq(payments.id, input.paymentId), eq(payments.status, "confirmed")),
		)
		.returning();
	if (!changed) throw new Error("Payment is no longer confirmed");
	await reverseCommissionForPayment(tx, {
		paymentId: changed.id,
		bearer: input.commissionBearer ?? "booker",
		actorId: input.actorId,
		date: input.effectiveDate,
		reason,
	});

	if (changed.method === "customer_credit") {
		await restoreCustomerCreditForReversedPayment(tx, {
			paymentId: changed.id,
			invoiceId: changed.invoiceId,
			customerId: changed.customerId,
			performedById: input.actorId,
			reason,
		});
	} else if (changed.method !== "expense_offset") {
		const originalMovement = await tx.query.transactions.findFirst({
			where: and(
				eq(transactions.referenceId, changed.id),
				eq(transactions.source, "Customer Payment"),
				eq(transactions.type, "credit"),
			),
		});
		if (!originalMovement) {
			throw new Error("Original wallet payment movement was not found");
		}

		await tx
			.update(wallets)
			.set({ balance: sql`${wallets.balance} - ${changed.amount}` })
			.where(eq(wallets.id, originalMovement.walletId));
		await tx.insert(transactions).values({
			id: createId(),
			walletId: originalMovement.walletId,
			type: "debit",
			amount: changed.amount,
			source: "Customer Payment Reversal",
			referenceId: changed.id,
			effectiveDate: input.effectiveDate,
			reversalOfTransactionId: originalMovement.id,
			performedById: input.actorId,
		});

		const previousExcess = roundMoney(invoice.excessCreditedAmount ?? 0);
		const reopenPortion = roundMoney(
			Math.max(0, roundMoney(changed.amount) - previousExcess),
		);
		await reclaimInvoiceReturnCreditForPaymentReversal(tx, {
			invoiceId: changed.invoiceId,
			customerId: changed.customerId,
			reopenNeeded: reopenPortion,
			performedById: input.actorId,
		});
	}

	if (input.paymentDueDate) {
		await tx
			.update(invoices)
			.set({ paymentDueDate: input.paymentDueDate })
			.where(eq(invoices.id, changed.invoiceId));
	}
	await recalculateInvoiceSettlement(tx, changed.invoiceId, {
		actorId: input.actorId,
		reason,
	});

	await recordInvoiceTimelineEvent(
		{
			invoiceId: changed.invoiceId,
			eventType: "payment",
			title: `Payment reversed: PKR ${changed.amount}`,
			description: reason,
			metadata: { paymentId: changed.id, reason },
			actorId: input.actorId,
			eventDate: input.effectiveDate,
		},
		tx,
	);
	return changed;
}
