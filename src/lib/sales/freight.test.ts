import { describe, expect, it } from "vitest";
import {
	freightPaymentSourceId,
	invoiceFreightTotals,
	isFreightDeductedCustomer,
	isFreightPayment,
} from "./freight";
import { calculatePaymentBreakdown } from "@/components/sales/create-invoice-form/payment-rows-field";

describe("invoice freight", () => {
	it("keeps distributor freight out of the total and counts it as paid", () => {
		// Goods 100,000, freight 10,000: total stays 100,000, balance due 90,000.
		expect(
			invoiceFreightTotals({ netAmount: 100000, freight: 10000, freightDeducted: true }),
		).toEqual({ invoiceTotal: 100000, freightPaid: 10000 });
	});

	it("adds freight on top for other customers and older invoices", () => {
		expect(
			invoiceFreightTotals({ netAmount: 100000, freight: 10000, freightDeducted: false }),
		).toEqual({ invoiceTotal: 110000, freightPaid: 0 });
	});

	it("applies the deduction to distributors only", () => {
		expect(isFreightDeductedCustomer("distributor")).toBe(true);
		expect(isFreightDeductedCustomer("retailer")).toBe(false);
		expect(isFreightDeductedCustomer("wholesaler")).toBe(false);
		expect(isFreightDeductedCustomer(undefined)).toBe(false);
	});

	it("recognises the Transport payment and gives one identity per invoice", () => {
		expect(isFreightPayment({ method: "expense_offset", expenseType: "transport" })).toBe(true);
		expect(isFreightPayment({ method: "expense_offset", expenseType: "salesman_salary" })).toBe(false);
		expect(isFreightPayment({ method: "cash", expenseType: "transport" })).toBe(false);
		expect(freightPaymentSourceId("inv1")).toBe("invoice-freight:inv1");
	});

	it("form breakdown counts new freight as paid before any payment row exists", () => {
		const breakdown = calculatePaymentBreakdown(100000, [], 10000);
		expect(breakdown).toMatchObject({
			invoiceTotal: 100000,
			paidAmount: 10000,
			outstandingAmount: 90000,
			payLaterAmount: 90000,
			overAllocatedAmount: 0,
		});
	});
});
