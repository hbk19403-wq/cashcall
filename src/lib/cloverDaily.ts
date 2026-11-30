// Clover → daily sales, as pure functions (no network, no database) so every rule can be tested.
//
// Rules:
//  - A sale belongs to the merchant's LOCAL calendar day (Clover's own timezone setting), not UTC.
//  - Every page of results is read; nothing is cut off at a fixed count.
//  - Only successful, non-voided payments count. Refunds are subtracted on the day they were made.
//  - Money is added up in integer cents.
//  - Only the columns Clover actually reported for the day are returned, so a sync never
//    overwrites manual entries (delivery, catering, safe cash) with zeros.

export interface CloverTender { id?: string; label?: string | null; labelKey?: string | null }
export interface CloverPayment {
  id: string;
  amount?: number;        // cents, excludes tip
  tipAmount?: number | null;
  result?: string;        // SUCCESS | FAIL | ...
  voided?: boolean;
  tender?: CloverTender | null;
  createdTime?: number;
}
export interface CloverRefund {
  id: string;
  amount?: number;        // cents
  createdTime?: number;
  payment?: { id?: string; tender?: CloverTender | null } | null;
}

export type SalesColumn =
  | "cash_sales" | "pos_sales" | "uber_eats_gross" | "grubhub_gross" | "doordash_gross" | "catering_sales";

// ── Time ──────────────────────────────────────────────────────────────────────

function assertTimeZone(timeZone: string): void {
  try { new Intl.DateTimeFormat("en-US", { timeZone }); }
  catch { throw new Error(`Unknown timezone "${timeZone}"`); }
}

// The wall-clock parts of an instant in a timezone.
function partsIn(ms: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = parseInt(part.value, 10);
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

function offsetMs(ms: number, timeZone: string): number {
  const p = partsIn(ms, timeZone);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

function parseDay(day: string): { y: number; mo: number; d: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`Bad date "${day}" (expected YYYY-MM-DD)`);
  const y = +m[1], mo = +m[2], d = +m[3];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new Error(`Bad date "${day}" (no such day)`);
  }
  return { y, mo, d };
}

// The instant at which a local calendar day starts in a timezone.
function localMidnight(y: number, mo: number, d: number, timeZone: string): number {
  const wall = Date.UTC(y, mo - 1, d);
  let ms = wall - offsetMs(wall, timeZone);
  ms = wall - offsetMs(ms, timeZone); // second pass settles days on which the clocks change
  return ms;
}

/** [from, to) in epoch ms for one local calendar day. 23 or 25 hours long when the clocks change. */
export function zonedDayWindow(day: string, timeZone: string): { from: number; to: number } {
  assertTimeZone(timeZone);
  const { y, mo, d } = parseDay(day);
  const next = new Date(Date.UTC(y, mo - 1, d + 1));
  return {
    from: localMidnight(y, mo, d, timeZone),
    to:   localMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timeZone),
  };
}

/** The local calendar date (YYYY-MM-DD) of an instant. */
export function localDateOf(ms: number, timeZone: string): string {
  assertTimeZone(timeZone);
  const p = partsIn(ms, timeZone);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/** The last `days` finished local days, oldest first, ending yesterday. Today is still trading. */
export function completedLocalDates(nowMs: number, timeZone: string, days: number): string[] {
  const n = Math.max(1, Math.min(Math.floor(days) || 1, 31));
  const { y, mo, d } = parseDay(localDateOf(nowMs, timeZone));
  const out: string[] = [];
  for (let i = n; i >= 1; i--) out.push(new Date(Date.UTC(y, mo - 1, d - i)).toISOString().slice(0, 10));
  return out;
}

// ── Tenders ───────────────────────────────────────────────────────────────────

export function tenderColumn(tender: CloverTender | null | undefined): SalesColumn {
  const k = `${tender?.labelKey ?? ""} ${tender?.label ?? ""}`.toLowerCase();
  if (k.includes("uber"))     return "uber_eats_gross";
  if (k.includes("grub"))     return "grubhub_gross";
  if (k.includes("door"))     return "doordash_gross";
  if (k.includes("catering")) return "catering_sales";
  if (k.includes("cash"))     return "cash_sales";
  return "pos_sales"; // cards, and any other tender taken at the register
}

// ── Aggregation ───────────────────────────────────────────────────────────────

export interface CloverDayTotals {
  cents: Partial<Record<SalesColumn, number>>; // only columns Clover reported, net of refunds
  tipsCents: number;
  cashTipsCents: number;
  refundsCents: number;
  paymentCount: number;
  refundCount: number;
}

function wholeCents(v: unknown, what: string): number {
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`Clover ${what} is not a whole number of cents`);
  return v;
}

