import { describe, expect, it } from "vitest";
import fc from "fast-check";
import Big from "big.js";
import { filmRollUse } from "./film-rolls";

const base = { name: "Film", gramsPerPack: "5" };

describe("film rolls", () => {
  it("one unfinished roll takes only the film in the packs and has no loss", () => {
    const result = filmRollUse({ ...base, totalPacks: 1000, rolls: [{ weightKg: "30", finished: false }] });
    expect([result.filmUsedKg, result.lossKg, result.chargedKg]).toEqual(["5.000", "0.000", "5.000"]);
    expect(result.rolls[0]).toMatchObject({ position: 1, packs: 1000, leftKg: "25.000" });
    expect(result.shoppers).toEqual({ expected: 1000, actual: 1000, loss: 0 });
  });

  it("a finished roll comes out whole and its leftover is loss", () => {
    const result = filmRollUse({ ...base, totalPacks: 6000, rolls: [
      { weightKg: "30", finished: true, packs: 5800 },
      { weightKg: "20", finished: false },
    ] });
    expect(result.rolls.map((roll) => [roll.packs, roll.filmUsedKg, roll.lossKg, roll.chargedKg])).toEqual([
      [5800, "29.000", "1.000", "30.000"],
      [200, "1.000", "0.000", "1.000"],
    ]);
    expect([result.filmUsedKg, result.lossKg, result.chargedKg]).toEqual(["30.000", "1.000", "31.000"]);
    expect(result.shoppers).toEqual({ expected: 6200, actual: 6000, loss: 200 });
  });

  it("a last roll finished at the end gets the rest of the packs and its leftover is loss", () => {
    const result = filmRollUse({ ...base, totalPacks: 5800, rolls: [{ weightKg: "30", finished: true }] });
    expect([result.rolls[0].packs, result.lossKg, result.chargedKg]).toEqual([5800, "1.000", "30.000"]);
  });

  it("a carried roll takes no new stock and charges only what this packing used", () => {
    const result = filmRollUse({ ...base, totalPacks: 1000, rolls: [{ weightKg: "25", finished: false, carriedRollId: "r1" }] });
    expect(result.rolls[0]).toMatchObject({ carried: true, newStockKg: "0.000", chargedKg: "5.000", leftKg: "20.000", lossKg: "0.000" });
    expect([result.newStockKg, result.chargedKg]).toEqual(["0.000", "5.000"]);
  });

  it("finishing a carried roll puts its leftover as loss on this packing, then a new roll takes stock whole", () => {
    const result = filmRollUse({ ...base, totalPacks: 5000, rolls: [
      { weightKg: "25", finished: true, packs: 4800, carriedRollId: "r1" },
      { weightKg: "20", finished: false },
    ] });
    expect(result.rolls.map((roll) => [roll.packs, roll.filmUsedKg, roll.lossKg, roll.newStockKg, roll.chargedKg, roll.leftKg])).toEqual([
      [4800, "24.000", "1.000", "0.000", "25.000", "0.000"],
      [200, "1.000", "0.000", "20.000", "1.000", "19.000"],
    ]);
    expect([result.newStockKg, result.chargedKg, result.lossKg]).toEqual(["20.000", "26.000", "1.000"]);
  });

  it("only the first roll can be carried", () => {
    expect(() => filmRollUse({ ...base, totalPacks: 10, rolls: [{ weightKg: "1", finished: true, packs: 5 }, { weightKg: "1", finished: false, carriedRollId: "r1" }] }))
      .toThrow("Film roll 2: only the roll already on the machine can be continued");
  });

  it("explains each mistake", () => {
    const at = (rolls: Parameters<typeof filmRollUse>[0]["rolls"], totalPacks = 1000, gramsPerPack: string | null = "5") =>
      () => filmRollUse({ name: "Film", rolls, totalPacks, gramsPerPack });
    expect(at([])).toThrow("Film: add the film roll you put on the machine");
    expect(at([{ weightKg: "", finished: false }])).toThrow("Film roll 1: enter the roll weight in KG, up to 3 decimals");
    expect(at([{ weightKg: "0", finished: false }])).toThrow("Film roll 1: enter the roll weight in KG, up to 3 decimals");
    expect(at([{ weightKg: "30", finished: false }, { weightKg: "20", finished: false }])).toThrow("Film roll 1: finish this roll before adding the next one");
    expect(at([{ weightKg: "30", finished: true }, { weightKg: "20", finished: false }])).toThrow("Film roll 1: enter the packs made from this roll");
    expect(at([{ weightKg: "30", finished: true, packs: 1200 }, { weightKg: "20", finished: false }])).toThrow("Film: packs from finished rolls are more than the 1,000 packs packed");
    expect(at([{ weightKg: "4", finished: false }])).toThrow("Film roll 1: 1,000 packs need 5.000 kg, roll is 4.000 kg");
    expect(at([{ weightKg: "30", finished: false }], 1000, "0")).toThrow("Film: set the weight of one pack in material setup");
    expect(at([{ weightKg: "30", finished: false }], 1000, null)).toThrow("Film: set the weight of one pack in material setup");
  });

  it("stock out is always film used plus loss", () => {
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 20_000 }), // grams per pack × 1000
      fc.integer({ min: 0, max: 5_000 }), // packs on roll 1
      fc.integer({ min: 0, max: 5_000 }), // packs on roll 2
      fc.integer({ min: 0, max: 50_000 }), // spare grams on roll 1
      fc.boolean(),
      (milligrams, first, second, spare, lastFinished) => {
        const grams = new Big(milligrams).div(1000);
        const firstKg = grams.times(first).div(1000).round(3, Big.roundUp).plus(new Big(spare).div(1000));
        const secondKg = grams.times(second).div(1000).round(3, Big.roundUp).plus(1);
        const result = filmRollUse({ name: "Film", totalPacks: first + second, gramsPerPack: grams.toFixed(3), rolls: [
          { weightKg: firstKg.toFixed(3), finished: true, packs: first },
          { weightKg: secondKg.toFixed(3), finished: lastFinished },
        ] });
        return new Big(result.chargedKg).eq(new Big(result.filmUsedKg).plus(result.lossKg)) && new Big(result.lossKg).gte(0);
      },
    ));
  });
});
