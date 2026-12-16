import { useState } from "react";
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
import type { NamedRateChange, RateGroup } from "@/lib/sales/rate-groups";

const rupees = (value: string) =>
  `PKR ${Number(value).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;

function changeText({ from, to }: NamedRateChange) {
  if (from === null) return `${rupees(to as string)} added`;
  if (to === null) return `${rupees(from)} removed`;
  return `${rupees(from)} to ${rupees(to)}`;
}

/** Create a group, or edit `group`. Mount it only while open, so every opening starts fresh. */
export function RateGroupDialog({
  group,
  groups,
  distributors,
  onClose,
  onSaved,
}: {
  group: RateGroup | null;
  groups: RateGroup[];
  distributors: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (groupId: string) => void;
}) {
  const memberIds = group?.members.map((member) => member.id) ?? [];
  const [name, setName] = useState(group?.name ?? "");
  const [search, setSearch] = useState("");
  const [ticked, setTicked] = useState<string[]>(memberIds);
  const [sourceId, setSourceId] = useState("");
  const create = useCreateRateGroup();
  const update = useUpdateRateGroup();

  const addIds = ticked.filter((id) => !memberIds.includes(id)).sort();
  const leaving = group?.members.filter((member) => !ticked.includes(member.id)) ?? [];
  const needsPreview = addIds.length > 0 && (group !== null || sourceId !== "");
  const preview = useRateGroupPreview(
    group ? { groupId: group.id, addIds } : { sourceCustomerId: sourceId, addIds },
    needsPreview,
  );
  const previewReady = preview.isSuccess && !preview.isFetching;
  const changes = needsPreview ? (preview.data ?? []) : [];

  const problem = !name.trim()
    ? "Enter a group name."
    : !group && !ticked.length
      ? "Pick at least one distributor."
      : !group && !sourceId
        ? "Pick which distributor's prices to start with."
        : null;
  const saving = create.isPending || update.isPending;
  const error = create.error ?? update.error ?? preview.error;

  const otherGroupOf = (id: string) =>
    groups.find((other) => other.id !== group?.id && other.members.some((member) => member.id === id));
  const shown = distributors.filter((d) => d.name.toLowerCase().includes(search.trim().toLowerCase()));

  const toggle = (id: string, on: boolean) => {
    setTicked((ids) => (on ? [...ids, id] : ids.filter((other) => other !== id)));
    if (!on && id === sourceId) setSourceId("");
  };

  const save = async () => {
    const seen = changes.map(({ customerId, recipeId, from, to }) => ({ customerId, recipeId, from, to }));
    try {
      // Awaited, not a mutate callback: the refreshed list can unmount this form first, which drops those.
      const saved = group
        ? await update.mutateAsync({
            id: group.id, name: name.trim(), addIds, removeIds: leaving.map((member) => member.id), changes: seen,
          })
        : await create.mutateAsync({ name: name.trim(), memberIds: addIds, sourceCustomerId: sourceId, changes: seen });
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
            Distributors in a group share all recipe rates. Change a rate once and it changes for all of them.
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
                const other = otherGroupOf(distributor.id);
                return (
                  <label key={distributor.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <Checkbox
                      aria-label={distributor.name}
                      checked={ticked.includes(distributor.id)}
                      disabled={!!other || saving}
                      onCheckedChange={(on) => toggle(distributor.id, on === true)}
                    />
                    <span className="flex-1 truncate">{distributor.name}</span>
                    {other && <span className="text-xs text-muted-foreground">In {other.name}</span>}
                  </label>
                );
              })}
              {!shown.length && (
                <p className="px-3 py-4 text-center text-sm text-muted-foreground">No distributors found.</p>
              )}
            </div>
          </div>

          {!group && (
            <div className="space-y-1.5">
              <Label htmlFor="rate-group-source">Start with prices from</Label>
              <NativeSelect
                id="rate-group-source"
                value={sourceId}
                disabled={!ticked.length || saving}
                onChange={(e) => setSourceId(e.target.value)}
              >
                <NativeSelectOption value="">Pick a distributor</NativeSelectOption>
                {distributors
                  .filter((d) => ticked.includes(d.id))
                  .map((d) => (
                    <NativeSelectOption key={d.id} value={d.id}>{d.name}</NativeSelectOption>
                  ))}
              </NativeSelect>
            </div>
          )}

          {needsPreview && (
            <section aria-label="Price changes" className="space-y-1.5">
              <h4 className="text-sm font-medium">Price changes</h4>
              {preview.isFetching ? (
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
          <Button onClick={save} disabled={!!problem || saving || (needsPreview && !previewReady)}>
            {group ? "Save group" : "Create group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
