import { useId, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Member = { id: string; name: string };

/** Searchable tick list of distributors for a rate or discount group. */
export function GroupDistributorPicker({
  distributors,
  ticked,
  otherGroups,
  disabled,
  onToggle,
}: {
  distributors: Member[];
  ticked: string[];
  /** The other groups, to show "Also in ..." next to a distributor. */
  otherGroups: { name: string; members: Member[] }[];
  disabled: boolean;
  onToggle: (id: string, on: boolean) => void;
}) {
  const searchId = useId();
  const [search, setSearch] = useState("");
  const shown = distributors.filter((d) => d.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="space-y-1.5">
      <Label htmlFor={searchId}>Distributors</Label>
      <Input id={searchId} placeholder="Search distributors" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="max-h-48 divide-y overflow-y-auto rounded-md border">
        {shown.map((distributor) => {
          const others = otherGroups.filter((group) => group.members.some((member) => member.id === distributor.id));
          return (
            <label key={distributor.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <Checkbox
                aria-label={distributor.name}
                checked={ticked.includes(distributor.id)}
                disabled={disabled}
                onCheckedChange={(on) => onToggle(distributor.id, on === true)}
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
  );
}
