export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";

// ── Grubhub Restaurant API ────────────────────────────────────────────────────
// https://developer.grubhub.com/
const GRUBHUB_API = "https://api.grubhub.com/restaurant/v1";

interface GHOrder {
  orderID: string;
  timePlaced: string;         // ISO
  orderValue: number;         // cents
  restaurantCommission: number; // cents
  orderStatus: string;
}

async function fetchGrubhubOrders(
  apiKey: string,
  restaurantId: string,
  startDate: string,
  endDate: string
): Promise<GHOrder[]> {
  const url = `${GRUBHUB_API}/restaurants/${restaurantId}/orders?` +
    new URLSearchParams({
      startDate,
      endDate,
      status: "PICKED_UP",
      pageSize: "200",
    });

  const res = await fetch(url, {
    headers: {
      "Authorization": `token ${apiKey}`,
      "Content-Type": "application/json",
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Grubhub API ${res.status}: ${body.slice(0, 300)}`);
  }

  const json = await res.json() as { orders?: GHOrder[] };
  return json.orders ?? [];
}

function groupByDate(orders: GHOrder[]): Record<string, { gross: number; commission: number }> {
  const byDate: Record<string, { gross: number; commission: number }> = {};
  for (const o of orders) {
    const date = o.timePlaced.slice(0, 10);
    if (!byDate[date]) byDate[date] = { gross: 0, commission: 0 };
    byDate[date].gross      += o.orderValue          / 100;
    byDate[date].commission += o.restaurantCommission / 100;
  }
  return byDate;
}

// ── POST /api/delivery/grubhub ────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { location_id, start_date, end_date } =
    await req.json() as { location_id: string; start_date: string; end_date: string };

  if (!location_id) return NextResponse.json({ error: "location_id required" }, { status: 400 });

  const { data: loc } = await supabase.from("locations")
    .select("id").eq("id", location_id).eq("user_id", user.id).single();
  if (!loc) return NextResponse.json({ error: "Location not found" }, { status: 404 });

  const db = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );

  const { data: conn } = await db
    .from("delivery_connections")
    .select("api_key, store_id")
    .eq("location_id", location_id)
    .eq("provider", "grubhub")
    .single();

  let byDate: Record<string, { gross: number; commission: number }>;

  // Never write numbers that did not come from the provider. With no saved API key there is
  // nothing to sync, so say so and change nothing.
  if (!conn?.api_key) {
    return NextResponse.json(
      { error: "NOT_CONNECTED", message: "This delivery account is not connected yet. Enter the monthly totals manually, or connect the account first." },
      { status: 409 },
    );
  }
  {
    try {
      const orders = await fetchGrubhubOrders(conn.api_key, conn.store_id, start_date, end_date);
      byDate = groupByDate(orders);
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 502 });
    }
  }

  let upserted = 0;
  for (const [date, { gross, commission }] of Object.entries(byDate)) {
    const { data: existing } = await db
      .from("daily_sales")
      .select("id, aggregator_commission, grubhub_gross")
      .eq("location_id", location_id)
      .eq("sale_date", date)
      .single();

    if (existing) {
      await db.from("daily_sales").update({
        grubhub_gross: gross,
        // Commission is added only the first time this provider reports the day, so a re-sync cannot double it.
        ...(Number(existing.grubhub_gross ?? 0) === 0 ? { aggregator_commission: Number(existing.aggregator_commission ?? 0) + commission } : {}),
      }).eq("id", existing.id);
    } else {
      await db.from("daily_sales").insert({
        location_id, sale_date: date,
        grubhub_gross: gross, aggregator_commission: commission,
        cash_sales: 0, pos_sales: 0, uber_eats_gross: 0,
        doordash_gross: 0, catering_sales: 0, cash_tips: 0,
      });
    }
    upserted++;
  }

  await db.from("delivery_connections")
    .upsert({ location_id, provider: "grubhub", last_synced: new Date().toISOString() }, { onConflict: "location_id,provider" });

  return NextResponse.json({ ok: true, days_synced: upserted, demo: false });
}

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const locationId = req.nextUrl.searchParams.get("location_id");
  if (!locationId) return NextResponse.json({ error: "location_id required" }, { status: 400 });

  const db = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
  const { data } = await db.from("delivery_connections")
    .select("last_synced, store_id")
    .eq("location_id", locationId)
    .eq("provider", "grubhub")
    .single();

  return NextResponse.json({ connected: !!data?.store_id, last_synced: data?.last_synced ?? null });
}
