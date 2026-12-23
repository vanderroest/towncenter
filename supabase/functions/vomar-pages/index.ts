// Hulpfunctie van sync-offers: leest enkele pagina's van de Vomar-folder. Alleen intern aan te roepen (x-cron-secret).
import { createClient } from "npm:@supabase/supabase-js@2";
import { vomarPages } from "./pdf.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const { data: secret } = await admin.rpc("get_cron_secret");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return json({ error: "Niet toegestaan" }, 401);
  const { pdf, pages } = await req.json().catch(() => ({}));
  try {
    if (new URL(pdf).hostname !== "view.publitas.com") return json({ error: "Onbekende bron" }, 400);
    return json({ pages: await vomarPages(pdf, pages) });
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
