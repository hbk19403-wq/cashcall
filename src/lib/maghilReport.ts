// Parsing for the Maghil Partner Reporting API response.
// Pure functions (no I/O) so they can be tested without the network.
//
// The response format is not documented to us, so this parser is deliberately strict:
// it returns null when it finds no sales field it recognises. The caller must treat null
// as a failed sync. It must never be turned into a $0 day.

export type MaghilDaySales = { pos_sales: number; cash_sales: number; cash_tips: number };

const TOTAL_KEYS = ["totalSales", "total_sales", "netSales", "net_sales", "grossSales", "gross_sales"];
const CASH_KEYS  = ["cashSales", "cash_sales"];
const CARD_KEYS  = ["cardSales", "card_sales", "creditCardSales"];
const TIP_KEYS   = ["tips", "totalTips", "total_tips"];

function num(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Unwraps the common envelopes: { report }, { summary }, { data } and { data: [..] }. */
function unwrap(raw: unknown): Record<string, unknown> | null {
  if (!isObj(raw)) return null;
  const inner = raw.report ?? raw.summary ?? (Array.isArray(raw.data) ? raw.data[0] : raw.data);
  return isObj(inner) ? inner : raw;
}

/** Sales for one day, or null when the payload has no recognised sales field. */
export function extractMaghilSales(raw: unknown): MaghilDaySales | null {
  const r = unwrap(raw);
  if (!r) return null;

  const total = num(r, TOTAL_KEYS);
  const cash  = num(r, CASH_KEYS);
  const card  = num(r, CARD_KEYS);
  const tips  = num(r, TIP_KEYS) ?? 0;

  if (total === undefined && cash === undefined && card === undefined) return null;

  const round = (n: number) => Math.round(n * 100) / 100;
  if (cash !== undefined || card !== undefined) {
    return { pos_sales: round(card ?? 0), cash_sales: round(cash ?? 0), cash_tips: round(tips) };
  }
  return { pos_sales: round(total ?? 0), cash_sales: 0, cash_tips: round(tips) };
}

/** Key names and value types only (never values), for diagnosing an unrecognised response. */
export function describeShape(raw: unknown, depth = 0): string {
  if (raw === null) return "null";
  if (Array.isArray(raw)) return `array(${raw.length})${raw.length && depth < 3 ? " of " + describeShape(raw[0], depth + 1) : ""}`;
  if (!isObj(raw)) return typeof raw;
  const parts = Object.keys(raw).slice(0, 25).map(k => {
    const v = raw[k];
    if (depth < 3 && (isObj(v) || Array.isArray(v))) return `${k}: ${describeShape(v, depth + 1)}`;
    return `${k}: ${v === null ? "null" : typeof v}`;
  });
  return `{ ${parts.join(", ")} }`.slice(0, 600);
}
