import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { listEmployeeAdvancesFn } from "@/server-functions/hr/advances/advances-fn";
import { AdvanceTimeline, rupees } from "./advance-history";

const STATUS_LABEL: Record<string, string> = { pending: "Waiting for approval", approved: "Being paid back", settled: "Paid back", deducted: "Paid back", rejected: "Rejected", cancelled: "Cancelled" };

// One employee's advances: total still owed, then each advance with its full history.
export function EmployeeAdvances({ employeeId }: { employeeId: string }) {
  const { data: advances, isLoading, error } = useQuery({
    queryKey: ["salary-advances", "employee", employeeId],
    queryFn: () => listEmployeeAdvancesFn({ data: { employeeId } }),
  });
  if (isLoading) return <Skeleton className="h-40 w-full" />;
  if (error) return <p className="text-sm text-destructive">Could not load advances. Refresh the page.</p>;
  if (!advances?.length) return <p className="text-sm text-muted-foreground">No salary advances for this employee.</p>;
  const given = advances.filter((advance) => advance.given);
  const sum = (values: string[]) => values.reduce((total, value) => total + Number(value), 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-3 gap-3">
        {[["Taken", sum(given.map((a) => a.amount))], ["Paid back", sum(given.map((a) => a.recovered))], ["Still owed", sum(given.map((a) => a.left))]].map(([label, value]) => (
          <Card key={label as string} size="sm">
            <CardContent className="flex flex-col gap-1">
              <span className="text-xs font-bold uppercase text-muted-foreground">{label}</span>
              <span className="text-lg font-black tabular-nums">{rupees(value)}</span>
            </CardContent>
          </Card>
        ))}
      </div>
      {advances.map((advance) => (
        <Card key={advance.id} size="sm">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>{`${rupees(advance.amount)} on ${format(parseISO(advance.date), "dd MMM yyyy")}`}</CardTitle>
              <Badge variant="outline">{STATUS_LABEL[advance.status] ?? advance.status}</Badge>
            </div>
            <CardDescription>
              {`${advance.installmentMonths} installment${advance.installmentMonths === 1 ? "" : "s"}`}
              {advance.overpaidRecovery ? " · Overpaid salary recovery" : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AdvanceTimeline advance={advance} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
