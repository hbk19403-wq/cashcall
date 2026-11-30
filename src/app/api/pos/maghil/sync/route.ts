export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { describeShape, extractMaghilSales, type MaghilDaySales } from "@/lib/maghilReport";

// Maghil Partner Reporting API
// POST https://maghil-partner-reporting-gateway-681142215919.us-east1.run.app/v1/stores/{STORE_ID}/reports
// Header: x-api-key: {API_KEY}
// Body:   { "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD" }  (max 30-day range)

const MAGHIL_BASE = "https://maghil-partner-reporting-gateway-681142215919.us-east1.run.app";

type MaghilReport = Record<string, unknown>;

// Maghil's gateway sometimes answers with a transient failure (seen live: HTTP 400 wrapping
// "read ECONNRESET"). Those are retried twice with a short pause; real errors are not.
function isTransient(status: number, body: string): boolean {
  return status === 429 || status >= 500 || /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(body);
}

async function fetchMaghilRange(storeId: string, apiKey: string, startDate: string, endDate: string): Promise<MaghilReport> {
  let lastError = "";
  let waitMs = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, waitMs || 600 * attempt));
    waitMs = 0;
    try {
      const res = await fetch(`${MAGHIL_BASE}/v1/stores/${storeId}/reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({ startDate, endDate }),
        signal: AbortSignal.timeout(20_000),
        cache: "no-store",
      });
      if (res.ok) return await res.json() as MaghilReport;
      const body = await res.text();
      // The gateway echoes the request path, which includes the store id; keep only the message.
      lastError = `Maghil API ${res.status}: ${body.replace(/"path":"[^"]*",?/g, "").slice(0, 300)}`;
      if (!isTransient(res.status, body)) break;
      // Maghil says how long to wait when rate limited. Wait if it is short; otherwise stop and say so.
      const retryIn = /Try again in (\d+) seconds?/i.exec(body);
      if (res.status === 429 && retryIn) {
        const secs = parseInt(retryIn[1], 10);
        if (secs > 15) { lastError = `Maghil rate limit reached. Try again in ${secs} seconds.`; break; }
        waitMs = (secs + 1) * 1000;
      }
    } catch (e) {
      lastError = `Maghil API unreachable: ${e instanceof Error ? e.message : "network error"}`;
    }
  }
  throw new Error(lastError);
}

// Returns one entry per business date. A Maghil report summarises the whole range it is asked
// for, and a multi-day total cannot be split honestly, so each day is requested on its own.
// Never invents numbers: an unrecognised response throws with its shape (field names and value
// formats, never values), so the sync is recorded as failed instead of writing a $0 day.
async function fetchMaghilDailySales(
  storeId: string,
  apiKey: string,
  startDate: string,
  endDate: string
): Promise<{ byDate: Record<string, MaghilDaySales>; shape: string; activity: Record<string, string> }> {
  const result: Record<string, MaghilDaySales> = {};
  const activity: Record<string, string> = {};
  let shape = "";
  const end = new Date(endDate + "T12:00:00Z");
  for (let d = new Date(startDate + "T12:00:00Z"); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    const dayJson = await fetchMaghilRange(storeId, apiKey, day, day);
    const sales = extractMaghilSales(dayJson);
    if (!sales) throw new Error(`Maghil response not recognised. Shape: ${describeShape(dayJson)}`);
    result[day] = sales;
    activity[day] = describeActivity(dayJson);
    if (!shape) shape = describeShape(dayJson);
  }

  // Reconciliation: the per-day figures must add up to Maghil's own total for the whole range.
  // If they do not, the one-day window is not being read the way we assume, and nothing is saved.
  const days = Object.keys(result);
  if (days.length > 1) {
    const rangeSales = extractMaghilSales(await fetchMaghilRange(storeId, apiKey, startDate, endDate));
    if (!rangeSales) throw new Error("Maghil range total not recognised; nothing saved.");
    const sumOfDays = days.reduce((t, d) => t + toCents(result[d].net_sales), 0);
    const rangeTotal = toCents(rangeSales.net_sales);
    // Maghil rounds each report to the cent on its own, so n one-day reports can differ from the
    // range report by at most half a cent each, plus half a cent for the range: (n + 1) / 2 cents.
    const tolerance = Math.ceil((days.length + 1) / 2);
    if (Math.abs(sumOfDays - rangeTotal) > tolerance) {
      // One extra probe so the log shows how Maghil reads a window: first day asked as [day, next day].
      let probe = "n/a";
      try {
        const next = new Date(startDate + "T12:00:00Z"); next.setUTCDate(next.getUTCDate() + 1);
        const p = extractMaghilSales(await fetchMaghilRange(storeId, apiKey, startDate, next.toISOString().slice(0, 10)));
        probe = p ? p.net_sales : "unrecognised";
      } catch { /* diagnostic only */ }
      throw new Error(
        `Maghil daily figures do not add up to its range total; nothing saved. ` +
        `Range ${startDate}..${endDate} net ${rangeSales.net_sales}; sum of ${days.length} single days ${(sumOfDays / 100).toFixed(2)}; ` +
        `per day [${days.map(d => result[d].net_sales).join(", ")}]; first day asked as two-day window ${probe}.`
      );
    }
  }
  return { byDate: result, shape, activity };
}

