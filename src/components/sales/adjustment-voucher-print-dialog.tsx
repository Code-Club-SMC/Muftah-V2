import { format } from "date-fns";
import { AlertCircle, Printer } from "lucide-react";
import { toast } from "sonner";
import { ResponsiveDialog } from "@/components/custom/responsive-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { type LedgerAdjustmentVoucher, useLedgerAdjustmentVoucher } from "@/hooks/sales/use-ledger-adjustments";
import { amountInWords } from "@/lib/amount-in-words";
import { formatPKRPrecise } from "@/lib/currency-format";
import type { LedgerAdjustmentStatus } from "@/lib/sales/ledger-adjustments";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const ADJUSTMENT_STATUS_LABELS: Record<LedgerAdjustmentStatus, string> = {
  waiting: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  deleted: "Deleted",
};

/** Ledger balances read "Cr" when the distributor owes, as on the ledger. */
function balanceLabel(value: number) {
  if (value === 0) return formatPKRPrecise(0);
  return `${formatPKRPrecise(Math.abs(value))} ${value > 0 ? "Cr" : "Dr"}`;
}

function dayLabel(day: string) {
  return format(new Date(`${day}T00:00:00`), "dd MMM yyyy");
}

/** The printable voucher page, in the style of the credit note print. */
export function adjustmentVoucherHtml(voucher: LedgerAdjustmentVoucher): string {
  const amount = Number(voucher.amount);
  const sideLabel = voucher.direction === "debit" ? "Debit (owes more)" : "Credit (owes less)";
  const notApproved = voucher.status !== "approved";
  const row = (label: string, value: string) =>
    `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
  return `<!DOCTYPE html>
<html>
<head>
  <title>Ledger Adjustment ${escapeHtml(voucher.number)}</title>
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; margin: 0; padding: 16px; }
    .company { display: flex; align-items: center; gap: 10px; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 14px; }
    .company .name { font-size: 16px; font-weight: 800; }
    .company .sub { font-size: 11px; color: #475569; }
    .header { display: flex; justify-content: space-between; margin-bottom: 14px; }
    .details { font-size: 12px; margin-top: 10px; }
    .details div { display: flex; justify-content: space-between; gap: 16px; padding: 6px 0; border-bottom: 1px solid #e2e8f0; }
    .details span { color: #475569; }
    .amount { margin-top: 16px; padding: 12px; border: 1px solid #cbd5e1; border-radius: 6px; }
    .amount .figure { font-size: 22px; font-weight: 800; }
    .amount .words { font-size: 12px; color: #334155; margin-top: 4px; }
    .reason { margin-top: 14px; font-size: 12px; white-space: pre-wrap; }
    .stamp { display: inline-block; margin-top: 6px; padding: 4px 10px; border: 2px solid #dc2626; color: #dc2626; font-weight: 800; font-size: 13px; text-transform: uppercase; }
    .watermark { position: fixed; top: 45%; left: 50%; transform: translate(-50%, -50%) rotate(-35deg); font-size: 64px; color: rgba(220, 38, 38, 0.14); font-weight: 800; pointer-events: none; white-space: nowrap; }
    .signatures { display: flex; justify-content: space-between; margin-top: 56px; font-size: 11px; }
    .signatures div { width: 40%; border-top: 1px solid #0f172a; padding-top: 4px; text-align: center; }
  </style>
</head>
<body>
  ${notApproved ? '<div class="watermark">NOT APPROVED</div>' : ""}
  <div class="company">
    <img src="/company-logo.svg" alt="" style="width:44px;height:44px;object-fit:contain;"/>
    <div>
      <div class="name">MUFTAH CHEMICAL PVT LTD</div>
      <div class="sub">Dagi Jadeed, Nowshera, KPK, Pakistan</div>
      <div class="sub">Phone: +92 300 9040816, Email: swash.detergents@gmail.com</div>
    </div>
  </div>
  <div class="header">
    <div>
      <h1 style="margin:0;font-size:22px;">LEDGER ADJUSTMENT VOUCHER</h1>
      <div style="font-size:14px;font-weight:700;margin-top:4px;">${escapeHtml(voucher.number)}</div>
      ${notApproved ? '<div class="stamp">Not approved</div>' : ""}
    </div>
    <div style="text-align:right;font-size:12px;">
      <div><strong>Date:</strong> ${escapeHtml(dayLabel(voucher.adjustmentDate))}</div>
      <div><strong>Status:</strong> ${escapeHtml(ADJUSTMENT_STATUS_LABELS[voucher.status])}</div>
    </div>
  </div>
  <div class="details">
    ${row("Distributor", `${voucher.customer?.name ?? "—"}${voucher.customer?.city ? ` - ${voucher.customer.city}` : ""}`)}
    ${row("Account No", voucher.customer?.accountNumber != null ? String(voucher.customer.accountNumber) : "—")}
    ${row("Type", sideLabel)}
    ${row("Recorded by", `${voucher.recordedBy?.name ?? "—"}, ${format(new Date(voucher.recordedAt), "dd MMM yyyy, h:mm a")}`)}
    ${row(
      voucher.status === "rejected" ? "Rejected by" : "Approved by",
      voucher.reviewedBy?.name && voucher.reviewedAt
        ? `${voucher.reviewedBy.name}, ${format(new Date(voucher.reviewedAt), "dd MMM yyyy, h:mm a")}`
        : "—",
    )}
    ${voucher.status === "rejected" && voucher.rejectionReason ? row("Rejection reason", voucher.rejectionReason) : ""}
    ${voucher.balances ? row("Balance before", balanceLabel(voucher.balances.before)) : ""}
    ${voucher.balances ? row("Balance after", balanceLabel(voucher.balances.after)) : ""}
  </div>
  <div class="amount">
    <div class="figure">${escapeHtml(formatPKRPrecise(amount))}</div>
    <div class="words">${escapeHtml(amountInWords(amount))}</div>
  </div>
  <div class="reason"><strong>Reason:</strong> ${escapeHtml(voucher.reason)}</div>
  <div class="signatures"><div>Recorded by</div><div>Approved by</div></div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adjustmentId: string | null;
};

export function AdjustmentVoucherPrintDialog({ open, onOpenChange, adjustmentId }: Props) {
  const { data, isLoading, isError } = useLedgerAdjustmentVoucher(open ? adjustmentId : null);

  const handlePrint = () => {
    if (!data) return;
    const win = window.open("", "_blank");
    if (!win) {
      toast.error("Popup blocked. Please allow popups for this site to print.");
      return;
    }
    win.document.write(adjustmentVoucherHtml(data));
    win.document.close();
  };

  return (
    <ResponsiveDialog
      title="Print adjustment voucher"
      description="Check the voucher, then print it"
      open={open}
      onOpenChange={onOpenChange}
      icon={Printer}
    >
      {isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : isError || !data ? (
        <div className="flex flex-col items-center justify-center gap-3 py-12">
          <AlertCircle className="size-10 text-destructive" />
          <p className="text-sm text-destructive">Could not load the voucher.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-4">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <span className="font-mono text-lg font-bold">{data.number}</span>
                <Badge variant={data.status === "approved" ? "default" : "secondary"}>
                  {ADJUSTMENT_STATUS_LABELS[data.status]}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {data.direction === "debit" ? "Debit, owes more" : "Credit, owes less"} · {dayLabel(data.adjustmentDate)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-lg font-bold tabular-nums">{formatPKRPrecise(data.amount)}</p>
              <p className="text-xs text-muted-foreground">{amountInWords(Number(data.amount))}</p>
            </div>
          </div>
          {data.status !== "approved" ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              Not approved. The print says so on the page.
            </p>
          ) : null}
          <p className="text-sm">
            <span className="text-muted-foreground">Reason:</span> {data.reason}
          </p>
          {data.balances ? (
            <p className="text-sm">
              <span className="text-muted-foreground">Balance:</span> {balanceLabel(data.balances.before)} before,{" "}
              {balanceLabel(data.balances.after)} after
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button type="button" onClick={handlePrint} className="gap-1.5">
              <Printer className="size-4" />
              Print voucher
            </Button>
          </div>
        </div>
      )}
    </ResponsiveDialog>
  );
}
