import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getContext } from "@/integrations/react-query/root-provider";

const mocks = vi.hoisted(() => ({ getViewerAccessFn: vi.fn() }));
vi.mock("@/server-functions/auth/get-viewer-access-fn", () => mocks);

import { viewerAccessQueryKey, viewerAccessQueryOptions } from "./use-viewer-access";

beforeEach(() => {
  vi.useFakeTimers();
  mocks.getViewerAccessFn.mockReset();
});
afterEach(() => vi.useRealTimers());

it("reuses the access check for 30 seconds, then checks again", async () => {
  mocks.getViewerAccessFn.mockResolvedValue({ permissions: ["*"] });
  const { queryClient } = getContext();
  await queryClient.fetchQuery(viewerAccessQueryOptions);
  vi.advanceTimersByTime(29_000);
  await queryClient.fetchQuery(viewerAccessQueryOptions);
  expect(mocks.getViewerAccessFn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2_000);
  await queryClient.fetchQuery(viewerAccessQueryOptions);
  expect(mocks.getViewerAccessFn).toHaveBeenCalledTimes(2);
  queryClient.clear();
});

it("never reuses a signed-out result", async () => {
  mocks.getViewerAccessFn.mockResolvedValueOnce(null).mockResolvedValueOnce({ permissions: [] });
  const { queryClient } = getContext();
  expect(await queryClient.fetchQuery(viewerAccessQueryOptions)).toBeNull();
  expect(await queryClient.fetchQuery(viewerAccessQueryOptions)).toEqual({ permissions: [] });
  queryClient.clear();
});

it("checks again straight after a role change", async () => {
  mocks.getViewerAccessFn.mockResolvedValue({ permissions: [] });
  const { queryClient } = getContext();
  await queryClient.fetchQuery(viewerAccessQueryOptions);
  await queryClient.invalidateQueries({ queryKey: viewerAccessQueryKey });
  await queryClient.fetchQuery(viewerAccessQueryOptions);
  expect(mocks.getViewerAccessFn).toHaveBeenCalledTimes(2);
  queryClient.clear();
});
