import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LotPicker, lotPicksValid } from "@/components/inventory/lot-picker";
import type { LotPick } from "@/lib/inventory/material-lots";

const lots = [
  { lotId: "a", unitPrice: "115.00", quantity: "120.000", firstPurchasedAt: "2026-10-01T05:00:00Z" },
  { lotId: "b", unitPrice: "125.00", quantity: "80.000", firstPurchasedAt: "2026-10-20T05:00:00Z" },
];

function Harness({ required, initial = [] as LotPick[], only }: { required: string; initial?: LotPick[]; only?: typeof lots }) {
  const [value, setValue] = useState<LotPick[]>(initial);
  return <LotPicker name="Soda Ash" unit="kg" required={required} lots={only ?? lots} value={value} onChange={setValue} />;
}

describe("LotPicker", () => {
  afterEach(cleanup);

  it("lists each lot with its stock and shows a running total", () => {
    render(<Harness required="200" />);
    fireEvent.change(screen.getByLabelText("Rs 115/kg (first 1 Oct), 120 kg here"), { target: { value: "120" } });
    fireEvent.change(screen.getByLabelText("Rs 125/kg (first 20 Oct), 80 kg here"), { target: { value: "80" } });
    expect(screen.getByText("Total 200 of 200 kg ✓")).toBeTruthy();
  });

  it("explains a total that is short or a lot that is overdrawn", () => {
    render(<Harness required="200" />);
    fireEvent.change(screen.getByLabelText("Rs 115/kg (first 1 Oct), 120 kg here"), { target: { value: "130" } });
    expect(screen.getByText("Soda Ash: Lot 1 Oct has only 120 kg here")).toBeTruthy();
  });

  it("pre-fills only when one lot holds stock and covers the need", () => {
    render(<Harness required="50" only={[lots[0]]} />);
    expect((screen.getByLabelText("Rs 115/kg (first 1 Oct), 120 kg here") as HTMLInputElement).value).toBe("50.000");
  });

  it("moves an untouched pre-fill to the new need, but keeps the operator's own entry", () => {
    const view = render(<Harness required="50" only={[lots[0]]} />);
    const input = () => screen.getByLabelText("Rs 115/kg (first 1 Oct), 120 kg here") as HTMLInputElement;
    view.rerender(<Harness required="60" only={[lots[0]]} />);
    expect(input().value).toBe("60.000");
    fireEvent.change(input(), { target: { value: "55" } });
    view.rerender(<Harness required="70" only={[lots[0]]} />);
    expect(input().value).toBe("55");
  });

  it("refreshes an untouched pre-fill when the picker comes back with a new need", () => {
    function Toggle({ required, shown }: { required: string; shown: boolean }) {
      const [value, setValue] = useState<LotPick[]>([]);
      return shown ? <LotPicker oldestFirst name="Bag" unit="pcs" required={required} lots={[lots[0]]} value={value} onChange={setValue} /> : null;
    }
    const view = render(<Toggle required="3" shown />);
    const input = () => screen.getByLabelText("Lot 1 Oct, 120 pcs here") as HTMLInputElement;
    expect(input().value).toBe("3.000");
    view.rerender(<Toggle required="3" shown={false} />);
    view.rerender(<Toggle required="5" shown />);
    expect(input().value).toBe("5.000");
  });

  it("does not pre-fill when there is a choice", () => {
    render(<Harness required="50" />);
    expect((screen.getByLabelText("Rs 115/kg (first 1 Oct), 120 kg here") as HTMLInputElement).value).toBe("");
  });

  it("fills oldest first, shows no price and blocks a newer lot", () => {
    const oct1 = new Date("2026-10-01");
    const lots = [
      { lotId: "a", unitPrice: "", quantity: "20.000", firstPurchasedAt: oct1 },
      { lotId: "c", unitPrice: "", quantity: "100.000", firstPurchasedAt: new Date("2026-10-20") },
    ];
    let picks: LotPick[] = [];
    const { rerender } = render(<LotPicker oldestFirst name="Soda Ash" unit="kg" required="25" lots={lots} value={picks} onChange={(next) => (picks = next)} />);
    expect(picks).toEqual([{ lotId: "a", quantity: "20.000" }, { lotId: "c", quantity: "5.000" }]);
    rerender(<LotPicker oldestFirst name="Soda Ash" unit="kg" required="25" lots={lots} value={[{ lotId: "c", quantity: "25" }]} onChange={(next) => (picks = next)} />);
    expect(screen.queryByText(/Rs/)).toBeNull();
    expect(screen.getByLabelText("Lot 1 Oct, 20 kg here")).toBeTruthy();
    expect(screen.getByText("Soda Ash: use the oldest stock first. Take 20 kg from Lot 1 Oct before a newer lot.")).toBeTruthy();
    expect(lotPicksValid("25", [{ lotId: "c", quantity: "25" }], lots, "Soda Ash", "kg", true)).toBe(false);
  });

  it("moves an untouched oldest-first pre-fill across lots when the need changes", () => {
    const only = [lots[0], { ...lots[1], quantity: "80.000" }];
    function OldestHarness({ required }: { required: string }) {
      const [value, setValue] = useState<LotPick[]>([]);
      return <LotPicker oldestFirst name="Soda Ash" unit="kg" required={required} lots={only} value={value} onChange={setValue} />;
    }
    const view = render(<OldestHarness required="100" />);
    view.rerender(<OldestHarness required="150" />);
    expect((screen.getByLabelText("Lot 1 Oct, 120 kg here") as HTMLInputElement).value).toBe("120.000");
    expect((screen.getByLabelText("Lot 20 Oct, 80 kg here") as HTMLInputElement).value).toBe("30.000");
  });
});
