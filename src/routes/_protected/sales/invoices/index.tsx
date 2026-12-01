import { createFileRoute } from "@tanstack/react-router";
import { Suspense, useCallback, useState } from "react";
import { format, subDays } from "date-fns";
import { type DateRange } from "react-day-picker";
import { ReceiptText, Search, SlidersHorizontal, X } from "lucide-react";
import { GenericLoader } from "@/components/custom/generic-loader";
import { GenericEmpty } from "@/components/custom/empty";
import { DatePickerWithRange } from "@/components/custom/date-range-picker";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useGetInvoices } from "@/hooks/sales/use-invoices";
import { InvoiceKpiCards } from "@/components/sales/invoice-kpi-cards";
import { InvoicePagination } from "@/components/sales/invoice-pagination";
import { InvoiceListTable } from "@/components/sales/invoice-list-table";
import { SalesEmptyIllustration } from "@/components/illustrations/SalesEmptyIllustration";

export const Route = createFileRoute("/_protected/sales/invoices/")({
  component: AllInvoicesPage,
});

type StatusFilter = "all" | "paid" | "outstanding" | "partial";
type TypeFilter = "all" | "distributor" | "retailer";

const defaultDateRange = (): DateRange => ({
  from: subDays(new Date(), 30),
  to: new Date(),
});

function AllInvoicesPage() {
  const [dateRange, setDateRange] = useState<DateRange>(defaultDateRange);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [customerType, setCustomerType] = useState<TypeFilter>("all");
  // Raw search input vs committed search (only the committed value triggers a fetch)
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);

  const filters = {
    dateFrom: dateRange.from ? format(dateRange.from, "yyyy-MM-dd") : undefined,
    dateTo: dateRange.to ? format(dateRange.to, "yyyy-MM-dd") : undefined,
    status: status === "all" ? undefined : status,
    customerType: customerType === "all" ? undefined : customerType,
  };

  const hasFilters = !!search || status !== "all" || customerType !== "all";

  const commitSearch = useCallback(() => {
    setSearch(searchInput.trim());
    setPage(1);
  }, [searchInput]);

  const clearFilters = useCallback(() => {
    setSearchInput("");
    setSearch("");
    setStatus("all");
    setCustomerType("all");
    setDateRange(defaultDateRange());
    setPage(1);
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-3xl font-bold tracking-tight">All Invoices</h2>
        <p className="text-muted-foreground mt-1">
          Every sales invoice. Filter by date, invoice number, payment status or invoice type.
        </p>
      </div>

      <Separator />

      <div className="space-y-5">
        <Suspense fallback={null}>
          <InvoiceKpiCards filters={filters} />
        </Suspense>

        {/* Filter bar */}
        <div className="flex flex-wrap items-end gap-3 bg-muted/20 p-4 rounded-xl border">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground self-end mb-2">
            <SlidersHorizontal className="size-3.5" />
            Filters
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Date Range</Label>
            <DatePickerWithRange
              date={dateRange}
              onDateChange={(d) => {
                setDateRange(d ?? defaultDateRange());
                setPage(1);
              }}
              className="w-64"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Invoice No.</Label>
            <div className="flex items-center gap-2">
              <Input
                placeholder="e.g. INV-42"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitSearch();
                }}
                className="w-36 h-9 text-sm font-mono"
              />
              <Button size="sm" variant="secondary" onClick={commitSearch} className="h-9 gap-1.5 px-3">
                <Search className="size-3.5" />
                Search
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Payment Status</Label>
            <Select
              value={status}
              onValueChange={(v) => {
                setStatus(v as StatusFilter);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-40 h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="paid">Paid</SelectItem>
                <SelectItem value="outstanding">Outstanding</SelectItem>
                <SelectItem value="partial">Partially Paid</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Invoice Type</Label>
            <Select
              value={customerType}
              onValueChange={(v) => {
                setCustomerType(v as TypeFilter);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-40 h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                <SelectItem value="retailer">General</SelectItem>
                <SelectItem value="distributor">Distributor</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {hasFilters && (
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              className="gap-1.5 text-muted-foreground hover:text-foreground h-9 self-end"
            >
              <X className="size-3.5" />
              Clear
            </Button>
          )}
        </div>

        <Suspense fallback={<GenericLoader title="Loading Invoices" description="Fetching sales data..." />}>
          <InvoiceResults
            params={{ ...filters, search: search || undefined, page, limit }}
            onPageChange={setPage}
            onLimitChange={(l) => {
              setLimit(l);
              setPage(1);
            }}
            onClearFilters={clearFilters}
          />
        </Suspense>
      </div>
    </div>
  );
}

function InvoiceResults({
  params,
  onPageChange,
  onLimitChange,
  onClearFilters,
}: {
  params: {
    page: number;
    limit: number;
    dateFrom?: string;
    dateTo?: string;
    status?: "paid" | "outstanding" | "partial";
    customerType?: "distributor" | "retailer";
    search?: string;
  };
  onPageChange: (page: number) => void;
  onLimitChange: (limit: number) => void;
  onClearFilters: () => void;
}) {
  const { data } = useGetInvoices({ ...params, sortBy: "createdAt", sortOrder: "desc" });
  const invoices = data?.data || [];
  const total = data?.total || 0;

  if (total === 0) {
    return (
      <GenericEmpty
        className="py-12"
        icon={SalesEmptyIllustration}
        title="No Invoices Found"
        description="No invoices match these filters. Try a wider date range or clear the filters."
        ctaText="Clear Filters"
        onAddChange={onClearFilters}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <ReceiptText className="size-4" />
        <span>
          {total} invoice{total !== 1 ? "s" : ""}
        </span>
      </div>
      <InvoiceListTable invoices={invoices} />
      <InvoicePagination
        page={params.page}
        pageCount={data?.pageCount || 1}
        total={total}
        limit={params.limit}
        onPageChange={onPageChange}
        onLimitChange={onLimitChange}
      />
    </div>
  );
}
