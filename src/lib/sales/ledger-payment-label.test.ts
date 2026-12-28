import { describe, expect, it } from "vitest";
import { ledgerPaymentMethodLabel } from "./ledger-payment-label";

describe("ledgerPaymentMethodLabel", () => {
  it("names the salesman when the distributor paid a salary", () => {
    expect(ledgerPaymentMethodLabel({ method: "expense_offset", expenseType: "salesman_salary", expenseEmployeeName: "Ali Khan" }))
      .toBe("Salesman salary paid by distributor · Ali Khan");
  });

  it("still says salary when the salesman is unknown", () => {
    expect(ledgerPaymentMethodLabel({ method: "expense_offset", expenseType: "salesman_salary" }))
      .toBe("Salesman salary paid by distributor");
  });

  it("keeps the freight wording", () => {
    expect(ledgerPaymentMethodLabel({ method: "expense_offset", expenseType: "transport" }))
      .toBe("Transport · freight paid by distributor");
  });

  it("describes other costs the distributor paid", () => {
    expect(ledgerPaymentMethodLabel({ method: "expense_offset", expenseType: "shop_rent" }))
      .toBe("Expense paid by distributor · shop rent");
    expect(ledgerPaymentMethodLabel({ method: "expense_offset" })).toBe("Expense paid by distributor");
  });

  it("names a digital provider, else the method", () => {
    expect(ledgerPaymentMethodLabel({ method: "digital_wallet", notes: "[JazzCash] · paid" })).toBe("JazzCash");
    expect(ledgerPaymentMethodLabel({ method: "bank_transfer", notes: null })).toBe("bank transfer");
  });
});
