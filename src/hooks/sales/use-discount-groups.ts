import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { discountKeys } from "@/hooks/sales/use-discount-rules";
import type { CreateDiscountGroupInput, DiscountGroupPreviewInput, UpdateDiscountGroupInput } from "@/lib/sales/discount-groups";
import {
  createDiscountGroupFn,
  deleteDiscountGroupFn,
  getDiscountGroupsFn,
  previewDiscountGroupFn,
  updateDiscountGroupFn,
} from "@/server-functions/sales/discount-groups-fn";

// Under the discount rule keys, so any rule change also refreshes groups and previews.
const listKey = [...discountKeys.all, "groups"] as const;
const previewKey = [...discountKeys.all, "group-preview"] as const;

export function useDiscountGroups() {
  return useQuery({ queryKey: listKey, queryFn: () => getDiscountGroupsFn(), staleTime: 0 });
}

export function useDiscountGroupPreview(input: DiscountGroupPreviewInput, enabled: boolean) {
  return useQuery({
    queryKey: [...previewKey, input],
    queryFn: () => previewDiscountGroupFn({ data: input }),
    enabled,
    staleTime: 0,
    retry: false,
  });
}

function useDiscountGroupMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    // Also after a refusal: "discounts changed" needs a fresh preview.
    onSettled: () => queryClient.invalidateQueries({ queryKey: discountKeys.all }),
  });
}

export const useCreateDiscountGroup = () =>
  useDiscountGroupMutation((data: CreateDiscountGroupInput) => createDiscountGroupFn({ data }));

export const useUpdateDiscountGroup = () =>
  useDiscountGroupMutation((data: UpdateDiscountGroupInput) => updateDiscountGroupFn({ data }));

export const useDeleteDiscountGroup = () =>
  useDiscountGroupMutation((id: string) => deleteDiscountGroupFn({ data: { id } }));
