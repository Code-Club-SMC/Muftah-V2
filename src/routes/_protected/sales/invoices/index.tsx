import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  endOfMonth,
  format,
  parseISO,
  startOfMonth,
  subDays,
  subMonths,
} from "date-fns";
import { type DateRange } from "react-day-picker";
import { Check, ChevronsUpDown, Download, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DatePickerWithRange } from "@/components/custom/date-range-picker";
import { cn } from "@/lib/utils";
import {
  useInvoiceFilterOptions,
  useInvoiceList,
  type InvoiceListParams,
} from "@/hooks/sales/use-invoices";
import { getInvoicesFn } from "@/server-functions/sales/invoices-fn";
import { InvoicePagination } from "@/components/sales/invoice-pagination";
import { InvoiceListTable, type InvoiceSortKey } from "@/components/sales/invoice-list-table";
import { invoicePaymentState } from "@/lib/sales/invoice-payment-state";

// ── Filters live in the page address, so back/forward and shared links keep them ──

const DATE_PRESETS = {
  today: "Today",
  week: "Last 7 days",
  month: "This month",
  lastmonth: "Last month",
  fbr: "This FBR year (Jul–Jun)",
  lastfbr: "Last FBR year",
  all: "All time",
  custom: "Custom range",
} as const;
type DatePreset = keyof typeof DATE_PRESETS;

const STATUS_LABELS = {
  paid: "Paid",
  partial: "Partly paid",
  outstanding: "Unpaid",
  overdue: "Overdue",
} as const;
type StatusFilter = keyof typeof STATUS_LABELS;

const TYPE_LABELS = { distributor: "Distributor", retailer: "General" } as const;
type TypeFilter = keyof typeof TYPE_LABELS;

const SORT_KEYS: InvoiceSortKey[] = ["date", "totalPrice", "outstandingAmount"];
const PAGE_SIZES = [10, 25, 50, 100];

type InvoiceSearch = {
  date?: DatePreset;
  from?: string;
  to?: string;
  customer?: string;
  type?: TypeFilter;
  booker?: string;
  salesman?: string;
  warehouse?: string;
  status?: StatusFilter;
  q?: string;
  sort?: InvoiceSortKey;
  order?: "asc" | "desc";
  page?: number;
  limit?: number;
};

const DEFAULT_PRESET: DatePreset = "fbr";
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const oneOf = <T extends string>(v: unknown, values: readonly T[]) =>
  values.includes(v as T) ? (v as T) : undefined;
const day = (v: unknown) => (typeof v === "string" && DAY_PATTERN.test(v) ? v : undefined);
const positiveInt = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export const Route = createFileRoute("/_protected/sales/invoices/")({
  validateSearch: (search: Record<string, unknown>): InvoiceSearch => ({
    date: oneOf(search.date, Object.keys(DATE_PRESETS) as DatePreset[]),
    from: day(search.from),
    to: day(search.to),
    customer: str(search.customer),
    type: oneOf(search.type, Object.keys(TYPE_LABELS) as TypeFilter[]),
    booker: str(search.booker),
    salesman: str(search.salesman),
    warehouse: str(search.warehouse),
    status: oneOf(search.status, Object.keys(STATUS_LABELS) as StatusFilter[]),
    q: str(search.q),
    sort: oneOf(search.sort, SORT_KEYS),
    order: oneOf(search.order, ["asc", "desc"] as const),
    page: positiveInt(search.page),
    limit: PAGE_SIZES.includes(positiveInt(search.limit) ?? 0) ? positiveInt(search.limit) : undefined,
  }),
  component: AllInvoicesPage,
});

/** Turns a date preset into a from/to day range (local calendar days). */
function presetRange(preset: DatePreset, search: InvoiceSearch) {
  const today = new Date();
  const ymd = (d: Date) => format(d, "yyyy-MM-dd");
  // FBR year runs 1 July to 30 June.
  const fbrStartYear = today.getMonth() >= 6 ? today.getFullYear() : today.getFullYear() - 1;
  switch (preset) {
    case "today":
      return { from: ymd(today), to: ymd(today) };
    case "week":
      return { from: ymd(subDays(today, 6)), to: ymd(today) };
    case "month":
      return { from: ymd(startOfMonth(today)), to: ymd(today) };
    case "lastmonth": {
      const last = subMonths(today, 1);
      return { from: ymd(startOfMonth(last)), to: ymd(endOfMonth(last)) };
    }
    case "fbr":
      return { from: `${fbrStartYear}-07-01`, to: `${fbrStartYear + 1}-06-30` };
    case "lastfbr":
      return { from: `${fbrStartYear - 1}-07-01`, to: `${fbrStartYear}-06-30` };
    case "custom": {
      const from = search.from;
      const to = search.to;
      // Keep the range in order even if the address was edited by hand.
      return from && to && from > to ? { from: to, to: from } : { from, to };
    }
    default:
      return { from: undefined, to: undefined };
  }
}

