import { sql } from "drizzle-orm";
import type { SalesTransaction } from "./invoice-number.server";

/**
 * Distributor invoice numbers printed on the distributor invoice.
 *
 * - P.V No: each distributor's own running number (1, 2, 3 ...). Never resets.
 * - M.Bill No: running number of all distributor invoices in one FBR fiscal
 *   year (1 July to 30 June, Pakistan time). Starts again at 1 every 1 July.
 *
 * Numbers follow the order invoices were created. Any invoice in scope that
 * has no number yet (new invoices, and invoices made before these numbers
 * existed) is numbered after the highest number already given, so the first
 * call for a distributor or a year also numbers its older invoices in order.
 *
 * Invoice dates are stored as UTC wall-clock time, so Pakistan time is +5 hours.
 * The fiscal year is the calendar year it starts in: July 2026 - June 2027 is 2026.
 */
export const fiscalYearSql = sql`extract(year from (invoices.date + interval '5 hours' - interval '6 months'))::int`;

async function lock(tx: SalesTransaction, key: string) {
	await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}

/** Number a distributor's invoices that have no P.V No yet. */
export async function numberDistributorPvInvoices(
	tx: SalesTransaction,
	customerId: string,
) {
	await lock(tx, `invoice-pv:${customerId}`);
	await tx.execute(sql`
		with base as (
			select coalesce(max(pv_number), 0) as last from invoices where customer_id = ${customerId}
		),
		ranked as (
			select id, row_number() over (order by created_at, s_no) as rn
			from invoices
			where customer_id = ${customerId} and pv_number is null
		)
		update invoices
		set pv_number = base.last + ranked.rn
		from ranked, base
		where invoices.id = ranked.id
	`);
}

/** Number one fiscal year's distributor invoices that have no M.Bill No yet. */
export async function numberFiscalYearMBillInvoices(
	tx: SalesTransaction,
	fiscalYear: number,
) {
	await lock(tx, `invoice-m-bill:${fiscalYear}`);
	await tx.execute(sql`
		with base as (
			select coalesce(max(m_bill_number), 0) as last
			from invoices where m_bill_fiscal_year = ${fiscalYear}
		),
		ranked as (
			select invoices.id, row_number() over (order by invoices.created_at, invoices.s_no) as rn
			from invoices
			join customers on customers.id = invoices.customer_id
			where customers.customer_type = 'distributor'
				and invoices.m_bill_number is null
				and ${fiscalYearSql} = ${fiscalYear}
		)
		update invoices
		set m_bill_number = base.last + ranked.rn, m_bill_fiscal_year = ${fiscalYear}
		from ranked, base
		where invoices.id = ranked.id
	`);
}

/** Give a just-created invoice its P.V No and M.Bill No if it is a distributor invoice. */
export async function assignDistributorBillNumbers(
	tx: SalesTransaction,
	invoiceId: string,
) {
	const result = await tx.execute(sql`
		select invoices.customer_id as "customerId", ${fiscalYearSql} as "fiscalYear"
		from invoices
		join customers on customers.id = invoices.customer_id
		where invoices.id = ${invoiceId} and customers.customer_type = 'distributor'
	`);
	const row = result.rows[0] as { customerId: string; fiscalYear: number } | undefined;
	if (!row) return;

	await numberDistributorPvInvoices(tx, row.customerId);
	await numberFiscalYearMBillInvoices(tx, Number(row.fiscalYear));
}
