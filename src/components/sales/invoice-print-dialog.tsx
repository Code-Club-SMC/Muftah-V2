import { useRef, useMemo } from "react";
import { ResponsiveDialog } from "@/components/custom/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useQuery } from "@tanstack/react-query";
import { getInvoiceDetailFn } from "@/server-functions/sales/invoice-detail-fn";
import {
  DistributorInvoiceView,
  type DistributorInvoiceData,
} from "./distributor-invoice";
import {
  RetailerInvoiceView,
  type RetailerInvoiceData,
} from "./retailer-invoice";
import { InvoiceTypeBadge } from "./invoice-type-badge";
import { Printer, FileText, AlertCircle } from "lucide-react";
import { format } from "date-fns";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoiceId: string | null;
}

const roundMoney = (value: number) => Math.round(value * 100) / 100;

export const InvoicePrintDialog = ({ open, onOpenChange, invoiceId }: Props) => {
  return (
    <ResponsiveDialog
      title="Print Invoice"
      description="Preview and print the generated invoice"
      open={open}
      onOpenChange={onOpenChange}
      className="lg:min-w-[80vw]"
      icon={Printer}
      noScroll
    >
      {invoiceId ? (
        <InvoicePrintContent
          invoiceId={invoiceId}
          onClose={() => onOpenChange(false)}
        />
      ) : (
        <PrintLoadingSkeleton />
      )}
    </ResponsiveDialog>
  );
};

/* ─── Inner content: fetches, transforms, previews ─── */

const InvoicePrintContent = ({
  invoiceId,
  onClose,
}: {
  invoiceId: string;
  onClose: () => void;
}) => {
  const printRef = useRef<HTMLDivElement>(null);

  const {
    data: invoiceEnvelope,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["invoice-print", invoiceId],
    queryFn: () => getInvoiceDetailFn({ data: { invoiceId } }),
    enabled: !!invoiceId,
    staleTime: 1000 * 60,
  });
  const invoice = invoiceEnvelope?.invoice ?? null;
  const companyNtn = invoiceEnvelope?.companyNtn ?? null;

  const isDistributor = invoice?.customer?.customerType === "distributor";

  // Memoise transformed data
  const distributorData = useMemo<DistributorInvoiceData | null>(() => {
    if (!invoice) return null;
    return { ...buildDistributorData(invoice), companyNtn };
  }, [invoice, companyNtn]);

  const retailerData = useMemo<RetailerInvoiceData | null>(() => {
    if (!invoice) return null;
    return { ...buildRetailerData(invoice), companyNtn };
  }, [invoice, companyNtn]);

  // Printing logic is now handled internally by RetailerInvoiceView / DistributorInvoiceView
  // which construct exact HTML styling for perfect printing.

  if (isLoading) return <PrintLoadingSkeleton />;

  if (isError || !invoice) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-3">
        <AlertCircle className="size-12 text-destructive" />
        <p className="text-sm font-medium text-destructive">
          Failed to load invoice details
        </p>
        <Button variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-1">
      {/* Controls bar */}
      <div className="flex items-center gap-2 p-3 bg-muted/30 rounded-lg shrink-0">
        <span className="text-xs text-muted-foreground font-medium mr-1">
          Template:
        </span>
        {/* Show only the relevant template button; hide the other */}
        {isDistributor ? (
          <Button
            variant="default"
            size="sm"
            className="text-xs h-7"
            disabled
          >
            <FileText className="size-3 mr-1" />
            Distributor
          </Button>
        ) : (
          <Button
            variant="default"
            size="sm"
            className="text-xs h-7"
            disabled
          >
            <FileText className="size-3 mr-1" />
            General
          </Button>
        )}
        <div className="ml-auto">
          <InvoiceTypeBadge customerType={invoice.customer?.customerType || "retailer"} />
        </div>
      </div>

      {/* Preview pane */}
      <div className="flex-1 overflow-auto border rounded-lg bg-gray-50 dark:bg-zinc-900 p-4 min-h-[400px]">
        <div ref={printRef}>
          {isDistributor && distributorData ? (
            <DistributorInvoiceView invoice={distributorData} showActions={true} />
          ) : retailerData ? (
            <RetailerInvoiceView invoice={retailerData} showActions={true} />
          ) : null}
        </div>
      </div>

      {/* Footer actions */}
      <div className="flex items-center justify-end pt-2 border-t shrink-0">
        <Button variant="outline" onClick={onClose} className="rounded-none shadow-none">
          Close Preview
        </Button>
      </div>
    </div>
  );
};

