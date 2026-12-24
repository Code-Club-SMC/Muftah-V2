import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useDeleteDiscountGroup } from "@/hooks/sales/use-discount-groups";
import type { DiscountGroup } from "@/lib/sales/discount-groups";
import { isLooseOnlyRecipe } from "@/lib/sales/distributor-discount-rules";
import { getRecipesFn } from "@/server-functions/sales/sales-config-fn";
import { DiscountGroupDialog } from "./discount-group-dialog";

const nameList = new Intl.ListFormat("en", { type: "conjunction" });

/** One group: its members, its discounts, and the buttons to edit or delete it. */
export function DiscountGroupPanel({
  group,
  groups,
  distributors,
  canManage,
  onDeleted,
}: {
  group: DiscountGroup;
  groups: DiscountGroup[];
  distributors: { id: string; name: string }[];
  canManage: boolean;
  onDeleted: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useDeleteDiscountGroup();
  const { data: recipes } = useQuery({ queryKey: ["all-recipes"], queryFn: () => getRecipesFn() });
  const rows = group.rules
    .map((rule) => {
      const recipe = (recipes as any[] | undefined)?.find((r) => r.id === rule.recipeId);
      return { ...rule, name: recipe?.name ?? "Recipe", unit: recipe && isLooseOnlyRecipe(recipe.containersPerCarton) ? "packs" : "cartons" };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.quantityThreshold - b.quantityThreshold);

  // Awaited, not a mutate callback: the refreshed list unmounts this panel first, which drops those.
  const confirmDelete = async () => {
    try {
      await remove.mutateAsync(group.id);
      toast.success("Discount group deleted");
      onDeleted();
    } catch (error) {
      toast.error((error as Error).message);
    }
  };

  return (
    <div className="rounded-xl border bg-card overflow-hidden">
      <div className="flex items-center justify-between gap-3 bg-muted/20 px-4 py-3">
        <div>
          <p className="text-sm font-semibold">{group.name}</p>
          <p className="text-xs text-muted-foreground">
            {group.members.length
              ? `Members: ${nameList.format(group.members.map((member) => member.name))}. A change here applies to all of them.`
              : "No distributors in this group yet."}
          </p>
        </div>
        {canManage && (
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil className="size-3.5 mr-1" />Edit group
            </Button>
            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(true)}>
              <Trash2 className="size-3.5 mr-1" />Delete group
            </Button>
          </div>
        )}
      </div>

      {rows.length ? (
        <ul className="divide-y border-t text-sm">
          {rows.map((row) => (
            <li key={`${row.recipeId}:${row.quantityThreshold}`} className="flex justify-between gap-3 px-4 py-2.5">
              <span className="font-medium">{row.name}</span>
              <span className="shrink-0 tabular-nums">
                Buy {row.quantityThreshold} {row.unit}, get {row.freeUnits} free
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-t px-4 py-6 text-center text-sm text-muted-foreground">No discounts in this group yet.</p>
      )}

      {editing && (
        <DiscountGroupDialog
          group={group}
          groups={groups}
          distributors={distributors}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
        />
      )}

      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {group.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Members keep their current discounts but will no longer change together.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={remove.isPending} onClick={confirmDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
