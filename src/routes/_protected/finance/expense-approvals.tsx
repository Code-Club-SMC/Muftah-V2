import { createFileRoute } from "@tanstack/react-router";
import { ExpenseApprovalsPage } from "@/components/finance/expense-approvals-page";

export const Route = createFileRoute("/_protected/finance/expense-approvals")({
  component: RouteComponent,
});

function RouteComponent() {
  return (
    <main className="flex-1 overflow-y-auto">
      <div className="min-h-full p-4 md:p-8">
        <ExpenseApprovalsPage />
      </div>
    </main>
  );
}
