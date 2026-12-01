import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Suspense, useState, useMemo, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { GenericLoader } from "@/components/custom/generic-loader";
import { invoicesKeys, useGetInvoices } from "@/hooks/sales/use-invoices";
import { getInvoicesFn } from "@/server-functions/sales/invoices-fn";
import { getOrderForInvoiceFn } from "@/server-functions/sales/orders-fn";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { ArrowRight, ReceiptText, Store, Truck } from "lucide-react";
import { CreateInvoiceSheet } from "@/components/sales/create-invoice-sheet";
import { InvoiceListTable } from "@/components/sales/invoice-list-table";
import { GenericEmpty } from "@/components/custom/empty";
import { InvoicesEmptyIllustration } from "@/components/illustrations/InvoicesEmptyIllustration";

// The New Invoice page lists only the latest invoices; the full, filterable
// list lives on the All Invoices page.
const RECENT_INVOICES_PARAMS = {
  page: 1,
  limit: 10,
  sortBy: "createdAt" as const,
  sortOrder: "desc" as const,
};

const roundMoney = (value: number) => Number(value.toFixed(2));

const getSafeContainersPerCarton = (value: unknown) =>
  Math.max(1, Number(value) || 1);

const normalizeBookedOrderUnitType = (unitType: string) =>
  unitType
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");

const toBookedOrderLabel = (value: string) =>
  value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

function getBookedOrderUnitMeta(it: {
  unitType?: string | null;
  hasCartonPackaging?: boolean;
}) {
  const rawUnitType = it.unitType?.trim() ?? "";
  const normalizedUnitType = normalizeBookedOrderUnitType(rawUnitType);

  if (
    normalizedUnitType === "half carton" ||
    normalizedUnitType === "halfcarton"
  ) {
    return { lineKind: "half_carton" as const, label: "Half Carton" };
  }

  if (
    normalizedUnitType === "carton" ||
    normalizedUnitType === "ctn" ||
    normalizedUnitType === "full carton" ||
    normalizedUnitType === "fullcarton"
  ) {
    return { lineKind: "carton" as const, label: "Carton" };
  }

  if (normalizedUnitType === "shopper") {
    return { lineKind: "units" as const, label: "Shopper" };
  }

  if (normalizedUnitType === "pack") {
    return { lineKind: "units" as const, label: "Pack" };
  }

  if (
    normalizedUnitType === "unit" ||
    normalizedUnitType === "units" ||
    normalizedUnitType === "piece" ||
    normalizedUnitType === "pieces" ||
    normalizedUnitType === "pcs"
  ) {
    return { lineKind: "units" as const, label: "Units" };
  }

  if (it.hasCartonPackaging) {
    return { lineKind: "carton" as const, label: "Carton" };
  }

  return {
    lineKind: "units" as const,
    label: rawUnitType ? toBookedOrderLabel(rawUnitType) : "Units",
  };
}

function mapBookedOrderItemToInvoiceLine(it: any) {
  const hasCartonPackaging = Boolean(it.hasCartonPackaging);
  const containersPerCarton = getSafeContainersPerCarton(
    it.containersPerCarton,
  );
  const quantity = Number(it.quantity) || 0;
  const orderRate = roundMoney(Number(it.rate) || 0);
  const { lineKind } = getBookedOrderUnitMeta(it);

  switch (lineKind) {
    case "carton":
      return {
        pack: it.recipeName || it.productName,
        recipeId: it.recipeId,
        unitType: "carton" as const,
        numberOfCartons: quantity,
        numberOfUnits: 0,
        packsPerCarton: containersPerCarton,
        actualPackSize: containersPerCarton,
        hsnCode: "",
        perCartonPrice: orderRate,
        retailPrice: 0,
        isPriceOverride: false,
      };
    case "half_carton":
      return {
        pack: it.recipeName || it.productName,
        recipeId: it.recipeId,
        unitType: "units" as const,
        numberOfCartons: 0,
        numberOfUnits: quantity * (containersPerCarton / 2),
        packsPerCarton: containersPerCarton,
        actualPackSize: containersPerCarton,
        hsnCode: "",
        perCartonPrice: roundMoney(orderRate * 2),
        retailPrice: 0,
        isPriceOverride: false,
      };
    default:
      return {
        pack: it.recipeName || it.productName,
        recipeId: it.recipeId,
        unitType: "units" as const,
        numberOfCartons: 0,
        numberOfUnits: quantity,
        packsPerCarton: containersPerCarton,
        actualPackSize: containersPerCarton,
        hsnCode: "",
        perCartonPrice: hasCartonPackaging
          ? roundMoney(orderRate * containersPerCarton)
          : orderRate,
        retailPrice: 0,
        isPriceOverride: false,
      };
  }
}

export const Route = createFileRoute("/_protected/sales/new-invoice/")({
  validateSearch: (search: Record<string, unknown>) => ({
    orderId: (typeof search.orderId === "string" ? search.orderId : undefined) as string | undefined,
  }),
  loader: async ({ context }) => {
    void context.queryClient.prefetchQuery({
      queryKey: invoicesKeys.list(RECENT_INVOICES_PARAMS),
      queryFn: () => getInvoicesFn({ data: RECENT_INVOICES_PARAMS }),
    });
  },
  component: InvoicesPage,
});

