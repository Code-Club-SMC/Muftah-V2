import { useCallback, useState } from "react";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { Loader2, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { useDeleteInvoice } from "@/hooks/sales/use-invoices";
import { InvoiceDetailSheet } from "@/components/sales/invoice-detail-sheet";
import { InvoicePrintDialog } from "@/components/sales/invoice-print-dialog";
import { InvoiceActionsMenu } from "@/components/sales/invoice-actions-menu";
import { InvoiceTypeBadge } from "@/components/sales/invoice-type-badge";

const PKR = (v: number) =>
  `PKR ${v.toLocaleString("en-PK", { minimumFractionDigits: 2 })}`;

/**
 * Invoice table with view, print and delete actions.
 * Used by the New Invoice page (recent invoices) and the All Invoices page.
 */
export const InvoiceListTable = ({ invoices }: { invoices: any[] }) => {
  const deleteInvoice = useDeleteInvoice();
  const [detailInvoiceId, setDetailInvoiceId] = useState<string | null>(null);
  const [detailSheetOpen, setDetailSheetOpen] = useState(false);
  const [printInvoiceId, setPrintInvoiceId] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const handleView = useCallback((id: string) => {
    setDetailInvoiceId(id);
    setDetailSheetOpen(true);
  }, []);

  const handlePrint = useCallback((id: string) => {
    setPrintInvoiceId(id);
    setPrintOpen(true);
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    if (!deleteConfirmId) return;
    try {
      await deleteInvoice.mutateAsync(deleteConfirmId);
    } finally {
      setDeleteConfirmId(null);
    }
  }, [deleteConfirmId, deleteInvoice]);

  return (
    <>
      <div className="rounded-xl border border-border/60 bg-card overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-[11px]">Invoice No.</TableHead>
              <TableHead className="text-[11px]">Date</TableHead>
              <TableHead className="text-[11px]">Customer</TableHead>
              <TableHead className="text-[11px]">Type</TableHead>
              <TableHead className="text-[11px]">Warehouse</TableHead>
              <TableHead className="text-[11px] text-right">Total</TableHead>
              <TableHead className="text-[11px] text-right">Paid Amount</TableHead>
              <TableHead className="text-[11px] text-right">Outstanding Amount</TableHead>
              <TableHead className="text-[11px]">Status</TableHead>
              <TableHead className="text-[11px] w-[50px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {invoices.map((inv) => (
              <InvoiceRow
                key={inv.id}
                invoice={inv}
                onView={handleView}
                onPrint={handlePrint}
                onDelete={setDeleteConfirmId}
              />
            ))}
          </TableBody>
        </Table>
      </div>

      <InvoiceDetailSheet
        open={detailSheetOpen}
        onOpenChange={setDetailSheetOpen}
        invoiceId={detailInvoiceId}
        onPrint={() => {
          if (!detailInvoiceId) return;
          setDetailSheetOpen(false);
          handlePrint(detailInvoiceId);
        }}
      />

      <InvoicePrintDialog
        open={printOpen}
        onOpenChange={setPrintOpen}
        invoiceId={printInvoiceId}
      />

      <AlertDialog
        open={!!deleteConfirmId}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirmId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <Trash2 className="size-5 text-destructive" />
              Delete Invoice?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove the invoice and reverse all associated transactions,
              including customer ledger entries, wallet credits, and stock deductions. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteInvoice.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirm}
              disabled={deleteInvoice.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteInvoice.isPending ? (
                <>
                  <Loader2 className="size-4 mr-1 animate-spin" />
                  Deleting...
                </>
              ) : (
                <>
                  <Trash2 className="size-4 mr-1" />
                  Delete Invoice
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

const STATUS_BADGES: Record<string, { label: string; variant: "default" | "destructive" | "outline" }> = {
  paid: { label: "Paid", variant: "default" },
  unpaid: { label: "Outstanding", variant: "destructive" },
  partially_paid: { label: "Partially Paid", variant: "outline" },
};

const InvoiceRow = ({
  invoice,
  onView,
  onPrint,
  onDelete,
}: {
  invoice: any;
  onView: (id: string) => void;
  onPrint: (id: string) => void;
  onDelete: (id: string) => void;
}) => {
  const outstandingAmount = Number(invoice.outstandingAmount);
  const paidAmount = Number(invoice.paidAmount);
  const status = STATUS_BADGES[invoice.paymentStatus] ?? { label: "Unknown", variant: "outline" as const };

  return (
    <TableRow className="group">
      <TableCell className="text-sm font-mono font-medium text-primary">
        <Link
          to="/sales/invoices/$invoiceId"
          params={{ invoiceId: invoice.id }}
          className="hover:underline underline-offset-2"
        >
          {invoice.invoiceNumber || "—"}
        </Link>
      </TableCell>
      <TableCell className="text-sm tabular-nums">
        {format(new Date(invoice.date), "dd MMM yyyy")}
      </TableCell>
      <TableCell>
        <div className="flex flex-col">
          <span className="font-medium text-sm">
            {invoice.customer?.name || "Walk-in Customer"}
          </span>
          {invoice.customer?.mobileNumber && (
            <span className="text-[10px] text-muted-foreground">{invoice.customer.mobileNumber}</span>
          )}
        </div>
      </TableCell>
      <TableCell>
        <InvoiceTypeBadge customerType={invoice.customer?.customerType || "retailer"} />
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {invoice.warehouse?.name || "—"}
      </TableCell>
      <TableCell className="text-sm tabular-nums text-right font-semibold">
        {PKR(Number(invoice.totalPrice))}
      </TableCell>
      <TableCell className={cn(
        "text-sm tabular-nums text-right",
        paidAmount > 0 ? "text-green-600" : "text-muted-foreground"
      )}>
        {PKR(paidAmount)}
      </TableCell>
      <TableCell className="text-sm tabular-nums text-right">
        {outstandingAmount > 0 ? (
          <Badge variant="destructive" className="tabular-nums text-[10px] font-semibold">
            {PKR(outstandingAmount)}
          </Badge>
        ) : (
          <span className="text-green-600 text-xs">Settled</span>
        )}
      </TableCell>
      <TableCell>
        <Badge variant={status.variant} className="capitalize text-[10px]">
          {status.label}
        </Badge>
      </TableCell>
      <TableCell>
        <InvoiceActionsMenu
          onView={() => onView(invoice.id)}
          onPrint={() => onPrint(invoice.id)}
          onDelete={() => onDelete(invoice.id)}
        />
      </TableCell>
    </TableRow>
  );
};
