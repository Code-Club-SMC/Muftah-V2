import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useCreateRateGroup, useRateGroupPreview, useUpdateRateGroup } from "@/hooks/sales/use-rate-groups";
import { useGetEntityRecipeRatesForEntity } from "@/hooks/sales/use-entity-recipe-rates";
import { getRecipesFn } from "@/server-functions/sales/sales-config-fn";
import type { NamedRateChange, RateGroup } from "@/lib/sales/rate-groups";

const rupees = (value: string) =>
  `PKR ${Number(value).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;

function changeText({ from, to }: NamedRateChange) {
  if (from === null) return `${rupees(to as string)} added`;
  if (to === null) return `${rupees(from)} removed`;
  return `${rupees(from)} to ${rupees(to)}`;
}

type PriceDraft = { recipeId: string; price: string };
type RecipeOption = { id: string; name: string; containersPerCarton?: number | null };

const PRICE = /^\d+(\.\d{1,2})?$/;
const priceOk = (value: string) => PRICE.test(value.trim());

// Waits until typing stops, so the price preview is not fetched on every key.
function useSettled<T>(value: T, ms = 400) {
  const [settled, setSettled] = useState(value);
  const key = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ms]);
  return settled;
}

/** Create a group, or edit `group`. Mount it only while open, so every opening starts fresh. */
export function RateGroupDialog(props: {
  group: RateGroup | null;
  groups: RateGroup[];
  distributors: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (groupId: string) => void;
}) {
  const recipesQuery = useQuery({ queryKey: ["all-recipes"], queryFn: () => getRecipesFn() });
  const groupRates = useGetEntityRecipeRatesForEntity("distributor_group", props.group?.id ?? "", !!props.group);
  const loading = recipesQuery.isLoading || (!!props.group && groupRates.isLoading);
  const loadError = recipesQuery.error ?? groupRates.error;
  if (loading || loadError) {
    return (
      <Dialog open onOpenChange={(open) => !open && props.onClose()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{props.group ? "Edit rate group" : "New rate group"}</DialogTitle>
            <DialogDescription>{loadError ? `Could not load prices. ${loadError.message}` : "Loading prices..."}</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    );
  }
  const recipeOptions = ((recipesQuery.data ?? []) as RecipeOption[])
    .map((r) => ({ id: r.id, name: r.name, containersPerCarton: r.containersPerCarton }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const initial = ((groupRates.data ?? []) as { recipeId: string; pricePerCarton: string }[])
    .map((row) => ({ recipeId: row.recipeId, price: String(Number(row.pricePerCarton)) }));
  return <RateGroupForm {...props} recipes={recipeOptions} initialRates={initial} />;
}

function RateGroupForm({
  group,
  groups,
  distributors,
  recipes,
  initialRates,
  onClose,
  onSaved,
}: {
  group: RateGroup | null;
  groups: RateGroup[];
  distributors: { id: string; name: string }[];
  recipes: RecipeOption[];
  initialRates: PriceDraft[];
  onClose: () => void;
  onSaved: (groupId: string) => void;
}) {
  const memberIds = group?.members.map((member) => member.id) ?? [];
  const [name, setName] = useState(group?.name ?? "");
  const [search, setSearch] = useState("");
  const [ticked, setTicked] = useState<string[]>(memberIds);
  const [prices, setPrices] = useState<PriceDraft[]>(initialRates);
  const [newRecipeId, setNewRecipeId] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const create = useCreateRateGroup();
  const update = useUpdateRateGroup();

  const addIds = ticked.filter((id) => !memberIds.includes(id)).sort();
  const leaving = group?.members.filter((member) => !ticked.includes(member.id)) ?? [];
  const pricesValid = prices.every((row) => priceOk(row.price));
  const rates = prices.map((row) => ({ recipeId: row.recipeId, pricePerCarton: row.price.trim() }));
  const previewInput = useSettled({ ...(group ? { groupId: group.id } : {}), name: name.trim(), addIds, removeIds: leaving.map((m) => m.id).sort(), rates });
  const settled = JSON.stringify(previewInput.rates) === JSON.stringify(rates) && previewInput.addIds.join() === addIds.join();
  const needsPreview = pricesValid && ticked.length > 0;
  const preview = useRateGroupPreview(previewInput, needsPreview && settled);
  const previewReady = needsPreview && settled && preview.isSuccess && !preview.isFetching;
  const changes = previewReady ? (preview.data ?? []) : [];

  const problem = !name.trim()
    ? "Enter a group name."
    : !group && !ticked.length
      ? "Pick at least one distributor."
      : !pricesValid
        ? "Enter every group price as a number, up to 2 decimals."
        : null;
  const saving = create.isPending || update.isPending;
  const error = create.error ?? update.error ?? preview.error;

  // A distributor can be in other groups too, as long as no two of them price the same recipe.
  const otherGroupsOf = (id: string) =>
    groups.filter((other) => other.id !== group?.id && other.members.some((member) => member.id === id));
  const shown = distributors.filter((d) => d.name.toLowerCase().includes(search.trim().toLowerCase()));
  const recipeName = (id: string) => recipes.find((r) => r.id === id)?.name ?? "Recipe";
  const unitOf = (id: string) => (Number(recipes.find((r) => r.id === id)?.containersPerCarton ?? 0) > 0 ? "/carton" : "/pack");
  const unpriced = recipes.filter((r) => !prices.some((row) => row.recipeId === r.id));

  const toggle = (id: string, on: boolean) =>
    setTicked((ids) => (on ? [...ids, id] : ids.filter((other) => other !== id)));
  const addPrice = () => {
    if (!newRecipeId || !priceOk(newPrice)) return;
    setPrices((rows) => [...rows, { recipeId: newRecipeId, price: newPrice.trim() }]);
    setNewRecipeId("");
    setNewPrice("");
  };

  const save = async () => {
    const seen = changes.map(({ customerId, recipeId, from, to }) => ({ customerId, recipeId, from, to }));
    try {
      // Awaited, not a mutate callback: the refreshed list can unmount this form first, which drops those.
      const saved = group
        ? await update.mutateAsync({
            id: group.id, name: name.trim(), addIds, removeIds: leaving.map((member) => member.id), rates, changes: seen,
          })
        : await create.mutateAsync({ name: name.trim(), memberIds: addIds, rates, changes: seen });
      toast.success("Rate group saved");
      onSaved(saved.id);
    } catch {
      // The form shows the mutation's error.
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{group ? "Edit rate group" : "New rate group"}</DialogTitle>
          <DialogDescription>
            Set a price for each recipe the group shares. Only these recipes change for the distributors in it; their other prices stay as they are.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rate-group-name">Group name</Label>
            <Input id="rate-group-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rate-group-search">Distributors</Label>
            <Input
              id="rate-group-search"
              placeholder="Search distributors"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="max-h-48 divide-y overflow-y-auto rounded-md border">
              {shown.map((distributor) => {
                const others = otherGroupsOf(distributor.id);
                return (
                  <label key={distributor.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <Checkbox
                      aria-label={distributor.name}
                      checked={ticked.includes(distributor.id)}
                      disabled={saving}
                      onCheckedChange={(on) => toggle(distributor.id, on === true)}
                    />
                    <span className="flex-1 truncate">{distributor.name}</span>
                    {others.length > 0 && (
                      <span className="text-xs text-muted-foreground">Also in {others.map((other) => other.name).join(", ")}</span>
                    )}
                  </label>
                );
              })}
              {!shown.length && (
                <p className="px-3 py-4 text-center text-sm text-muted-foreground">No distributors found.</p>
              )}
            </div>
          </div>

          <section aria-label="Group prices" className="space-y-1.5">
            <h4 className="text-sm font-medium">Group prices</h4>
            {prices.length > 0 && (
              <ul className="max-h-56 divide-y overflow-y-auto rounded-md border text-sm">
                {prices.map((row) => (
                  <li key={row.recipeId} className="flex items-center gap-2 px-3 py-2">
                    <span className="flex-1 truncate">{recipeName(row.recipeId)}</span>
                    <Input
                      aria-label={`${recipeName(row.recipeId)} group price`}
                      inputMode="decimal"
                      className="h-8 w-28 text-right tabular-nums"
                      value={row.price}
                      disabled={saving}
                      aria-invalid={!priceOk(row.price)}
                      onChange={(e) => setPrices((rows) => rows.map((other) => (other.recipeId === row.recipeId ? { ...other, price: e.target.value } : other)))}
                    />
                    <span className="w-12 text-xs text-muted-foreground">{unitOf(row.recipeId)}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-destructive"
                      aria-label={`Remove ${recipeName(row.recipeId)}`}
                      disabled={saving}
                      onClick={() => setPrices((rows) => rows.filter((other) => other.recipeId !== row.recipeId))}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <NativeSelect
                aria-label="Recipe to add"
                className="min-w-0 flex-1"
                value={newRecipeId}
                disabled={saving}
                onChange={(e) => setNewRecipeId(e.target.value)}
              >
                <NativeSelectOption value="">Pick a recipe</NativeSelectOption>
                {unpriced.map((recipe) => (
                  <NativeSelectOption key={recipe.id} value={recipe.id}>{recipe.name}</NativeSelectOption>
                ))}
              </NativeSelect>
              <Input
                aria-label="Price for the recipe to add"
                inputMode="decimal"
                placeholder="Price"
                className="h-9 w-28 text-right tabular-nums"
                value={newPrice}
                disabled={saving}
                onChange={(e) => setNewPrice(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addPrice(); } }}
              />
              <Button size="sm" variant="outline" onClick={addPrice} disabled={saving || !newRecipeId || !priceOk(newPrice)}>
                <Plus className="size-3.5 mr-1" />Add
              </Button>
            </div>
            {!prices.length && <p className="text-xs text-muted-foreground">No group prices yet. Pick a recipe and type its price.</p>}
          </section>

          {needsPreview && (
            <section aria-label="Price changes" className="space-y-1.5">
              <h4 className="text-sm font-medium">Price changes</h4>
              {!previewReady ? (
                <p className="text-sm text-muted-foreground">Checking prices...</p>
              ) : previewReady && !changes.length ? (
                <p className="text-sm text-muted-foreground">No prices will change.</p>
              ) : (
                <ul className="max-h-48 divide-y overflow-y-auto rounded-md border text-sm">
                  {changes.map((change) => (
                    <li key={`${change.customerId}:${change.recipeId}`} className="flex justify-between gap-3 px-3 py-2">
                      <span>{change.customerName}: {change.recipeName}</span>
                      <span className="shrink-0 tabular-nums">{changeText(change)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {leaving.map((member) => (
            <p key={member.id} className="text-sm text-muted-foreground">
              {member.name} will leave the group and keep their current prices.
            </p>
          ))}

          {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
          {problem && <p className="text-sm text-muted-foreground">{problem}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!!problem || saving || (needsPreview && !previewReady) || !!preview.error}>
            {group ? "Save group" : "Create group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
