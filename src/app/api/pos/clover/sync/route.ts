export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import {
  aggregateCloverDay, cloverGet, cloverGetAll, completedLocalDates, CloverHttpError, toDailySalesColumns, zonedDayWindow,
  type CloverPayment, type CloverRefund, type CloverTender, type HttpGet,
} from "@/lib/cloverDaily";

// ── Clover API helpers ────────────────────────────────────────────────────────

const CLOVER_API = {
  production: "https://api.clover.com",
  sandbox:    "https://apisandbox.dev.clover.com",
};

// One Clover merchant, read through the tested helpers in @/lib/cloverDaily.
function cloverClient(baseUrl: string, merchantId: string, token: string) {
  const get: HttpGet = url => fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  const getJson = (path: string) => cloverGet(get, `${baseUrl}/v3/merchants/${encodeURIComponent(merchantId)}${path}`);
  return { getJson };
}

// The merchant's own timezone, as set in Clover. Never assumed: without it a sale cannot be
// put on the right day, so the sync stops.
async function merchantTimeZone(getJson: (path: string) => Promise<unknown>): Promise<string> {
  const props = await getJson("/properties") as { timezone?: unknown } | null;
  const tz = props && typeof props.timezone === "string" ? props.timezone : "";
  if (!tz) throw new Error("Clover did not return this merchant's timezone; nothing saved.");
  return tz;
}

// One local calendar day: every page of payments and refunds, added up in cents.
async function fetchDailySales(
  getJson: (path: string) => Promise<unknown>,
  day: string,
  timeZone: string,
  tenderById: Record<string, CloverTender>,
): Promise<{ row: Record<string, number> | null; summary: string }> {
  const { from, to } = zonedDayWindow(day, timeZone);
  const window = `filter=createdTime>=${from}&filter=createdTime<${to}`;
  const payments = await cloverGetAll<CloverPayment>(getJson, `/payments?${window}&expand=tender`);
  const refunds  = await cloverGetAll<CloverRefund>(getJson, `/refunds?${window}&expand=payment`);
  // Belt and braces: keep only rows whose own timestamp is inside the day.
  const inDay = (t?: number) => typeof t === "number" && t >= from && t < to;
  const totals = aggregateCloverDay(payments.filter(p => inDay(p.createdTime)), refunds.filter(r => inDay(r.createdTime)), tenderById);
  return {
    row: toDailySalesColumns(totals),
    summary: `payments ${totals.paymentCount} of ${payments.length} listed, refunds ${totals.refundCount}, timezone ${timeZone}`,
  };
}

// ── Route handlers ────────────────────────────────────────────────────────────

// GET /api/pos/clover/sync?location_id=X&days=7
// POST /api/pos/clover/sync  body: { location_id, date }  (cron usage)
export async function GET(req: NextRequest) {
  return syncHandler(req, null);
}
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  return syncHandler(req, body);
}

