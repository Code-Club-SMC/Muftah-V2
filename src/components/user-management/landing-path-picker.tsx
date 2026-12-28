import { useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { navigations, type NavigationItem } from "@/lib/constants";
import { canAccessPath } from "@/lib/rbac";
import { cn } from "@/lib/utils";

const titleCase = (segment: string) =>
  segment.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Sidebar names for each page, e.g. "/sales/orders" -> "Sales › Orders". */
const NAV_LABELS = (() => {
  const labels = new Map<string, string>();
  const walk = (items: NavigationItem[], parent?: string) => {
    for (const item of items) {
      const label = parent && parent !== item.title ? `${parent} › ${item.title}` : item.title;
      if (!labels.has(item.url) || !item.items) labels.set(item.url, label);
      walk(item.items ?? [], parent ?? item.title);
    }
  };
  walk(navigations);
  return labels;
})();

const pageLabel = (path: string) =>
  NAV_LABELS.get(path) ?? path.split("/").filter(Boolean).map(titleCase).join(" › ");

const sectionOf = (path: string) => titleCase(path.split("/")[1] ?? "");

export function LandingPathPicker({
  value,
  options,
  permissionKeys,
  onChange,
}: {
  value: string;
  options: string[];
  /** The role's permissions, to flag pages it could not open. */
  permissionKeys: string[];
  onChange: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);

  const sections = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const path of options) {
      const section = sectionOf(path);
      grouped.set(section, [...(grouped.get(section) ?? []), path]);
    }
    return [...grouped];
  }, [options]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="h-11 w-full justify-between rounded-none border-border/60 bg-background/80 px-4 font-normal"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate">{pageLabel(value)}</span>
            <span className="truncate font-mono text-[11px] text-muted-foreground">{value}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
        {/* Every typed word must appear in the page name or path; the default fuzzy match is too loose. */}
        <Command
          filter={(itemValue, search) => {
            const haystack = itemValue.toLowerCase();
            return search.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word)) ? 1 : 0;
          }}
        >
          <CommandInput placeholder="Search pages…" />
          <CommandList className="max-h-80">
            <CommandEmpty>No page found.</CommandEmpty>
            {sections.map(([section, paths]) => (
              <CommandGroup key={section} heading={section}>
                {paths.map((path) => {
                  const reachable = canAccessPath(path, permissionKeys);
                  return (
                    <CommandItem
                      key={path}
                      value={`${pageLabel(path)} ${path}`}
                      onSelect={() => {
                        onChange(path);
                        setOpen(false);
                      }}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className={cn("truncate", !reachable && "text-muted-foreground")}>
                          {pageLabel(path)}
                        </span>
                        <span className="truncate font-mono text-[10px] text-muted-foreground">{path}</span>
                      </span>
                      {!reachable && (
                        <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">No access</span>
                      )}
                      <Check
                        className={cn("size-4 shrink-0", reachable && "ml-auto", value === path ? "opacity-100" : "opacity-0")}
                      />
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
