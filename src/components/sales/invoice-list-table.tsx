import { useCallback, useState } from "react";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { Loader2, Trash2 } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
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
import { invoicePaymentState } from "@/lib/sales/invoice-payment-state";

export type InvoiceSortKey = "date" | "totalPrice" | "outstandingAmount";

type Props = {
  invoices: any[];
  /** Sortable column headers (All Invoices page). */
  sort?: { by: InvoiceSortKey; order: "asc" | "desc" };
  onSort?: (by: InvoiceSortKey) => void;
  /** Adds a row that sums the invoices shown. */
  showPageTotals?: boolean;
};

const money = (v: number) =>
  v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/**
 * Invoice table with view, print and delete actions.
 * Used by the New Invoice page (recent invoices) and the All Invoices page.
 */
export const InvoiceListTable = ({ invoices, sort, onSort, showPageTotals }: Props) => {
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
      {/* contain:inline-size keeps the wide table from stretching the page; it scrolls here instead. */}
      <div className="overflow-x-auto rounded-lg border [contain:inline-size]">
        <Table className="min-w-[1080px] text-[13px] [&_td]:px-2.5 [&_td]:py-2 [&_th]:h-10 [&_th]:px-2.5">
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <Th>Invoice</Th>
              <SortTh label="Date" column="date" sort={sort} onSort={onSort} />
              <Th>Customer</Th>
              <Th>Type</Th>
              <Th>Order booker</Th>
              <Th>Salesman</Th>
              <Th>Warehouse</Th>
              <SortTh label="Total" column="totalPrice" sort={sort} onSort={onSort} right />
              <Th right>Paid</Th>
              <SortTh label="Outstanding" column="outstandingAmount" sort={sort} onSort={onSort} right />
              <Th>Status</Th>
              <Th>Due</Th>
              <TableHead className="sticky right-0 w-[44px] bg-muted"><span className="sr-only">Actions</span></TableHead>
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
          {showPageTotals && invoices.length > 0 && (
            <TableFooter className="bg-muted/40 font-semibold tabular-nums">
              <TableRow className="hover:bg-muted/40">
                <TableCell colSpan={7} className="text-xs text-muted-foreground">
                  Page total ({invoices.length} {invoices.length === 1 ? "row" : "rows"})
                </TableCell>
                <TableCell className="text-right">{money(sumOf(invoices, "totalPrice"))}</TableCell>
                <TableCell className="text-right">{money(sumOf(invoices, "paidAmount"))}</TableCell>
                <TableCell className="text-right">{money(sumOf(invoices, "outstandingAmount"))}</TableCell>
                <TableCell colSpan={3} />
              </TableRow>
            </TableFooter>
          )}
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

const sumOf = (rows: any[], field: string) =>
  rows.reduce((total, row) => total + (Number(row[field]) || 0), 0);

const Th = ({ children, right }: { children: React.ReactNode; right?: boolean }) => (
  <TableHead className={cn("text-xs font-semibold text-muted-foreground", right && "text-right")}>
    {children}
  </TableHead>
);

const SortTh = ({
  label,
  column,
  sort,
  onSort,
  right,
}: {
  label: string;
  column: InvoiceSortKey;
  sort?: Props["sort"];
  onSort?: Props["onSort"];
  right?: boolean;
}) => {
  if (!onSort) return <Th right={right}>{label}</Th>;
  const active = sort?.by === column;
  return (
    <TableHead className={cn(right && "text-right")} aria-sort={active ? (sort?.order === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          "inline-flex items-center gap-1 text-xs font-semibold hover:text-foreground",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
        <span aria-hidden="true" className="w-3">{active ? (sort?.order === "asc" ? "↑" : "↓") : ""}</span>
      </button>
    </TableHead>
  );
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
  const state = invoicePaymentState(invoice);
  const isDistributor = invoice.customer?.customerType === "distributor";

  return (
    <TableRow>
      <TableCell className="font-mono text-xs whitespace-nowrap">
        <Link
          to="/sales/invoices/$invoiceId"
          params={{ invoiceId: invoice.id }}
          className="hover:underline underline-offset-2"
        >
          {invoice.invoiceNumber || "—"}
        </Link>
      </TableCell>
      <TableCell className="whitespace-nowrap tabular-nums">
        {format(new Date(invoice.date), "dd MMM yy")}
      </TableCell>
      <TableCell>
        <div className="font-medium">{invoice.customer?.name || "Walk-in Customer"}</div>
        {invoice.customer?.city && (
          <div className="text-xs text-muted-foreground">{invoice.customer.city}</div>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground">{isDistributor ? "Distributor" : "General"}</TableCell>
      <TableCell className="text-muted-foreground">{invoice.orderBooker?.name || "—"}</TableCell>
      <TableCell className="text-muted-foreground">{invoice.salesman?.name || "—"}</TableCell>
      <TableCell className="text-muted-foreground whitespace-nowrap">{invoice.warehouse?.name || "—"}</TableCell>
      <TableCell className="text-right tabular-nums font-medium">{money(Number(invoice.totalPrice) || 0)}</TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">{money(Number(invoice.paidAmount) || 0)}</TableCell>
      <TableCell className="text-right tabular-nums">{state.outstanding > 0 ? money(state.outstanding) : "—"}</TableCell>
      <TableCell
        className={cn(
          "whitespace-nowrap",
          state.overdue && "font-semibold text-destructive",
          state.label === "Paid" && "text-muted-foreground",
        )}
      >
        {state.label}
      </TableCell>
      <TableCell className={cn("whitespace-nowrap", state.overdue ? "text-destructive" : "text-muted-foreground")}>
        {state.outstanding > 0 && state.due ? (
          <>
            <div>{format(state.due, "dd MMM yy")}</div>
            {state.overdue && <div className="text-xs">{state.daysLate}d late</div>}
          </>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell className="sticky right-0 bg-background text-right">
        <InvoiceActionsMenu
          onView={() => onView(invoice.id)}
          onPrint={() => onPrint(invoice.id)}
          onDelete={() => onDelete(invoice.id)}
        />
      </TableCell>
    </TableRow>
  );
};
