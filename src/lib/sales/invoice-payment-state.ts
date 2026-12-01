const DAY_MS = 24 * 60 * 60 * 1000;

/** Paid, Overdue, Partly paid or Unpaid, from the saved amounts and due date. */
export function invoicePaymentState(invoice: any) {
  const outstanding = Number(invoice.outstandingAmount) || 0;
  const paid = Number(invoice.paidAmount) || 0;
  const due = invoice.paymentDueDate ? new Date(invoice.paymentDueDate) : null;
  const daysLate = due && outstanding > 0 ? Math.floor((Date.now() - due.getTime()) / DAY_MS) : 0;
  if (outstanding <= 0) return { label: "Paid", overdue: false, due, daysLate: 0, outstanding };
  if (due && due.getTime() < Date.now()) return { label: "Overdue", overdue: true, due, daysLate, outstanding };
  return { label: paid > 0 ? "Partly paid" : "Unpaid", overdue: false, due, daysLate: 0, outstanding };
}
