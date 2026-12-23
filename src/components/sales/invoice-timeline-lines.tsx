import { timelineEventLines } from "@/lib/sales/invoice-timeline-format";

/** What changed in one invoice timeline event, one change per line. */
export function InvoiceTimelineLines({
  event,
}: {
  event: { eventType: string; description?: string | null; metadata?: unknown };
}) {
  const lines = timelineEventLines(event);
  if (!lines.length) return null;
  if (lines.length === 1) {
    return <p className="text-sm text-muted-foreground mt-1">{lines[0]}</p>;
  }
  return (
    <ul className="mt-1 space-y-0.5 text-sm text-muted-foreground list-disc pl-4">
      {lines.map((line, index) => (
        <li key={index}>{line}</li>
      ))}
    </ul>
  );
}
