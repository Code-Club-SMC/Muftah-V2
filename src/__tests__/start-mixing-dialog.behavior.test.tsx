import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { StartMixingDialogBody } from "@/components/mixing/start-mixing-dialog";

vi.mock("@/server-functions/manufacturing/mixing/get-mixing-start-requirements-fn", () => ({ getMixingStartRequirementsFn: vi.fn() }));
vi.mock("@/hooks/stock/use-material-lots", () => ({ useMaterialLots: vi.fn() }));

const lots = { soda: [
  { lotId: "a", unitPrice: "115.00", quantity: "120.000", firstPurchasedAt: "2026-10-01T05:00:00Z" },
  { lotId: "b", unitPrice: "125.00", quantity: "80.000", firstPurchasedAt: "2026-10-20T05:00:00Z" },
] };

describe("StartMixingDialogBody", () => {
  it("pre-fills oldest first and enables Start only when every chemical's lots add up", () => {
    const onStart = vi.fn();
    render(<StartMixingDialogBody materials={[{ chemicalId: "soda", name: "Soda Ash", unit: "kg", quantity: "200.000" }]} lots={lots} formulaBatchSize="400.00" bulkUnit="kg" pending={false} onStart={onStart} />);
    const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start Mixing Batch" });
    const older = () => screen.getByLabelText("Lot 1 Oct, 120 kg here") as HTMLInputElement;
    const newer = () => screen.getByLabelText("Lot 20 Oct, 80 kg here") as HTMLInputElement;
    // Pre-filled oldest first, with no prices shown.
    expect([older().value, newer().value]).toEqual(["120.000", "80.000"]);
    expect(screen.queryByText(/Rs \d+\/kg/)).toBeNull();
    expect(start.disabled).toBe(false);
    fireEvent.change(older(), { target: { value: "100" } });
    expect(start.disabled).toBe(true);
    fireEvent.change(older(), { target: { value: "120" } });
    fireEvent.change(newer(), { target: { value: "80" } });
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    expect(onStart).toHaveBeenCalledWith([{ materialId: "soda", picks: expect.arrayContaining([{ lotId: "a", quantity: "120" }, { lotId: "b", quantity: "80" }]) }], "400.000");
  });

  it("lets the operator change an ingredient amount and re-fills lots for it", () => {
    const onStart = vi.fn();
    render(<StartMixingDialogBody materials={[{ chemicalId: "soda", name: "Soda Ash", unit: "kg", quantity: "200.000" }]} lots={lots} formulaBatchSize="400.00" bulkUnit="kg" pending={false} onStart={onStart} />);
    const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start Mixing Batch" });
    const amount = screen.getByLabelText("Soda Ash amount (kg)") as HTMLInputElement;
    expect(amount.value).toBe("200");
    expect(screen.getByText("Formula: 200 kg")).toBeTruthy();
    fireEvent.change(amount, { target: { value: "150" } });
    // The untouched pre-fill follows the new amount.
    expect((screen.getByLabelText("Lot 1 Oct, 120 kg here") as HTMLInputElement).value).toBe("120.000");
    expect((screen.getByLabelText("Lot 20 Oct, 80 kg here") as HTMLInputElement).value).toBe("30.000");
    expect(start.disabled).toBe(false);
    fireEvent.change(amount, { target: { value: "0" } });
    expect(start.disabled).toBe(true);
    fireEvent.change(amount, { target: { value: "150" } });
    // 50 kg less soda, 50 kg less output.
    expect(screen.getByText("Target yield: 350 kg")).toBeTruthy();
    fireEvent.click(start);
    expect(onStart).toHaveBeenCalledWith([{ materialId: "soda", picks: expect.arrayContaining([{ lotId: "a", quantity: "120.000" }, { lotId: "b", quantity: "30.000" }]) }], "350.000");
  });

  it("scales every ingredient from the formula when the batch size changes and sends it as the target", () => {
    const onStart = vi.fn();
    const twoLots = { ...lots, gum: [{ lotId: "g", unitPrice: "50.00", quantity: "10.000", firstPurchasedAt: "2026-10-01T05:00:00Z" }] };
    render(<StartMixingDialogBody materials={[
      { chemicalId: "soda", name: "Soda Ash", unit: "kg", quantity: "200.000" },
      { chemicalId: "gum", name: "Gum", unit: "kg", quantity: "3.333" },
    ]} lots={twoLots} formulaBatchSize="400.00" bulkUnit="kg" pending={false} onStart={onStart} />);
    const batch = screen.getByLabelText("Batch size (kg)") as HTMLInputElement;
    const soda = () => screen.getByLabelText("Soda Ash amount (kg)") as HTMLInputElement;
    const gum = () => screen.getByLabelText("Gum amount (kg)") as HTMLInputElement;
    expect(batch.value).toBe("400");
    // A one-off ingredient edit is wiped by a batch size change, which scales from the formula.
    fireEvent.change(gum(), { target: { value: "2" } });
    fireEvent.change(batch, { target: { value: "300" } });
    expect([soda().value, gum().value]).toEqual(["150", "2.5"]);
    // Scaling always starts from the formula, so going there and back adds no rounding.
    fireEvent.change(batch, { target: { value: "7" } });
    expect(gum().value).toBe("0.058");
    fireEvent.change(batch, { target: { value: "300" } });
    expect(gum().value).toBe("2.5");
    // Short of one chemical: lower just that one, the batch size stays.
    expect(screen.getByText("Target yield: 300 kg")).toBeTruthy();
    fireEvent.change(gum(), { target: { value: "2.4" } });
    expect(screen.getByText("Target yield: 299.9 kg")).toBeTruthy();
    const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start Mixing Batch" });
    expect(start.disabled).toBe(false);
    fireEvent.change(batch, { target: { value: "" } });
    expect(start.disabled).toBe(true);
    fireEvent.change(batch, { target: { value: "300" } });
    fireEvent.change(gum(), { target: { value: "2.4" } });
    fireEvent.click(start);
    expect(onStart).toHaveBeenCalledWith(expect.arrayContaining([
      { materialId: "soda", picks: expect.arrayContaining([{ lotId: "a", quantity: "120.000" }, { lotId: "b", quantity: "30.000" }]) },
      { materialId: "gum", picks: [{ lotId: "g", quantity: "2.400" }] },
    ]), "299.900");
  });
});