const money = (v: number) =>
  v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

function AllInvoicesPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data: options } = useInvoiceFilterOptions();

  const preset = search.date ?? DEFAULT_PRESET;
  const range = presetRange(preset, search);
  const sort = { by: search.sort ?? "date", order: search.order ?? "desc" } as const;
  const page = search.page ?? 1;
  const limit = search.limit ?? 25;

  const filterParams = {
    dateFrom: range.from,
    dateTo: range.to,
    customerId: search.customer,
    customerType: search.type,
    orderBookerId: search.booker,
    salesmanId: search.salesman,
    warehouseId: search.warehouse,
    status: search.status,
    search: search.q,
    sortBy: sort.by,
    sortOrder: sort.order,
  } satisfies Partial<InvoiceListParams>;

  const { data, isPending, isFetching, isError } = useInvoiceList({ ...filterParams, page, limit });

  /** Change filters; any filter change goes back to page 1. */
  const update = (patch: Partial<InvoiceSearch>, keepPage = false) =>
    navigate({
      search: (prev) => ({ ...prev, ...patch, ...(keepPage ? {} : { page: undefined }) }),
      replace: true,
    });

  const clearAll = () =>
    navigate({ search: { limit: search.limit, sort: search.sort, order: search.order }, replace: true });

  // Invoice number box: wait for a pause in typing before searching.
  const [qInput, setQInput] = useState(search.q ?? "");
  useEffect(() => setQInput(search.q ?? ""), [search.q]);
  useEffect(() => {
    const value = qInput.trim() || undefined;
    if (value === search.q) return;
    const timer = setTimeout(() => update({ q: value }), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qInput]);

  const nameOf = (list: { id: string; name: string }[] | undefined, id?: string) =>
    id === "none" ? "None" : (list?.find((item) => item.id === id)?.name ?? "…");

  const chips = [
    search.date && search.date !== DEFAULT_PRESET
      ? {
          key: "date",
          label:
            preset === "custom" && range.from && range.to
              ? `Date: ${format(parseISO(range.from), "dd MMM yyyy")} – ${format(parseISO(range.to), "dd MMM yyyy")}`
              : `Date: ${DATE_PRESETS[preset]}`,
          clear: { date: undefined, from: undefined, to: undefined },
        }
      : null,
    search.customer
      ? { key: "customer", label: `Customer: ${nameOf(options?.customers, search.customer)}`, clear: { customer: undefined } }
      : null,
    search.type ? { key: "type", label: `Type: ${TYPE_LABELS[search.type]}`, clear: { type: undefined } } : null,
    search.booker
      ? { key: "booker", label: `Order booker: ${nameOf(options?.orderBookers, search.booker)}`, clear: { booker: undefined } }
      : null,
    search.salesman
      ? { key: "salesman", label: `Salesman: ${nameOf(options?.salesmen, search.salesman)}`, clear: { salesman: undefined } }
      : null,
    search.warehouse
      ? { key: "warehouse", label: `Warehouse: ${nameOf(options?.warehouses, search.warehouse)}`, clear: { warehouse: undefined } }
      : null,
    search.status ? { key: "status", label: `Status: ${STATUS_LABELS[search.status]}`, clear: { status: undefined } } : null,
    search.q ? { key: "q", label: `Invoice: ${search.q}`, clear: { q: undefined } } : null,
  ].filter((chip) => chip !== null);

  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    setExporting(true);
    try {
      const result = await getInvoicesFn({ data: { ...filterParams, page: 1, limit: 10000 } });
      downloadCsv(result.data, `invoices-${format(new Date(), "yyyy-MM-dd")}.csv`);
      if (result.total > result.data.length) {
        toast.info(`Exported the first ${result.data.length} of ${result.total} invoices. Narrow the filters to export the rest.`);
      }
    } catch (error: any) {
      toast.error(error?.message || "Could not export invoices");
    } finally {
      setExporting(false);
    }
  };

  const summary = data?.summary;

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-5">
        <div className="space-y-1">
          <h2 className="text-2xl font-semibold tracking-tight">All Invoices</h2>
          <p className="text-sm text-muted-foreground">Every sales invoice. Combine filters to narrow down.</p>
        </div>
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={exporting || !data?.total}>
          {exporting ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
          Export CSV
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-end gap-3">
        <FilterField label="Date" htmlFor="filter-date">
          <Select
            value={preset}
            onValueChange={(v) =>
              update(
                v === DEFAULT_PRESET
                  ? { date: undefined, from: undefined, to: undefined }
                  : v === "custom"
                    ? { date: "custom", from: range.from, to: range.to }
                    : { date: v as DatePreset, from: undefined, to: undefined },
              )
            }
          >
            <SelectTrigger id="filter-date" className="w-[215px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(DATE_PRESETS) as DatePreset[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {DATE_PRESETS[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FilterField>

        {preset === "custom" && (
          <FilterField label="From – to">
            <DatePickerWithRange
              date={{
                from: range.from ? parseISO(range.from) : undefined,
                to: range.to ? parseISO(range.to) : undefined,
              }}
              onDateChange={(d?: DateRange) =>
                update({
                  from: d?.from ? format(d.from, "yyyy-MM-dd") : undefined,
                  to: d?.to ? format(d.to, "yyyy-MM-dd") : d?.from ? format(d.from, "yyyy-MM-dd") : undefined,
                })
              }
              className="w-64"
            />
          </FilterField>
        )}

        <FilterField label="Customer">
          <CustomerPicker
            customers={options?.customers ?? []}
            value={search.customer}
            onChange={(id) => update({ customer: id })}
          />
        </FilterField>

        <FilterField label="Type" htmlFor="filter-type">
          <Select
            value={search.type ?? "all"}
            onValueChange={(v) => update({ type: v === "all" ? undefined : (v as TypeFilter) })}
          >
            <SelectTrigger id="filter-type" className="w-[130px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              <SelectItem value="distributor">Distributor</SelectItem>
              <SelectItem value="retailer">General</SelectItem>
            </SelectContent>
          </Select>
        </FilterField>

        <PeopleSelect
          id="filter-booker"
          label="Order booker"
          allLabel="All order bookers"
          noneLabel="No order booker"
          people={options?.orderBookers ?? []}
          value={search.booker}
          onChange={(v) => update({ booker: v })}
        />

        <PeopleSelect
          id="filter-salesman"
          label="Salesman"
          allLabel="All salesmen"
          noneLabel="No salesman"
          people={options?.salesmen ?? []}
          value={search.salesman}
          onChange={(v) => update({ salesman: v })}
        />

        <FilterField label="Warehouse" htmlFor="filter-warehouse">
          <Select
            value={search.warehouse ?? "all"}
            onValueChange={(v) => update({ warehouse: v === "all" ? undefined : v })}
          >
            <SelectTrigger id="filter-warehouse" className="w-[160px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All warehouses</SelectItem>
              {(options?.warehouses ?? []).map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FilterField>

        <FilterField label="Status" htmlFor="filter-status">
          <Select
            value={search.status ?? "all"}
            onValueChange={(v) => update({ status: v === "all" ? undefined : (v as StatusFilter) })}
          >
            <SelectTrigger id="filter-status" className="w-[140px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {(Object.keys(STATUS_LABELS) as StatusFilter[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {STATUS_LABELS[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FilterField>

        <FilterField label="Invoice no" htmlFor="filter-q">
          <Input
            id="filter-q"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="INV-…"
            className="w-[130px] font-mono text-sm"
          />
        </FilterField>
      </div>

      {/* Active filters */}
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">Active:</span>
          {chips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex h-7 items-center gap-1 rounded-full border bg-muted/40 pl-3 pr-1 text-xs"
            >
              {chip.label}
              <button
                type="button"
                onClick={() => update(chip.clear)}
                aria-label={`Remove filter ${chip.label}`}
                className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <button type="button" onClick={clearAll} className="text-xs underline underline-offset-2 hover:text-foreground">
            Clear all
          </button>
        </div>
      )}

      {/* Summary: every matching invoice, not just this page */}
      <div className="flex flex-wrap border-y">
        <SummaryItem label="Invoices" value={summary ? summary.count.toLocaleString("en-US") : undefined} first />
        <SummaryItem label="Billed (PKR)" value={summary ? money(summary.billed) : undefined} />
        <SummaryItem label="Received (PKR)" value={summary ? money(summary.received) : undefined} />
        <SummaryItem label="Outstanding (PKR)" value={summary ? money(summary.outstanding) : undefined} />
        <SummaryItem
          label="Overdue (PKR)"
          value={summary ? money(summary.overdue) : undefined}
          danger={!!summary && summary.overdue > 0}
        />
      </div>

      {/* Results */}
      {isError ? (
        <p className="py-10 text-center text-sm text-destructive">Could not load invoices. Try again.</p>
      ) : isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : data.total === 0 ? (
        <p className="rounded-lg border py-12 text-center text-sm text-muted-foreground">
          No invoices match these filters.{" "}
          {chips.length > 0 && (
            <button type="button" onClick={clearAll} className="underline underline-offset-2 hover:text-foreground">
              Clear all filters
            </button>
          )}
        </p>
      ) : (
        <div className={cn("space-y-3 transition-opacity", isFetching && "opacity-60")}>
          <InvoiceListTable
            invoices={data.data}
            sort={sort}
            onSort={(by) =>
              update(
                { sort: by, order: sort.by === by && sort.order === "desc" ? "asc" : "desc" },
                true,
              )
            }
            showPageTotals
          />
          <InvoicePagination
            page={page}
            pageCount={data.pageCount}
            total={data.total}
            limit={limit}
            onPageChange={(p) => update({ page: p }, true)}
            onLimitChange={(l) => update({ limit: l })}
          />
        </div>
      )}
    </div>
  );
}

