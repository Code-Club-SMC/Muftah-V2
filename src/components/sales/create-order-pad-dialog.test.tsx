import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(process.cwd(), "src/components/sales/create-order-pad-dialog.tsx"),
  "utf8",
);

describe("CreateOrderPadDialog trip details", () => {
  it("creates order-backed trips with the shared trip parser and shop type", () => {
    expect(source).toContain("parseOrderBookerTripForm(value.trip)");
    expect(source).toContain("shopType: tripValues.shopType");
    expect(source).toContain("ORDER_BOOKER_SHOP_TYPE_OPTIONS");
  });

  it("blocks order submission when trips are not allowed for that day", () => {
    expect(source).toContain("getOrderBookerTripEligibilityFn");
    expect(source).toContain('queryKey: ["orderBookerTripEligibility", orderBookerId, tripDate]');
    expect(source).toContain("disabled={create.isPending || isCheckingTripEligibility || !!blockedReason}");
  });

  it("prices a distributor's order from that distributor's rates and says when one is missing", () => {
    expect(source).toContain('{ entityType: "distributor" as const, entityId: distributorId }');
    expect(source).toContain('{ entityType: "order_booker" as const, entityId: orderBookerId }');
    expect(source).toContain("setDistributorId(matched?.id ?? \"\")");
    expect(source).toContain("No rate set for {rateOwnerLabel}");
  });
});
