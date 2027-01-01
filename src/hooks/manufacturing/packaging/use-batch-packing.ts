import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getBatchPackingContextFn } from "@/server-functions/manufacturing/packaging/get-batch-packing-context-fn";
import { editBatchProducedFn } from "@/server-functions/manufacturing/mixing/edit-batch-produced-fn";
import { moveLeftoverFn, undoLeftoverMoveFn } from "@/server-functions/manufacturing/packaging/move-leftover-fn";
import { recordBatchPackingFn } from "@/server-functions/manufacturing/packaging/record-batch-packing-fn";
import { getOpenFilmRollsFn } from "@/server-functions/manufacturing/packaging/get-open-film-rolls-fn";
import { finishRollLateFn } from "@/server-functions/manufacturing/packaging/finish-roll-late-fn";
import { invalidateStockQueries } from "@/lib/inventory/invalidate-stock";

export function useBatchPacking(mixingRunId: string) {
  return useQuery({
    queryKey: ["batch-packing", mixingRunId],
    queryFn: () => getBatchPackingContextFn({ data: { mixingRunId } }),
  });
}

export function useRefreshBatchPacking() {
  const client = useQueryClient();
  return useCallback(
    async (mixingRunId: string) => {
      await Promise.all([
        invalidateStockQueries(client),
        ...[
          ["batch-packing", mixingRunId],
          ["mixing-run", mixingRunId],
          ["operator-mixing-run", mixingRunId],
          ["warehouses"],
          ["cartons"],
          ["carton-availability"],
          ["packaging-allocations"],
          ["mixing-runs"],
          ["film-rolls"],
          ["operator-mixing-runs"],
          ["operator-packaging"],
          ["production-runs"],
          ["consumption-history"],
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      ]);
    },
    [client],
  );
}

// Read-only list of film rolls on the machine.
export function useOpenFilmRolls() {
  return useQuery({ queryKey: ["film-rolls", "open"], queryFn: () => getOpenFilmRollsFn() });
}

// Finishes the roll on the machine on the last packing that used it, when Finish roll was forgotten there.
// That packing's costs change, so every batch screen and stock view refreshes.
export function useFinishRollLate() {
  const client = useQueryClient();
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: (input: { rollId: string; mixingRunId: string }) => finishRollLateFn({ data: input }),
    retry: false,
    onSuccess: (_result, input) => Promise.all([refresh(input.mixingRunId), client.invalidateQueries({ queryKey: ["batch-packing"] })]),
  });
}

export function useRecordBatchPacking() {
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: recordBatchPackingFn,
    retry: false,
    onSuccess: (result) => refresh(result.mixingRunId),
  });
}

export function useEditBatchProduced() {
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: (input: Parameters<typeof editBatchProducedFn>[0]) => editBatchProducedFn(input),
    retry: false,
    onSuccess: (result) => refresh(result.mixingRunId),
  });
}

// A move changes what both batches can pack, so both refresh.
export function useMoveLeftover() {
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: (input: Parameters<typeof moveLeftoverFn>[0]) => moveLeftoverFn(input),
    retry: false,
    onSuccess: (result) => Promise.all([refresh(result.fromMixingRunId), refresh(result.toMixingRunId)]),
  });
}

export function useUndoLeftoverMove() {
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: (input: Parameters<typeof undoLeftoverMoveFn>[0]) => undoLeftoverMoveFn(input),
    retry: false,
    onSuccess: (result) => Promise.all([refresh(result.fromMixingRunId), refresh(result.toMixingRunId)]),
  });
}
