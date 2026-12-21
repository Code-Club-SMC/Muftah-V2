import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MaterialUseRow, materialUseErrors, stockOutFor, type MaterialUseDraft } from "@/components/packaging/material-use-row";
import { FilmRollsEditor } from "@/components/packaging/film-rolls-editor";
import type { FilmRollDraft } from "@/components/packaging/packing-draft";

function Row(props: { measuredInKg: boolean; needed: string; name: string; grams?: string }) {
  const [value, setValue] = useState<MaterialUseDraft | undefined>();
  return <MaterialUseRow {...props} unit={props.measuredInKg ? "kg" : "pcs"} gramsPerShopper={props.grams ?? "5"} value={value} onChange={setValue} disabled={false} />;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("counted packaging taken", () => {
  it("starts blank, asks a reason only above needed, and shows the loss", () => {
    render(<Row measuredInKg={false} needed="1000" name="Bottle" />);
    const input = screen.getByLabelText("Bottle taken (pcs)") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(materialUseErrors({ name: "Bottle", measuredInKg: false, needed: "1000", gramsPerShopper: null, value: undefined })).toEqual(["Bottle: enter the count taken"]);
    type("Bottle taken (pcs)", "1010");
    expect(screen.getByText("Loss 10 pcs")).toBeTruthy();
    expect(screen.getByLabelText("Reason for extra Bottle")).toBeTruthy();
  });

  it("allows fewer than needed and says stock takes the needed count", () => {
    render(<Row measuredInKg={false} needed="1000" name="Bottle" />);
    type("Bottle taken (pcs)", "990");
    expect(screen.getByText("Fewer than needed. Stock takes 1,000 pcs.")).toBeTruthy();
    expect(screen.queryByLabelText("Reason for extra Bottle")).toBeNull();
  });

  it("makes lots add up to the larger of taken and needed", () => {
    const value = (taken: string) => ({ taken, reason: "", note: "", rolls: [] });
    const row = { name: "Bottle", measuredInKg: false, needed: "1000", gramsPerShopper: null };
    expect(stockOutFor({ ...row, value: value("1010") })).toBe("1010");
    expect(stockOutFor({ ...row, value: value("990") })).toBe("1000");
    expect(stockOutFor({ ...row, value: undefined })).toBe("");
  });
});

describe("KG packaging used by count", () => {
  const row = { name: "Pouch", measuredInKg: true, needed: "1000", gramsPerShopper: "20" };
  const value = (taken: string) => ({ taken, reason: "", note: "", rolls: [], byCount: true });

  it("takes pieces times one pack's grams from stock, as KG", () => {
    expect(stockOutFor({ ...row, value: value("1050") })).toBe("21");
    expect(stockOutFor({ ...row, value: value("990") })).toBe("20");
    expect(stockOutFor({ ...row, value: value("10.5") })).toBe("");
    expect(materialUseErrors({ ...row, value: value("10.5") })).toEqual(["Pouch: enter the count taken as a whole number"]);
    expect(materialUseErrors({ ...row, gramsPerShopper: null, value: value("1000") })).toEqual(["Pouch: set the weight of one pack in material setup"]);
    expect(materialUseErrors({ ...row, value: value("1000") })).toEqual([]);
  });

  it("shows the KG taken and the loss in packs and KG", () => {
    render(<Row measuredInKg needed="1000" name="Pouch" grams="20" />);
    type("Pouch taken (packs)", "1050");
    expect(screen.getByText("Takes 21.000 kg from stock")).toBeTruthy();
    expect(screen.getByText("Loss 50 packs · 1.000 kg")).toBeTruthy();
    expect(screen.getByLabelText("Reason for extra Pouch")).toBeTruthy();
  });
});

const lot = (lotId: string, quantity: string, day: string) => ({ lotId, unitPrice: "520", quantity, firstPurchasedAt: `2026-10-${day}T00:00:00Z` });
const plenty = [lot("l1", "100.000", "01")];

function Rolls({ packs, openRoll = null, lots = plenty }: { packs: number; openRoll?: { id: string; remainingKg: string; batchId: string } | null; lots?: ReturnType<typeof lot>[] }) {
  const [rolls, setRolls] = useState<FilmRollDraft[]>([]);
  return <FilmRollsEditor name="Film" rolls={rolls} totalPacks={packs} gramsPerPack="5" disabled={false} onChange={setRolls} openRoll={openRoll} lots={lots} />;
}

describe("film rolls", () => {
  it("shows the film the packs need", () => {
    render(<Rolls packs={1000} />);
    expect(screen.getByText("Needs 5.000 kg")).toBeTruthy();
  });

  it("one roll not finished: the rest of the packs, what is left, no loss", () => {
    render(<Rolls packs={1000} />);
    type("Film roll 1 weight (kg)", "30");
    expect(screen.getByText("1,000 packs")).toBeTruthy();
    expect(screen.getByText("Left 25.000 kg")).toBeTruthy();
    expect(screen.getByText("New stock 30.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("finish a roll, add the next, and the finished roll's leftover is loss", () => {
    render(<Rolls packs={6000} />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Add roll after Film roll 1" }));
    type("Film roll 1 packs", "5800");
    type("Film roll 2 weight (kg)", "20");
    expect(screen.getByText("Loss 1.000 kg")).toBeTruthy();
    expect(screen.getByText("200 packs")).toBeTruthy();
    expect(screen.getByText("New stock 50.000 kg · Loss 1.000 kg")).toBeTruthy();
  });

  it("finishing the last roll at the end gives it the rest of the packs and needs no extra roll", () => {
    render(<Rolls packs={5800} />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    expect(screen.queryByLabelText("Film roll 2 weight (kg)")).toBeNull();
    expect(screen.getByText("New stock 30.000 kg · Loss 1.000 kg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo finish Film roll 1" }));
    expect(screen.getByText("New stock 30.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("an added roll can be removed again", () => {
    render(<Rolls packs={5800} />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Add roll after Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Film roll 2" }));
    expect(screen.getByText("New stock 30.000 kg · Loss 1.000 kg")).toBeTruthy();
  });

  it("continues the roll already on the machine as roll 1, with no weight box", () => {
    render(<Rolls packs={1000} openRoll={{ id: "r1", remainingKg: "25.000", batchId: "A0006" }} />);
    expect(screen.getByText("On the machine · 25 kg left · from A0006")).toBeTruthy();
    expect(screen.queryByLabelText("Film roll 1 weight (kg)")).toBeNull();
    expect(screen.getByText("Left 20.000 kg")).toBeTruthy();
    expect(screen.getByText("New stock 0.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("finishing the roll on the machine puts its leftover as loss, and a new roll is typed", () => {
    render(<Rolls packs={5000} openRoll={{ id: "r1", remainingKg: "25.000", batchId: "A0006" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Add roll after Film roll 1" }));
    type("Film roll 1 packs", "4800");
    type("Film roll 2 weight (kg)", "20");
    expect(screen.getByText("Loss 1.000 kg")).toBeTruthy();
    expect(screen.getByText("New stock 20.000 kg · Loss 1.000 kg")).toBeTruthy();
  });

  it("warns clearly when a new roll uses up an old lot's last kg first", () => {
    render(<Rolls packs={100} lots={[lot("old", "10.000", "01"), lot("new", "50.000", "09")]} />);
    type("Film roll 1 weight (kg)", "30");
    expect(screen.getByRole("alert").textContent).toBe("Old stock first: 10 kg from Lot 1 Oct, then 20 kg from Lot 9 Oct.");
  });

  it("says which lot a new roll comes from", () => {
    render(<Rolls packs={100} lots={[lot("old", "40.000", "01"), lot("new", "50.000", "09")]} />);
    type("Film roll 1 weight (kg)", "30");
    expect(screen.getByText("From Lot 1 Oct")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when stock is short for a new roll", () => {
    render(<Rolls packs={100} lots={[lot("old", "10.000", "01")]} />);
    type("Film roll 1 weight (kg)", "30");
    expect(screen.getByText("Not enough stock for a 30 kg roll. Check stock.")).toBeTruthy();
  });

  it("shows the error when a roll is too light for its packs", () => {
    render(<Rolls packs={1000} />);
    type("Film roll 1 weight (kg)", "4");
    expect(screen.getByText("Film roll 1: 1,000 packs need 5.000 kg, roll is 4.000 kg")).toBeTruthy();
  });

  it("the materials row has no roll inputs, for film or counted packaging", () => {
    render(<Row measuredInKg needed="500" name="Film" />);
    expect(screen.queryByLabelText("Film roll 1 weight (kg)")).toBeNull();
  });
});
