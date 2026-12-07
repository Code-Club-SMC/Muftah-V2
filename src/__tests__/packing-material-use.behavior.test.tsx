import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MaterialUseRow, materialUseErrors, stockOutFor, type MaterialUseDraft } from "@/components/packaging/material-use-row";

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
    expect(screen.getByText("Fewer taken than needed. Stock will take the 1,000 pcs the packs used.")).toBeTruthy();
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

describe("film rolls", () => {
  it("shows the total weight of the packs", () => {
    render(<Row measuredInKg needed="1000" name="Film" />);
    expect(screen.getByText("1,000 packs × 5 g = 5.000 kg")).toBeTruthy();
  });

  it("one roll not finished: film used, the rest left on the roll, no loss", () => {
    render(<Row measuredInKg needed="1000" name="Film" />);
    type("Film roll 1 weight (kg)", "30");
    expect(screen.getByText("1,000 packs (the rest)")).toBeTruthy();
    expect(screen.getByText("Film used 5.000 kg · 25.000 kg left on the roll, not loss")).toBeTruthy();
    expect(screen.getByText("From stock 5.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("finish a roll, add the next, and the finished roll's leftover is loss", () => {
    render(<Row measuredInKg needed="6000" name="Film" />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Add roll after Film roll 1" }));
    type("Film roll 1 packs", "5800");
    type("Film roll 2 weight (kg)", "20");
    expect(screen.getByText("Film in packs 29.000 kg · Loss 1.000 kg")).toBeTruthy();
    expect(screen.getByText("200 packs (the rest)")).toBeTruthy();
    expect(screen.getByText("From stock 31.000 kg · Loss 1.000 kg")).toBeTruthy();
  });

  it("finishing the last roll at the end gives it the rest of the packs and needs no extra roll", () => {
    render(<Row measuredInKg needed="5800" name="Film" />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    expect(screen.queryByLabelText("Film roll 2 weight (kg)")).toBeNull();
    expect(screen.getByText("5,800 packs (the rest)")).toBeTruthy();
    expect(screen.getByText("From stock 30.000 kg · Loss 1.000 kg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo finish Film roll 1" }));
    expect(screen.getByText("From stock 29.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("an added roll can be removed again", () => {
    render(<Row measuredInKg needed="5800" name="Film" />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Add roll after Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Film roll 2" }));
    expect(screen.getByText("From stock 30.000 kg · Loss 1.000 kg")).toBeTruthy();
  });

  it("shows the error when a roll is too light for its packs", () => {
    render(<Row measuredInKg needed="1000" name="Film" />);
    type("Film roll 1 weight (kg)", "4");
    expect(screen.getByText("Film roll 1: 1,000 packs need 5.000 kg but the roll is 4.000 kg. Check the roll weight or the pack counts.")).toBeTruthy();
  });

  it("is not shown for counted packaging", () => {
    render(<Row measuredInKg={false} needed="500" name="Cap" />);
    expect(screen.queryByText("Total weight of the packs")).toBeNull();
    expect(screen.queryByLabelText("Cap roll 1 weight (kg)")).toBeNull();
  });
});
