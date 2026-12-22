import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { payrollMonthLabel } from "@/lib/hr/salary-payments";
import { cn } from "@/lib/utils";
import type { SalaryAdvanceWithHistory } from "@/server-functions/hr/advances/advances-fn";

export const rupees = (value: string | number) => `PKR ${Number(value).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
const day = (value: string | Date) => format(typeof value === "string" ? parseISO(value) : value, "dd MMM yyyy");

// Taken, paid back and left, in one line for tables.
export function AdvanceBalanceCell({ advance }: { advance: SalaryAdvanceWithHistory }) {
  if (!advance.given) return <span className="text-xs text-muted-foreground">Not given</span>;
  return (
    <div className="flex flex-col tabular-nums">
      <span className={cn("text-[13px] font-black", Number(advance.left) > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")}>
        {Number(advance.left) > 0 ? `${rupees(advance.left)} left` : "Fully paid back"}
      </span>
      <span className="mt-0.5 text-[10px] font-medium text-muted-foreground">{`${rupees(advance.recovered)} paid back`}</span>
    </div>
  );
}

// Everything that happened to one advance, oldest first: asked, given, each salary cut, then what is left.
export function AdvanceTimeline({ advance }: { advance: SalaryAdvanceWithHistory }) {
  const steps: { label: string; detail: string; amount?: string; tone?: "given" | "cut" | "left" | "muted" }[] = [];
  steps.push({ label: `${advance.overpaidRecovery ? "Recorded" : "Requested"} ${day(advance.date)}`, detail: advance.reason });
  if (advance.status === "rejected") steps.push({ label: "Rejected", detail: "No money was given", tone: "muted" });
  if (advance.status === "pending") steps.push({ label: "Waiting for approval", detail: "No money given yet", tone: "muted" });
  if (advance.given && !advance.overpaidRecovery)
    steps.push({
      label: `Given ${advance.paidAt ? day(advance.paidAt) : ""}`.trim(),
      detail: [advance.walletName && `From ${advance.walletName}`, advance.approver?.name && `Approved by ${advance.approver.name}`].filter(Boolean).join(" · "),
      amount: advance.amount, tone: "given",
    });
  if (advance.given && advance.overpaidRecovery)
    steps.push({ label: "Salary overpaid", detail: "No new money given; the extra is taken back from salary", amount: advance.amount, tone: "given" });
  for (const cut of advance.cuts)
    steps.push({
      label: `Cut from ${cut.payrollMonth ? payrollMonthLabel(cut.payrollMonth) : "salary"} salary`,
      detail: `Installment ${cut.installmentNo} of ${Math.max(advance.installmentMonths, cut.installmentNo)}`,
      amount: cut.amount, tone: "cut",
    });
  if (advance.status === "cancelled") steps.push({ label: "Cancelled", detail: "Nothing more will be cut", tone: "muted" });
  if (advance.given)
    steps.push({
      label: Number(advance.left) > 0 ? "Left to pay back" : "Fully paid back",
      detail: advance.nextCut ? `Next salary cuts ${rupees(advance.nextCut.amount)} (installment ${advance.nextCut.installmentNo} of ${Math.max(advance.installmentMonths, advance.nextCut.installmentNo)})` : "",
      amount: advance.left, tone: "left",
    });
  return (
    <ol className="flex flex-col">
      {steps.map((step, index) => (
        <li key={index} className="flex items-start justify-between gap-4 border-b border-border py-3 last:border-b-0">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className={cn("text-sm font-semibold", step.tone === "muted" && "text-muted-foreground")}>{step.label}</span>
            {step.detail && <span className="text-xs text-muted-foreground">{step.detail}</span>}
          </div>
          {step.amount !== undefined && (
            <span className={cn("shrink-0 text-sm font-bold tabular-nums",
              step.tone === "cut" && "text-emerald-600 dark:text-emerald-400",
              step.tone === "left" && Number(step.amount) > 0 && "text-amber-600 dark:text-amber-400")}>
              {step.tone === "cut" ? `− ${rupees(step.amount)}` : rupees(step.amount)}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function AdvanceHistorySheet({ advance, onOpenChange }: { advance: SalaryAdvanceWithHistory | null; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={!!advance} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {advance && (
          <>
            <SheetHeader>
              <SheetTitle>{`${advance.employee.firstName} ${advance.employee.lastName}`.trim()}</SheetTitle>
              <SheetDescription>
                {`${advance.employee.employeeCode} · Advance of ${rupees(advance.amount)} in ${advance.installmentMonths} installment${advance.installmentMonths === 1 ? "" : "s"}`}
              </SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-4 px-4 pb-6">
              {advance.overpaidRecovery && <Badge variant="outline" className="w-fit">Overpaid salary recovery</Badge>}
              <div className="grid grid-cols-3 gap-2 text-center">
                {[["Taken", advance.given ? advance.amount : "0"], ["Paid back", advance.recovered], ["Left", advance.left]].map(([label, value]) => (
                  <div key={label} className="rounded-md border border-border p-2">
                    <div className="text-[10px] font-bold uppercase text-muted-foreground">{label}</div>
                    <div className="text-sm font-black tabular-nums">{rupees(value)}</div>
                  </div>
                ))}
              </div>
              <AdvanceTimeline advance={advance} />
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
