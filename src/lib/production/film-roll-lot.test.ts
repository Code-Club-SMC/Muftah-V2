import { describe, expect, it } from "vitest";
import { rollLotPicks } from "./film-roll-lot";

const lot = (lotId: string, quantity: string, day: string) => ({ lotId, unitPrice: "520", quantity, firstPurchasedAt: `2026-10-${day}T00:00:00Z` });

describe("lots for a new roll", () => {
  it("takes the whole roll from the oldest lot when it has enough", () => {
    expect(rollLotPicks([lot("b", "40", "05"), lot("a", "40", "01")], "30")?.map((pick) => [pick.lotId, pick.take])).toEqual([["a", "30.000"]]);
  });
  it("uses up an old lot's last kg first, then the next lot", () => {
    expect(rollLotPicks([lot("b", "40", "05"), lot("a", "10", "01"), lot("c", "40", "09")], "30")?.map((pick) => [pick.lotId, pick.take]))
      .toEqual([["a", "10.000"], ["b", "20.000"]]);
  });
  it("returns null when stock is short", () => {
    expect(rollLotPicks([lot("a", "20", "01"), lot("b", "5", "02")], "30")).toBeNull();
  });
});
