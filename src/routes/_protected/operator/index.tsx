import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";
import { GenericLoader } from "@/components/custom/generic-loader";
import { z } from "zod";
import {
  getMixingRunsFn,
  workstationStages,
} from "@/server-functions/manufacturing/mixing/get-mixing-runs-fn";
import { MixingOperatorInterface } from "@/components/operator/mixing-operator-interface";

const searchSchema = z.object({
  tab: z.enum(workstationStages).optional().catch(undefined),
});

export const Route = createFileRoute("/_protected/operator/")({
  validateSearch: (search) => searchSchema.parse(search),
  loaderDeps: ({ search }) => ({ tab: search.tab ?? "mixing" }),
  loader: async ({ context, deps }) => {
    void context.queryClient.prefetchQuery({
      queryKey: ["operator-mixing-runs", "list", { page: 1, search: "", stage: deps.tab }],
      queryFn: () =>
        getMixingRunsFn({
          data: { stage: deps.tab, page: 1, limit: 10, search: "" },
        }),
    });
  },
  component: RouteComponent,
});

function RouteComponent() {
  const tab = Route.useSearch().tab ?? "mixing";
  const navigate = Route.useNavigate();
  return (
    <main className="flex-1 overflow-y-auto min-h-screen">
      <div className="space-y-6">
        <div className="p-4 pb-0 sm:p-6 sm:pb-0">
          <h2 className="text-3xl font-bold tracking-tight">
            Production Workstation
          </h2>
          <p className="text-muted-foreground mt-2">
            Open a batch to record mixing or enter its finished packing.
          </p>
        </div>

        <div className="px-4 sm:px-6">
          <Suspense fallback={<GenericLoader title="Loading..." />}>
            <MixingOperatorInterface
              stage={tab}
              onStageChange={(next) =>
                navigate({ search: { tab: next }, replace: true })
              }
            />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
