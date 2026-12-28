import { createServerFn } from "@tanstack/react-start";
import { count, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { payments } from "@/db/schemas/sales-erp-schema";
import {
	requirePaymentReversalMiddleware,
	requirePaymentVerificationMiddleware,
} from "@/lib/middlewares";
import {
	confirmPendingPayment,
	resolvePendingPayment,
	reverseConfirmedPayment,
	type SalesTransaction,
} from "./settlement-service";
import { logActivityQuiet } from "@/lib/activity-logger.server";

const confirmSchema = z.object({
	paymentId: z.string().min(1),
	effectiveDate: z.coerce.date(),
});

const resolveSchema = z.object({
	paymentId: z.string().min(1),
	reason: z.string().trim().min(3).max(500),
	paymentDueDate: z.coerce.date().optional(),
});

const reverseSchema = resolveSchema.extend({
	effectiveDate: z.coerce.date(),
	commissionBearer: z.enum(["booker", "company"]).default("booker"),
});

type Method = (typeof payments.$inferSelect)["method"];

async function requirePaymentMethod(
	tx: SalesTransaction,
	paymentId: string,
	method: Method | Method[],
): Promise<void> {
	const allowed = Array.isArray(method) ? method : [method];
	const payment = await tx.query.payments.findFirst({
		where: eq(payments.id, paymentId),
		columns: { method: true },
	});
	if (!payment) throw new Error("Payment not found");
	if (!allowed.includes(payment.method)) {
		throw new Error(
			method === "cheque"
				? "This action requires a cheque payment"
				: method === "bank_transfer"
					? "This action requires a bank transfer payment"
					: "Use the bank transfer or cheque action for this payment",
		);
	}
}

export const getPendingPaymentVerificationFn = createServerFn()
	.middleware([requirePaymentVerificationMiddleware])
	.inputValidator((input: unknown) =>
		z
			.object({
				view: z.enum(["pending", "history"]).default("pending"),
				page: z.number().int().positive().default(1),
				limit: z.number().int().min(1).max(100).default(25),
			})
			.parse(input),
	)
	.handler(async ({ data }) => {
		const { db } = await import("@/db");
		const statusCondition =
			data.view === "pending"
				? eq(payments.status, "pending")
				: ne(payments.status, "pending");
		// Every way of paying an invoice waits here for approval.
		const methodCondition = statusCondition;

		const [rows, totalRows] = await Promise.all([
			db.query.payments.findMany({
				where: methodCondition,
				with: {
					invoice: {
						columns: {
							id: true,
							invoiceNumber: true,
							paymentDueDate: true,
						},
					},
					customer: { columns: { id: true, name: true } },
					wallet: { columns: { id: true, name: true, type: true } },
					recordedBy: { columns: { id: true, name: true } },
				},
				orderBy: [desc(payments.paymentDate), desc(payments.createdAt)],
				limit: data.limit,
				offset: (data.page - 1) * data.limit,
			}),
			db.select({ value: count() }).from(payments).where(methodCondition),
		]);

		const now = Date.now();
		return {
			data: rows.map((payment) => ({
				...payment,
				ageDays: Math.max(
					0,
					Math.floor(
						(now - payment.paymentDate.getTime()) / (24 * 60 * 60 * 1000),
					),
				),
			})),
			total: Number(totalRows[0]?.value ?? 0),
			pageCount: Math.max(
				1,
				Math.ceil(Number(totalRows[0]?.value ?? 0) / data.limit),
			),
		};
	});

export const confirmBankTransferFn = createServerFn()
	.middleware([requirePaymentVerificationMiddleware])
	.inputValidator((input: unknown) => confirmSchema.parse(input))
	.handler(async ({ data, context }) => {
		const { db } = await import("@/db");
		const result = await db.transaction(async (tx) => {
			await requirePaymentMethod(tx, data.paymentId, "bank_transfer");
			return confirmPendingPayment(tx, {
				...data,
				actorId: context.session.user.id,
				actorIsSuperAdmin: context.authContext.permissions.has("*"),
			});
		});

		logActivityQuiet({
			module: "sales",
			action: "confirmed",
			entityType: "payment",
			entityId: data.paymentId,
			actorId: context.authContext.session.user.id,
			actorName: context.authContext.session.user.name,
			description: `Confirmed bank transfer payment`,
		});

		return result;
	});

export const clearChequeFn = createServerFn()
	.middleware([requirePaymentVerificationMiddleware])
	.inputValidator((input: unknown) => confirmSchema.parse(input))
	.handler(async ({ data, context }) => {
		const { db } = await import("@/db");
		const result = await db.transaction(async (tx) => {
			await requirePaymentMethod(tx, data.paymentId, "cheque");
			return confirmPendingPayment(tx, {
				...data,
				actorId: context.session.user.id,
				actorIsSuperAdmin: context.authContext.permissions.has("*"),
			});
		});

		logActivityQuiet({
			module: "sales",
			action: "cleared",
			entityType: "payment",
			entityId: data.paymentId,
			actorId: context.authContext.session.user.id,
			actorName: context.authContext.session.user.name,
			description: `Cleared cheque payment`,
		});

		return result;
	});

export const returnChequeFn = createServerFn()
	.middleware([requirePaymentVerificationMiddleware])
	.inputValidator((input: unknown) => resolveSchema.parse(input))
	.handler(async ({ data, context }) => {
		const { db } = await import("@/db");
		return db.transaction(async (tx) => {
			await requirePaymentMethod(tx, data.paymentId, "cheque");
			return resolvePendingPayment(tx, {
				...data,
				actorId: context.session.user.id,
				actorIsSuperAdmin: context.authContext.permissions.has("*"),
				resolution: "returned",
			});
		});
	});

export const cancelBankTransferFn = createServerFn()
	.middleware([requirePaymentVerificationMiddleware])
	.inputValidator((input: unknown) => resolveSchema.parse(input))
	.handler(async ({ data, context }) => {
		const { db } = await import("@/db");
		return db.transaction(async (tx) => {
			await requirePaymentMethod(tx, data.paymentId, "bank_transfer");
			return resolvePendingPayment(tx, {
				...data,
				actorId: context.session.user.id,
				actorIsSuperAdmin: context.authContext.permissions.has("*"),
				resolution: "cancelled",
			});
		});
	});

/** Approve a waiting cash payment, expense offset or use of store credit. */
export const approvePaymentFn = createServerFn()
	.middleware([requirePaymentVerificationMiddleware])
	.inputValidator((input: unknown) => confirmSchema.parse(input))
	.handler(async ({ data, context }) => {
		const { db } = await import("@/db");
		const result = await db.transaction(async (tx) => {
			await requirePaymentMethod(tx, data.paymentId, ["cash", "expense_offset", "customer_credit"]);
			return confirmPendingPayment(tx, {
				...data,
				actorId: context.session.user.id,
				actorIsSuperAdmin: context.authContext.permissions.has("*"),
			});
		});

		logActivityQuiet({
			module: "sales",
			action: "confirmed",
			entityType: "payment",
			entityId: data.paymentId,
			actorId: context.authContext.session.user.id,
			actorName: context.authContext.session.user.name,
			description: `Approved ${result.method.replace("_", " ")} payment of PKR ${result.amount}`,
		});

		return result;
	});

/** Reject a waiting cash payment, expense offset or use of store credit: nothing is counted. */
export const rejectPaymentFn = createServerFn()
	.middleware([requirePaymentVerificationMiddleware])
	.inputValidator((input: unknown) => resolveSchema.parse(input))
	.handler(async ({ data, context }) => {
		const { db } = await import("@/db");
		return db.transaction(async (tx) => {
			await requirePaymentMethod(tx, data.paymentId, ["cash", "expense_offset", "customer_credit"]);
			return resolvePendingPayment(tx, {
				...data,
				actorId: context.session.user.id,
				actorIsSuperAdmin: context.authContext.permissions.has("*"),
				resolution: "cancelled",
			});
		});
	});

export const reversePaymentFn = createServerFn()
	.middleware([requirePaymentReversalMiddleware])
	.inputValidator((input: unknown) => reverseSchema.parse(input))
	.handler(async ({ data, context }) => {
		const { db } = await import("@/db");
		const result = await db.transaction((tx) =>
			reverseConfirmedPayment(tx, {
				...data,
				actorId: context.session.user.id,
			}),
		);

		logActivityQuiet({
			module: "sales",
			action: "reversed",
			entityType: "payment",
			entityId: data.paymentId,
			actorId: context.authContext.session.user.id,
			actorName: context.authContext.session.user.name,
			description: `Reversed payment${data.commissionBearer === "company" ? " (company bears the booker's commission)" : ""}`,
		});

		return result;
	});

export const getPaymentCommissionFn = createServerFn()
	.middleware([requirePaymentReversalMiddleware])
	.inputValidator((input: unknown) =>
		z.object({ paymentId: z.string().min(1) }).parse(input),
	)
	.handler(async ({ data }) => {
		const { db } = await import("@/db");
		const { getPaymentCommission } = await import(
			"./recovery-commission-service"
		);
		return getPaymentCommission(
			db as unknown as SalesTransaction,
			data.paymentId,
		);
	});