async function syncHandler(req: NextRequest, body: Record<string, string> | null) {
  const session = await createClient();

  // Auth check: a signed-in user, or the cron secret. (A plain "x-vercel-cron" header is not
  // proof of anything: any caller can set it.)
  const { data: { user } } = await session.auth.getUser();
  const secret = process.env.CRON_SECRET;
  const isCron = !!secret && (
    req.headers.get("authorization") === `Bearer ${secret}` ||
    req.headers.get("x-cron-key") === secret
  );
  if (!user && !isCron) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A cron has no login session, so it reads and writes with the service role.
  const supabase = isCron && !user
    ? createServiceClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
    : session;

  const params     = req.nextUrl.searchParams;
  const locationId = params.get("location_id") ?? body?.location_id;
  const daysBack   = parseInt(params.get("days") ?? body?.days ?? "1", 10);
  const specificDate = params.get("date") ?? body?.date; // YYYY-MM-DD

  // Determine which locations to sync
  let locationIds: string[] = [];
  if (locationId) {
    // Verify ownership when called by an authenticated user
    if (user) {
      const { data: owned } = await supabase.from("locations").select("id")
        .eq("id", locationId).eq("user_id", user.id).maybeSingle();
      if (!owned) return NextResponse.json({ error: "Location not found" }, { status: 404 });
    }
    locationIds = [locationId];
  } else if (isCron) {
    // Sync ALL connected locations
    const { data: locs } = await supabase.from("pos_connections").select("location_id").eq("provider", "clover");
    locationIds = (locs ?? []).map(l => l.location_id);
  } else {
    return NextResponse.json({ error: "location_id required" }, { status: 400 });
  }

  // ?dry_run=1 reports which locations would be synced, without calling Clover or writing anything.
  if (req.nextUrl.searchParams.get("dry_run") === "1") {
    return NextResponse.json({ dry_run: true, locations: locationIds.length, days: daysBack });
  }

  let totalRows = 0;
  const errors: string[] = [];

  for (const locId of locationIds) {
    const { data: conn } = await supabase
      .from("pos_connections")
      .select("*")
      .eq("location_id", locId)
      .eq("provider", "clover")
      .single();

    if (!conn) { errors.push(`${locId}: no Clover connection`); continue; }

    // ── Circuit breaker: skip connections flagged as needing reconnect ──
    if (conn.needs_reconnect) {
      errors.push(`${locId}: Clover token expired — operator must reconnect`);
      continue;
    }

    // Use sandbox if env var set OR if stored environment says sandbox
    const useSandbox = process.env.CLOVER_SANDBOX === "true" || conn.environment === "sandbox";
    const baseUrl = useSandbox ? CLOVER_API.sandbox : CLOVER_API.production;

    // Mark as syncing
    await supabase.from("pos_connections").update({ sync_status: "syncing" }).eq("id", conn.id);

    try {
      // Support both old (client_id/api_token) and new OAuth columns
      const merchantId = conn.oauth_merchant_id || conn.client_id || conn.merchant_id;
      const apiToken   = conn.oauth_access_token || conn.api_token || conn.access_token;
      const { getJson } = cloverClient(baseUrl, merchantId, apiToken);

      const timeZone = await merchantTimeZone(getJson);
      const tenders = await cloverGetAll<CloverTender>(getJson, "/tenders");
      const tenderById: Record<string, CloverTender> = {};
      for (const t of tenders) if (t.id) tenderById[t.id] = t;

      // Finished local days only: "today" is still trading and would be saved as a partial day.
      let days: string[];
      if (specificDate) {
        zonedDayWindow(specificDate, timeZone); // validates the date
        days = [specificDate];
      } else {
        days = completedLocalDates(Date.now(), timeZone, daysBack);
      }

      for (const dateStr of days) {
        const { row, summary } = await fetchDailySales(getJson, dateStr, timeZone, tenderById);

        // No activity in Clover: write nothing, so entries from other sources for that day survive.
        // With activity: only the columns Clover reported are sent; an upsert leaves the rest alone.
        let upsertErr: { message: string } | null = null;
        if (row) {
          const res = await supabase.from("daily_sales").upsert({
            location_id: locId, sale_date: dateStr, ...row, source_provider: "clover", timezone: timeZone,
          }, { onConflict: "location_id,sale_date" });
          upsertErr = res.error;
        }

        // Log the sync (best-effort)
        try {
          await supabase.from("pos_sync_log").insert({
            location_id:   locId,
            provider:      "clover",
            sync_date:     dateStr,
            rows_upserted: row && !upsertErr ? 1 : 0,
            error:         upsertErr?.message ?? null,
            event_type:    row ? null : "no_activity",
            detail:        summary,
          });
        } catch { /* ignore if table missing */ }

        if (upsertErr) throw new Error(`Could not save ${dateStr}: ${upsertErr.message}`);
        if (row) totalRows++;
      }

      await supabase.from("pos_connections").update({
        sync_status: "idle",
        sync_error: null,
        last_synced: new Date().toISOString(),
      }).eq("id", conn.id);

    } catch (e) {
      const errMsg = e instanceof Error ? e.message : "Unknown error";
      errors.push(`${locId}: ${errMsg}`);

      // 401 = token expired/revoked → open the circuit breaker immediately
      const is401 = e instanceof CloverHttpError ? e.status === 401 : false;
      await supabase.from("pos_connections").update({
        sync_status:        "error",
        sync_error:         errMsg,
        consecutive_errors: (conn.consecutive_errors ?? 0) + 1,
        last_error_at:      new Date().toISOString(),
        ...(is401 ? { needs_reconnect: true } : {}),
      }).eq("id", conn.id);
      await supabase.from("pos_sync_log").insert({
        location_id: locId, provider: "clover", sync_date: new Date().toISOString().slice(0, 10),
        rows_upserted: 0, error: errMsg.slice(0, 500),
      });
    }
  }

  return NextResponse.json({
    ok: errors.length === 0,
    rows_upserted: totalRows,
    errors: errors.length ? errors : undefined,
  });
}
