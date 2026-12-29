import { useState } from "react";
import { format } from "date-fns";
import { Pencil, Printer, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  type CustomerLedgerAdjustment,
  useCustomerLedgerAdjustments,
  useDeleteLedgerAdjustment,
} from "@/hooks/sales/use-ledger-adjustments";
import { formatPKRPrecise } from "@/lib/currency-format";
import { cn } from "@/lib/utils";
import { ADJUSTMENT_STATUS_LABELS, AdjustmentVoucherPrintDialog } from "./adjustment-voucher-print-dialog";
import { LedgerAdjustmentFormDialog } from "./ledger-adjustment-form-dialog";

type Props = {
  customerId: string;
  /** Holds "Record ledger adjustments": may edit, delete and print. */
  canManage: boolean;
};

function AdjustmentRow({
  adjustment,
  canManage,
  onEdit,
  onDelete,
  onPrint,
}: {
  adjustment: CustomerLedgerAdjustment;
  canManage: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onPrint: () => void;
}) {
  return (
    <li className="flex flex-col gap-1.5 border-b py-3 last:border-b-0" data-testid={`adjustment-${adjustment.number}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm font-semibold">{adjustment.number}</span>
          <Badge
            variant={adjustment.status === "approved" ? "default" : adjustment.status === "rejected" ? "destructive" : "secondary"}
            className="text-[10px]"
          >
            {ADJUSTMENT_STATUS_LABELS[adjustment.status]}
          </Badge>
        </div>
        <span
          className={cn(
            "text-sm font-semibold tabular-nums",
            adjustment.direction === "debit" ? "text-red-700" : "text-green-700",
          )}
        >
          {adjustment.direction === "debit" ? "+" : "−"}
          {formatPKRPrecise(adjustment.amount)}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {adjustment.direction === "debit" ? "Debit, owes more" : "Credit, owes less"} ·{" "}
        {format(new Date(`${adjustment.adjustmentDate}T00:00:00`), "dd MMM yyyy")} · by{" "}
        {adjustment.recordedBy?.name ?? "Unknown"}
      </p>
      <p className="text-xs">{adjustment.reason}</p>
      {adjustment.status === "rejected" && adjustment.rejectionReason ? (
        <p className="text-xs text-destructive">
          Rejected by {adjustment.reviewedBy?.name ?? "Unknown"}: {adjustment.rejectionReason}
        </p>
      ) : null}
      {canManage ? (
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={onEdit}>
            <Pencil className="size-3" />
            Edit
          </Button>
          <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={onPrint}>
            <Printer className="size-3" />
            Print
          </Button>
          <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs text-destructive" onClick={onDelete}>
            <Trash2 className="size-3" />
            Delete
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/**
 * A distributor's ledger adjustments. Waiting and rejected ones are listed first: they are not
 * ledger lines and do not move the balance. Approved ones are on the ledger as well.
 */
export function LedgerAdjustmentsPanel({ customerId, canManage }: Props) {
  const { data = [], isPending, isError } = useCustomerLedgerAdjustments(customerId);
  const remove = useDeleteLedgerAdjustment();
  const [editing, setEditing] = useState<CustomerLedgerAdjustment | null>(null);
  const [deleting, setDeleting] = useState<CustomerLedgerAdjustment | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState("");

  const notOnLedger = data.filter((item) => item.status === "waiting" || item.status === "rejected");
  const approved = data.filter((item) => item.status === "approved");

  const renderRow = (adjustment: CustomerLedgerAdjustment) => (
    <AdjustmentRow
      key={adjustment.id}
      adjustment={adjustment}
      canManage={canManage}
      onEdit={() => setEditing(adjustment)}
      onPrint={() => setPrintingId(adjustment.id)}
      onDelete={() => {
        setDeleteReason("");
        setDeleting(adjustment);
      }}
    />
  );

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <h3 className="text-xs font-semibold uppercase text-muted-foreground">Ledger adjustments</h3>
      {isPending ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : isError ? (
        <p className="text-sm text-muted-foreground">Could not load adjustments.</p>
      ) : data.length === 0 ? (
        <p className="text-sm text-muted-foreground">No adjustments yet.</p>
      ) : (
        <>
          {notOnLedger.length > 0 ? (
            <section className="flex flex-col">
              <p className="text-xs font-medium">Waiting or rejected</p>
              <p className="text-[11px] text-muted-foreground">Not on the ledger. They do not change the balance.</p>
              <ul>{notOnLedger.map(renderRow)}</ul>
            </section>
          ) : null}
          {approved.length > 0 ? (
            <section className="flex flex-col">
              <p className="text-xs font-medium">Approved</p>
              <ul>{approved.map(renderRow)}</ul>
            </section>
          ) : null}
        </>
      )}

      <LedgerAdjustmentFormDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        customerId={customerId}
        adjustment={editing}
      />
      <AdjustmentVoucherPrintDialog
        open={printingId !== null}
        onOpenChange={(open) => !open && setPrintingId(null)}
        adjustmentId={printingId}
      />
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && !remove.isPending && setDeleting(null)}>
        <DialogContent>
          {deleting ? (
            <>
              <DialogHeader>
                <DialogTitle>Delete {deleting.number}?</DialogTitle>
                <DialogDescription>
                  {deleting.status === "approved"
                    ? "Everything it did to the balance is undone. It stays in the history and the activity log."
                    : "It stays in the history and the activity log."}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2">
                <Label htmlFor="adjustment-delete-reason">Reason</Label>
                <Textarea
                  id="adjustment-delete-reason"
                  value={deleteReason}
                  onChange={(event) => setDeleteReason(event.target.value)}
                  maxLength={500}
                  placeholder="e.g. Entered on the wrong distributor"
                  disabled={remove.isPending}
                />
              </div>
              <DialogFooter>
                <Button variant="outline" disabled={remove.isPending} onClick={() => setDeleting(null)}>
                  Go back
                </Button>
                <Button
                  variant="destructive"
                  disabled={remove.isPending || deleteReason.trim().length === 0}
                  onClick={() =>
                    remove.mutate(
                      { adjustmentId: deleting.id, reason: deleteReason.trim() },
                      { onSuccess: () => setDeleting(null) },
                    )
                  }
                >
                  {remove.isPending ? "Deleting..." : "Delete"}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
