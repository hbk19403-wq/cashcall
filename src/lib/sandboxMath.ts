// Arithmetic for the public /sandbox demo. Every figure on that page is derived from one set of
// inputs through these functions, so two panels can never show different answers for the same thing.
// Pure functions, integer arithmetic.

export type DayInput = { day: string; sales: number; labor: number; food: number };

/** Rounds n ÷ d to the nearest whole number, halves away from zero. Whole-number inputs only. */
function divRound(n: number, d: number): number {
  const q = (Math.abs(n) * 2 + d) / (2 * d);
  return Math.sign(n) * Math.floor(q);
}

/**
 * Food, labor and prime cost as percentages in tenths (281 = 28.1%), chosen so that
 * food + labor always equals prime exactly as displayed. Prime is rounded first; the two
 * parts take their floors and the leftover tenth goes to the larger remainder (food on a tie).
 */
export function pctParts(food: number, labor: number, sales: number): { food: number; labor: number; prime: number } {
  if (sales <= 0) return { food: 0, labor: 0, prime: 0 };
  const prime = divRound((food + labor) * 1000, sales);
  let f = Math.floor((food * 1000) / sales);
  let l = Math.floor((labor * 1000) / sales);
  const fRem = (food * 1000) % sales;
  const lRem = (labor * 1000) % sales;
  let left = prime - f - l;
  if (left >= 1 && fRem >= lRem) { f += 1; left -= 1; }
  if (left >= 1) { l += 1; left -= 1; }
  if (left >= 1) { f += 1; }
  return { food: f, labor: l, prime };
}

/** "28.1%" from tenths. */
export function fmtTenths(tenths: number): string {
  const sign = tenths < 0 ? "-" : "";
  const abs = Math.abs(tenths);
  return `${sign}${Math.floor(abs / 10)}.${abs % 10}%`;
}

export type DayPnl = {
  day: string; sales: number; labor: number; food: number; infra: number; profit: number;
  foodTenths: number; laborTenths: number; primeTenths: number; profitTenths: number; infraTenths: number;
  spmh: number; status: "great" | "healthy" | "warning" | "critical";
};

/** One day's P&L. `targetTenths` is the prime-cost target (580 = 58%). */
export function dayPnl(d: DayInput, infraDaily: number, hourlyWage: number, targetTenths = 580): DayPnl {
  const parts = pctParts(d.food, d.labor, d.sales);
  const profit = d.sales - d.labor - d.food - infraDaily;
  const status = parts.prime > 650 ? "critical" : parts.prime > targetTenths ? "warning" : parts.prime <= targetTenths - 40 ? "great" : "healthy";
  return {
    ...d, infra: infraDaily, profit,
    foodTenths: parts.food, laborTenths: parts.labor, primeTenths: parts.prime,
    profitTenths: d.sales > 0 ? divRound(profit * 1000, d.sales) : 0,
    infraTenths: d.sales > 0 ? divRound(infraDaily * 1000, d.sales) : 0,
    spmh: salesPerLaborHour(d.sales, d.labor, hourlyWage), status,
  };
}

/** Sales per labor hour, in whole dollars. Labor hours are labor dollars ÷ the hourly wage. */
export function salesPerLaborHour(sales: number, labor: number, hourlyWage: number): number {
  return labor > 0 ? divRound(sales * hourlyWage, labor) : 0;
}

/** Weekly cost impact of a price change, in cents: (current − previous) × weekly quantity. */
export function impactCents(curr: number, prev: number, qty: number): number {
  return (Math.round(curr * 100) - Math.round(prev * 100)) * qty;
}

/** Percentage change in tenths, e.g. 183 for +18.3%. */
export function changeTenths(curr: number, prev: number): number {
  const c = Math.round(curr * 100), p = Math.round(prev * 100);
  return p > 0 ? divRound((c - p) * 1000, p) : 0;
}

/** "$307.40", "-$36.00", "$1,371.00" from cents. */
export function fmtCents(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString("en-US");
  return `${cents < 0 ? "-" : ""}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}
