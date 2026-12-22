import { useState } from "react";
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
import { useDeleteRateGroup } from "@/hooks/sales/use-rate-groups";
import type { RateGroup } from "@/lib/sales/rate-groups";
import { RateGroupDialog } from "./rate-group-dialog";

const nameList = new Intl.ListFormat("en", { type: "conjunction" });

function groupNote(group: RateGroup, pickedCustomerId: string | null) {
  const picked = group.members.find((member) => member.id === pickedCustomerId);
  if (!picked) {
    return group.members.length
      ? `Members: ${nameList.format(group.members.map((member) => member.name))}. A change here applies to all of them.`
      : "No distributors in this group yet.";
  }
  const others = group.members.filter((member) => member.id !== picked.id).map((member) => member.name);
  return others.length
    ? `Prices marked Group are shared with ${nameList.format(others)}; a change to one applies to all of them. Other prices are ${picked.name}'s own.`
    : `${picked.name} is the only distributor in this group. Prices marked Group belong to the group; others are ${picked.name}'s own.`;
}

export function RateGroupPanel({
  group,
  pickedCustomerId,
  groups,
  distributors,
  canManage,
  onDeleted,
}: {
  group: RateGroup;
  pickedCustomerId: string | null;
  groups: RateGroup[];
  distributors: { id: string; name: string }[];
  canManage: boolean;
  onDeleted: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useDeleteRateGroup();

  // Awaited, not a mutate callback: the refreshed list unmounts this panel first, which drops those.
  const confirmDelete = async () => {
    try {
      await remove.mutateAsync(group.id);
      toast.success("Rate group deleted");
      onDeleted();
    } catch (error) {
      toast.error((error as Error).message);
    }
  };

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/20 px-4 py-3">
      <div>
        <p className="text-sm font-semibold">{group.name}</p>
        <p className="text-xs text-muted-foreground">{groupNote(group, pickedCustomerId)}</p>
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

      {editing && (
        <RateGroupDialog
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
              Members keep their current prices but will no longer change together.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={confirmDelete}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
