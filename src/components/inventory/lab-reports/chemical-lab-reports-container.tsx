import { useId, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useLabReportChemicals } from "@/hooks/inventory/use-lab-reports";
import { LabReportsList } from "./lab-reports-list";

export function ChemicalLabReportsContainer() {
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { data, isPending, error, refetch } = useLabReportChemicals();
  const query = search.trim().toLowerCase();
  // Chemicals still waiting for a report come first.
  const visible = (data ?? [])
    .filter((chemical) => chemical.name.toLowerCase().includes(query))
    .sort(
      (a, b) =>
        Number(b.missingPurchaseCount > 0) - Number(a.missingPurchaseCount > 0),
    );
  const selected = data?.find((chemical) => chemical.id === selectedId);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Select a chemical</CardTitle>
          <CardDescription>
            Choose a purchased chemical to review its lab reports or add a
            missing one.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor={searchId}>Search chemicals</FieldLabel>
            <Input
              id={searchId}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Chemical name"
            />
          </Field>
          {isPending && <Skeleton className="h-32 w-full" />}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>
                {error.message}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void refetch()}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {data && visible.length === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {query ? "No matching chemicals" : "No chemical purchases yet"}
                </EmptyTitle>
                <EmptyDescription>
                  {query
                    ? "Try another chemical name."
                    : "Chemicals appear here once a purchase is recorded."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {visible.map((chemical) => (
              <Button
                key={chemical.id}
                variant={selectedId === chemical.id ? "secondary" : "outline"}
                className="h-auto min-w-0 justify-start p-4 text-left"
                aria-pressed={selectedId === chemical.id}
                onClick={() => setSelectedId(chemical.id)}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-2">
                  <span className="truncate">{chemical.name}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {chemical.missingPurchaseCount > 0 && (
                      <Badge variant="destructive">
                        {chemical.missingPurchaseCount} missing
                      </Badge>
                    )}
                    <span className="text-sm text-muted-foreground">
                      {chemical.reportCount}{" "}
                      {chemical.reportCount === 1 ? "report" : "reports"}
                    </span>
                  </span>
                </span>
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>
      {selected ? (
        <section
          aria-label={`Lab reports for ${selected.name}`}
          className="flex flex-col gap-3"
        >
          <h2 className="text-lg font-medium">{selected.name}</h2>
          <LabReportsList
            chemicalId={selected.id}
            chemicalName={selected.name}
          />
        </section>
      ) : (
        visible.length > 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Choose a chemical to open its lab reports</EmptyTitle>
              <EmptyDescription>
                Each purchase of a chemical has its own report.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      )}
    </div>
  );
}