/* ─── Data transformers ─── */

const calculateInvoiceProfit = (items: any[]): number => {
  return roundMoney((items ?? []).reduce((sum: number, item: any) => {
    const amount = Number(item.amount) || 0;
    const cogs = Number(item.costOfGoodsSold) || 0;
    if (item.costOfGoodsSold != null && Number.isFinite(Number(item.costOfGoodsSold))) return sum + (amount - cogs);

    // Fallback for legacy invoices: invoice cost as COGS proxy
    const packsPerCarton = Number(item.actualPackSize || item.packsPerCarton) || 0;
    const deliveredCartons = Number(item.numberOfCartons) || 0;
    const quantity = Number(item.quantity) || 0;
    const totalPacks = deliveredCartons * packsPerCarton + quantity;
    const fallbackCOGS = totalPacks * (packsPerCarton > 0 ? (Number(item.perCartonPrice) || 0) / packsPerCarton : 0);
    return sum + (amount - fallbackCOGS);
  }, 0));
};

export const buildDistributorData = (inv: any): DistributorInvoiceData => {
  const items = (inv.items ?? []).map((item: any, i: number) => {
    const billedCartons = Number(item.numberOfCartons) || 0;
    const looseUnits = billedCartons > 0 ? 0 : Number(item.quantity) || 0;
    const discCartons = (Number(item.discountCartons) || 0) + (Number(item.freeCartons) || 0);
    const packsPerCarton = Math.max(1, Number(item.actualPackSize || item.packsPerCarton) || 0);
    const cartonRate = Number(item.perCartonPrice) || 0;

    // Labels are "cartons-loose packs".
    const cartonQtyLabel = `${billedCartons}-${looseUnits}`;
    // A loose line's free goods are packs, so they go in the packs part.
    const schemeLabel = billedCartons > 0 ? `${discCartons}-0` : `0-${discCartons}`;

    const grossAmount = roundMoney(billedCartons * cartonRate + looseUnits * (cartonRate / packsPerCarton));
    // What was charged is saved on the line. Free cartons are goods, so the rest is the margin.
    const netAmount = Number(item.amount) || 0;
    const discountAmount = roundMoney(Math.max(0, grossAmount - netAmount));

    return {
      serialNo: i + 1,
      itemCode: item.hsnCode || "",
      itemDescription: item.pack,
      cartonQty: cartonQtyLabel,
      schemeCarton: schemeLabel,
      cartonRate,
      margin: Number(item.marginPercent) || 0,
      marginAmount: discountAmount,
      grossAmount,
      discount: discountAmount,
      netAmount,
    };
  });

  const totalProfit = calculateInvoiceProfit(inv.items);

  return {
    companyName: "IIPL",
    docType: "Sales Estimate",
    party: {
      name: inv.customer?.name ?? "N/A",
      address: inv.customer?.address ?? "N/A",
      city: inv.customer?.city ?? "N/A",
      tel: inv.customer?.mobileNumber ?? "N/A",
      mob: "",
    },
    date: format(new Date(inv.date), "dd-MMM-yyyy"),
    // Est. # is the sales person's own running number: the order booker's bill number
    // from the booked order. An invoice made without a booked order has none.
    estNo: inv.order?.billNumber ?? "—",
    docNo: inv.invoiceNumber ?? inv.id.slice(-8).toUpperCase(),
    // Distributor's own running number, and the FBR-year running number.
    pvNo: inv.pvNumber ?? "—",
    mBillNo: inv.mBillNumber ?? "—",
    transporter: inv.warehouse?.name ?? "—",
    biltyNo: "—",
    dispDate: `disp ${format(new Date(inv.date), "dd-MM-yyyy")}`,
    items,
    freight: Number(inv.expenses) || 0,
    freightDeducted: Boolean(inv.freightDeducted),
    previousBalance: 0,
    invoiceAmount: Number(inv.totalPrice) || 0,
    totalProfit: Math.round(totalProfit),
    bookedOrderNo: inv.order?.billNumber ?? undefined,
  };
};

