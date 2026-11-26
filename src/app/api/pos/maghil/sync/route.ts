export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { describeShape, extractMaghilSales } from "@/lib/maghilReport";

// Maghil Partner Reporting API
// POST https://maghil-partner-reporting-gateway-681142215919.us-east1.run.app/v1/stores/{STORE_ID}/reports
// Header: x-api-key: {API_KEY}
// Body:   { "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD" }  (max 30-day range)

const MAGHIL_BASE = "https://maghil-partner-reporting-gateway-681142215919.us-east1.run.app";

type MaghilReport = Record<string, unknown>;
type DaySales = { pos_sales: number; cash_sales: number; cash_tips: number };

async function fetchMaghilRange(storeId: string, apiKey: string, startDate: string, endDate: string): Promise<MaghilReport> {
  const res = await fetch(`${MAGHIL_BASE}/v1/stores/${storeId}/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({ startDate, endDate }),
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Maghil API ${res.status}: ${body.slice(0, 300)}`);
  }
  return await res.json() as MaghilReport;
}

// Returns one entry per business date. Never invents numbers: if the response has no
// field we recognise, it throws with the response's shape (keys only, no values) so the
// sync is recorded as failed instead of writing $0 days.
async function fetchMaghilDailySales(
  storeId: string,
  apiKey: string,
  startDate: string,
  endDate: string
): Promise<Record<string, DaySales>> {
  const json = await fetchMaghilRange(storeId, apiKey, startDate, endDate);

  const breakdown = (json.dailyBreakdown ?? json.daily) as Record<string, unknown> | undefined;
  if (breakdown && typeof breakdown === "object" && !Array.isArray(breakdown) && Object.keys(breakdown).length > 0) {
    const result: Record<string, DaySales> = {};
    for (const [date, dayData] of Object.entries(breakdown)) {
      const sales = extractMaghilSales(dayData);
      if (!sales) throw new Error(`Maghil response not recognised (daily). Shape: ${describeShape(dayData)}`);
      result[date] = sales;
    }
    return result;
  }

  // No per-day breakdown. A multi-day total cannot be split honestly, so ask one day at a time.
  if (startDate !== endDate) {
    const result: Record<string, DaySales> = {};
    const end = new Date(endDate + "T12:00:00Z");
    for (let d = new Date(startDate + "T12:00:00Z"); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const day = d.toISOString().slice(0, 10);
      const dayJson = await fetchMaghilRange(storeId, apiKey, day, day);
      const sales = extractMaghilSales(dayJson);
      if (!sales) throw new Error(`Maghil response not recognised. Shape: ${describeShape(dayJson)}`);
      result[day] = sales;
    }
    return result;
  }

  const sales = extractMaghilSales(json);
  if (!sales) throw new Error(`Maghil response not recognised. Shape: ${describeShape(json)}`);
  return { [startDate]: sales };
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

      if (specificDate) {
        startDate = specificDate;
        endDate   = specificDate;
      } else {
        const days = Math.min(daysBack, 30);
        endDate   = new Date().toISOString().slice(0, 10);
        startDate = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
      }

      const storeId = conn.merchant_id;
      const apiKey  = conn.access_token;

      const salesByDate = await fetchMaghilDailySales(storeId, apiKey, startDate, endDate);

      for (const [dateStr, sales] of Object.entries(salesByDate)) {
        const { error: upsertErr } = await supabase.from("daily_sales").upsert({
          location_id:          locId,
          sale_date:            dateStr,
          pos_sales:            sales.pos_sales,
          cash_sales:           sales.cash_sales,
          cash_tips:            sales.cash_tips,
          // Delivery, catering and safe-cash columns are deliberately not sent: an upsert
          // only updates the columns it is given, so manual entries for the day survive.
        }, { onConflict: "location_id,sale_date" });

        await supabase.from("pos_sync_log").insert({
          location_id:    locId,
          provider:       "maghil",
          sync_date:      dateStr,
          rows_upserted:  upsertErr ? 0 : 1,
          error:          upsertErr?.message ?? null,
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
        error:         errMsg.slice(0, 500),
      });
    }
  }

  return NextResponse.json({
    ok: errors.length === 0,
    rows_upserted: totalRows,
    errors: errors.length ? errors : undefined,
  });
}
