import { createFileRoute, Link } from "@tanstack/react-router";
import { Suspense, useState, useCallback } from "react";
import { z } from "zod";
import { ArrowLeft, PackagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { GenericLoader } from "@/components/custom/generic-loader";
import { CartonGrid } from "@/features/manufacturing/cartons/components";
import { CartonStatusFilter, type CartonFilter } from "@/features/manufacturing/cartons/components/carton-status-filter";
import { useRecipeCartons, useRecipeKpis, useProductionRunsByRecipe, useLoosePacksOverview } from "@/features/manufacturing/cartons/hooks/use-carton-mutations";
import {
  TopUpSheet,
  RemovePacksSheet,
  SetCountSheet,
  RepackSheet,
  RetireSheet,
  QcHoldSheet,
  TransferSheet,
  AuditLogSheet,
  BoxLoosePacksSheet,
} from "@/features/manufacturing/cartons/sheets";
import { type CartonRow } from "@/features/manufacturing/cartons/components/carton-grid";

export const Route = createFileRoute(
  "/_protected/inventory/factory-floor/cartons/$recipeId"
)({
  validateSearch: (search) =>
    z.object({
      page: z.coerce.number().int().min(1).default(1),
      sku: z.string().optional(),
      batchId: z.string().optional(),
    }).parse(search),
  component: RecipeCartonRoute,
});


type SheetName =
  | "top-up"
  | "remove-packs"
  | "set-count"
  | "repack"
  | "retire"
  | "qc-hold"
  | "release-hold"
  | "transfer"
  | "audit-log"
  | "add-cartons"
  | null;

function RecipeCartonRoute() {
  const { recipeId } = Route.useParams();
  const { page, sku, batchId } = Route.useSearch();
  const navigate = Route.useNavigate();

  // Cartons still on a floor by default: dispatched ones stay one click away.
  const [selectedStatus, setSelectedStatus] = useState<CartonFilter>("IN_STOCK");

  const handleSelectStatus = useCallback((status: CartonFilter) => {
    setSelectedStatus(status);
    navigate({ search: (prev) => ({ ...prev, page: 1 }) });
  }, [navigate]);

  const { data: response, isLoading, error, refetch } = useRecipeCartons(recipeId, page, 100, undefined, selectedStatus, sku, batchId);
  const { data: kpis } = useRecipeKpis(recipeId);
  const { data: productionRuns = [] } = useProductionRunsByRecipe(recipeId);
  const { data: loose } = useLoosePacksOverview(recipeId, true);
  const loosePacks = (loose?.floors ?? []).reduce((sum, floor) => sum + floor.loose, 0);
  const cartons = (response?.data || []).map(c => ({
    ...c,
    status: c.status as CartonRow["status"]
  })) as CartonRow[];
  const meta = response?.meta;

  const [activeSheet, setActiveSheet] = useState<SheetName>(null);
  const [selectedCarton, setSelectedCarton] = useState<CartonRow | null>(null);

  const handlePageChange = (newPage: number) => {
    navigate({ search: (prev) => ({ ...prev, page: newPage }) });
  };

  const openSheet = useCallback((sheet: SheetName, carton?: CartonRow) => {
    setSelectedCarton(carton ?? null);
    setActiveSheet(sheet);
  }, []);

  const closeSheet = useCallback(() => {
    setActiveSheet(null);
  }, []);

  const c = selectedCarton;

  return (
    <main className="flex-1 overflow-y-auto">
      <div className="flex flex-col min-h-full p-8">
        <header className="flex flex-col gap-6 border-b pb-6 mb-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-3">
            <Button variant="ghost" size="sm" asChild className="-ml-2 self-start text-muted-foreground">
              <Link to="/inventory/factory-floor" search={{ tab: "finished" }}>
                <ArrowLeft className="size-4 mr-1.5" />
                Finished goods
              </Link>
            </Button>
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-balance">
                {kpis?.recipeName ?? "Cartons"}
              </h1>
              <p className="mt-1 text-muted-foreground">
                {kpis?.containersPerCarton ? `Cartons of ${kpis.containersPerCarton} packs, on every factory floor.` : "Cartons on every factory floor."}
              </p>
            </div>
          </div>
          <Button onClick={() => openSheet("add-cartons")} className="self-start sm:self-auto">
            <PackagePlus className="size-4 mr-2" />
            Pack loose packs into cartons
          </Button>
        </header>

        {kpis && (
          <dl className="grid grid-cols-2 gap-px overflow-hidden border bg-border sm:grid-cols-4 mb-6">
            <div className="bg-card p-4">
              <dt className="text-sm text-muted-foreground">Cartons in stock</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{kpis.inStockCartons.toLocaleString()}</dd>
            </div>
            <div className="bg-card p-4">
              <dt className="text-sm text-muted-foreground">Packs in those cartons</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{kpis.inStockPacks.toLocaleString()}</dd>
            </div>
            <div className="bg-card p-4">
              <dt className="text-sm text-muted-foreground">Part-filled cartons</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{kpis.partialCartons.toLocaleString()}</dd>
            </div>
            <div className="bg-card p-4">
              <dt className="text-sm text-muted-foreground">Loose packs on the floor</dt>
              <dd className="mt-1 flex items-baseline gap-3">
                <span className="text-2xl font-semibold tabular-nums">{loosePacks.toLocaleString()}</span>
                {loosePacks > 0 && (
                  <button type="button" className="text-sm font-medium text-primary underline-offset-4 hover:underline" onClick={() => openSheet("add-cartons")}>
                    Put in cartons
                  </button>
                )}
              </dd>
            </div>
          </dl>
        )}

        <div className="flex flex-col gap-4 mb-6 lg:flex-row lg:items-center lg:justify-between">
          {kpis && <CartonStatusFilter kpis={kpis} value={selectedStatus} onChange={handleSelectStatus} />}
          <div className="flex items-center gap-2">
            <Select
              value={batchId || "all"}
              onValueChange={(val) => navigate({ search: (prev) => ({ ...prev, page: 1, batchId: val === "all" ? undefined : val }) })}
            >
              <SelectTrigger className="w-full sm:w-64" aria-label="Batch">
                <SelectValue placeholder="All batches" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All batches</SelectItem>
                {productionRuns.map((run) => (
                  <SelectItem key={run.id} value={run.id}>
                    Batch {run.batchId} ({new Date(run.createdAt).toLocaleDateString("en-PK")})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {(sku || batchId) && (
              <Button variant="ghost" onClick={() => navigate({ search: (prev) => ({ ...prev, page: 1, sku: undefined, batchId: undefined }) })}>
                Clear
              </Button>
            )}
          </div>
        </div>

        <Suspense fallback={<GenericLoader title="Loading cartons..." />}>
          <CartonGrid
            data={cartons}
            isLoading={isLoading}
            page={page}
            totalPages={meta?.totalPages}
            totalItems={meta?.total}
            onPageChange={handlePageChange}
            error={error as any}
            onRetry={() => refetch()}
            onTopUp={(c) => openSheet("top-up", c as any)}
            onRemovePacks={(c) => openSheet("remove-packs", c as any)}
            onSetCount={(c) => openSheet("set-count", c as any)}
            onRepack={(c) => openSheet("repack", c as any)}
            onRetire={(c) => openSheet("retire", c as any)}
            onHold={(c) => openSheet("qc-hold", c as any)}
            onReleaseHold={(c) => openSheet("release-hold", c as any)}
            onTransfer={(c) => openSheet("transfer", c as any)}
            onViewAuditLog={(c) => openSheet("audit-log", c as any)}
            showSku={false}
            emptyText={selectedStatus === "IN_STOCK" ? "No cartons of this product are in stock. Dispatched and retired cartons are under their own filters." : "No cartons match this filter."}
          />
        </Suspense>

        {/* Loose packs into cartons */}
        <BoxLoosePacksSheet
          open={activeSheet === "add-cartons"}
          onOpenChange={(v) => v || closeSheet()}
          recipeId={recipeId}
        />

        {/* Sheets */}
        {c && (
          <>
            <TopUpSheet
              open={activeSheet === "top-up"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              batchId={""} // BatchId is optional in some operations or can be empty for global view
              currentPacks={c.currentPacks}
              capacity={c.capacity}
              sku={c.sku}
            />
            <RemovePacksSheet
              open={activeSheet === "remove-packs"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              batchId={""}
              currentPacks={c.currentPacks}
              capacity={c.capacity}
              sku={c.sku}
            />
            <SetCountSheet
              open={activeSheet === "set-count"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              batchId={""}
              currentPacks={c.currentPacks}
              capacity={c.capacity}
              sku={c.sku}
            />
            <RepackSheet
              open={activeSheet === "repack"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              batchId={""}
              currentCapacity={c.capacity}
              currentPacks={c.currentPacks}
            />
            <RetireSheet
              open={activeSheet === "retire"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              batchId={""}
              currentPacks={c.currentPacks}
              sku={c.sku}
            />
            <QcHoldSheet
              mode="apply"
              open={activeSheet === "qc-hold"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              batchId={""}
              sku={c.sku}
            />
            <QcHoldSheet
              mode="release"
              open={activeSheet === "release-hold"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              batchId={""}
              sku={c.sku}
              preHoldStatus={c.status}
            />
            <TransferSheet
              open={activeSheet === "transfer"}
              onOpenChange={(v) => v || closeSheet()}
              batchId={""}
              sourceCartonId={c.id}
              sourceSku={c.sku}
              sourcePacks={c.currentPacks}
            />
            <AuditLogSheet
              open={activeSheet === "audit-log"}
              onOpenChange={(v) => v || closeSheet()}
              cartonId={c.id}
              sku={c.sku}
            />
          </>
        )}
      </div>
    </main>
  );
}