const buildRetailerData = (inv: any): RetailerInvoiceData => {
  const isDist = inv.customer?.customerType === "distributor";
  return {
    invoiceNo: inv.invoiceNumber ?? inv.id.slice(-8).toUpperCase(),
    date: format(new Date(inv.date), "dd-MMM-yyyy"),
    customer: {
      name: inv.customer?.name ?? "N/A",
      completeAddress: inv.customer?.address ?? "N/A",
      phoneNumber: inv.customer?.mobileNumber ?? "N/A",
    },
    saleType: isDist ? "Wholesale" : "Retail",
    items: (inv.items ?? []).map((item: any, i: number) => {
      const packsPerCarton = Number(item.actualPackSize || item.packsPerCarton) || 0;
      const billedCartons = Number(item.numberOfCartons) || 0;
      const discCartons = (Number(item.discountCartons) || 0) + (Number(item.freeCartons) || 0);
      const looseUnits = Number(item.quantity) || 0;

      // Compute qty display:
      // - Carton order: "N Cartons (M Packs)" — shows carton count and total packs
      // - Loose order: looseUnits directly
      let qty: number | string;
      if (billedCartons > 0) {
        // Carton-based order
        const billedPacks = packsPerCarton > 0 ? billedCartons * packsPerCarton : billedCartons;
        const discPacks = packsPerCarton > 0 ? discCartons * packsPerCarton : discCartons;
        const cartonLabel = discCartons > 0
          ? `${billedCartons}+${discCartons} Cartons (${billedPacks + discPacks} Packs)`
          : (packsPerCarton > 0
            ? `${billedCartons} Cartons (${billedPacks} Packs)`
            : `${billedCartons} Cartons`);
        qty = cartonLabel;
      } else {
        // Loose/units order; free packs from a scheme are shown as "+N".
        qty = discCartons > 0 ? `${looseUnits}+${discCartons} Packs` : looseUnits;
      }

      return {
        sNo: i + 1,
        productName: item.pack,
        hsnCode: item.hsnCode ?? "—",
        gstRate: 0,
        rate: Number(item.perCartonPrice) || 0,
        qty,
        grossAmount: billedCartons > 0
          ? roundMoney(billedCartons * (Number(item.perCartonPrice) || 0))
          : roundMoney(looseUnits * ((Number(item.perCartonPrice) || 0) / Math.max(1, packsPerCarton))),
        netAmount: Number(item.amount) || 0,
      };
    }),
    cgstRate: 0,
    sgstRate: 0,
    invoiceDiscount: Number(inv.invoiceDiscount) || 0,
    totalProfit: Math.round(calculateInvoiceProfit(inv.items)),
    bookedOrderNo: inv.order?.billNumber ?? undefined,
  };
};

/* ─── Skeleton ─── */

const PrintLoadingSkeleton = () => (
  <div className="space-y-4 p-1">
    <Skeleton className="h-10 w-full rounded-lg" />
    <Skeleton className="h-[400px] w-full rounded-lg" />
    <div className="flex justify-end gap-2">
      <Skeleton className="h-9 w-20 rounded-md" />
      <Skeleton className="h-9 w-24 rounded-md" />
    </div>
  </div>
);
