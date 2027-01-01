import { cn } from "@/lib/utils";
import type { CartonStatus } from "@/lib/cartons/carton.types";

export type CartonFilter = CartonStatus | "ALL" | "IN_STOCK";

type Counts = {
  inStockCartons: number; partialCartons: number; completeCartons: number; sealedCartons: number;
  onHoldCartons: number; dispatchedCartons: number; retiredCartons: number; allCartons: number;
};

// One row of filters with counts: the cartons still on a floor first, the finished history after.
export function CartonStatusFilter({ kpis, value, onChange }: { kpis: Counts; value: CartonFilter; onChange: (value: CartonFilter) => void }) {
  const options: { value: CartonFilter; label: string; count: number }[] = [
    { value: "IN_STOCK", label: "In stock", count: kpis.inStockCartons },
    { value: "PARTIAL", label: "Part-filled", count: kpis.partialCartons },
    { value: "COMPLETE", label: "Full", count: kpis.completeCartons },
    { value: "SEALED", label: "Sealed", count: kpis.sealedCartons },
    { value: "ON_HOLD", label: "On hold", count: kpis.onHoldCartons },
    { value: "DISPATCHED", label: "Dispatched", count: kpis.dispatchedCartons },
    { value: "RETIRED", label: "Retired", count: kpis.retiredCartons },
    { value: "ALL", label: "All", count: kpis.allCartons },
  ];
  return (
    <div role="group" aria-label="Carton status" className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-9 items-center gap-2 border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
              !active && option.count === 0 && "text-muted-foreground",
            )}
          >
            {option.label}
            <span className={cn("tabular-nums text-xs", active ? "text-primary-foreground/80" : "text-muted-foreground")}>{option.count.toLocaleString()}</span>
          </button>
        );
      })}
    </div>
  );
}
