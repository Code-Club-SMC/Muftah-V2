/**
 * Freight on invoices.
 *
 * Distributor invoices: the distributor pays the transporter on our behalf. The
 * freight stays out of the invoice total and is recorded, when the invoice is
 * created, as a Transport payment that lowers what the distributor still owes.
 * Example: goods 100,000, freight 10,000. Invoice total 100,000, balance 90,000.
 *
 * Other customers keep the older rule: freight is added on top of the total.
 * Example: goods 100,000, freight 10,000. Invoice total 110,000.
 *
 * Shared by the online form, the offline desk, the server and the print.
 */

/** Expense type stored on the Transport payment. */
export const FREIGHT_EXPENSE_TYPE = "transport";

export function isFreightDeductedCustomer(customerType: string | null | undefined): boolean {
	return customerType === "distributor";
}

/** Payment identity for an invoice's Transport payment. One per invoice. */
export function freightPaymentSourceId(invoiceId: string): string {
	return `invoice-freight:${invoiceId}`;
}

export function isFreightPayment(payment: {
	method: string;
	expenseType?: string | null;
}): boolean {
	return payment.method === "expense_offset" && payment.expenseType === FREIGHT_EXPENSE_TYPE;
}

function round(value: number): number {
	return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Invoice total and the freight that counts as paid.
 * `netAmount` is the goods after discount.
 */
export function invoiceFreightTotals(input: {
	netAmount: number;
	freight: number;
	freightDeducted: boolean;
}): { invoiceTotal: number; freightPaid: number } {
	const freight = round(Math.max(0, input.freight || 0));
	if (input.freightDeducted) {
		return { invoiceTotal: round(input.netAmount), freightPaid: freight };
	}
	return { invoiceTotal: round(input.netAmount + freight), freightPaid: 0 };
}
