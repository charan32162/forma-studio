import { useState } from "react";
import { ReceiptText } from "lucide-react";
import { Dialog } from "./dialog";

export function Cost({ conversation }: { conversation: string }) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState("");
  async function show() {
    setOpen(true);
    setSummary("Checking costs with fal…");
    try {
      const response = await fetch("/api/cost", {
        method: "POST",
        headers: { "x-forma": "studio" },
        body: conversation,
        signal: AbortSignal.timeout(12000),
      });
      const result = await response.json();
      if (!response.ok) {
        setSummary(result.message);
        return;
      }
      const amount = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 6,
      }).format(result.usd);
      const priced = result.priced
        ? amount +
          " for " +
          result.priced +
          " priced generation" +
          (result.priced === 1 ? "" : "s") +
          "."
        : "No priced generations yet.";
      setSummary(priced + " Unpriced requests: " + result.unpriced + ".");
    } catch {
      setSummary("Costs are unavailable. Try again later.");
    }
  }
  return (
    <>
      <button className="subtle" aria-label="Generation costs" onClick={show}>
        <ReceiptText size={17} />
        <span className="hidden sm:block">Costs</span>
      </button>
      {open && (
        <Dialog title="Conversation costs" onClose={() => setOpen(false)}>
          <div role="status" className="mb-3">
            {summary}
          </div>
          <p>
            Reported by fal for this conversation. Excludes reasoning model
            usage and requests without a price.
          </p>
        </Dialog>
      )}
    </>
  );
}
