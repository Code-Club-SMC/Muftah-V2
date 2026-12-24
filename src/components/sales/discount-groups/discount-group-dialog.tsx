import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { GroupDistributorPicker } from "@/components/sales/group-distributor-picker";
import { Button } from "@/components/ui/button";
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
import { useCreateDiscountGroup, useDiscountGroupPreview, useUpdateDiscountGroup } from "@/hooks/sales/use-discount-groups";
import { useSettled } from "@/hooks/use-settled";
import type { DiscountGroup } from "@/lib/sales/discount-groups";
import { isLooseOnlyRecipe } from "@/lib/sales/distributor-discount-rules";
import { getRecipesFn } from "@/server-functions/sales/sales-config-fn";

type RuleDraft = { key: number; recipeId: string; buy: string; free: string };
type RecipeOption = { id: string; name: string; containersPerCarton?: number | string | null };

const quantityOk = (value: string) => /^[1-9]\d{0,5}$/.test(value.trim());

/** Create a group, or edit `group`. Mount it only while open, so every opening starts fresh. */
export function DiscountGroupDialog({
  group,
  groups,
  distributors,
  onClose,
  onSaved,
}: {
  group: DiscountGroup | null;
  groups: DiscountGroup[];
  distributors: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (groupId: string) => void;
}) {
  const recipesQuery = useQuery({ queryKey: ["all-recipes"], queryFn: () => getRecipesFn() });
  const recipes = [...((recipesQuery.data ?? []) as RecipeOption[])].sort((a, b) => a.name.localeCompare(b.name));

  const memberIds = group?.members.map((member) => member.id) ?? [];
  const [name, setName] = useState(group?.name ?? "");
  const [ticked, setTicked] = useState<string[]>(memberIds);
  const [drafts, setDrafts] = useState<RuleDraft[]>(() =>
    (group?.rules ?? []).map((rule, key) => ({ key, recipeId: rule.recipeId, buy: String(rule.quantityThreshold), free: String(rule.freeUnits) })));
  const [adding, setAdding] = useState({ recipeId: "", buy: "", free: "" });
  const create = useCreateDiscountGroup();
  const update = useUpdateDiscountGroup();
  const saving = create.isPending || update.isPending;

  const addIds = ticked.filter((id) => !memberIds.includes(id)).sort();
  const leaving = group?.members.filter((member) => !ticked.includes(member.id)) ?? [];
  const removeIds = leaving.map((member) => member.id).sort();
  const rulesValid = drafts.every((row) => quantityOk(row.buy) && quantityOk(row.free));
  const repeated = new Set(drafts.map((row) => `${row.recipeId}:${row.buy.trim()}`)).size !== drafts.length;
  const rules = drafts.map((row) => ({ recipeId: row.recipeId, quantityThreshold: Number(row.buy), freeUnits: Number(row.free) }));

  const input = { ...(group ? { groupId: group.id } : {}), name: name.trim(), addIds, removeIds, rules };
  const previewInput = useSettled(input);
  const settled = JSON.stringify(previewInput) === JSON.stringify(input);
  const needsPreview = rulesValid && !repeated && ticked.length > 0;
  const preview = useDiscountGroupPreview(previewInput, needsPreview && settled);
  const previewReady = needsPreview && settled && preview.isSuccess && !preview.isFetching;
  const changes = previewReady ? preview.data : [];

  const problem = !name.trim()
    ? "Enter a group name."
    : !group && !ticked.length
      ? "Pick at least one distributor."
      : !rulesValid
        ? "Enter every buy and free quantity as a whole number above zero."
        : repeated
          ? "A recipe can't have the same buy quantity twice."
          : null;
  const error = create.error ?? update.error ?? preview.error ?? recipesQuery.error;

  const recipeName = (id: string) => recipes.find((r) => r.id === id)?.name ?? "Recipe";
  const unitOf = (id: string) => {
    const recipe = recipes.find((r) => r.id === id);
    return recipe && isLooseOnlyRecipe(recipe.containersPerCarton) ? "packs" : "cartons";
  };
  const patch = (key: number, change: Partial<RuleDraft>) =>
    setDrafts((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)));

  const canAdd = !!adding.recipeId && quantityOk(adding.buy) && quantityOk(adding.free);
  const addRule = () => {
    if (!canAdd) return;
    setDrafts((rows) => [...rows, { ...adding, key: Math.max(-1, ...rows.map((row) => row.key)) + 1 }]);
    setAdding({ recipeId: "", buy: "", free: "" });
  };

  const save = async () => {
    const seen = changes.map(({ customerId, recipeId, from, to }) => ({ customerId, recipeId, from, to }));
    try {
      // Awaited, not a mutate callback: the refreshed list can unmount this form first, which drops those.
      const saved = group
        ? await update.mutateAsync({ id: group.id, name: name.trim(), addIds, removeIds, rules, changes: seen })
        : await create.mutateAsync({ name: name.trim(), memberIds: addIds, rules, changes: seen });
      toast.success("Discount group saved");
      onSaved(saved.id);
    } catch {
      // The form shows the mutation's error.
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{group ? "Edit discount group" : "New discount group"}</DialogTitle>
          <DialogDescription>
            Set the free quantity for each recipe the group shares. Only these recipes change for the distributors in it; their other discounts stay as they are.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="discount-group-name">Group name</Label>
            <Input id="discount-group-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </div>

          <GroupDistributorPicker
            distributors={distributors}
            ticked={ticked}
            otherGroups={groups.filter((other) => other.id !== group?.id)}
            disabled={saving}
            onToggle={(id, on) => setTicked((ids) => (on ? [...ids, id] : ids.filter((other) => other !== id)))}
          />

          <section aria-label="Group discounts" className="space-y-1.5">
            <h4 className="text-sm font-medium">Group discounts</h4>
            {drafts.length > 0 ? (
              <ul className="max-h-56 divide-y overflow-y-auto rounded-md border text-sm">
                {drafts.map((row) => (
                  <li key={row.key} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate" title={recipeName(row.recipeId)}>{recipeName(row.recipeId)}</span>
                    <span className="text-xs text-muted-foreground">Buy</span>
                    <Input
                      aria-label={`${recipeName(row.recipeId)} buy quantity`}
                      inputMode="numeric"
                      className="h-8 w-16 text-right tabular-nums"
                      value={row.buy}
                      disabled={saving}
                      aria-invalid={!quantityOk(row.buy)}
                      onChange={(e) => patch(row.key, { buy: e.target.value })}
                    />
                    <span className="text-xs text-muted-foreground">get</span>
                    <Input
                      aria-label={`${recipeName(row.recipeId)} free quantity`}
                      inputMode="numeric"
                      className="h-8 w-16 text-right tabular-nums"
                      value={row.free}
                      disabled={saving}
                      aria-invalid={!quantityOk(row.free)}
                      onChange={(e) => patch(row.key, { free: e.target.value })}
                    />
                    <span className="w-12 text-xs text-muted-foreground">{unitOf(row.recipeId)}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-destructive"
                      aria-label={`Remove ${recipeName(row.recipeId)} buy ${row.buy}`}
                      disabled={saving}
                      onClick={() => setDrafts((rows) => rows.filter((other) => other.key !== row.key))}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">No group discounts yet. Pick a recipe and type how many to buy and get free.</p>
            )}
            <div className="flex items-center gap-2">
              <NativeSelect
                aria-label="Recipe to add"
                className="min-w-0 flex-1"
                value={adding.recipeId}
                disabled={saving || recipesQuery.isLoading}
                onChange={(e) => setAdding((row) => ({ ...row, recipeId: e.target.value }))}
              >
                <NativeSelectOption value="">Pick a recipe</NativeSelectOption>
                {recipes.map((recipe) => (
                  <NativeSelectOption key={recipe.id} value={recipe.id}>{recipe.name}</NativeSelectOption>
                ))}
              </NativeSelect>
              {(["buy", "free"] as const).map((field) => (
                <Input
                  key={field}
                  aria-label={field === "buy" ? "Buy quantity to add" : "Free quantity to add"}
                  inputMode="numeric"
                  placeholder={field === "buy" ? "Buy" : "Free"}
                  className="h-9 w-16 text-right tabular-nums"
                  value={adding[field]}
                  disabled={saving}
                  onChange={(e) => setAdding((row) => ({ ...row, [field]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addRule(); } }}
                />
              ))}
              <Button size="sm" variant="outline" onClick={addRule} disabled={saving || !canAdd}>
                <Plus className="size-3.5 mr-1" />Add
              </Button>
            </div>
          </section>

          {needsPreview && !preview.error && (
            <section aria-label="Discount changes" className="space-y-1.5">
              <h4 className="text-sm font-medium">Discount changes</h4>
              {!previewReady ? (
                <p className="text-sm text-muted-foreground">Checking discounts...</p>
              ) : !changes.length ? (
                <p className="text-sm text-muted-foreground">No discounts will change.</p>
              ) : (
                <ul className="max-h-48 divide-y overflow-y-auto rounded-md border text-sm">
                  {changes.map((change) => (
                    <li key={`${change.customerId}:${change.recipeId}`} className="px-3 py-2">
                      <p>{change.customerName}: {change.recipeName}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">{change.from ?? "No discount"} → {change.to ?? "No discount"}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {leaving.map((member) => (
            <p key={member.id} className="text-sm text-muted-foreground">
              {member.name} will leave the group and keep their current discounts.
            </p>
          ))}

          {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
          {problem && <p className="text-sm text-muted-foreground">{problem}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!!problem || saving || (needsPreview && !previewReady)}>
            {group ? "Save group" : "Create group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
