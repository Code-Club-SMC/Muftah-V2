import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/server-functions/manufacturing/packaging/get-open-film-rolls-fn", () => ({ getOpenFilmRollsFn: list }));
import { OpenFilmRolls } from "@/components/packaging/open-film-rolls";

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OpenFilmRolls /></QueryClientProvider>);

describe("film rolls on the machine", () => {
  afterEach(cleanup);

  it("lists each open roll, read-only", async () => {
    list.mockResolvedValue([{ id: "r1", film: "Nice 5 kg Pouch", floor: "Factory floor", weightKg: "30.000", remainingKg: "25.000", batchId: "A0006", openedAt: "2026-12-08T06:00:00Z" }]);
    mount();
    expect(await screen.findByText("Nice 5 kg Pouch")).toBeTruthy();
    expect(screen.getByText("25 of 30 kg left")).toBeTruthy();
    expect(screen.getByText("A0006")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when no roll is on the machine", async () => {
    list.mockResolvedValue([]);
    mount();
    expect(await screen.findByText("No film roll is open.")).toBeTruthy();
  });

  it("shows nothing to someone who may not see it", async () => {
    list.mockRejectedValue(new Error("You do not have permission to view film rolls"));
    const { container } = mount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
  });
});
