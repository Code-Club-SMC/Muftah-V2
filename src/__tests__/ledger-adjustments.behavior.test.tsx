import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adjustmentVoucherHtml, AdjustmentVoucherPrintDialog } from "@/components/sales/adjustment-voucher-print-dialog";
import { LedgerAdjustmentFormDialog } from "@/components/sales/ledger-adjustment-form-dialog";
import { LedgerAdjustmentsPanel } from "@/components/sales/ledger-adjustments-panel";
import { LedgerAdjustmentApprovalsCard } from "@/components/finance/ledger-adjustment-approvals-card";

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  edit: vi.fn(),
  remove: vi.fn(),
  list: vi.fn(),
  voucher: vi.fn(),
  waiting: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
  viewer: { user: { id: "approver" }, permissions: ["finance.payments.verify"] as string[] },
}));

vi.mock("@/server-functions/sales/ledger-adjustments-fn", () => ({
  recordLedgerAdjustmentFn: mocks.record,
  editLedgerAdjustmentFn: mocks.edit,
  deleteLedgerAdjustmentFn: mocks.remove,
  listCustomerLedgerAdjustmentsFn: mocks.list,
  getLedgerAdjustmentVoucherFn: mocks.voucher,
}));
vi.mock("@/server-functions/finance/ledger-adjustment-approvals-fn", () => ({
  listWaitingLedgerAdjustmentsFn: mocks.waiting,
  approveLedgerAdjustmentFn: mocks.approve,
  rejectLedgerAdjustmentFn: mocks.reject,
}));
vi.mock("@/hooks/use-viewer-access", () => ({ useViewerAccess: () => ({ data: mocks.viewer }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const base = {
  customerId: "dist-1",
  amount: "5000.00",
  adjustmentDate: "2026-12-05",
  openAmount: "0.00",
  creditLotId: null,
  recordedById: "clerk",
  recordedAt: new Date("2026-12-05T06:00:00Z"),
  lastEditedById: null,
  lastEditedAt: null,
  reviewedById: null,
  reviewedAt: null,
  rejectionReason: null,
  deletedById: null,
  deletedAt: null,
  deleteReason: null,
  recordedBy: { id: "clerk", name: "Clerk" },
  reviewedBy: null,
};
const waitingDebit = { ...base, id: "a1", number: "ADJ-0001", direction: "debit", reason: "Old balance", status: "waiting" };
const rejectedCredit = {
  ...base, id: "a2", number: "ADJ-0002", direction: "credit", amount: "700.00", reason: "Dispute", status: "rejected",
  reviewedById: "approver", reviewedAt: new Date(), reviewedBy: { id: "approver", name: "Approver" }, rejectionReason: "Wrong amount",
};
const approvedCredit = { ...base, id: "a3", number: "ADJ-0003", direction: "credit", amount: "1200.00", reason: "Write-off", status: "approved" };

let client: QueryClient;
const wrap = (node: ReactNode) => render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.viewer = { user: { id: "approver" }, permissions: ["finance.payments.verify"] };
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: true, media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("add adjustment form", () => {
  it("sends a credit with amount, date and reason, and closes", async () => {
    mocks.record.mockResolvedValue({ ...waitingDebit, number: "ADJ-0009" });
    const onOpenChange = vi.fn();
    wrap(<LedgerAdjustmentFormDialog open onOpenChange={onOpenChange} customerId="dist-1" />);
    fireEvent.click(screen.getByLabelText(/Credit/));
    fireEvent.change(screen.getByLabelText("Amount (Rs)"), { target: { value: "2500.50" } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-10" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "  Settled dispute " } });
    fireEvent.click(screen.getByRole("button", { name: "Add adjustment" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.record.mock.calls[0][0]).toEqual({
      data: {
        customerId: "dist-1",
        fields: { direction: "credit", amount: 2500.5, adjustmentDate: "2026-12-10", reason: "Settled dispute" },
      },
    });
  });

  it("refuses a missing reason or a bad amount without calling the server", async () => {
    wrap(<LedgerAdjustmentFormDialog open onOpenChange={vi.fn()} customerId="dist-1" />);
    fireEvent.change(screen.getByLabelText("Amount (Rs)"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Add adjustment" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Amount must be more than 0");
    fireEvent.change(screen.getByLabelText("Amount (Rs)"), { target: { value: "10.555" } });
    fireEvent.click(screen.getByRole("button", { name: "Add adjustment" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Amount can have at most two decimals");
    fireEvent.change(screen.getByLabelText("Amount (Rs)"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Add adjustment" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Reason is required");
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("edits an approved adjustment and says it goes back for approval", async () => {
    mocks.edit.mockResolvedValue(approvedCredit);
    wrap(<LedgerAdjustmentFormDialog open onOpenChange={vi.fn()} customerId="dist-1" adjustment={approvedCredit as any} />);
    expect(screen.getByText(/Saving undoes what it did to the balance/)).toBeTruthy();
    expect((screen.getByLabelText("Amount (Rs)") as HTMLInputElement).value).toBe("1200");
    fireEvent.change(screen.getByLabelText("Amount (Rs)"), { target: { value: "1000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and send for approval" }));
    await waitFor(() => expect(mocks.edit).toHaveBeenCalled());
    expect(mocks.edit.mock.calls[0][0].data).toMatchObject({ adjustmentId: "a3", fields: { direction: "credit", amount: 1000 } });
  });
});

describe("adjustments on the ledger page", () => {
  it("lists waiting and rejected apart from approved, with the rejection reason", async () => {
    mocks.list.mockResolvedValue([waitingDebit, rejectedCredit, approvedCredit]);
    wrap(<LedgerAdjustmentsPanel customerId="dist-1" canManage />);
    const pendingSection = (await screen.findByText("Waiting or rejected")).closest("section")!;
    expect(within(pendingSection).getByText("ADJ-0001")).toBeTruthy();
    expect(within(pendingSection).getByText("ADJ-0002")).toBeTruthy();
    expect(within(pendingSection).getByText(/Wrong amount/)).toBeTruthy();
    const approvedSection = screen.getByText("Approved", { selector: "p" }).closest("section")!;
    expect(within(approvedSection).getByText("ADJ-0003")).toBeTruthy();
  });

  it("hides edit, delete and print without the permission", async () => {
    mocks.list.mockResolvedValue([waitingDebit]);
    wrap(<LedgerAdjustmentsPanel customerId="dist-1" canManage={false} />);
    await screen.findByText("ADJ-0001");
    expect(screen.queryByRole("button", { name: /Edit|Delete|Print/ })).toBeNull();
  });

  it("deletes only with a reason", async () => {
    mocks.list.mockResolvedValue([approvedCredit]);
    mocks.remove.mockResolvedValue({ ...approvedCredit, status: "deleted" });
    wrap(<LedgerAdjustmentsPanel customerId="dist-1" canManage />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Everything it did to the balance is undone/)).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Wrong distributor" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.remove).toHaveBeenCalled());
    expect(mocks.remove.mock.calls[0][0]).toEqual({ data: { adjustmentId: "a3", reason: "Wrong distributor" } });
  });
});

describe("Income Approvals ledger adjustments section", () => {
  const waiting = [
    { ...waitingDebit, customer: { id: "dist-1", name: "Inayat Khan", accountNumber: 1 } },
    { ...rejectedCredit, id: "a4", number: "ADJ-0004", status: "waiting", recordedById: "approver", reviewedById: null, rejectionReason: null, customer: { id: "dist-1", name: "Inayat Khan", accountNumber: 1 } },
  ];

  it("approves someone else's adjustment and blocks your own", async () => {
    mocks.waiting.mockResolvedValue(waiting);
    mocks.approve.mockResolvedValue({ ...waitingDebit, status: "approved" });
    wrap(<LedgerAdjustmentApprovalsCard />);
    const own = (await screen.findByText("ADJ-0004")).closest("tr")!;
    expect(within(own).getByText("You recorded this")).toBeTruthy();
    expect(within(own).queryByRole("button", { name: "Approve" })).toBeNull();
    const other = screen.getByText("ADJ-0001").closest("tr")!;
    expect(within(other).getByText("Account No 1")).toBeTruthy();
    fireEvent.click(within(other).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(mocks.approve).toHaveBeenCalled());
    expect(mocks.approve.mock.calls[0][0]).toEqual({ data: { adjustmentId: "a1" } });
  });

  it("lets a super admin approve their own", async () => {
    mocks.viewer = { user: { id: "approver" }, permissions: ["*"] };
    mocks.waiting.mockResolvedValue(waiting);
    wrap(<LedgerAdjustmentApprovalsCard />);
    const own = (await screen.findByText("ADJ-0004")).closest("tr")!;
    expect(within(own).getByRole("button", { name: "Approve" })).toBeTruthy();
  });

  it("rejects only with a reason", async () => {
    mocks.waiting.mockResolvedValue(waiting);
    mocks.reject.mockResolvedValue({ ...waitingDebit, status: "rejected" });
    wrap(<LedgerAdjustmentApprovalsCard />);
    const row = (await screen.findByText("ADJ-0001")).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Reject" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "No proof" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.reject).toHaveBeenCalled());
    expect(mocks.reject.mock.calls[0][0]).toEqual({ data: { adjustmentId: "a1", reason: "No proof" } });
  });
});

describe("adjustment voucher", () => {
  const voucher = {
    ...approvedCredit,
    reviewedById: "approver",
    reviewedAt: new Date("2026-12-06T06:00:00Z"),
    reviewedBy: { id: "approver", name: "Approver" },
    customer: { id: "dist-1", name: "Al Mudasser Trader", city: "Mardan", accountNumber: 12 },
    balances: { before: 3000, after: 1800 },
  };

  it("shows number, distributor, account number, side, amount in words, people and balances", () => {
    const doc = new DOMParser().parseFromString(adjustmentVoucherHtml(voucher as any), "text/html");
    const text = doc.body.textContent ?? "";
    expect(text).toContain("LEDGER ADJUSTMENT VOUCHER");
    expect(text).toContain("ADJ-0003");
    expect(text).toContain("Al Mudasser Trader - Mardan");
    expect(text).toMatch(/Account No\s*12/);
    expect(text).toContain("Credit (owes less)");
    expect(text).toContain("One Thousand Two Hundred Rupees Only");
    expect(text).toContain("Write-off");
    expect(text).toMatch(/Recorded by\s*Clerk/);
    expect(text).toMatch(/Approved by\s*Approver/);
    expect(text).toMatch(/Balance before\s*Rs/);
    expect(text).not.toContain("Not approved");
  });

  it("marks a waiting voucher as not approved and leaves balances out", () => {
    const doc = new DOMParser().parseFromString(
      adjustmentVoucherHtml({ ...voucher, status: "waiting", reviewedBy: null, reviewedAt: null, balances: null } as any),
      "text/html",
    );
    expect(doc.querySelector(".stamp")?.textContent).toBe("Not approved");
    expect(doc.querySelector(".watermark")?.textContent).toBe("NOT APPROVED");
    expect(doc.body.textContent).not.toContain("Balance before");
  });

  it("prints from the dialog", async () => {
    mocks.voucher.mockResolvedValue(voucher);
    let html = "";
    vi.spyOn(window, "open").mockReturnValue({ document: { write: (value: string) => { html = value; }, close: vi.fn() } } as any);
    wrap(<AdjustmentVoucherPrintDialog open onOpenChange={vi.fn()} adjustmentId="a3" />);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Print voucher" })); });
    expect(mocks.voucher.mock.calls[0][0]).toEqual({ data: { adjustmentId: "a3" } });
    expect(html).toContain("ADJ-0003");
  });
});
