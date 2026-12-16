import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { entityRecipeRateKeys } from "@/hooks/sales/use-entity-recipe-rates";
import type { CreateRateGroupInput, UpdateRateGroupInput } from "@/lib/sales/rate-groups";
import {
  createRateGroupFn,
  deleteRateGroupFn,
  getRateGroupsFn,
  previewRateGroupFn,
  updateRateGroupFn,
} from "@/server-functions/sales/rate-groups-fn";

// Under the recipe rate keys, so any rate change also refreshes groups and previews.
const listKey = [...entityRecipeRateKeys.all, "groups"] as const;
const previewKey = [...entityRecipeRateKeys.all, "group-preview"] as const;

export function useRateGroups(enabled = true) {
  return useQuery({ queryKey: listKey, queryFn: () => getRateGroupsFn(), enabled, staleTime: 0 });
}

export function useRateGroupPreview(
  input: { groupId?: string; sourceCustomerId?: string; addIds: string[] },
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...previewKey, input],
    queryFn: () => previewRateGroupFn({ data: input }),
    enabled,
    staleTime: 0,
    retry: false,
  });
}

function useRateGroupMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    // Also after a refusal: "prices changed" needs a fresh preview.
    onSettled: () => queryClient.invalidateQueries({ queryKey: entityRecipeRateKeys.all }),
  });
}

export const useCreateRateGroup = () =>
  useRateGroupMutation((data: CreateRateGroupInput) => createRateGroupFn({ data }));

export const useUpdateRateGroup = () =>
  useRateGroupMutation((data: UpdateRateGroupInput) => updateRateGroupFn({ data }));

export const useDeleteRateGroup = () =>
  useRateGroupMutation((id: string) => deleteRateGroupFn({ data: { id } }));
