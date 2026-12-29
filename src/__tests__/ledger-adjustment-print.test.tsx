import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LedgerPrintExport } from "@/components/sales/ledger-print-export";
import type { LedgerEntry, LedgerSummary } from "@/lib/ledger-types";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/dropdown-menu", () => {
  const wrap = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: wrap,
    DropdownMenuContent: wrap,
    DropdownMenuLabel: wrap,
    DropdownMenuSeparator: () => null,
    DropdownMenuTrigger: wrap,
    DropdownMenuItem: ({ children, onClick, disabled }: any) => (
      <button onClick={onClick} disabled={disabled}>
        {children}
      </button>
    ),
  };
});

const entries: LedgerEntry[] = [
  { type: "adjustment", id: "a1", date: new Date("2026-03-05"), number: "ADJ-0001", direction: "debit", amount: 5000, reason: "Old balance", runningBalance: 5000 },
  { type: "adjustment", id: "a2", date: new Date("2026-03-06"), number: "ADJ-0002", direction: "credit", amount: 2000, reason: "Settled dispute", runningBalance: 3000 },
];
const summary: LedgerSummary = {
  openingBalance: 0, closingBalance: 3000, periodTotalSales: 0, periodPayments: 0, periodReturns: 0, periodTotalProfit: 0,
  invoiceCount: 0, paymentCount: 0, periodAdjustmentDebits: 5000, periodAdjustmentCredits: 2000, adjustmentCount: 2,
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function printHtml(customerInfo: { name: string; accountNumber?: number | null }) {
  let html = "";
  const printWindow = { document: { write: (value: string) => { html = value; }, close: vi.fn() }, focus: vi.fn(), print: vi.fn(), close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(printWindow as any);
  render(<LedgerPrintExport title="Distributor Ledger" entries={entries} summary={summary} customerInfo={customerInfo} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Print" })); });
  return new DOMParser().parseFromString(html, "text/html");
}

describe("ledger adjustments in the ledger print and export", () => {
  it("prints each adjustment with its number, side and reason, in the column that matches its effect", async () => {
    const doc = await printHtml({ name: "Trader 42", accountNumber: 12 });
    const rows = [...doc.querySelectorAll("tbody > tr")];
    const debit = rows.find((row) => row.textContent?.includes("ADJ-0001"))!;
    const credit = rows.find((row) => row.textContent?.includes("ADJ-0002"))!;
    expect(debit.textContent).toContain("Adjustment (Debit, owes more)");
    expect(debit.textContent).toContain("Old balance");
    // Client format: what raises the balance goes in the Credit column, like an invoice.
    expect(debit.children[3].textContent).toBe("0.00");
    expect(debit.children[4].textContent).toContain("5,000.00");
    expect(credit.children[3].textContent).toContain("2,000.00");
    expect(credit.children[4].textContent).toBe("0.00");
    expect(doc.body.textContent).toContain("Adjustments in this period");
  });

  it("shows the stored account number, and nothing made up when there is none", async () => {
    const numbered = await printHtml({ name: "Trader 42", accountNumber: 12 });
    expect(numbered.body.textContent).toMatch(/Account No:\s*12\b/);
    cleanup();
    const blank = await printHtml({ name: "Trader 42", accountNumber: null });
    expect(blank.body.textContent).not.toContain("42 ");
    expect(blank.body.textContent).not.toContain("334000409");
    expect(blank.body.textContent).toMatch(/Account No:\s*Title:/);
  });

  it("exports adjustment lines and period adjustment totals in the CSV", async () => {
    let captured: Blob | undefined;
    vi.stubGlobal("URL", { createObjectURL: (blob: Blob) => { captured = blob; return "blob:test"; }, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<LedgerPrintExport title="Distributor Ledger" entries={entries} summary={summary} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Download CSV" })); });
    const text = await new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(captured!); });
    expect(text).toContain('"ADJ-0001","Adjustment (Debit, owes more) - Old balance","","5000"');
    expect(text).toContain('"ADJ-0002","Adjustment (Credit, owes less) - Settled dispute","2000",""');
    expect(text).toContain("Adjustment debits in period:");
    expect(text).toContain("Adjustment credits in period:");
  });
});
