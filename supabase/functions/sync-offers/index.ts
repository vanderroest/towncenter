// Haalt de weekaanbiedingen van Albert Heijn, DekaMarkt en Vomar op en zet ze in de tabel offers.
// Aanroep 1: dagelijkse planning (header x-cron-secret, body {scheduled:true}) -> alleen om 06:xx Amsterdam.
// Aanroep 2: vernieuwknop in de app (Authorization: Bearer <gebruikerstoken>).
// Intern roept de functie zichzelf per winkel aan en vomar-pages per deel van de folder, zodat elke aanroep licht blijft.
import { createClient } from "npm:@supabase/supabase-js@2";
import { amsterdam, syncAH, syncDeka, syncVomar, type Result } from "./sources.ts";

const URL_BASE = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_BASE, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const STORES = { ah: "Albert Heijn", deka: "DekaMarkt", vomar: "Vomar" } as const;
type Key = keyof typeof STORES;

/* ---------- Aansturing ---------- */
async function call(fn: string, secret: string, body: unknown) {
  const r = await fetch(`${URL_BASE}/functions/v1/${fn}`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-secret": secret }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}
async function syncStore(key: Key, secret: string, force: boolean) {
  const store = STORES[key];
  try {
    let r: Result;
    const { data: prev } = await admin.from("offer_sync").select("version,item_count,folders").eq("store", store).maybeSingle();
    const known = force ? [] : prev?.folders ?? []; // een al ingelezen folder hoeft niet opnieuw te worden opgehaald
    if (key === "ah") r = await syncAH(known);
    else if (key === "deka") r = await syncDeka(known);
    else {
      r = await syncVomar(!force && prev?.item_count ? prev.version : null, async (pdf, pages) => (await call("vomar-pages", secret, { pdf, pages })).pages);
    }
    if (r.unchanged) {
      await admin.from("offer_sync").update({ synced_at: new Date().toISOString(), ok: true, message: null }).eq("store", store);
      return { ok: true, unchanged: true };
    }
    if (!r.rows || r.rows.length < 5) throw new Error("Geen aanbiedingen herkend; de vorige lijst blijft staan");
    const { data, error } = await admin.rpc("replace_offers", { p_store: store, p_rows: r.rows, p_meta: r.meta });
    if (error) throw new Error(error.message);
    return { ok: true, aantal: data };
  } catch (e) {
    const message = String((e as Error)?.message ?? e);
    console.error(store, message);
    // synced_at blijft de laatste geslaagde keer
    await admin.from("offer_sync").upsert({ store, ok: false, message }, { onConflict: "store" });
    return { ok: false, fout: message };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const body = await req.json().catch(() => ({}));
  const { data: secret } = await admin.rpc("get_cron_secret");
  if (!secret) return json({ error: "Niet ingesteld" }, 500);
  const header = req.headers.get("x-cron-secret");
  if (header) {
    if (header !== secret) return json({ error: "Niet toegestaan" }, 401);
    if (body.store in STORES) return json(await syncStore(body.store, secret, !!body.force));
    if (body.scheduled && amsterdam({ hour: "2-digit" }).slice(0, 2) !== "06") return json({ skipped: "Niet 06:00 in Amsterdam" });
  } else {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u } = token ? await admin.auth.getUser(token) : { data: null };
    if (!u?.user) return json({ error: "Niet ingelogd" }, 401);
  }
  const keys = Object.keys(STORES) as Key[];
  const status: Record<string, unknown> = {};
  for (const k of keys) {
    status[STORES[k]] = await call("sync-offers", secret, { store: k, force: !!header && !!body.force }).catch((e) => ({ ok: false, fout: String(e?.message ?? e) }));
  }
  return json({ ok: true, status });
});
