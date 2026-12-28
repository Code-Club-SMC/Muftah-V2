import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/field";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getMixingRunSuggestionsFn,
  getMixingRunsFn,
  type WorkstationStage,
} from "@/server-functions/manufacturing/mixing/get-mixing-runs-fn";
import { cn } from "@/lib/utils";
import { GenericEmpty } from "@/components/custom/empty";
import { FailedBatchesToSettleBanner } from "@/components/mixing/failed-batches-to-settle-banner";

const tabs: { value: WorkstationStage; label: string; empty: string }[] = [
  { value: "scheduled", label: "Scheduled", empty: "No batches waiting to start." },
  { value: "mixing", label: "Mixing", empty: "No batch is being mixed right now." },
  { value: "to_pack", label: "To pack", empty: "Nothing left to pack." },
  { value: "done", label: "Done", empty: "No fully packed batches yet." },
  { value: "closed", label: "Failed / Cancelled", empty: "No failed or cancelled batches." },
];

const statusLabel: Record<string, string> = {
  scheduled: "Scheduled",
  in_progress: "Mixing",
  completed: "Mixing complete",
  failed: "Failed",
  cancelled: "Cancelled",
};

const formatKg = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 3 });

type Props = {
  stage?: WorkstationStage;
  onStageChange?: (stage: WorkstationStage) => void;
};

