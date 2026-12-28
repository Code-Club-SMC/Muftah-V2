import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
const returnRoll = vi.hoisted(() => vi.fn());
const access = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock("@/server-functions/manufacturing/packaging/get-open-film-rolls-fn", () => ({ getOpenFilmRollsFn: list }));
vi.mock("@/server-functions/manufacturing/packaging/return-film-roll-fn", () => ({ returnFilmRollFn: returnRoll }));
vi.mock("@/hooks/use-viewer-access", () => ({ useViewerAccess: () => ({ data: { permissions: access.permissions } }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { OpenFilmRolls } from "@/components/packaging/open-film-rolls";

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OpenFilmRolls /></QueryClientProvider>);

const roll = { id: "r1", film: "S-Wash Rs 10 Real", floor: "Company", weightKg: "9.000", remainingKg: "0.249", totalCost: "11250.00", costCharged: "10938.75", batchId: "A0018", openedAt: "2026-12-18T12:42:00Z" };

describe("film rolls on the machine", () => {
  afterEach(() => {
    cleanup();
    access.permissions = [];
    returnRoll.mockReset();
  });

  it("lets a manager return a roll's kg left to stock after confirming", async () => {
    access.permissions = ["manufacturing.run.manage"];
    list.mockResolvedValue([roll]);
    returnRoll.mockResolvedValue({ success: true, returnedKg: "0.249", value: "311.25" });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Return to stock" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("0.249 kg of S-Wash Rs 10 Real goes back to stock on Company");
    expect(dialog.textContent).toContain("311.25");
    expect(returnRoll).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Return to stock" }).at(-1)!);
    await waitFor(() => expect(returnRoll).toHaveBeenCalledWith({ data: { rollId: "r1" } }));
  });

  it("the return puts the kg left back at the cost not yet charged, locking stock before the roll", () => {
    const source = readFileSync("src/server-functions/manufacturing/packaging/return-film-roll-core.server.ts", "utf8");
    expect(source).toContain('hasPermission(actor.permissions, "manufacturing.run.manage")');
    expect(source.indexOf("lockMaterialStock(")).toBeLessThan(source.indexOf('.for("update")'));
    expect(source).toContain("new Big(roll.totalCost).minus(roll.costCharged)");
    expect(source).toContain('sourceType: "film_roll_return"');
    expect(source).toContain('status: "returned"');
  });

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
