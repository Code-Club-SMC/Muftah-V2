import { FREIGHT_EXPENSE_TYPE } from "@/lib/sales/freight";

export const SALESMAN_SALARY_EXPENSE_TYPE = "salesman_salary";

/**
 * What a ledger payment line says it was, inside "Payment (...)".
 * A digital payment names its provider. A cost the distributor paid for us says what it was:
 * "Salesman salary paid by distributor · Ali Khan" or "Transport · freight paid by distributor".
 * Anything else shows its method, e.g. "bank transfer".
 */
export function ledgerPaymentMethodLabel(payment: {
  method: string;
  notes?: string | null;
  expenseType?: string | null;
  expenseEmployeeName?: string | null;
}): string {
  const provider = payment.notes?.match(/^\[(.*?)\]/)?.[1];
  if (provider) return provider;
  if (payment.method === "expense_offset") {
    if (payment.expenseType === FREIGHT_EXPENSE_TYPE) return "Transport · freight paid by distributor";
    if (payment.expenseType === SALESMAN_SALARY_EXPENSE_TYPE) {
      return payment.expenseEmployeeName
        ? `Salesman salary paid by distributor · ${payment.expenseEmployeeName}`
        : "Salesman salary paid by distributor";
    }
    const kind = payment.expenseType?.replaceAll("_", " ").trim();
    return kind ? `Expense paid by distributor · ${kind}` : "Expense paid by distributor";
  }
  return payment.method.replaceAll("_", " ");
}
