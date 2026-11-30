import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../src/lib/cloverDaily.ts";

const H = 3600_000;
test("day window: New York winter is 05:00Z to 05:00Z", () => {
  const w = C.zonedDayWindow("2026-11-29", "America/New_York");
  assert.equal(new Date(w.from).toISOString(), "2026-11-29T05:00:00.000Z");
  assert.equal(w.to - w.from, 24 * H);
});
test("day window: spring forward is 23h, fall back is 25h", () => {
  const s = C.zonedDayWindow("2026-03-08", "America/Chicago");
  assert.equal(s.to - s.from, 23 * H);
  assert.equal(new Date(s.from).toISOString(), "2026-03-08T06:00:00.000Z");
  const f = C.zonedDayWindow("2026-11-01", "America/Los_Angeles");
  assert.equal(f.to - f.from, 25 * H);
  assert.equal(new Date(f.from).toISOString(), "2026-11-01T07:00:00.000Z");
});
test("windows tile the year with no gap or overlap, in four zones", () => {
  for (const tz of ["America/New_York", "America/Chicago", "America/Los_Angeles", "America/Phoenix", "Pacific/Honolulu", "UTC", "Pacific/Auckland", "Europe/London"]) {
    let prev = C.zonedDayWindow("2025-12-31", tz).to;
    for (let i = 0; i < 366; i++) {
      const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      const w = C.zonedDayWindow(day, tz);
      assert.equal(w.from, prev, `${tz} ${day}`);
      assert.equal(C.localDateOf(w.from, tz), day);
      assert.equal(C.localDateOf(w.to - 1, tz), day);
      prev = w.to;
    }
  }
});
test("a sale at 23:30 local and one at 00:30 local land on different days; UTC bucketing would merge them", () => {
  const tz = "America/Los_Angeles";
  const late = Date.parse("2026-11-21T07:30:00Z"); // 23:30 on the 20th
  const early = Date.parse("2026-11-21T08:30:00Z"); // 00:30 on the 21st
  assert.equal(C.localDateOf(late, tz), "2026-11-20");
  assert.equal(C.localDateOf(early, tz), "2026-11-21");
  const w = C.zonedDayWindow("2026-11-20", tz);
  assert.ok(late >= w.from && late < w.to);
  assert.ok(!(early >= w.from && early < w.to));
});
test("bad dates and zones are refused", () => {
  assert.throws(() => C.zonedDayWindow("2026-02-30", "America/New_York"));
  assert.throws(() => C.zonedDayWindow("11/29/2026", "America/New_York"));
  assert.throws(() => C.zonedDayWindow("2026-11-29", "Mars/Olympus"));
});
test("completed dates end yesterday local, even when UTC is already tomorrow", () => {
  const now = Date.parse("2026-12-01T03:00:00Z"); // 22:00 on Nov 30 in New York
  assert.deepEqual(C.completedLocalDates(now, "America/New_York", 3), ["2026-11-27", "2026-11-28", "2026-11-29"]);
  assert.deepEqual(C.completedLocalDates(now, "UTC", 1), ["2026-11-30"]);
  assert.equal(C.completedLocalDates(now, "UTC", 999).length, 31);
  assert.equal(C.completedLocalDates(now, "UTC", NaN).length, 1);
});
test("tender mapping", () => {
  const m = (labelKey: string | null, label?: string) => C.tenderColumn({ labelKey, label });
  assert.equal(m("com.clover.tender.cash"), "cash_sales");
  assert.equal(m("com.clover.tender.credit_card"), "pos_sales");
  assert.equal(m("com.clover.tender.debit_card"), "pos_sales");
  assert.equal(m("com.clover.tender.external_gift_card"), "pos_sales");
  assert.equal(m(null, "DoorDash"), "doordash_gross");
  assert.equal(m(null, "Uber Eats"), "uber_eats_gross");
  assert.equal(m(null, "GrubHub"), "grubhub_gross");
  assert.equal(m(null, "Catering"), "catering_sales");
  assert.equal(m(null, "Catering Cash"), "catering_sales");
  assert.equal(C.tenderColumn(null), "pos_sales");
});
const cash = { labelKey: "com.clover.tender.cash" }, card = { labelKey: "com.clover.tender.credit_card" };
test("aggregate: only successful, non-voided payments; tips separate; duplicates ignored", () => {
  const t = C.aggregateCloverDay([
    { id: "a", amount: 1999, tipAmount: 300, result: "SUCCESS", tender: card },
    { id: "b", amount: 501, tipAmount: 100, result: "SUCCESS", tender: cash },
    { id: "c", amount: 9999, result: "FAIL", tender: card },
    { id: "d", amount: 7777, result: "SUCCESS", voided: true, tender: card },
    { id: "a", amount: 1999, tipAmount: 300, result: "SUCCESS", tender: card },
    { id: "e", amount: 1, result: "SUCCESS", tender: card, tipAmount: null },
    { id: "g", amount: 4444, result: "AUTH", tender: card },
    { id: "h", amount: 3333, tender: card },
  ], []);
  assert.deepEqual(t.cents, { pos_sales: 2000, cash_sales: 501 });
  assert.equal(t.tipsCents, 400); assert.equal(t.cashTipsCents, 100); assert.equal(t.paymentCount, 3);
});
test("aggregate: refunds subtract from their own tender; unknown tender is an error", () => {
  const t = C.aggregateCloverDay(
    [{ id: "a", amount: 5000, result: "SUCCESS", tender: card }],
    [{ id: "r1", amount: 1200, payment: { id: "x", tender: card } }, { id: "r2", amount: 300, payment: { id: "y", tender: { id: "T1" } } }],
    { T1: cash });
  assert.deepEqual(t.cents, { pos_sales: 3800, cash_sales: -300 });
  assert.equal(t.refundsCents, 1500);
  assert.throws(() => C.aggregateCloverDay([], [{ id: "r", amount: 100, payment: { id: "z" } }]), /no identifiable tender/);
  assert.throws(() => C.aggregateCloverDay([], [{ id: "r", amount: 100, payment: { tender: { id: "nope" } } }], { T1: cash }), /no identifiable tender/);
});
test("aggregate: non-integer or negative cents are refused", () => {
  assert.throws(() => C.aggregateCloverDay([{ id: "a", amount: 10.5, result: "SUCCESS", tender: card }], []));
  assert.throws(() => C.aggregateCloverDay([{ id: "a", amount: -5, result: "SUCCESS", tender: card }], []));
  assert.throws(() => C.aggregateCloverDay([{ id: "a", amount: "100" as any, result: "SUCCESS", tender: card }], []));
});
test("no float drift: 10,000 payments of $0.10 and $0.20 total exactly", () => {
  const ps = Array.from({ length: 10000 }, (_, i) => ({ id: "p" + i, amount: i % 2 ? 10 : 20, result: "SUCCESS", tender: card }));
  const row = C.toDailySalesColumns(C.aggregateCloverDay(ps, []))!;
  assert.equal(row.pos_sales, 1500);
});
test("row: a day with no activity writes nothing; only reported columns are present", () => {
  assert.equal(C.toDailySalesColumns(C.aggregateCloverDay([], [])), null);
  assert.equal(C.toDailySalesColumns(C.aggregateCloverDay([{ id: "f", amount: 100, result: "FAIL", tender: card }], [])), null);
  const row = C.toDailySalesColumns(C.aggregateCloverDay([{ id: "a", amount: 12345, tipAmount: 55, result: "SUCCESS", tender: card }], []))!;
  assert.deepEqual(row, { pos_sales: 123.45, tips_collected: 0.55, refunds: 0 });
  for (const k of ["cash_sales", "doordash_gross", "uber_eats_gross", "grubhub_gross", "catering_sales", "safe_cash_balance", "aggregator_commission", "cash_tips"]) assert.ok(!(k in row), k);
});
const resp = (status: number, body: unknown) => ({ status, json: async () => body, text: async () => JSON.stringify(body) });
test("cloverGet: 429 waits 1s then 2s then succeeds; 401 fails at once; gives up after the budget", async () => {
  const waits: number[] = []; const sleep = async (ms: number) => { waits.push(ms); };
  let n = 0;
  const v = await C.cloverGet(async () => (++n < 3 ? resp(429, {}) : resp(200, { ok: 1 })), "u", sleep);
  assert.deepEqual(v, { ok: 1 }); assert.deepEqual(waits, [1000, 2000]);
  let calls = 0;
  await assert.rejects(C.cloverGet(async () => { calls++; return resp(401, { message: "Unauthorized" }); }, "u", sleep), (e: any) => e.status === 401);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(C.cloverGet(async () => { calls++; return resp(429, {}); }, "u", sleep), (e: any) => e.status === 429);
  assert.equal(calls, 4);
});
test("cloverGetAll: reads every page (2,500 rows), stops on a short page, refuses a malformed or endless list", async () => {
  const all = Array.from({ length: 2500 }, (_, i) => ({ id: i }));
  const urls: string[] = [];
  const got = await C.cloverGetAll<{ id: number }>(async p => { urls.push(p); const o = +/offset=(\d+)/.exec(p)![1]; return { elements: all.slice(o, o + 1000) }; }, "/payments?filter=x");
  assert.equal(got.length, 2500); assert.equal(urls.length, 3); assert.ok(urls[0].includes("?filter=x&limit=1000&offset=0"));
  const exact = await C.cloverGetAll(async p => { const o = +/offset=(\d+)/.exec(p)![1]; return { elements: all.slice(o, o + 1000).slice(0, o >= 2000 ? 0 : 1000) }; }, "/p");
  assert.equal(exact.length, 2000);
  await assert.rejects(C.cloverGetAll(async () => ({ message: "x" }), "/p"), /not recognised/);
  await assert.rejects(C.cloverGetAll(async () => ({ elements: [1, 2] }), "/p", 2, 5), /did not end/);
});
test("day window east of UTC on a clock-change day (Auckland, 27 Sep 2026) starts at local midnight", () => {
  const w = C.zonedDayWindow("2026-09-27", "Pacific/Auckland");
  assert.equal(new Date(w.from).toISOString(), "2026-09-26T12:00:00.000Z");
  assert.equal(w.to - w.from, 23 * 3600_000);
});
