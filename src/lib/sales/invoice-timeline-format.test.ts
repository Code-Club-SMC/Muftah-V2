import { describe, expect, it } from "vitest";
import { describeLineChanges, timelineEventLines } from "./invoice-timeline-format";

// Two lines of INV-3 as saved by an edit on 21 Dec 2026.
const sweep = "r1:Nice Rapid Sweep 600ml:10:0:0:1140.00:0.00";
const dishwash = (rate: string) => `d1:Nice Dishwash 495 ml:12:0:0:${rate}:0.00`;

describe("invoice timeline lines", () => {
  it("names the line whose rate changed and the new invoice total", () => {
    const lines = timelineEventLines({
      eventType: "updated",
      description: "Net Sale Amount: PKR 310047.36 -> PKR 299558.88. Line items updated",
      metadata: {
        items: { old: `${dishwash("3000.00")}|${sweep}`, new: `${dishwash("2049.96")}|${sweep}` },
        amount: { old: 310047.36, new: 299558.88 },
        totalPrice: { old: 310047.36, new: 299558.88 },
      },
    });
    expect(lines).toEqual([
      "Nice Dishwash 495 ml: rate PKR 3,000.00 → PKR 2,049.96",
      "Invoice total: PKR 310,047.36 → PKR 299,558.88",
    ]);
  });

  it("reads metadata sent as a JSON string", () => {
    const lines = timelineEventLines({
      eventType: "updated",
      metadata: JSON.stringify({ amount: { old: 100, new: 90 }, totalPrice: { old: 120, new: 110 } }),
    });
    expect(lines).toEqual(["Net sale: PKR 100.00 → PKR 90.00", "Total payable: PKR 120.00 → PKR 110.00"]);
  });

  it("lists added, removed and recounted lines, keeping names that contain dots", () => {
    expect(
      describeLineChanges(
        "a:S-Wash Rs. 10:12:0:0:3312.00:0.00|b:Bleach:10:0:0:1140.00:0.00",
        "a:S-Wash Rs. 10:15:0:1:3312.00:0.00|c:Dishwash:1:0:0:2050.00:0.00",
      ),
    ).toEqual([
      "S-Wash Rs. 10: cartons 12 → 15, free cartons 0 → 1",
      "Dishwash added: 1 carton at PKR 2,050.00 per carton",
      "Bleach removed (10 cartons at PKR 1,140.00 per carton)",
    ]);
  });

  it("keeps the words of a reversal note and tidies its numbers", () => {
    const lines = timelineEventLines({
      eventType: "updated",
      description:
        "Mistaken edit reversed. Nice Dishwash 495 ml rate: PKR 2049.96 -> PKR 3000.00. Net Sale Amount: PKR 299558.88 -> PKR 310047.36",
      metadata: { reversal: true, amount: { old: 299558.88, new: 310047.36 } },
    });
    expect(lines).toEqual([
      "Mistaken edit reversed",
      "Nice Dishwash 495 ml rate: PKR 2,049.96 → PKR 3,000.00",
      "Net Sale Amount: PKR 299,558.88 → PKR 310,047.36",
    ]);
  });

  it("tidies money and dates in a created event", () => {
    const lines = timelineEventLines({
      eventType: "created",
      description: "Total: PKR 310047.36. Paid Amount: PKR 27000.00. Payment Due Date: 2027-01-04T07:00:00.000Z.",
    });
    expect(lines).toEqual(["Total: PKR 310,047.36", "Paid Amount: PKR 27,000.00", "Payment Due Date: 4 Jan 2027"]);
  });
});
