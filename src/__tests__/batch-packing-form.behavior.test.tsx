import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  record: vi.fn(),
  request: vi.fn(),
  lots: vi.fn(),
  edit: vi.fn(),
  move: vi.fn(),
  undo: vi.fn(),
  finishLate: vi.fn(),
}));
vi.mock("@/hooks/stock/use-material-lots", () => ({
  useMaterialLots: (_warehouseId: string, _type: string, ids: string[]) => ({
    data: ids.length ? mocks.lots(ids) : undefined,
    error: null,
  }),
}));
vi.mock(
  "@/server-functions/manufacturing/packaging/get-batch-packing-context-fn",
  () => ({
    getBatchPackingContextFn: mocks.context,
    getBatchPackingRequestFn: mocks.request,
  }),
);
vi.mock(
  "@/server-functions/manufacturing/packaging/record-batch-packing-fn",
  () => ({ recordBatchPackingFn: mocks.record }),
);
vi.mock("@/server-functions/manufacturing/mixing/edit-batch-produced-fn", () => ({ editBatchProducedFn: mocks.edit }));
vi.mock("@/server-functions/manufacturing/packaging/move-leftover-fn", () => ({ moveLeftoverFn: mocks.move, undoLeftoverMoveFn: mocks.undo }));
vi.mock("@/server-functions/manufacturing/packaging/finish-roll-late-fn", () => ({ finishRollLateFn: mocks.finishLate }));
vi.mock("@/hooks/use-viewer-access", () => ({
  useViewerAccess: () => ({
    data: { user: { id: "operator-1" } },
    isPending: false,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { BatchPackingForm } from "@/components/packaging/batch-packing-form";
import { formatPKRPrecise } from "@/lib/currency-format";

const format = (
  id: string,
  name: string,
  fillAmount: string,
  capacity: number,
) => ({
  id,
  name,
  fillAmount,
  fillUnit: "g",
  containersPerCarton: capacity,
  usesCartons: capacity > 0,
});
function context() {
  return {
    leftover: { out: [], in: [], targets: [{ id: "batch-2", batchId: "A0124", status: "completed" }] },
    batch: {
      id: "batch-1",
      batchId: "A0123",
      formulaName: "S-was powder",
      bulkUnit: "kg",
      producedBulk: "500.000",
      availableBulk: "500.000",
      canRecord: true,
      targetBulk: "500.000",
      packedBulk: "0.000",
      hasShortfallReason: false,
    },
    producedChanges: [],
    openRolls: [] as { id: string; materialId: string; weightKg: string; remainingKg: string; batchId: string; lastBatchId?: string; openedAt: string }[],
    formats: [
      format("100", "Rs.100", "250", 40),
      format("200", "Rs.200", "500", 20),
      format("150", "Rs.150", "400", 25),
      format("300", "Rs.300", "1000", 0),
    ],
    receipts: [],
    legacyOpenJobs: 0,
    warehouseId: "floor-1",
    formatMaterials: ["100", "200", "150", "300"].map((formatId) => ({
      formatId,
      containerPackagingId: "pouch",
      cartonPackagingId: formatId === "300" ? null : "carton",
    })),
    extras: [],
    materials: [
      { id: "pouch", name: "Pouch", measuredInKg: false, weightPerPack: null },
      { id: "carton", name: "Carton", measuredInKg: false, weightPerPack: null },
    ],
  };
}
const lot = (lotId: string, unitPrice: string, quantity: string, day: string) => ({
  lotId,
  unitPrice,
  quantity,
  firstPurchasedAt: `2026-10-${day}T05:00:00Z`,
});
const oneLotEach = () => ({
  pouch: [lot("pouch-a", "2.00", "100000.000", "01")],
  carton: [lot("carton-a", "5.00", "1000.000", "01")],
});
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={client}>
      <BatchPackingForm mixingRunId="batch-1" />
    </QueryClientProvider>,
  );
  return { ...rendered, client };
}
async function add(id: string) {
  fireEvent.change(await screen.findByLabelText("Pack format"), {
    target: { value: id },
  });
}
function count(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
// Counted packaging has no pre-fill: type the count taken, equal to what is needed.
function takeAsNeeded() {
  for (const input of screen.queryAllByLabelText(/ taken \(pcs\)$/)) {
    fireEvent.change(input, { target: { value: input.getAttribute("data-needed") } });
  }
}
const storageKey = "titan:batch-packing:v1:operator-1:batch-1";

describe("batch packing operator form", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mocks.context.mockResolvedValue(context());
    mocks.record.mockResolvedValue({
      success: true,
      receiptId: "receipt-1",
      mixingRunId: "batch-1",
    });
    mocks.request.mockResolvedValue({ status: "not_found" });
    mocks.lots.mockReturnValue(oneLotEach());
    mocks.edit.mockResolvedValue({ success: true, mixingRunId: "batch-1", produced: "505.000" });
    mocks.move.mockResolvedValue({ success: true, moveId: "move-1", fromMixingRunId: "batch-1", toMixingRunId: "batch-2" });
    mocks.undo.mockResolvedValue({ success: true, fromMixingRunId: "batch-1", toMixingRunId: "batch-2" });
  });
  afterEach(cleanup);

  it("moves leftover to another batch with a reason", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Move leftover to another batch" }));
    const save = screen.getByRole("button", { name: "Move leftover" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Move to batch"), { target: { value: "batch-2" } });
    count("Leftover to move (kg)", "500.001");
    expect(screen.getByText("Only 500 kg is left to pack.")).toBeTruthy();
    count("Leftover to move (kg)", "2");
    expect(save.disabled).toBe(true);
    count("Why is the leftover moving?", "No 2 kg pack size");
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(mocks.move).toHaveBeenCalledWith({ data: { fromMixingRunId: "batch-1", toMixingRunId: "batch-2", quantity: "2", reason: "No 2 kg pack size" } }));
  });

  it("lists moves out with undo, and moves in", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      leftover: {
        targets: [],
        out: [
          { id: "move-2", toBatchId: "A0124", quantity: "2.000", reason: "No 2 kg pack size", by: "Ali", undoneBy: null, canUndo: true },
          { id: "move-1", toBatchId: "A0125", quantity: "1.500", reason: "Spare", by: "Ali", undoneBy: "Sara", canUndo: false },
        ],
        in: [{ id: "move-0", fromBatchId: "A0122", quantity: "3.000", reason: "No 3 kg pack", by: "Ali" }],
      },
    });
    mount();
    expect(await screen.findByText("Moved 2 kg to Batch A0124 by Ali: No 2 kg pack size")).toBeTruthy();
    expect(screen.getByText("Moved 1.5 kg to Batch A0125 by Ali: Spare")).toBeTruthy();
    expect(screen.getByText("Undone by Sara")).toBeTruthy();
    expect(screen.getByText("Received 3 kg from Batch A0122 by Ali: No 3 kg pack")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo move to Batch A0125" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo move to Batch A0124" }));
    await waitFor(() => expect(mocks.undo).toHaveBeenCalledWith({ data: { moveId: "move-2" } }));
  });

  it("does not offer moving or undo to a read-only viewer", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      batch: { ...context().batch, canRecord: false },
      leftover: { targets: [], in: [], out: [{ id: "move-2", toBatchId: "A0124", quantity: "2.000", reason: "x", by: "Ali", undoneBy: null, canUndo: true }] },
    });
    mount();
    await screen.findByText("Viewing packing records");
    expect(screen.queryByRole("button", { name: "Move leftover to another batch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo move to Batch A0124" })).toBeNull();
  });

  it("shows saved receipt totals and each format's per-pack cost", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      receipts: [{
        id: "receipt-1", requestId: "saved-1", recordedAt: "2026-11-07T08:00:00Z",
        totalPacks: 576, bulkConsumed: "28.800", lossBulk: "0.000",
        costs: { chemicalCost: "2880.00", packagingCost: "600.00", totalCost: "3480.00" },
        lines: [{ name: "S-wash 50g Pack", fullCartons: 24, partialPacks: 0, loosePacks: 0,
          actualBulk: "28.800", costs: { chemicalCost: "2880.00", packagingCost: "600.00", totalCost: "3480.00", costPerPack: "6.0417" } }],
      }],
    });
    mount();
    const recorded = await screen.findByRole("region", { name: "Recorded packing" });
    expect(within(recorded).getByText("Packing costs")).toBeTruthy();
    expect(within(recorded).getByText("Chemical cost")).toBeTruthy();
    expect(within(recorded).getByText(formatPKRPrecise("2880.00").replace(/\s/g, " "))).toBeTruthy();
    expect(within(recorded).getByText("Packaging cost")).toBeTruthy();
    expect(within(recorded).getByText(formatPKRPrecise("600.00").replace(/\s/g, " "))).toBeTruthy();
    expect(within(recorded).getByText("Total packing cost")).toBeTruthy();
    expect(within(recorded).getByText(formatPKRPrecise("3480.00").replace(/\s/g, " "))).toBeTruthy();
    expect(within(recorded).getByText(`${formatPKRPrecise("6.0417", 4)} / pack`.replace(/\s/g, " "))).toBeTruthy();
  });

  it("does not show cost labels or amounts for operator receipts", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      receipts: [{
        id: "receipt-1", requestId: "saved-1", recordedAt: "2026-11-07T08:00:00Z",
        totalPacks: 576, bulkConsumed: "28.800", lossBulk: "0.000", costs: null,
        lines: [{ name: "S-wash 50g Pack", fullCartons: 24, partialPacks: 0, loosePacks: 0,
          actualBulk: "28.800", costs: null }],
      }],
    });
    mount();
    const recorded = await screen.findByRole("region", { name: "Recorded packing" });
    expect(within(recorded).queryByText("Packing costs")).toBeNull();
    expect(recorded.textContent).not.toContain("PKR");
  });

  it("records the complete 500kg split in one confirmation and clears the draft", async () => {
    mount();
    await add("100");
    count("Rs.100: Full cartons", "20");
    await add("200");
    count("Rs.200: Full cartons", "10");
    await add("150");
    count("Rs.150: Full cartons", "10");
    await add("300");
    count("Rs.300: Loose packs", "100");
    takeAsNeeded();
    expect(
      screen.getByText("All available bulk is accounted for."),
    ).toBeTruthy();
    expect(mocks.record).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm & add to finished goods" }),
    );
    await screen.findByText("Packing saved");
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record.mock.calls[0][0].data.lines).toEqual([
      { recipeId: "100", fullCartons: 20, partialPacks: 0, loosePacks: 0 },
      { recipeId: "200", fullCartons: 10, partialPacks: 0, loosePacks: 0 },
      { recipeId: "150", fullCartons: 10, partialPacks: 0, loosePacks: 0 },
      { recipeId: "300", fullCartons: 0, partialPacks: 0, loosePacks: 100 },
    ]);
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it("asks for carton lots and blocks review until they add up", async () => {
    mocks.lots.mockReturnValue({
      ...oneLotEach(),
      carton: [lot("carton-a", "5.00", "1.000", "01"), lot("carton-b", "6.00", "5.000", "20")],
    });
    mount();
    await add("100");
    count("Rs.100: Full cartons", "2");
    takeAsNeeded();
    expect(screen.getByText("Carton: 2 pcs needed")).toBeTruthy();
    const review = screen.getByRole("button", { name: "Review packing" }) as HTMLButtonElement;
    const older = () => screen.getByLabelText("Lot 1 Oct, 1 pcs here") as HTMLInputElement;
    const newer = () => screen.getByLabelText("Lot 20 Oct, 5 pcs here") as HTMLInputElement;
    // Pre-filled oldest first, with no prices shown.
    expect([older().value, newer().value]).toEqual(["1.000", "1.000"]);
    expect(screen.queryByText(/Rs \d+\/pcs/)).toBeNull();
    count("Lot 20 Oct, 5 pcs here", "");
    expect(review.disabled).toBe(true);
    count("Lot 1 Oct, 1 pcs here", "");
    count("Lot 20 Oct, 5 pcs here", "2");
    expect(screen.getByText("Carton: use the oldest stock first. Take 1 pcs from Lot 1 Oct before a newer lot.")).toBeTruthy();
    expect(review.disabled).toBe(true);
    count("Lot 1 Oct, 1 pcs here", "1");
    count("Lot 20 Oct, 5 pcs here", "1");
    expect(review.disabled).toBe(false);
    fireEvent.click(review);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks).toEqual(
      expect.arrayContaining([
        { materialId: "pouch", picks: [{ lotId: "pouch-a", quantity: "80.000" }], taken: "80" },
        { materialId: "carton", picks: expect.arrayContaining([{ lotId: "carton-a", quantity: "1" }, { lotId: "carton-b", quantity: "1" }]), taken: "2" },
      ]),
    );
  });

  it("loads stock for a format's materials before any packs are counted", async () => {
    mount();
    await add("100");
    expect(screen.getByLabelText("Rs.100: Full cartons")).toBeTruthy();
    expect([...mocks.lots.mock.lastCall![0]].sort()).toEqual(["carton", "pouch"]);
  });

  it("keeps the pre-filled lot when the count taken changes but stock out stays the same", async () => {
    mount();
    await add("100");
    count("Rs.100: Full cartons", "2");
    const taken = () => screen.getByLabelText("Carton taken (pcs)");
    fireEvent.change(taken(), { target: { value: "1" } });
    const carton = () => screen.getByLabelText("Lot 1 Oct, 1000 pcs here") as HTMLInputElement;
    expect(carton().value).toBe("2.000");
    fireEvent.change(taken(), { target: { value: "2" } });
    expect(carton().value).toBe("2.000");
    expect(screen.getByText("Total 2 of 2 pcs ✓")).toBeTruthy();
  });

  it("keeps loose packs loose even above carton capacity and blocks overdraw", async () => {
    mount();
    await add("100");
    count("Rs.100: Loose packs", "2001");
    expect(
      screen.getByText(/exceed the available bulk by 0.25 kg/),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Review packing",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    count("Rs.100: Loose packs", "800");
    const row = screen.getByRole("region", { name: "Packing format Rs.100" });
    expect(
      within(row).getByText("800 packs · 0 physical cartons"),
    ).toBeTruthy();
  });

  it("never saves a draft: counts are gone after refresh", async () => {
    const first = mount();
    await add("100");
    count("Rs.100: Full cartons", "20");
    expect(Object.keys(localStorage)).toEqual([]);
    expect(screen.queryByText(/Draft saved/)).toBeNull();
    first.unmount();
    mount();
    await screen.findByText("Record packing");
    expect(screen.queryByLabelText("Rs.100: Full cartons")).toBeNull();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("removes drafts that older versions saved in this browser", async () => {
    localStorage.setItem(storageKey, JSON.stringify({ version: 1, lines: [{ recipeId: "100", fullCartons: "20" }] }));
    localStorage.setItem("titan:batch-packing:v1:operator-1:batch-2", "{}");
    localStorage.setItem("other-app-key", "keep");
    mount();
    await screen.findByText("Record packing");
    expect(Object.keys(localStorage)).toEqual(["other-app-key"]);
    expect(screen.queryByLabelText("Rs.100: Full cartons")).toBeNull();
  });

  it("preserves the exact payload across a failed response and retry", async () => {
    mocks.record.mockRejectedValueOnce(new Error("Connection interrupted"));
    mount();
    await add("300");
    count("Rs.300: Loose packs", "100");
    takeAsNeeded();
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm & add to finished goods" }),
    );
    await screen.findByText("Connection interrupted");
    expect(
      (screen.getByLabelText("Rs.300: Loose packs") as HTMLInputElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry confirmation" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[1][0].data).toEqual(
      mocks.record.mock.calls[0][0].data,
    );
  });

  it("checks the saved request before allowing corrections after a rejection", async () => {
    mocks.record.mockRejectedValueOnce(new Error("Not enough pouches"));
    mount();
    await add("300");
    count("Rs.300: Loose packs", "100");
    takeAsNeeded();
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm & add to finished goods" }),
    );
    await screen.findByText("Not enough pouches");
    fireEvent.click(
      screen.getByRole("button", { name: "Check result before editing" }),
    );
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Rs.300: Loose packs") as HTMLInputElement)
          .disabled,
      ).toBe(false),
    );
    expect(mocks.request).toHaveBeenCalledWith({
      data: {
        mixingRunId: "batch-1",
        requestId: mocks.record.mock.calls[0][0].data.requestId,
      },
    });
    expect(
      (screen.getByLabelText("Rs.300: Loose packs") as HTMLInputElement).value,
    ).toBe("100");
  });

  it("refreshes inventory caches when a lost response is recovered by checking its receipt", async () => {
    mocks.record.mockRejectedValueOnce(new Error("Connection interrupted"));
    mocks.request.mockResolvedValue({ status: "posted", receiptId: "receipt-1" });
    const { client } = mount();
    client.setQueryData(["factory-floor"], { old: true });
    client.setQueryData(["inventory"], { old: true });
    client.setQueryData(["cartons"], { old: true });
    await add("300"); count("Rs.300: Loose packs", "100");
    takeAsNeeded();
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Connection interrupted");
    fireEvent.click(screen.getByRole("button", { name: "Check result before editing" }));
    await screen.findByText("Packing saved");
    for (const key of ["factory-floor", "inventory", "cartons"]) {
      expect(client.getQueryState([key])?.isInvalidated).toBe(true);
    }
    expect(mocks.record).toHaveBeenCalledTimes(1);
  });

  it("provides no posting action to a read-only viewer", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      batch: { ...context().batch, canRecord: false },
    });
    mount();
    await screen.findByText("Viewing packing records");
    expect(screen.queryByRole("button", { name: "Review packing" })).toBeNull();
    expect(screen.queryByLabelText("Pack format")).toBeNull();
  });

  it("shows the count taken box in the format card as soon as the format is chosen", async () => {
    mount();
    await add("300");
    const card = screen.getByRole("region", { name: "Packing format Rs.300" });
    expect(within(card).getByLabelText("Pouch taken (pcs)")).toBeTruthy();
    expect(within(card).getByText("Needed 0")).toBeTruthy();
    expect(screen.queryByText("Materials used")).toBeNull();
    fireEvent.change(within(card).getByLabelText("Pouch taken (pcs)"), { target: { value: "103" } });
    count("Rs.300: Loose packs", "100");
    expect(within(card).getByText("Needed 100")).toBeTruthy();
    expect(within(card).getByText("Loss 3 pcs")).toBeTruthy();
    const review = screen.getByRole("button", { name: "Review packing" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    fireEvent.change(within(card).getByLabelText("Reason for extra Pouch"), { target: { value: "torn" } });
    expect(review.disabled).toBe(false);
    fireEvent.click(review);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks).toEqual([
      { materialId: "pouch", picks: [{ lotId: "pouch-a", quantity: "103.000" }], taken: "103", reason: "torn" },
    ]);
  });

  it("shows a shared carton once, in the first card, with the total need", async () => {
    mount();
    await add("100");
    await add("200");
    count("Rs.100: Full cartons", "2");
    count("Rs.200: Full cartons", "3");
    const first = screen.getByRole("region", { name: "Packing format Rs.100" });
    const second = screen.getByRole("region", { name: "Packing format Rs.200" });
    expect(within(first).getByLabelText("Carton taken (pcs)")).toBeTruthy();
    expect(within(second).queryByLabelText("Carton taken (pcs)")).toBeNull();
    expect(within(first).getByText("Needed 5")).toBeTruthy();
  });

  it("says a carton is not used when only loose packs are counted, and does not send it", async () => {
    mount();
    await add("100");
    count("Rs.100: Loose packs", "40");
    const card = screen.getByRole("region", { name: "Packing format Rs.100" });
    expect(within(card).getByText("Not used by these counts")).toBeTruthy();
    takeAsNeeded();
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks.map((pick: { materialId: string }) => pick.materialId)).toEqual(["pouch"]);
  });

  it("shows each saved film roll with its loss", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      receipts: [{
        id: "receipt-1", requestId: "saved-1", recordedAt: "2026-11-07T08:00:00Z",
        totalPacks: 6000, bulkConsumed: "300.000", lossBulk: "0.000", costs: null,
        lines: [{ name: "Rs.100", fullCartons: 150, partialPacks: 0, loosePacks: 0, actualBulk: "300.000", costs: null }],
        filmRolls: [
          { material: "Film", position: 1, weightKg: "30.000", packs: 5800, filmUsedKg: "29.000", finished: true, lossKg: "1.000" },
          { material: "Film", position: 2, weightKg: "20.000", packs: 200, filmUsedKg: "1.000", finished: false, lossKg: "0.000" },
        ],
      }],
    });
    mount();
    const recorded = await screen.findByRole("region", { name: "Recorded packing" });
    expect(within(recorded).getByText("Film roll 1: 30.000 kg · 5,800 packs · finished · loss 1.000 kg")).toBeTruthy();
    expect(within(recorded).getByText("Film roll 2: 20.000 kg · 200 packs · used 1.000 kg")).toBeTruthy();
  });

  it("takes film rolls inside the pack format card, before and after the counts", async () => {
    const film = {
      ...context(),
      materials: [
        { id: "pouch", name: "Film", measuredInKg: true, weightPerPack: "5.000" as string | null },
        { id: "carton", name: "Carton", measuredInKg: false, weightPerPack: null as string | null },
      ],
    };
    mocks.context.mockResolvedValue(film);
    mount();
    await add("300");
    const card = screen.getByRole("region", { name: "Packing format Rs.300" });
    expect(within(card).getByText("Type the weight of the roll you put on the machine, in kg.")).toBeTruthy();
    fireEvent.change(within(card).getByLabelText("Film roll 1 weight (kg)"), { target: { value: "1" } });
    expect(within(card).queryByText("Type the weight of the roll you put on the machine, in kg.")).toBeNull();
    count("Rs.300: Loose packs", "100");
    expect(within(card).getByText("Needs 0.500 kg")).toBeTruthy();
    expect(within(card).getByText("New stock 1.000 kg · Loss 0.000 kg")).toBeTruthy();
    // Film has no lot picker: a new roll leaves stock whole, oldest stock first.
    expect(within(card).queryByLabelText(/^Lot /)).toBeNull();
  });

  it("reminds before confirming that a roll stays on the machine unfinished", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      formats: [format("300", "Rs.300", "1000", 0)],
      materials: [{ id: "pouch", name: "Film", measuredInKg: true, weightPerPack: "5.000" }, { id: "carton", name: "Carton", measuredInKg: false, weightPerPack: null }],
      openRolls: [{ id: "r1", materialId: "pouch", weightKg: "30.000", remainingKg: "25.000", batchId: "A0006", lastBatchId: "A0007", openedAt: "2026-12-08T06:00:00Z" }],
    });
    mount();
    await add("300");
    count("Rs.300: Loose packs", "100");
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    expect(screen.getByText("Is the film roll finished?")).toBeTruthy();
    expect(screen.getByText("Film stays on the machine with 24.5 kg left.")).toBeTruthy();
  });

  it("finishes a forgotten roll on the batch that last used it", async () => {
    mocks.finishLate.mockResolvedValue({ success: true, batchId: "A0007", lossKg: "0.249" });
    mocks.context.mockResolvedValue({
      ...context(),
      materials: [{ id: "pouch", name: "Film", measuredInKg: true, weightPerPack: "5.000" }],
      openRolls: [{ id: "r1", materialId: "pouch", weightKg: "9.000", remainingKg: "0.249", batchId: "A0006", lastBatchId: "A0007", openedAt: "2026-12-08T06:00:00Z" }],
    });
    mount();
    expect(await screen.findByText("0.249 kg left on it · last packed in batch A0007")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Film roll is empty" }));
    expect(await screen.findByText(/counts as waste in batch A0007/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, roll is empty" }));
    await waitFor(() => expect(mocks.finishLate).toHaveBeenCalledWith({ data: { rollId: "r1", mixingRunId: "batch-1" } }));
  });

  it("continues the roll on the machine and sends it as roll 1, with no film lot picks", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      formats: [format("300", "Rs.300", "1000", 0)],
      materials: [{ id: "pouch", name: "Film", measuredInKg: true, weightPerPack: "5.000" }, { id: "carton", name: "Carton", measuredInKg: false, weightPerPack: null }],
      openRolls: [{ id: "r1", materialId: "pouch", weightKg: "30.000", remainingKg: "25.000", batchId: "A0006", openedAt: "2026-12-08T06:00:00Z" }],
    });
    mount();
    await add("300");
    const card = screen.getByRole("region", { name: "Packing format Rs.300" });
    expect(within(card).getByText("On the machine · 25 kg left · from A0006")).toBeTruthy();
    count("Rs.300: Loose packs", "100");
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks).toEqual([
      { materialId: "pouch", picks: [], rolls: [{ weightKg: "25.000", finished: false, carriedRollId: "r1" }] },
    ]);
  });

  it("changes batch produced above target with a reason", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change batch produced" }));
    count("New batch produced (kg)", "505");
    const save = screen.getByRole("button", { name: "Save batch produced" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    count("Why is it changing?", "Re-weighed the hopper");
    expect(screen.queryByLabelText("Reason for below target")).toBeNull();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledWith({ data: { mixingRunId: "batch-1", produced: "505", reason: "Re-weighed the hopper" } }));
  });

  it("asks a below-target reason and blocks less than already packed", async () => {
    mocks.context.mockResolvedValue({ ...context(), batch: { ...context().batch, packedBulk: "200.000", availableBulk: "300.000" } });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change batch produced" }));
    count("New batch produced (kg)", "150");
    expect(screen.getByText("200 kg is already packed. Enter 200 kg or more.")).toBeTruthy();
    count("New batch produced (kg)", "460");
    expect(screen.getByLabelText("Reason for below target")).toBeTruthy();
  });

  it("shows the last change under batch produced", async () => {
    mocks.context.mockResolvedValue({ ...context(), producedChanges: [{ previous: "460.000", next: "505.000", reason: "Re-weighed", by: "Ali", at: "2026-12-08T06:00:00Z" }] });
    mount();
    expect(await screen.findByText("Changed from 460 kg to 505 kg by Ali: Re-weighed")).toBeTruthy();
  });

  it("does not offer the change to a read-only viewer", async () => {
    mocks.context.mockResolvedValue({ ...context(), batch: { ...context().batch, canRecord: false } });
    mount();
    await screen.findByText("Viewing packing records");
    expect(screen.queryByRole("button", { name: "Change batch produced" })).toBeNull();
  });
});