function InvoicesPage() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-3xl font-bold tracking-tight">Sales Invoices</h2>
        <p className="text-muted-foreground mt-1">
          Manage sales, generate smart invoices, track revenue, and monitor outstanding balances.
        </p>
      </div>

      <Separator />

      <Suspense fallback={<GenericLoader title="Loading Invoices" description="Fetching sales data..." />}>
        <InvoicesContent />
      </Suspense>
    </div>
  );
}

function InvoicesContent() {
  const navigate = useNavigate();
  const { orderId } = Route.useSearch();
  const autoOpenedOrderIdRef = useRef<string | null>(null);

  const [createSheetOpen, setCreateSheetOpen] = useState(false);
  const [sheetCustomerType, setSheetCustomerType] = useState<"distributor" | "retailer" | "wholesaler">("retailer");
  const [sheetLocked, setSheetLocked] = useState(false);

  // Fetch order data when converting an order to an invoice
  const { data: orderConversionData } = useQuery({
    queryKey: ["order-for-invoice", orderId],
    queryFn: () => getOrderForInvoiceFn({ data: { orderId: orderId! } }),
    enabled: !!orderId,
    staleTime: 0,
  });

  // Auto-open each order conversion only once per route search param.
  useEffect(() => {
    if (!orderId) {
      autoOpenedOrderIdRef.current = null;
      return;
    }

    if (orderConversionData && autoOpenedOrderIdRef.current !== orderId) {
      autoOpenedOrderIdRef.current = orderId;
      setSheetCustomerType("retailer");
      setSheetLocked(false);
      setCreateSheetOpen(true);
    }
  }, [orderId, orderConversionData]);

  // Build initialData for the invoice form from the order
  const invoiceInitialData = useMemo(() => {
    if (!orderConversionData) return undefined;
    const od = orderConversionData as any;
    const customerFound = od.customer.found;
    const bookedOrderTotal = roundMoney(
      (od.items ?? []).reduce(
        (sum: number, item: any) => sum + (Number(item.amount) || 0),
        0,
      ),
    );
    return {
      orderId: od.order.id,
      orderBookerId: od.order.orderBookerId,
      customerId: customerFound ? od.customer.id : "",
      // When customer not found, pass shopkeeper details for inline creation
      customerName: customerFound ? "" : (od.customer.name ?? ""),
      customerMobile: customerFound ? "" : (od.customer.mobileNumber ?? ""),
      customerAddress: customerFound ? "" : (od.customer.address ?? ""),
      // "shopkeeper" not in form enum — map to "retailer"
      customerType: customerFound ? od.customer.customerType : "retailer",
      warehouseId: "",
      orderPreview: {
        billNumber: od.order.billNumber,
        orderBookerName: od.order.orderBookerName,
        shopkeeperName: od.order.shopkeeperName,
        shopkeeperMobile: od.order.shopkeeperMobile,
        shopkeeperAddress: od.order.shopkeeperAddress,
        status: od.order.status,
        totalAmount: bookedOrderTotal,
        items: od.items.map((it: any) => ({
          productName: it.recipeName || it.productName,
          unitLabel: getBookedOrderUnitMeta(it).label,
          quantity: Number(it.quantity) || 0,
          rate: roundMoney(Number(it.rate) || 0),
          amount: roundMoney(Number(it.amount) || 0),
        })),
      },
      items: od.items.map((it: any) => mapBookedOrderItemToInvoiceLine(it)),
    };
  }, [orderConversionData]);

  const { data } = useGetInvoices(RECENT_INVOICES_PARAMS);
  const invoices = data?.data || [];

  const openGeneralInvoice = () => {
    setSheetCustomerType("retailer");
    setSheetLocked(false);
    setCreateSheetOpen(true);
  };

  return (
    <div className="space-y-5">
      {/* Header + Create buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ReceiptText className="size-4" />
          <span>Recent invoices (latest 10)</span>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={openGeneralInvoice} size="sm" className="gap-2">
            <Store className="size-4" />
            New General Invoice
          </Button>
          <Button onClick={() => { setSheetCustomerType("distributor"); setSheetLocked(true); setCreateSheetOpen(true); }} size="sm" variant="secondary" className="gap-2">
            <Truck className="size-4" />
            New Distributor Invoice
          </Button>
        </div>
      </div>

      {invoices.length === 0 ? (
        <GenericEmpty
          icon={InvoicesEmptyIllustration}
          title="No Invoices Yet"
          description="Invoices you create will show up here."
          ctaText="Create Invoice"
          onAddChange={openGeneralInvoice}
        />
      ) : (
        <>
          <InvoiceListTable invoices={invoices} />
          <div className="flex justify-end">
            <Button variant="outline" size="sm" className="gap-2" asChild>
              <Link to="/sales/invoices">
                View all invoices
                <ArrowRight className="size-4" />
              </Link>
            </Button>
          </div>
        </>
      )}

      {/* Create Invoice Sheet */}
      <CreateInvoiceSheet
        open={createSheetOpen}
        onOpenChange={(open) => {
          setCreateSheetOpen(open);
          if (!open && orderId) {
            navigate({
              to: "/sales/new-invoice",
              search: { orderId: undefined },
              replace: true,
            });
          }
        }}
        defaultCustomerType={sheetCustomerType}
        lockedCustomerType={sheetLocked}
        initialData={invoiceInitialData}
      />
    </div>
  );
}
