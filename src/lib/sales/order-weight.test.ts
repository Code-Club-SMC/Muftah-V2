import { describe, expect, it } from "vitest";
import { orderLineWeightKg } from "./order-weight";

describe("orderLineWeightKg", () => {
  it("counts full cartons of gram packs", () => {
    expect(orderLineWeightKg({ unitType: "carton", quantity: 2, containersPerCarton: 24, fillAmount: "500", fillUnit: "g" })).toBe(24);
  });

  it("counts a half carton as half the packs", () => {
    expect(orderLineWeightKg({ unitType: "half carton", quantity: 1, containersPerCarton: 24, fillAmount: "500", fillUnit: "g" })).toBe(6);
  });

  it("counts loose packs in kg and litres one to one", () => {
    expect(orderLineWeightKg({ unitType: "pack", quantity: 3, containersPerCarton: null, fillAmount: "5", fillUnit: "kg" })).toBe(15);
    expect(orderLineWeightKg({ unitType: "pack", quantity: 4, containersPerCarton: 0, fillAmount: "1.5", fillUnit: "L" })).toBe(6);
  });

  it("counts ml packs per 1000", () => {
    expect(orderLineWeightKg({ unitType: "carton", quantity: 1, containersPerCarton: 12, fillAmount: "450", fillUnit: "ml" })).toBeCloseTo(5.4);
  });

  it("gives 0 when the fill size is missing or unknown", () => {
    expect(orderLineWeightKg({ unitType: "carton", quantity: 1, containersPerCarton: 12, fillAmount: null, fillUnit: "g" })).toBe(0);
    expect(orderLineWeightKg({ unitType: "carton", quantity: 1, containersPerCarton: 12, fillAmount: "10", fillUnit: "pcs" })).toBe(0);
  });
});