/**
 * Add up one day. `tenderById` (from the merchant's tender list) names the tender of a refund
 * whose payment was returned without one. A refund whose tender cannot be named is an error:
 * guessing would move money between cash and card.
 */
export function aggregateCloverDay(
  payments: CloverPayment[],
  refunds: CloverRefund[],
  tenderById: Record<string, CloverTender> = {},
): CloverDayTotals {
  const t: CloverDayTotals = { cents: {}, tipsCents: 0, cashTipsCents: 0, refundsCents: 0, paymentCount: 0, refundCount: 0 };
  const seen = new Set<string>();

  for (const p of payments) {
    if (p.result !== "SUCCESS" || p.voided === true) continue;
    if (seen.has("p:" + p.id)) continue; // a page boundary can repeat a row
    seen.add("p:" + p.id);
    const col = tenderColumn(p.tender);
    const amount = wholeCents(p.amount, "payment amount");
    const tip = wholeCents(p.tipAmount, "tip amount");
    t.cents[col] = (t.cents[col] ?? 0) + amount;
    t.tipsCents += tip;
    if (col === "cash_sales") t.cashTipsCents += tip;
    t.paymentCount++;
  }

  for (const r of refunds) {
    if (seen.has("r:" + r.id)) continue;
    seen.add("r:" + r.id);
    const tender = r.payment?.tender?.label || r.payment?.tender?.labelKey
      ? r.payment!.tender!
      : (r.payment?.tender?.id ? tenderById[r.payment.tender.id] : undefined);
    if (!tender) throw new Error(`Clover refund ${r.id} has no identifiable tender; nothing saved for this day.`);
    const col = tenderColumn(tender);
    const amount = wholeCents(r.amount, "refund amount");
    t.cents[col] = (t.cents[col] ?? 0) - amount;
    t.refundsCents += amount;
    t.refundCount++;
  }
  return t;
}

/** Cents → the number stored in a numeric(…,2) column. Exact for any realistic day's total. */
export function centsToDollars(cents: number): number {
  return Math.round(cents) / 100;
}

/** The daily_sales columns to write for a day, or null when Clover had no activity at all. */
export function toDailySalesColumns(t: CloverDayTotals): Record<string, number> | null {
  if (t.paymentCount === 0 && t.refundCount === 0) return null;
  const row: Record<string, number> = {};
  for (const [col, cents] of Object.entries(t.cents)) row[col] = centsToDollars(cents as number);
  row.tips_collected = centsToDollars(t.tipsCents);
  row.refunds = centsToDollars(t.refundsCents);
  if (t.cents.cash_sales !== undefined) row.cash_tips = centsToDollars(t.cashTipsCents);
  return row;
}

// ── Reading Clover ────────────────────────────────────────────────────────────

export class CloverHttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export type HttpGet = (url: string) => Promise<{ status: number; json: () => Promise<unknown>; text: () => Promise<string> }>;

/** One GET with Clover's required back-off: on 429 wait 1s, then double, up to `maxAttempts`. */
export async function cloverGet(
  get: HttpGet, url: string,
  sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
  maxAttempts = 4,
): Promise<unknown> {
  let wait = 1000;
  for (let attempt = 1; ; attempt++) {
    const res = await get(url);
    if (res.status >= 200 && res.status < 300) return res.json();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= maxAttempts) {
      const body = (await res.text().catch(() => "")).slice(0, 200);
      throw new CloverHttpError(res.status, `Clover API ${res.status}: ${body}`);
    }
    await sleep(wait);
    wait *= 2;
  }
}

/** Read every page of a Clover list. `path` must not contain limit/offset. */
export async function cloverGetAll<T>(
  getJson: (pathWithPaging: string) => Promise<unknown>,
  path: string, pageSize = 1000, maxPages = 100,
): Promise<T[]> {
  const out: T[] = [];
  const sep = path.includes("?") ? "&" : "?";
  for (let page = 0; page < maxPages; page++) {
    const res = await getJson(`${path}${sep}limit=${pageSize}&offset=${page * pageSize}`) as { elements?: T[] } | null;
    if (!res || !Array.isArray(res.elements)) throw new Error("Clover list response not recognised (no elements array)");
    out.push(...res.elements);
    if (res.elements.length < pageSize) return out;
  }
  throw new Error(`Clover list did not end after ${maxPages} pages; nothing saved.`);
}