export const MixingOperatorInterface = ({
  stage: controlledStage,
  onStageChange,
}: Props) => {
  const [page, setPage] = useState(1);
  // What is typed, and the search the list uses: the list changes only on Enter, Search or a picked suggestion.
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [localStage, setLocalStage] = useState<WorkstationStage>("mixing");
  const stage = controlledStage ?? localStage;
  const { data } = useSuspenseQuery({
    queryKey: ["operator-mixing-runs", "list", { page, search, stage }],
    queryFn: () =>
      getMixingRunsFn({ data: { stage, page, limit: 10, search } }),
  });
  const changeStage = (next: WorkstationStage) => {
    setLocalStage(next);
    onStageChange?.(next);
    setPage(1);
  };
  const runSearch = (value: string) => {
    setDraft(value);
    setSearch(value.trim());
    setPage(1);
  };
  const activeTab = tabs.find((tab) => tab.value === stage)!;
  return (
    <div className="flex flex-col gap-6">
      <FailedBatchesToSettleBanner linkTo="operator" />
      <BatchSearch
        value={draft}
        onChange={(value) => {
          setDraft(value);
          // Clearing the box shows every batch again.
          if (!value.trim() && search) runSearch("");
        }}
        onSearch={() => runSearch(draft)}
        onPick={(suggestion) => {
          runSearch(suggestion.batchId);
          if (suggestion.stage !== stage) changeStage(suggestion.stage);
        }}
      />
      <Tabs
        value={stage}
        onValueChange={(value) => changeStage(value as WorkstationStage)}
      >
        <TabsList aria-label="Batch stage" className="h-auto flex-wrap">
          {tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} className="min-h-11 gap-2">
              {tab.label}
              <Badge variant="secondary" className="tabular-nums">
                {data.stageCounts?.[tab.value] ?? 0}
              </Badge>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {data.pagination.total === 0 && (
        <GenericEmpty
          title={search ? "No matching batches" : activeTab.empty}
          description={
            search
              ? "Try another batch ID or check the other tabs."
              : "Batches show up here when they reach this stage."
          }
        />
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data.runs.map((run) => (
          <Card key={run.id}>
            <CardHeader>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <Badge variant="outline">#{run.batchId}</Badge>
                <Badge variant={run.status === "failed" ? "destructive" : "secondary"}>
                  {stage === "done" ? "Packed" : (statusLabel[run.status] ?? run.status)}
                </Badge>
              </div>
              <CardTitle>{run.formulaName}</CardTitle>
              <CardDescription>
                {stage === "to_pack"
                  ? `${formatKg(run.remainingBulk)} ${run.bulkUnit} left to pack`
                  : stage === "done"
                    ? "All bulk packed. Open to see the saved split."
                    : stage === "closed"
                      ? "This batch was stopped. Open to see its record."
                      : "Open this batch to record production."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-2 gap-4">
                <div>
                  <dt className="text-sm text-muted-foreground">Produced</dt>
                  <dd className="mt-1 text-xl font-semibold tabular-nums">
                    {Number(run.actualBulkProduced || 0).toLocaleString()}{" "}
                    {run.bulkUnit}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-muted-foreground">Target</dt>
                  <dd className="mt-1 text-xl font-semibold tabular-nums">
                    {Number(run.targetBulkQuantity).toLocaleString()}{" "}
                    {run.bulkUnit}
                  </dd>
                </div>
              </dl>
            </CardContent>
            <CardFooter>
              <Button
                asChild
                variant={stage === "to_pack" ? "default" : "outline"}
                className="min-h-12 w-full"
              >
                <Link to="/operator/mixing/$runId" params={{ runId: run.id }}>
                  {stage === "to_pack"
                    ? "Open packing"
                    : stage === "done" || stage === "closed"
                      ? "View batch"
                      : "Open batch"}
                </Link>
              </Button>
            </CardFooter>
          </Card>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Page {page} of {Math.max(1, data.pagination.totalPages)} ·{" "}
          {data.pagination.total} batches
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            disabled={page <= 1}
            onClick={() => setPage((current) => current - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={page >= data.pagination.totalPages}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
};

type Suggestion = Awaited<ReturnType<typeof getMixingRunSuggestionsFn>>[number];

const stageLabel = Object.fromEntries(tabs.map((tab) => [tab.value, tab.label])) as Record<WorkstationStage, string>;

function BatchSearch({
  value,
  onChange,
  onSearch,
  onPick,
}: {
  value: string;
  onChange: (value: string) => void;
  onSearch: () => void;
  onPick: (suggestion: Suggestion) => void;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  // Ask for suggestions only after typing stops for a moment.
  const [typed, setTyped] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTyped(value.trim()), 250);
    return () => clearTimeout(timer);
  }, [value]);
  const { data: suggestions = [] } = useQuery({
    queryKey: ["operator-mixing-runs", "suggestions", typed],
    queryFn: () => getMixingRunSuggestionsFn({ data: { search: typed } }),
    enabled: typed.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const shown = open && value.trim() ? suggestions : [];
  const isOpen = shown.length > 0;
  const highlighted = activeIndex < shown.length ? activeIndex : -1;
  const close = () => {
    setOpen(false);
    setActiveIndex(-1);
  };
  const pick = (suggestion: Suggestion) => {
    onPick(suggestion);
    close();
  };
  const submit = () => {
    onSearch();
    close();
  };

  return (
    <form
      role="search"
      className="flex max-w-lg flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FieldLabel htmlFor="batch-search">Find a batch</FieldLabel>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Input
            id="batch-search"
            role="combobox"
            aria-label="Search assigned mixing batches"
            aria-autocomplete="list"
            aria-expanded={isOpen}
            aria-controls={isOpen ? listId : undefined}
            aria-activedescendant={highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
            placeholder="Search batch ID or formula…"
            autoComplete="off"
            value={value}
            className="h-12"
            onChange={(event) => {
              onChange(event.target.value);
              setOpen(true);
              setActiveIndex(-1);
            }}
            onFocus={() => setOpen(true)}
            onBlur={close}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                if (!isOpen) return;
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActiveIndex((current) => (current + step + shown.length) % shown.length);
              } else if (event.key === "Enter" && highlighted >= 0) {
                event.preventDefault();
                pick(shown[highlighted]);
              } else if (event.key === "Escape" && isOpen) {
                event.preventDefault();
                close();
              }
            }}
          />
          {isOpen ? (
            <ul
              id={listId}
              role="listbox"
              aria-label="Matching batches"
              className="absolute z-50 mt-1 max-h-72 w-full overflow-y-auto border border-border bg-popover shadow-md"
            >
              {shown.map((suggestion, index) => (
                <li
                  key={suggestion.id}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === highlighted}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-muted",
                    index === highlighted && "bg-muted",
                  )}
                  // mouseDown (not click) so it runs before the input's blur hides the list.
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pick(suggestion);
                  }}
                >
                  <span className="min-w-0 truncate">
                    <span className="font-medium">#{suggestion.batchId}</span>
                    {suggestion.formulaName ? (
                      <span className="text-muted-foreground"> · {suggestion.formulaName}</span>
                    ) : null}
                  </span>
                  <Badge variant="secondary" className="shrink-0">
                    {stageLabel[suggestion.stage]}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Button type="submit" className="h-12">
          Search
        </Button>
      </div>
    </form>
  );
}
