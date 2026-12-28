import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { ExpenseListItem } from "@/lib/types/finance-types";

/** Shows when an expense is still waiting for approval or was rejected; approved and voided show nothing here. */
export function ExpenseStatusBadge({
  expense,
  className,
}: {
  expense: Pick<ExpenseListItem, "status" | "voidedAt" | "reviewNote">;
  className?: string;
}) {
  if (expense.voidedAt || expense.status === "approved") return null;
  if (expense.status === "pending") {
    return (
      <Badge
        variant="outline"
        className={cn("rounded-none border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300", className)}
        title="Not yet charged to the account"
      >
        Waiting approval
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className={cn("rounded-none border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300", className)}
      title={expense.reviewNote ? `Rejected: ${expense.reviewNote}` : "Rejected"}
    >
      Rejected
    </Badge>
  );
}
