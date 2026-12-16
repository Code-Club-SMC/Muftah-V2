import { createFileRoute } from "@tanstack/react-router";
import { ChemicalLabReportsContainer } from "@/components/inventory/lab-reports/chemical-lab-reports-container";

export const Route = createFileRoute("/_protected/inventory/lab-reports/")({
  component: ChemicalLabReportsPage,
});

function ChemicalLabReportsPage() {
  return (
    <main className="flex-1 overflow-y-auto">
      <div className="flex min-h-full flex-col gap-8 p-4 sm:p-8">
        <header className="border-b pb-6">
          <h1 className="text-3xl font-bold uppercase tracking-tighter">
            Chemical Lab Reports
          </h1>
          <p className="mt-2 text-muted-foreground">
            Record and certify the quality of each chemical purchase.
          </p>
        </header>
        <ChemicalLabReportsContainer />
      </div>
    </main>
  );
}
