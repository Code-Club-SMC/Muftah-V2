import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const returnRoll = vi.hoisted(() => vi.fn());
vi.mock("@/server-functions/manufacturing/packaging/return-film-roll-fn", () => ({ returnFilmRollFn: returnRoll }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { MachineFilmRolls } from "@/components/packaging/machine-film-rolls";

const roll = { id: "r1", materialId: "m1", remainingKg: "0.249", batchId: "A0018", totalCost: "11250.00", costCharged: "10938.75" };
const materials = [{ id: "m1", name: "S-Wash Rs 10 Real" }];
const mount = (props: Partial<Parameters<typeof MachineFilmRolls>[0]> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MachineFilmRolls mixingRunId="run-1" rolls={[roll]} materials={materials} canReturn locked={false} {...props} />
    </QueryClientProvider>,
  );

describe("film rolls on the packing screen", () => {
  afterEach(() => {
    cleanup();
    returnRoll.mockReset();
  });

  it("returns a roll's kg left to stock from the batch's packing screen after confirming", async () => {
    returnRoll.mockResolvedValue({ success: true, returnedKg: "0.249", value: "311.25" });
    mount();
    expect(screen.getByText("S-Wash Rs 10 Real")).toBeTruthy();
    expect(screen.getByText(/0\.249 kg left · from A0018/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Return S-Wash Rs 10 Real roll to stock" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("0.249 kg of S-Wash Rs 10 Real goes back to stock");
    expect(dialog.textContent).toContain("311.25");
    expect(returnRoll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Return to stock" }));
    await waitFor(() => expect(returnRoll).toHaveBeenCalledWith({ data: { rollId: "r1", mixingRunId: "run-1" } }));
  });

  it("hides the cost from people who don't see costs", async () => {
    mount({ rolls: [{ ...roll, totalCost: null, costCharged: null }] });
    fireEvent.click(screen.getByRole("button", { name: "Return S-Wash Rs 10 Real roll to stock" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).not.toContain("worth");
  });

  it("shows the rolls without a return button to someone who can't record this packing", () => {
    mount({ canReturn: false });
    expect(screen.getByText("S-Wash Rs 10 Real")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the return checks the batch's packing rights and floor, and puts kg back at the cost not yet charged", () => {
    const source = readFileSync("src/server-functions/manufacturing/packaging/return-film-roll-core.server.ts", "utf8");
    expect(source).toContain("authorizePacking(actor, run.operatorId)");
    expect(source).toContain("found.warehouseId !== run.warehouseId");
    expect(source.indexOf("lockMaterialStock(")).toBeLessThan(source.indexOf('.for("update")'));
    expect(source).toContain("new Big(roll.totalCost).minus(roll.costCharged)");
    expect(source).toContain('sourceType: "film_roll_return"');
    expect(source).toContain('status: "returned"');
  });
});
