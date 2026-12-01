/**
 * One-time backfill: gives distributor invoices made before P.V No and M.Bill No
 * existed their numbers, in the order they were created.
 *
 * - P.V No: per distributor, never resets.
 * - M.Bill No: per FBR fiscal year (July to June), distributor invoices only.
 *
 * Safe to run more than once: only invoices without a number are numbered, after
 * the highest number already given. New invoices are numbered by the app itself.
 * Run it right after deploying, so old invoices are numbered before new ones.
 *
 * Usage:
 *   npx tsx --env-file=.env src/db/backfill-distributor-bill-numbers.ts
 */

import { sql } from "drizzle-orm";
import { db } from "./index";
import {
	fiscalYearSql,
	numberDistributorPvInvoices,
	numberFiscalYearMBillInvoices,
} from "../lib/sales/distributor-bill-numbers.server";

async function main() {
	const customers = await db.execute(sql`
		select distinct invoices.customer_id as "customerId"
		from invoices
		join customers on customers.id = invoices.customer_id
		where customers.customer_type = 'distributor' and invoices.pv_number is null
	`);
	for (const { customerId } of customers.rows as Array<{ customerId: string }>) {
		await db.transaction((tx) => numberDistributorPvInvoices(tx, customerId));
	}

	const years = await db.execute(sql`
		select distinct ${fiscalYearSql} as "fiscalYear"
		from invoices
		join customers on customers.id = invoices.customer_id
		where customers.customer_type = 'distributor' and invoices.m_bill_number is null
		order by 1
	`);
	for (const { fiscalYear } of years.rows as Array<{ fiscalYear: number }>) {
		await db.transaction((tx) => numberFiscalYearMBillInvoices(tx, Number(fiscalYear)));
	}

	console.log(
		`Numbered invoices for ${customers.rows.length} distributor(s) and ${years.rows.length} fiscal year(s).`,
	);
}

main()
	.then(() => process.exit(0))
	.catch((error) => {
		console.error(error);
		process.exit(1);
	});
