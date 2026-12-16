import { queryOptions, useQuery } from "@tanstack/react-query";
import { getViewerAccessFn } from "@/server-functions/auth/get-viewer-access-fn";

export const viewerAccessQueryKey = ["viewer-access"];

/**
 * Shared by the protected layout and useViewerAccess, so page changes within
 * 30 seconds reuse the last check. Only navigation relies on this; server
 * functions still check permissions on every request. A signed-out result is
 * never reused, otherwise signing in could bounce back to the login page.
 */
export const viewerAccessQueryOptions = queryOptions({
  queryKey: viewerAccessQueryKey,
  queryFn: () => getViewerAccessFn(),
  staleTime: (query) => (query.state.data ? 30_000 : 0),
});

export function useViewerAccess() {
  return useQuery(viewerAccessQueryOptions);
}
