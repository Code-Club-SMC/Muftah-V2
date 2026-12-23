// Turns invoice timeline events into short, readable lines.
// Edit events carry old/new values in their metadata, so their lines are built
// from those values. That also works for events saved before this formatter.

type Change = { old: unknown; new: unknown };
type Metadata = Record<string, unknown>;

export const formatTimelineMoney = (value: unknown) =>
  `PKR ${Number(value ?? 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatDay = (value: unknown) => {
  if (!value) return "none";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};

const fromTo = (label: string, change: Change, format: (value: unknown) => string) =>
  `${label}: ${format(change.old)} → ${format(change.new)}`;

// ── Line items ────────────────────────────────────────────────────────────
// A saved signature is "recipeId:pack:cartons:units:freeCartons:cartonRate:retailPrice"
// per line, joined with "|". The pack name may itself contain ":".

interface SignatureLine {
  recipeId: string;
  pack: string;
  cartons: number;
  units: number;
  freeCartons: number;
  rate: number;
  retailPrice: number;
}

export function parseItemSignature(signature: unknown): SignatureLine[] {
  if (typeof signature !== "string" || !signature) return [];
  return signature.split("|").flatMap((raw) => {
    const fields = raw.split(":");
    if (fields.length < 7) return [];
    const [cartons, units, freeCartons, rate, retailPrice] = fields.slice(-5).map(Number);
    return [{
      recipeId: fields[0],
      pack: fields.slice(1, -5).join(":") || "Item",
      cartons, units, freeCartons, rate, retailPrice,
    }];
  });
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const quantity = (line: SignatureLine) => {
  const parts = [
    line.cartons ? plural(line.cartons, "carton") : "",
    line.units ? plural(line.units, "unit") : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" + ") : "0 cartons";
};

export function describeLineChanges(oldSignature: unknown, newSignature: unknown): string[] {
  const before = parseItemSignature(oldSignature);
  const after = parseItemSignature(newSignature);
  const lines: string[] = [];

  for (const next of after) {
    const index = before.findIndex((line) => line.recipeId === next.recipeId);
    if (index === -1) {
      lines.push(`${next.pack} added: ${quantity(next)} at ${formatTimelineMoney(next.rate)} per carton`);
      continue;
    }
    const [prev] = before.splice(index, 1);
    const changes = [
      prev.cartons !== next.cartons ? `cartons ${prev.cartons} → ${next.cartons}` : "",
      prev.units !== next.units ? `loose units ${prev.units} → ${next.units}` : "",
      prev.freeCartons !== next.freeCartons ? `free cartons ${prev.freeCartons} → ${next.freeCartons}` : "",
      prev.rate !== next.rate ? `rate ${formatTimelineMoney(prev.rate)} → ${formatTimelineMoney(next.rate)}` : "",
      prev.retailPrice !== next.retailPrice
        ? `retail price ${formatTimelineMoney(prev.retailPrice)} → ${formatTimelineMoney(next.retailPrice)}`
        : "",
    ].filter(Boolean);
    if (changes.length) lines.push(`${next.pack}: ${changes.join(", ")}`);
  }

  for (const gone of before) {
    lines.push(`${gone.pack} removed (${quantity(gone)} at ${formatTimelineMoney(gone.rate)} per carton)`);
  }
  return lines;
}

// ── Whole edit ────────────────────────────────────────────────────────────

const isChange = (value: unknown): value is Change =>
  typeof value === "object" && value !== null && "old" in value && "new" in value;

const sameChange = (a: Change, b: Change) =>
  Math.round(Number(a.old) * 100) === Math.round(Number(b.old) * 100) &&
  Math.round(Number(a.new) * 100) === Math.round(Number(b.new) * 100);

/** Readable lines for an invoice edit, from the old/new values saved with it. */
export function describeInvoiceUpdate(metadata: Metadata): string[] {
  const get = (key: string) => (isChange(metadata[key]) ? (metadata[key] as Change) : null);
  const lines: string[] = [];

  const items = get("items");
  if (items) {
    const itemLines = describeLineChanges(items.old, items.new);
    lines.push(...(itemLines.length ? itemLines : ["Line items re-saved with no visible change"]));
  }

  const expenses = get("expenses");
  if (expenses) lines.push(fromTo("Invoice expense", expenses, formatTimelineMoney));
  if (get("expensesDescription")) lines.push("Invoice expense note changed");

  const discount = get("invoiceDiscount");
  if (discount) lines.push(fromTo("Discount", discount, formatTimelineMoney));
  if (get("invoiceDiscountDescription")) lines.push("Discount note changed");

  const netSale = get("amount");
  const payable = get("totalPrice");
  if (netSale && payable && sameChange(netSale, payable)) {
    lines.push(fromTo("Invoice total", payable, formatTimelineMoney));
  } else {
    if (netSale) lines.push(fromTo("Net sale", netSale, formatTimelineMoney));
    if (payable) lines.push(fromTo("Total payable", payable, formatTimelineMoney));
  }

  const dueDate = get("paymentDueDate");
  if (dueDate) lines.push(fromTo("Payment due date", dueDate, formatDay));
  if (get("warehouseId")) lines.push("Warehouse changed");
  if (get("remarks")) lines.push("Remarks changed");
  return lines;
}

// ── Any event ─────────────────────────────────────────────────────────────

// Older events stored plain sentences with raw numbers, "->" and ISO dates.
function tidySentence(sentence: string) {
  return sentence
    .replace(/PKR\s*(-?\d+(?:\.\d+)?)/g, (_, amount) => formatTimelineMoney(amount))
    .replace(/\s*->\s*/g, " → ")
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, (iso) => formatDay(iso));
}

function parseMetadata(metadata: unknown): Metadata | null {
  if (!metadata) return null;
  if (typeof metadata === "string") {
    try {
      return JSON.parse(metadata);
    } catch {
      return null;
    }
  }
  return typeof metadata === "object" ? (metadata as Metadata) : null;
}

/** The lines shown under a timeline event's title. */
export function timelineEventLines(event: {
  eventType: string;
  description?: string | null;
  metadata?: unknown;
}): string[] {
  const metadata = parseMetadata(event.metadata);
  // A hand-written reversal note says more than its numbers, so keep its text.
  if (event.eventType === "updated" && metadata && !metadata.reversal) {
    const lines = describeInvoiceUpdate(metadata);
    if (lines.length) return lines;
  }
  if (!event.description) return [];
  // Split sentences, but not inside names such as "Rs. 10".
  return event.description
    .split(/\n|\.\s+(?=[A-Z])/)
    .map((part) => tidySentence(part.trim().replace(/\.$/, "")))
    .filter(Boolean);
}
