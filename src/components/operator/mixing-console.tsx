import { useSuspenseQuery } from "@tanstack/react-query";
import { getMixingRunFn } from "@/server-functions/manufacturing/mixing/get-mixing-run-fn";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useState } from "react";
import {
  useLogMixingProgress,
  useCompleteMixingRun,
  useFailMixingRun,
} from "@/hooks/manufacturing/mixing/use-mixing-mutations";
import { useViewerAccess } from "@/hooks/use-viewer-access";
import { BatchPackingForm } from "@/components/packaging/batch-packing-form";
import { FailedBatchSettlementPanel } from "@/components/mixing/failed-batch-settlement-panel";
import { hasPermission } from "@/lib/rbac";
import { MIXING_REASONS, checkReason } from "@/lib/production/material-use";
import { useMaterialLots } from "@/hooks/stock/use-material-lots";
import { MixingActualUse, chemicalUseChange, chemicalUseRows, chemicalUseValid, type ChemicalUseDraft } from "@/components/operator/mixing-actual-use";
import { MixingOutputLog } from "@/components/operator/mixing-output-log";
import { ArrowLeftIcon, Database, CheckCircle2 } from "lucide-react";
import { Link } from "@tanstack/react-router";

export const MixingConsole = ({ runId }: { runId: string }) => {
  const { data: run } = useSuspenseQuery({
    queryKey: ["operator-mixing-run", runId],
    queryFn: () => getMixingRunFn({ data: { id: runId } }),
  });

  const [yieldAmount, setYieldAmount] = useState("");
  // Free-text reason, only for failing a zero-output batch.
  const [shortfallReason, setShortfallReason] = useState("");
  const [shortfallCode, setShortfallCode] = useState("");
  const [shortfallNote, setShortfallNote] = useState("");
  const [uses, setUses] = useState<Record<string, ChemicalUseDraft>>({});
  const logProgress = useLogMixingProgress();
  const completeRun = useCompleteMixingRun();
  const failRun = useFailMixingRun();
  const { data: viewerAccess } = useViewerAccess();
  const rows = chemicalUseRows(run?.materialsUsed as never);
  const extraIds = rows.filter((row) => chemicalUseChange(row, uses[row.chemicalId])?.kind === "extra").map((row) => row.chemicalId);
  const floor = useMaterialLots(run?.warehouseId, "chemical", extraIds);

  const handleLog = () => {
    if (!yieldAmount || isNaN(Number(yieldAmount))) return;
    logProgress.mutate(
      {
        data: {
          mixingRunId: runId,
          quantityProduced: Number(yieldAmount),
        },
      },
      {
        onSuccess: () => {
          setYieldAmount("");
        },
      },
    );
  };

  const handleComplete = () => {
    completeRun.mutate({
      data: {
        mixingRunId: runId,
        ...(produced < target ? { shortfallReason: shortfallCode as never, shortfallNote: shortfallNote.trim() || undefined } : {}),
        uses: rows.map((row) => {
          const draft = uses[row.chemicalId];
          return {
            chemicalId: row.chemicalId,
            used: draft?.used ?? row.formula,
            picks: (draft?.picks ?? []).filter((pick) => pick.quantity !== ""),
            ...(draft?.reason ? { reason: draft.reason as never } : {}),
            ...(draft?.note.trim() ? { note: draft.note.trim() } : {}),
          };
        }),
      },
    });
  };

  if (!run) return <div>Mixing batch not found</div>;

  if (run.status === "completed") return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 sm:p-6 lg:p-8">
      <Button asChild variant="outline" className="w-fit"><Link to="/operator" search={{ tab: "to_pack" }}>Back to batches</Link></Button>
      <BatchPackingForm mixingRunId={runId} />
    </main>
  );

  const target = Number(run.targetBulkQuantity) || 1;
  const produced = Number(run.actualBulkProduced) || 0;
  const permissions = viewerAccess?.permissions ?? [];
  const canManage = hasPermission(permissions, "manufacturing.run.manage");
  const canAct = canManage || run.operatorId === viewerAccess?.user.id;
  const canLog =
    canAct && (canManage || hasPermission(permissions, "operator.run.log"));
  const canComplete =
    canAct &&
    (canManage || hasPermission(permissions, "operator.run.complete"));
  const usesValid = rows.every((row) => chemicalUseValid(row, uses[row.chemicalId], floor.data?.[row.chemicalId] ?? []));
  const shortfallValid = produced >= target || !checkReason(MIXING_REASONS, shortfallCode, shortfallNote, "completing below target");
  const canFail =
    canAct &&
    produced === 0 &&
    run.progressLogs.length === 0 &&
    (canManage || hasPermission(permissions, "operator.run.fail"));

  return (
    <div className="flex-1 overflow-y-auto min-h-screen bg-muted/20 p-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center gap-4 mb-8">
          <Button variant="outline" size="icon" asChild>
            <Link
              to="/operator"
              search={{
                tab:
                  run.status === "scheduled"
                    ? "scheduled"
                    : run.status === "in_progress"
                      ? "mixing"
                      : "closed",
              }}
            >
              <ArrowLeftIcon className="h-4 w-4" />
            </Link>
          </Button>
          <div>
            <h1 className="text-3xl font-bold tracking-tight">
              Mixing Batch
            </h1>
            <p className="text-muted-foreground">
              Batch {run.batchId} — {run.formula?.name}
            </p>
          </div>
          <div className="ml-auto">
            <Badge
              variant="outline"
              className="text-sm px-3 py-1 bg-background"
            >
              {run.status.toUpperCase()}
            </Badge>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Card className="bg-blue-500 text-white border-none">
            <CardHeader>
              <CardTitle className="text-blue-100">Target Bulk</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-5xl font-bold flex items-baseline gap-2">
                {target}{" "}
                <span className="text-2xl text-blue-200">{run.bulkUnit}</span>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-emerald-500 text-white border-none">
            <CardHeader>
              <CardTitle className="text-emerald-100">Actual Yield</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-5xl font-bold flex items-baseline gap-2">
                {produced}{" "}
                <span className="text-2xl text-emerald-200">
                  {run.bulkUnit}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>

        {run.status === "failed" && <FailedBatchSettlementPanel mixingRunId={runId} />}

        {run.status === "in_progress" && (canLog || canComplete || canFail) && (
          <Card className="border-border/50 shadow-sm mt-8">
            <CardHeader>
              <CardTitle>Record Mixing Progress</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {canLog && (
                <div className="flex gap-4">
                  <div className="flex-1">
                    <Input
                      type="number"
                      min="0.001"
                      step="0.001"
                      placeholder={`Enter yield amount in ${run.bulkUnit}...`}
                      className="h-14 text-xl"
                      value={yieldAmount}
                      onChange={(e) => setYieldAmount(e.target.value)}
                    />
                  </div>
                  <Button
                    size="lg"
                    className="h-14 px-8 text-lg"
                    onClick={handleLog}
                    disabled={logProgress.isPending || !yieldAmount}
                  >
                    <Database className="w-5 h-5 mr-2" />
                    Record Bulk Output
                  </Button>
                </div>
              )}

              {produced > target && (
                <p className="text-sm text-emerald-600">{`${Number((produced - target).toFixed(3))} ${run.bulkUnit} above target.`}</p>
              )}
              <MixingOutputLog runId={runId} unit={run.bulkUnit} entries={run.progressLogs as never} canEdit={canLog} />

              <div className="pt-6 border-t border-border/50">
                {canComplete && produced > 0 && (
                  <div className="mb-6">
                    <MixingActualUse rows={rows} floorLots={floor.data ?? {}} value={uses} onChange={setUses} />
                  </div>
                )}
                {canComplete && produced > 0 && produced < target && (
                  <div className="mb-3 flex flex-wrap gap-3">
                    <NativeSelect
                      aria-label="Reason for completing below target"
                      value={shortfallCode}
                      onChange={(event) => setShortfallCode(event.target.value)}
                    >
                      <NativeSelectOption value="">Pick a reason</NativeSelectOption>
                      {MIXING_REASONS.map((reason) => (
                        <NativeSelectOption key={reason.code} value={reason.code}>{reason.label}</NativeSelectOption>
                      ))}
                    </NativeSelect>
                    <Input
                      aria-label="Shortfall note"
                      value={shortfallNote}
                      onChange={(event) => setShortfallNote(event.target.value)}
                      placeholder="Note (required for Other)"
                      maxLength={500}
                      className="flex-1"
                    />
                  </div>
                )}
                {canFail && (
                  <Input
                    value={shortfallReason}
                    onChange={(event) => setShortfallReason(event.target.value)}
                    placeholder="Reason for completing below target"
                    className="mb-3"
                  />
                )}
                {canComplete && (
                  <Button
                    variant="outline"
                    className="w-full h-14 text-lg border-emerald-500 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                    onClick={handleComplete}
                    disabled={
                      completeRun.isPending ||
                      produced <= 0 ||
                      !usesValid ||
                      !shortfallValid
                    }
                  >
                    <CheckCircle2 className="w-5 h-5 mr-2" />
                    Mark Batch as Completed
                  </Button>
                )}
                {canFail && (
                  <Button
                    variant="destructive"
                    className="mt-3 w-full"
                    disabled={failRun.isPending || !shortfallReason.trim()}
                    onClick={() =>
                      failRun.mutate({
                        data: { id: runId, reason: shortfallReason },
                      })
                    }
                  >
                    Mark zero-output batch failed
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
};