// Order counts and unpaid amount for one day, as Maghil reports them. Kept in the sync log so a
// day that shows no sales can be told apart from a day whose orders are simply not yet paid.
function describeActivity(raw: MaghilReport): string {
  const o = (raw.orders ?? {}) as Record<string, unknown>;
  const sl = (raw.sales ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" || typeof v === "string" ? String(v) : "?");
  return `orders total ${n(o.totalCount)}, paid ${n(o.paidCount)}, unpaid ${n(o.unpaidCount)}, cancelled ${n(o.cancelledCount)}; outstanding ${n(sl.outstandingAmount)}`;
}

function isZero(v: string | undefined): boolean { return v === undefined || /^-?0+\.00$/.test(v); }

// "1234.56" -> 123456, exactly (no floating point).
function toCents(decimal: string): number {
  const m = /^(-?)(\d+)\.(\d{2})$/.exec(decimal);
  if (!m) throw new Error("Maghil amount not in 0.00 format");
  return (m[1] ? -1 : 1) * (parseInt(m[2], 10) * 100 + parseInt(m[3], 10));
}

// ── Route handlers ────────────────────────────────────────────────────────────
export async function GET(req: NextRequest)  { return syncHandler(req, null); }
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  return syncHandler(req, body);
}

async function syncHandler(req: NextRequest, body: Record<string, string> | null) {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  // A plain "x-vercel-cron" header proves nothing (any caller can set it). The nightly job
  // is trusted only when it carries the cron secret.
  const secret = process.env.CRON_SECRET;
  const isCron = !!secret && (
    req.headers.get("authorization") === `Bearer ${secret}` ||
    req.headers.get("x-cron-key") === secret
  );
  if (!user && !isCron) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // The cron has no login session, so it reads and writes with the service role.
  const supabase = isCron && !user
    ? createServiceClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
    : session;

  const params = req.nextUrl.searchParams;
  const locationId   = params.get("location_id") ?? body?.location_id;
  const daysBack     = parseInt(params.get("days") ?? body?.days ?? "7", 10);
  const specificDate = params.get("date") ?? body?.date;
  const rangeStart   = params.get("start") ?? body?.start;
  const rangeEnd     = params.get("end") ?? body?.end;

  let locationIds: string[] = [];

  if (locationId) {
    if (user) {
      const { data: owned } = await supabase.from("locations").select("id")
        .eq("id", locationId).eq("user_id", user.id).maybeSingle();
      if (!owned) return NextResponse.json({ error: "Location not found" }, { status: 404 });
    }
    locationIds = [locationId];
  } else if (isCron && !user) {
    const { data: conns } = await supabase.from("pos_connections").select("location_id").eq("provider", "maghil");
    locationIds = (conns ?? []).map(c => c.location_id);
  } else {
    return NextResponse.json({ error: "location_id required" }, { status: 400 });
  }

  let totalRows = 0;
  const errors: string[] = [];

  for (const locId of locationIds) {
    const { data: conn } = await supabase
      .from("pos_connections").select("*")
      .eq("location_id", locId).eq("provider", "maghil").single();

    if (!conn) { errors.push(`${locId}: no Maghil connection`); continue; }

    await supabase.from("pos_connections").update({ sync_status: "syncing" }).eq("id", conn.id);

    try {
      // Build date range (max 30 days per Maghil API limit)
      let startDate: string;
      let endDate: string;

      const isDay = (v: string | undefined | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z"));
      if (isDay(rangeStart) && isDay(rangeEnd)) {
        // Explicit window, for backfilling history in small pieces (Maghil rate-limits requests).
        const span = (Date.parse(rangeEnd + "T00:00:00Z") - Date.parse(rangeStart + "T00:00:00Z")) / 86400000;
        const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        if (span < 0 || span > 30 || rangeEnd > yesterday) throw new Error("start/end must be 1 to 31 days, in order, ending no later than yesterday.");
        startDate = rangeStart;
        endDate   = rangeEnd;
      } else if (specificDate) {
        startDate = specificDate;
        endDate   = specificDate;
      } else {
        const days = Math.min(daysBack, 30);
        // End at yesterday (UTC). "Today" is still trading, and for stores west of UTC the UTC
        // date can be a day that has not started, so syncing it would store a misleading partial day.
        endDate   = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        startDate = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      }

      const storeId = conn.merchant_id;
      const apiKey  = conn.access_token;

      const { byDate: salesByDate, shape, activity } = await fetchMaghilDailySales(storeId, apiKey, startDate, endDate);

      // Record the response's field names and value formats (never values) once per run, so a
      // change in Maghil's format can be seen without guessing. Best-effort.
      try {
        await supabase.from("pos_sync_log").insert({
          location_id: locId, provider: "maghil", sync_date: endDate,
          rows_upserted: 0, error: null, event_type: "response_shape", detail: shape,
        });
      } catch { /* informational only */ }

      for (const [dateStr, sales] of Object.entries(salesByDate)) {
        // A day with no activity in Maghil is not written. Writing its zeros would overwrite
        // figures that came from another source (manual entry, or a second POS) for that day.
        if (isZero(sales.net_sales) && isZero(sales.gross_sales)) {
          try {
            await supabase.from("pos_sync_log").insert({
              location_id: locId, provider: "maghil", sync_date: dateStr, rows_upserted: 0,
              error: null, event_type: "no_activity", detail: activity[dateStr] ?? null,
            });
          } catch { /* informational only */ }
          continue;
        }
        const { error: upsertErr } = await supabase.from("daily_sales").upsert({
          location_id:          locId,
          sale_date:            dateStr,
          ...sales,               // Maghil's own decimal strings: net, gross, discounts, tax, tips, refunds, comps
          source_provider:      "maghil",
          // pos_sales carries net sales for all tenders; Maghil's report has no cash/card split.
          // Cash, delivery, catering and safe-cash columns are deliberately not sent: an upsert
          // only updates the columns it is given, so manual entries for the day survive.
        }, { onConflict: "location_id,sale_date" });

        await supabase.from("pos_sync_log").insert({
          location_id:    locId,
          provider:       "maghil",
          sync_date:      dateStr,
          rows_upserted:  upsertErr ? 0 : 1,
          error:          upsertErr?.message ?? null,
          detail:         activity[dateStr] ?? null,
        });

        if (!upsertErr) totalRows++;
      }

      await supabase.from("pos_connections").update({
        sync_status: "idle",
        sync_error:  null,
        last_synced: new Date().toISOString(),
      }).eq("id", conn.id);

    } catch (e) {
      const errMsg = e instanceof Error ? e.message : "Unknown error";
      errors.push(`${locId}: ${errMsg}`);
      await supabase.from("pos_connections").update({
        sync_status: "error",
        sync_error:  errMsg,
      }).eq("id", conn.id);
      await supabase.from("pos_sync_log").insert({
        location_id:   locId,
        provider:      "maghil",
        sync_date:     new Date().toISOString().slice(0, 10),
        rows_upserted: 0,
        error:         errMsg.slice(0, 3000),
      });
    }
  }

  return NextResponse.json({
    ok: errors.length === 0,
    rows_upserted: totalRows,
    errors: errors.length ? errors : undefined,
  });
}
