import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Package, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useRateGroups } from "@/hooks/sales/use-rate-groups";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { hasPermission } from "@/lib/rbac";
import { RateGroupDialog } from "./rate-group-dialog";
import { RateGroupPanel } from "./rate-group-panel";
import {
  entityRecipeRateKeys,
  useDeleteEntityRecipeRate,
  useGetEntityRecipeRatesForEntity,
  useUpsertEntityRecipeRate,
} from "@/hooks/sales/use-entity-recipe-rates";
import { getEntityRecipeRatesForEntityFn } from "@/server-functions/sales/entity-recipe-rates-fn";
import {
  GENERAL_RECIPE_RATE_ENTITY_ID,
  type EntityRecipeRateEntityType,
} from "@/lib/sales/entity-recipe-rate-config";
import { getCustomersByTypeFn, getOrderBookersFn, getRecipesFn } from "@/server-functions/sales/sales-config-fn";

const PKR = (v: number) =>
  `PKR ${v.toLocaleString("en-PK", { minimumFractionDigits: 2 })}`;

// ── Recipe Rates Tab ──────────────────────────────────────────────────────────
// Per-entity (distributor or order booker) carton-rate configuration per recipe.
// Recipes are grouped by product with collapsible sections and a search filter
// to handle the "lots of recipes per product" case.
export function RecipeRatesTab() {
  const [entityType, setEntityType] = useState<EntityRecipeRateEntityType>("order_booker");
  const [entityId, setEntityId] = useState("");
  const [search, setSearch] = useState("");
  const [creatingGroup, setCreatingGroup] = useState(false);
  const { data: viewer } = useViewerAccess();
  const canManage = !!viewer && hasPermission(viewer.permissions, "sales.config.manage");

  // For distributors, `entityId` holds "group:<id>" or "customer:<id>". A distributor's own list
  // shows each price that belongs to one of their groups, marked with that group's name.
  const isDistributor = entityType === "distributor";
  const { data: groups = [], isSuccess: groupsLoaded, error: groupsError } = useRateGroups(isDistributor);
  const pickedCustomerId = isDistributor && entityId.startsWith("customer:") ? entityId.slice(9) : null;
  const activeGroup = isDistributor && !pickedCustomerId
    ? groups.find((group) => `group:${group.id}` === entityId)
    : undefined;
  const memberGroups = pickedCustomerId
    ? groups.filter((group) => group.members.some((member) => member.id === pickedCustomerId))
    : [];
  const rateEntityType: EntityRecipeRateEntityType = activeGroup ? "distributor_group" : entityType;
  const resolvedEntityId =
    entityType === "general"
      ? GENERAL_RECIPE_RATE_ENTITY_ID
      : isDistributor
        ? (activeGroup?.id ?? pickedCustomerId ?? "")
        : entityId;

  // Fetch distributors or order bookers based on entity type
  const { data: distributors } = useQuery({
    queryKey: ["distributors-for-rates"],
    queryFn: () => getCustomersByTypeFn({ data: { customerType: "distributor", page: 1, limit: 500 } }),
    enabled: entityType === "distributor",
  });
  const { data: orderBookers } = useQuery({
    queryKey: ["order-bookers-for-rates"],
    queryFn: () => getOrderBookersFn({ data: { status: "active" } }),
    enabled: entityType === "order_booker",
  });

  // Fetch all recipes (grouped by product in the UI)
  const { data: recipesList } = useQuery({
    queryKey: ["all-recipes"],
    queryFn: () => getRecipesFn(),
  });

  // Fetch configured rates for the selected entity
  const { data: configuredRates } = useGetEntityRecipeRatesForEntity(
    rateEntityType,
    resolvedEntityId,
    !!resolvedEntityId,
  );

  // The price lists of the picked distributor's groups. No two of them price the same recipe.
  const groupRateQueries = useQueries({
    queries: memberGroups.map((group) => ({
      queryKey: entityRecipeRateKeys.forEntity("distributor_group", group.id),
      queryFn: () => getEntityRecipeRatesForEntityFn({ data: { entityType: "distributor_group" as const, entityId: group.id } }),
    })),
  });
  const groupRates = groupRateQueries.map((query, index) => ({ group: memberGroups[index], rates: (query.data ?? []) as any[] }));
  const defaultOwner: RateOwner = { entityType: rateEntityType, entityId: resolvedEntityId };

  // Build a map: recipeId → the rate and who owns it. A group's price is marked with its name
  // and saved on the group.
  const rateMap = useMemo(() => {
    const map = new Map<string, ConfiguredRate>();
    for (const r of (configuredRates ?? []) as any[]) {
      map.set(r.recipeId, { id: r.id, pricePerCarton: Number(r.pricePerCarton), owner: { entityType: rateEntityType, entityId: resolvedEntityId }, groupName: null });
    }
    for (const { group, rates } of groupRates) {
      for (const r of rates) {
        map.set(r.recipeId, { id: r.id, pricePerCarton: Number(r.pricePerCarton), owner: { entityType: "distributor_group", entityId: group.id }, groupName: group.name });
      }
    }
    return map;
    // groupRates is rebuilt each render; its data is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configuredRates, rateEntityType, resolvedEntityId, JSON.stringify(groupRates.map(({ group, rates }) => [group.id, rates]))]);

  // Group recipes by product and filter by search
  const groupedRecipes = useMemo(() => {
    if (!recipesList) return [];
    const term = search.trim().toLowerCase();
    const groups = new Map<string, { productId: string; productName: string; recipes: any[] }>();
    for (const r of recipesList as any[]) {
      const recipeName = r.name?.toLowerCase() ?? "";
      const pName = r.product?.name?.toLowerCase() ?? "";
      if (term && !recipeName.includes(term) && !pName.includes(term)) continue;
      const productId = r.product?.id ?? "unknown";
      const pLabel = r.product?.name ?? "Unknown Product";
      if (!groups.has(productId)) {
        groups.set(productId, { productId, productName: pLabel, recipes: [] });
      }
      groups.get(productId)!.recipes.push(r);
    }
    return Array.from(groups.values()).sort((a, b) => a.productName.localeCompare(b.productName));
  }, [recipesList, search]);

  const distributorOptions: { id: string; name: string }[] = (distributors?.data ?? []).map(
    (d: any) => ({ id: d.id, name: d.name }),
  );
  const orderBookerOptions: { id: string; name: string }[] = (orderBookers ?? []).map(
    (ob: any) => ({ id: ob.id, name: ob.name }),
  );

  const configuredCount = rateMap.size;
  const totalRecipes = (recipesList ?? []).length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">Recipe Rates</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Configure carton prices per recipe for distributors, order bookers, or general walk-in invoices.
            Per-pack price is derived from the carton rate and recipe's containers-per-carton.
          </p>
        </div>
        {isDistributor && canManage && (
          <Button size="sm" onClick={() => setCreatingGroup(true)} disabled={!groupsLoaded || !distributors}>
            <Plus className="size-3.5 mr-1" />New group
          </Button>
        )}
      </div>

      {/* Entity type + entity selector + search */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Entity Type</Label>
          <Select
            value={entityType}
            onValueChange={(v) => { setEntityType(v as any); setEntityId(""); }}
          >
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="order_booker">Order Booker</SelectItem>
              <SelectItem value="distributor">Distributor</SelectItem>
              <SelectItem value="general">General / Walk-in</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {entityType === "general" ? (
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Profile</Label>
            <div className="flex h-10 items-center rounded-md border bg-muted/20 px-3 text-sm">
              General / Walk-in base rates
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {entityType === "distributor" ? "Distributor" : "Order Booker"}
            </Label>
            <Select value={entityId} onValueChange={setEntityId} disabled={isDistributor && !groupsLoaded}>
              <SelectTrigger aria-label={isDistributor ? "Distributor or group" : "Order Booker"}>
                <SelectValue placeholder={`Select ${isDistributor ? "distributor or group" : "order booker"}`} />
              </SelectTrigger>
              <SelectContent>
                {!isDistributor ? (
                  orderBookerOptions.map((e) => (
                    <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>
                  ))
                ) : (
                  <>
                    {groups.length > 0 && (
                      <SelectGroup>
                        <SelectLabel>Groups</SelectLabel>
                        {groups.map((group) => (
                          <SelectItem key={group.id} value={`group:${group.id}`}>
                            {group.name} ({group.members.length})
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    )}
                    <SelectGroup>
                      <SelectLabel>Distributors</SelectLabel>
                      {distributorOptions.map((d) => {
                        const inGroups = groups.filter((g) => g.members.some((member) => member.id === d.id));
                        return (
                          <SelectItem key={d.id} value={`customer:${d.id}`}>
                            {d.name}{inGroups.length ? ` · ${inGroups.map((g) => g.name).join(", ")}` : ""}
                          </SelectItem>
                        );
                      })}
                    </SelectGroup>
                  </>
                )}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Search Recipes</Label>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Recipe or product name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
      </div>

      {groupsError && (
        <p role="alert" className="text-sm text-destructive">Could not load rate groups. {groupsError.message}</p>
      )}

      {memberGroups.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
          <span>In {memberGroups.length === 1 ? "group" : "groups"}:</span>
          {memberGroups.map((group) => (
            <Button key={group.id} size="sm" variant="outline" className="h-7" onClick={() => setEntityId(`group:${group.id}`)}>
              {group.name}
            </Button>
          ))}
          <span>A price marked with a group's name belongs to that group; a change there applies to everyone in it.</span>
        </div>
      )}

      {activeGroup && (
        <RateGroupPanel
          group={activeGroup}
          groups={groups}
          distributors={distributorOptions}
          canManage={canManage && !!distributors}
          onDeleted={() => setEntityId("")}
        />
      )}

      {creatingGroup && (
        <RateGroupDialog
          group={null}
          groups={groups}
          distributors={distributorOptions}
          onClose={() => setCreatingGroup(false)}
          onSaved={(id) => {
            setCreatingGroup(false);
            setEntityId(`group:${id}`);
          }}
        />
      )}

      {!resolvedEntityId ? (
        <div className="text-center text-muted-foreground py-16 border border-dashed rounded-xl">
          <Package className="size-8 mx-auto mb-2 text-muted-foreground/40" />
          <p className="text-sm">Select {isDistributor ? "a distributor or group" : "an order booker"} to configure rates.</p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Badge variant="secondary" className="text-[10px]">{configuredCount} configured</Badge>
            <Badge variant="outline" className="text-[10px]">{totalRecipes} total recipes</Badge>
          </div>

          {/* Keyed by owner so a half-typed price never carries over to another list. */}
          <div key={`${rateEntityType}:${resolvedEntityId}`} className="space-y-2">
            {groupedRecipes.length === 0 ? (
              <div className="text-center text-muted-foreground py-10 text-sm border border-dashed rounded-xl">
                No recipes match "{search}".
              </div>
            ) : (
              groupedRecipes.map((group) => (
                <RecipeProductGroup
                  key={group.productId}
                  productName={group.productName}
                  recipes={group.recipes}
                  rateMap={rateMap}
                  defaultOwner={defaultOwner}
                />
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}

type RateOwner = { entityType: EntityRecipeRateEntityType; entityId: string };
type ConfiguredRate = { id: string; pricePerCarton: number; owner: RateOwner; groupName: string | null };

function RecipeProductGroup({
  productName,
  recipes,
  rateMap,
  defaultOwner,
}: {
  productName: string;
  recipes: any[];
  rateMap: Map<string, ConfiguredRate>;
  defaultOwner: RateOwner;
}) {
  const configuredInGroup = recipes.filter((r) => rateMap.has(r.id)).length;

  return (
    <Collapsible defaultOpen={configuredInGroup > 0}>
      <div className="rounded-xl border border-border/60 bg-card overflow-hidden">
        <CollapsibleTrigger asChild>
          <button className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/30 transition-colors">
            <div className="flex items-center gap-2">
              <Package className="size-4 text-muted-foreground" />
              <span className="text-sm font-semibold">{productName}</span>
              <Badge variant="outline" className="text-[10px]">{recipes.length} recipes</Badge>
              {configuredInGroup > 0 && (
                <Badge variant="secondary" className="text-[10px]">{configuredInGroup} priced</Badge>
              )}
            </div>
            <ChevronDown className="size-4 text-muted-foreground group-data-[state=open]:rotate-180 transition-transform" />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="divide-y border-t">
            {recipes.map((r) => (
              <RecipeRateRow
                key={r.id}
                recipe={r}
                configured={rateMap.get(r.id)}
                defaultOwner={defaultOwner}
              />
            ))}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

function RecipeRateRow({
  recipe,
  configured,
  defaultOwner,
}: {
  recipe: any;
  configured?: ConfiguredRate;
  defaultOwner: RateOwner;
}) {
  // A group price is saved on the group; anything else on the list that is open.
  const { entityType, entityId } = configured?.owner ?? defaultOwner;
  const upsert = useUpsertEntityRecipeRate();
  const remove = useDeleteEntityRecipeRate();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");

  const containersPerCarton = Number(recipe.containersPerCarton ?? 0);
  const perPackDerived =
    containersPerCarton > 0 && configured
      ? configured.pricePerCarton / containersPerCarton
      : null;

  useEffect(() => {
    if (configured) setValue(String(configured.pricePerCarton));
  }, [configured?.pricePerCarton]);

  const handleSave = () => {
    const numVal = Number(value);
    if (isNaN(numVal) || numVal < 0) {
      toast.error("Price must be a non-negative number");
      return;
    }
    upsert.mutate(
      {
        data: {
          entityType,
          entityId,
          recipeId: recipe.id,
          pricePerCarton: numVal,
        },
      },
      {
        onSuccess: () => {
          setEditing(false);
          toast.success("Rate saved");
        },
        onError: (e: any) => toast.error(e.message || "Failed to save rate"),
      },
    );
  };

  const handleDelete = () => {
    if (!configured) return;
    remove.mutate(
      { data: { id: configured.id } },
      {
        onSuccess: () => {
          setEditing(false);
          setValue("");
          toast.success("Rate removed");
        },
        onError: (e: any) => toast.error(e.message || "Failed to remove rate"),
      },
    );
  };

  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <div className="flex-1 min-w-0">
        <span className="flex items-center gap-2">
          <span className="text-sm font-medium truncate">{recipe.name}</span>
          {configured?.groupName && <Badge variant="outline" className="text-[10px]">{configured.groupName}</Badge>}
        </span>
        <div className="text-[11px] text-muted-foreground">
          {containersPerCarton > 0
            ? `${containersPerCarton} packs/carton`
            : "No carton packaging"}
          {perPackDerived !== null && (
            <span className="ml-2">· ~PKR {perPackDerived.toFixed(2)}/pack</span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {editing ? (
          <>
            <div className="relative">
              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground font-semibold pointer-events-none">₨</span>
              <Input
                type="number"
                min={0}
                step="0.01"
                className="h-8 w-28 text-xs pl-5"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="0.00"
                aria-label={containersPerCarton > 0 ? "Price per carton" : "Price per pack"}
                autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") handleSave(); if (e.key === "Escape") setEditing(false); }}
              />
            </div>
            <span className="text-[10px] text-muted-foreground">{containersPerCarton > 0 ? "/carton" : "/pack"}</span>
            <Button size="sm" variant="default" className="h-8 px-2" onClick={handleSave} disabled={upsert.isPending}>
              <Check className="size-3.5" />
            </Button>
            {configured && (
              <Button size="sm" variant="ghost" className="h-8 px-2 text-destructive hover:bg-destructive/10" onClick={handleDelete} disabled={remove.isPending}>
                <Trash2 className="size-3.5" />
              </Button>
            )}
          </>
        ) : configured ? (
          <>
            <span className="text-sm font-mono tabular-nums font-semibold">{PKR(configured.pricePerCarton)}</span>
            <span className="text-[10px] text-muted-foreground">{containersPerCarton > 0 ? "/carton" : "/pack"}</span>
            <Button size="sm" variant="ghost" className="h-8 px-2" onClick={() => setEditing(true)}>
              <Pencil className="size-3.5" />
            </Button>
          </>
        ) : (
          <>
            <span className="text-xs text-muted-foreground italic">Not configured</span>
            <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => { setValue(""); setEditing(true); }}>
              <Plus className="size-3 mr-1" />Set Rate
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
