import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getMixingRunsFn,
  type WorkstationStage,
} from "@/server-functions/manufacturing/mixing/get-mixing-runs-fn";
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
  const activeTab = tabs.find((tab) => tab.value === stage)!;
  return (
    <div className="flex flex-col gap-6">
      <FailedBatchesToSettleBanner linkTo="operator" />
      <FieldGroup className="max-w-lg">
        <Field>
          <FieldLabel htmlFor="batch-search">Find a batch</FieldLabel>
          <Input
            id="batch-search"
            aria-label="Search assigned mixing batches"
            placeholder="Search batch ID or formula…"
            value={search}
            className="h-12"
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </Field>
      </FieldGroup>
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