function FilterField({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}

function SummaryItem({
  label,
  value,
  first,
  danger,
}: {
  label: string;
  value?: string;
  first?: boolean;
  danger?: boolean;
}) {
  return (
    <div className={cn("flex min-w-[150px] flex-1 flex-col gap-1 py-3.5 pr-5", !first && "border-l pl-5")}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {value === undefined ? (
        <Skeleton className="h-7 w-24" />
      ) : (
        <span className={cn("text-xl font-semibold tabular-nums", danger && "text-destructive")}>{value}</span>
      )}
    </div>
  );
}

function PeopleSelect({
  id,
  label,
  allLabel,
  noneLabel,
  people,
  value,
  onChange,
}: {
  id: string;
  label: string;
  allLabel: string;
  noneLabel: string;
  people: { id: string; name: string }[];
  value?: string;
  onChange: (value?: string) => void;
}) {
  return (
    <FilterField label={label} htmlFor={id}>
      <Select value={value ?? "all"} onValueChange={(v) => onChange(v === "all" ? undefined : v)}>
        <SelectTrigger id={id} className="w-[170px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{allLabel}</SelectItem>
          {people.map((person) => (
            <SelectItem key={person.id} value={person.id}>
              {person.name}
            </SelectItem>
          ))}
          <SelectItem value="none">{noneLabel}</SelectItem>
        </SelectContent>
      </Select>
    </FilterField>
  );
}

type CustomerOption = { id: string; name: string; city: string | null; customerType: string };

/** Searchable customer list, distributors first. */
function CustomerPicker({
  customers,
  value,
  onChange,
}: {
  customers: CustomerOption[];
  value?: string;
  onChange: (id?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = customers.find((c) => c.id === value);
  const groups = useMemo(
    () => [
      { label: "Distributors", items: customers.filter((c) => c.customerType === "distributor") },
      { label: "General", items: customers.filter((c) => c.customerType !== "distributor") },
    ],
    [customers],
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn("w-[240px] justify-between font-normal", !selected && "text-muted-foreground")}
        >
          <span className="truncate">{selected ? selected.name : "All customers"}</span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[300px] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search distributor or customer…" />
          <CommandList className="max-h-72">
            <CommandEmpty>No customer found.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__all__"
                onSelect={() => {
                  onChange(undefined);
                  setOpen(false);
                }}
              >
                All customers
                <Check className={cn("ml-auto size-4", !value ? "opacity-100" : "opacity-0")} />
              </CommandItem>
            </CommandGroup>
            {groups.map((group) =>
              group.items.length === 0 ? null : (
                <CommandGroup key={group.label} heading={group.label}>
                  {group.items.map((c) => (
                    <CommandItem
                      key={c.id}
                      value={`${c.name} ${c.city ?? ""} ${c.id}`}
                      onSelect={() => {
                        onChange(c.id);
                        setOpen(false);
                      }}
                    >
                      <span className="truncate">{c.name}</span>
                      {c.city && <span className="text-xs text-muted-foreground">{c.city}</span>}
                      <Check className={cn("ml-auto size-4", value === c.id ? "opacity-100" : "opacity-0")} />
                    </CommandItem>
                  ))}
                </CommandGroup>
              ),
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const CSV_HEADERS = [
  "Invoice",
  "Date",
  "Customer",
  "City",
  "Type",
  "Order booker",
  "Salesman",
  "Warehouse",
  "Total",
  "Paid",
  "Outstanding",
  "Status",
  "Due",
];

function downloadCsv(rows: any[], fileName: string) {
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = rows.map((inv) => {
    const state = invoicePaymentState(inv);
    return [
      inv.invoiceNumber,
      format(new Date(inv.date), "yyyy-MM-dd"),
      inv.customer?.name ?? "",
      inv.customer?.city ?? "",
      inv.customer?.customerType === "distributor" ? "Distributor" : "General",
      inv.orderBooker?.name ?? "",
      inv.salesman?.name ?? "",
      inv.warehouse?.name ?? "",
      Number(inv.totalPrice) || 0,
      Number(inv.paidAmount) || 0,
      Number(inv.outstandingAmount) || 0,
      state.label,
      state.due && state.outstanding > 0 ? format(state.due, "yyyy-MM-dd") : "",
    ]
      .map(cell)
      .join(",");
  });
  const blob = new Blob([[CSV_HEADERS.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
