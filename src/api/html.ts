/** Escaping and tiny formatting helpers. No template engine, no client framework. */

export function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function usd(cents: number | bigint | null | undefined): string {
  if (cents === null || cents === undefined) return "—";
  const value = typeof cents === "bigint" ? cents : BigInt(Math.trunc(cents));
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}$${whole}.${frac}`;
}

export function shortKey(value: string | null | undefined, head = 6, tail = 6): string {
  if (!value) return "—";
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function isoTime(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return "—";
  return new Date(unixSeconds * 1000).toISOString().replace(".000Z", "Z");
}

export function statusPill(value: string): string {
  const tone =
    value === "paid" || value === "reconciled" || value === "applied_paid"
      ? "ok"
      : value === "partially_paid" || value === "valued" || value === "applied_partial"
        ? "warn"
        : value === "open" || value === "observed"
          ? "info"
          : "bad";
  return `<span class="pill ${tone}">${esc(value)}</span>`;
}
