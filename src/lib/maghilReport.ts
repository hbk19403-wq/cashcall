// Parsing for the Maghil Partner Reporting API response.
// Pure functions (no I/O) so they can be tested without the network.
//
// The format below was recorded from the live API on 27 Nov 2026 (field names and types only):
//   { orders:  { totalCount, cancelledCount, unpaidCount, paidCount },
//     sales:   { grossAmount, discountAmount, netAmount, taxAmount, otherChargesAmount, serviceFeeAmount, ... }  (strings)
//     tips:    { tipAmount, gratuityAmount, totalAmount }                                                        (strings)
//     refunds: { refunded: { orderCount, amount }, voided: {...}, comped: {...} },
//     guests:  {...}, serviceFee: ..., ... }
// One response summarises the whole requested range, so the caller asks for one day at a time.
//
// The parser is strict. It returns null unless sales.netAmount is a dollars-and-cents string.
// The caller must treat null as a failed sync and must never turn it into a $0 day.
// Amounts are passed through as the API's own decimal strings, so no floating-point is involved.

export type MaghilDaySales = {
  pos_sales: string;          // net sales across all tenders (Maghil's netAmount)
  net_sales: string;
  gross_sales?: string;
  discounts?: string;
  tax_collected?: string;
  tips_collected?: string;
  refunds?: string;
  comps?: string;
};

const DOLLARS = /^-?\d+\.\d{2}$/;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function amount(parent: unknown, key: string): string | undefined {
  const v = isObj(parent) ? parent[key] : undefined;
  return typeof v === "string" && DOLLARS.test(v) ? v : undefined;
}

/** Sales for one day, or null when the payload is not in the recorded format. */
export function extractMaghilSales(raw: unknown): MaghilDaySales | null {
  if (!isObj(raw)) return null;
  const net = amount(raw.sales, "netAmount");
  if (net === undefined) return null;

  const out: MaghilDaySales = { pos_sales: net, net_sales: net };
  const optional: Array<[keyof MaghilDaySales, string | undefined]> = [
    ["gross_sales", amount(raw.sales, "grossAmount")],
    ["discounts", amount(raw.sales, "discountAmount")],
    ["tax_collected", amount(raw.sales, "taxAmount")],
    ["tips_collected", amount(raw.tips, "totalAmount")],
    ["refunds", amount(isObj(raw.refunds) ? raw.refunds.refunded : undefined, "amount")],
    ["comps", amount(isObj(raw.refunds) ? raw.refunds.comped : undefined, "amount")],
  ];
  for (const [column, value] of optional) if (value !== undefined) out[column] = value;
  return out;
}

/**
 * Key names and value types only (never values), for diagnosing an unrecognised response.
 * A string is described by its format: string(0.00) for dollars and cents, string(int) for
 * digits only, string(date) for an ISO date, otherwise string.
 */
export function describeShape(raw: unknown, depth = 0): string {
  if (raw === null) return "null";
  if (typeof raw === "string") {
    if (DOLLARS.test(raw)) return "string(0.00)";
    if (/^-?\d+$/.test(raw)) return "string(int)";
    if (/^-?\d+\.\d+$/.test(raw)) return "string(decimal)";
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return "string(date)";
    return "string";
  }
  if (Array.isArray(raw)) return `array(${raw.length})${raw.length && depth < 4 ? " of " + describeShape(raw[0], depth + 1) : ""}`;
  if (!isObj(raw)) return typeof raw;
  const parts = Object.keys(raw).slice(0, 40).map(k =>
    `${k}: ${depth < 4 ? describeShape(raw[k], depth + 1) : typeof raw[k]}`);
  return `{ ${parts.join(", ")} }`.slice(0, 3000);
}
