// Leest de aanbiedingen uit van ah.nl, dekamarkt.nl en de online Vomar-folder.

const UA = { "User-Agent": "Mozilla/5.0 (compatible; TownCenter/1.0; persoonlijke boodschappenlijst)", "Accept-Language": "nl-NL,nl;q=0.9" };
type Row = { id: string; name: string; description: string | null; deal: string | null; price: number | null; old_price: number | null; category: string | null; image_url: string | null; page?: number; pos?: unknown; note?: string | null; valid_from: string | null; valid_to: string | null; sort: number };
type Found = { name: string; description: string; label: string; price: number | null; old: number[]; note: string | null; cx: number; cy: number; px: number; py: number };
export type PageResult = { page: number; found: Found[]; missed: number };
export type Result = { unchanged?: boolean; rows?: Row[]; meta?: Record<string, unknown> };

export const amsterdam = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam", ...o }).format(new Date());
const today = () => amsterdam({ year: "numeric", month: "2-digit", day: "2-digit" });
async function get(url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { ...UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(40000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} gaf HTTP ${r.status}`);
  return r;
}
const num = (s: string) => Number(s.replace(",", "."));

/* ---------- Albert Heijn ---------- */
export async function syncAH(): Promise<Result> {
  const html = await (await get("https://www.ah.nl/bonus")).text();
  let s = "";
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) s += JSON.parse(m[1]);
  const key = '{"__typename":"Promotion","id"', seen = new Set<string>(), rows: Row[] = [], now = today();
  let p = 0;
  while ((p = s.indexOf(key, p)) >= 0) {
    let d = 0, q = false, e = p;
    for (; e < s.length; e++) {
      const c = s.charCodeAt(e);
      if (q) { if (c === 92) e++; else if (c === 34) q = false; }
      else if (c === 34) q = true; else if (c === 123) d++; else if (c === 125 && --d === 0) { e++; break; }
    }
    let o; try { o = JSON.parse(s.slice(p, e)); } catch { p += key.length; continue; }
    p = e;
    // Alleen acties die in de gewone winkel gelden: geen Etos, Gall & Gall, online-acties of feestfavorieten zonder korting
    const lab = (o.promotionLabels ?? []).find((l: any) => l.variant !== "HOLIDAY");
    if (seen.has(o.id) || o.promotionType !== "NATIONAL" || !lab || o.periodEnd < now || /^online only/i.test(o.title)) continue;
    seen.add(o.id);
    const text = [lab.topText, lab.centerText, lab.bottomText].filter(Boolean).join(" ").trim();
    const m = text.match(/^(.*?)\s*(?:voor\s+)?(\d+[.,]\d\d)$/i), voor = /voor/i.test(text);
    const pv = o.product?.priceV2, was = Number(pv?.was?.amount) || null, nw = Number(pv?.now?.amount) || null;
    const price = m ? num(m[2]) : (nw && was && nw < was ? nw : null);
    rows.push({
      id: `ah-${o.id}`, name: o.title.trim(), description: [o.subtitle, o.salesUnitSize || o.exampleText].filter(Boolean).join(" · ") || null,
      deal: m ? (m[1] ? `${m[1]}${voor ? " voor" : ""}` : null) : text.toLowerCase(), price, old_price: was && price && was > price ? was : null,
      category: o.category, image_url: o.images?.[0]?.url ?? null, valid_from: o.periodStart, valid_to: o.periodEnd, sort: rows.length,
    });
  }
  const week = rows.filter((r) => r.valid_from! <= now).map((r) => r.valid_to!).sort();
  return { rows, meta: { folder_url: "https://www.ah.nl/bonus", valid_from: null, valid_to: week[Math.floor(week.length / 2)] ?? null } };
}

/* ---------- DekaMarkt ---------- */
function nuxt(html: string) {
  const m = html.match(/id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("Pagina-indeling van DekaMarkt is gewijzigd");
  const a = JSON.parse(m[1]), c = new Map<number, unknown>();
  const r = (i: unknown): any => {
    if (typeof i !== "number" || i < 0) return null;
    if (c.has(i)) return c.get(i);
    const v = a[i];
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) {
      if (typeof v[0] === "string") return ["Reactive", "ShallowReactive", "Ref", "ShallowRef"].includes(v[0]) ? r(v[1]) : v[0] === "Date" ? v[1] : null;
      const o: unknown[] = []; c.set(i, o); for (const x of v) o.push(r(x)); return o;
    }
    const o: Record<string, unknown> = {}; c.set(i, o); for (const k in v) o[k] = r(v[k]); return o;
  };
  return r(0);
}
export async function syncDeka(): Promise<Result> {
  const html = await (await get("https://www.dekamarkt.nl/aanbiedingen")).text();
  const data = nuxt(html).data ?? {}, k = Object.keys(data).find((x) => x.startsWith("offers-overview"));
  if (!k) throw new Error("Geen aanbiedingen gevonden bij DekaMarkt");
  const unesc = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").trim();
  const heads = [...html.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map((m) => unesc(m[1])).filter(Boolean);
  const now = today(), rows: Row[] = [], seen = new Set<number>(); // een actie kan in twee rubrieken staan
  (data[k] as any[][]).forEach((group, gi) => {
    for (const o of group) {
      const from = o.disclaimerStartDate?.slice(0, 10) ?? null, to = o.disclaimerEndDate?.slice(0, 10) ?? null;
      if ((to && to < now) || seen.has(o.offerId)) continue;
      seen.add(o.offerId);
      const sign = String(o.textPriceSign ?? "").trim(), m = sign.match(/^(.*?)\s*(\d+(?:[.,]\d{1,2})?)$/);
      const priced = m && !/%|gratis|prijs/i.test(sign);
      const price = priced ? num(m[2]) : /korting/i.test(sign) && o.offerPrice ? o.offerPrice : null;
      const desc = [o.subText, o.packaging && !String(o.subText).includes(o.packaging) ? o.packaging : ""].filter(Boolean).join(" ").replace(/\s+/g, " ").replace(/ \.$/, "").trim();
      rows.push({
        id: `deka-${o.offerId}`, name: String(o.headerText).trim(), description: desc || null,
        deal: (priced ? m[1] : sign).toLowerCase() || null, price, old_price: price && o.normalPrice > price ? o.normalPrice : null,
        category: heads.length === data[k].length ? heads[gi] : o.products?.[0]?.productInformation?.department ?? null,
        image_url: o.image ? `https://web-fileserver.dekamarkt.nl/offers/${encodeURIComponent(o.image)}?width=190` : null,
        valid_from: from, valid_to: to, sort: rows.length,
      });
    }
  });
  const ends = rows.map((r) => r.valid_to).filter(Boolean).sort();
  return { rows, meta: { folder_url: "https://www.dekamarkt.nl/aanbiedingen", valid_from: null, valid_to: ends[Math.floor(ends.length / 2)] ?? null } };
}

/* ---------- Vomar ---------- */
const PER_CALL = 6;
const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
function vomarPeriod(t: string) {
  const m = t.replace(/\s+/g, " ").match(/geldig van \w+ (\d{1,2})(?: (\w+))?(?: \d{4})? t\/m \w+ (\d{1,2}) (\w+) (\d{4})/i);
  if (!m) return { valid_from: null, valid_to: null };
  const m2 = MONTHS.indexOf(m[4].toLowerCase()), m1 = m[2] ? MONTHS.indexOf(m[2].toLowerCase()) : m2, y2 = Number(m[5]), y1 = m1 > m2 ? y2 - 1 : y2;
  if (m1 < 0 || m2 < 0) return { valid_from: null, valid_to: null };
  const f = (y: number, mo: number, d: string) => `${y}-${String(mo + 1).padStart(2, "0")}-${d.padStart(2, "0")}`;
  return { valid_from: f(y1, m1, m[1]), valid_to: f(y2, m2, m[3]) };
}
// prevVersion: de folder die al is ingelezen; readPages leest een deel van de folder in een aparte aanroep
export async function syncVomar(prevVersion: string | null, readPages: (pdf: string, pages: number[]) => Promise<PageResult[]>): Promise<Result> {
  const res = await get("https://view.publitas.com/folder-deze-week");
  await res.body?.cancel();
  const base = res.url.replace(/\/page\/.*$/, "").replace(/\/?$/, "/");
  const [info, spreads] = await Promise.all([get(base + "data.json").then((r) => r.json()), get(base + "spreads.json").then((r) => r.json())]);
  const version = `${info.id}-${info.cacheToken ?? info.sourceDocumentId}-v1`;
  if (prevVersion === version) return { unchanged: true };
  const pdf = info.config?.downloadPdfUrl;
  if (!pdf) throw new Error("Vomar biedt de folder deze week niet als PDF aan");
  const pg = spreads.flatMap((s: any) => s.pages), nums = pg.map((_: unknown, i: number) => i + 1);
  const img = (o: any, k: string) => o?.images?.[k] ? new URL(o.images[k], "https://view.publitas.com").href : null;
  const parts: number[][] = []; for (let i = 0; i < nums.length; i += PER_CALL) parts.push(nums.slice(i, i + PER_CALL));
  // Na elkaar, met een herkansing per deel
  const done: PageResult[] = [];
  for (const pages of parts) {
    try { done.push(...await readPages(pdf, pages)); } catch { done.push(...await readPages(pdf, pages)); }
  }
  const period = vomarPeriod(pg[0].text ?? "");
  const rows: Row[] = [], seen = new Set<string>(); let missed = 0;
  for (const { page, found, missed: ms } of done) {
    missed += ms;
    for (const f of found) {
      const dup = `${f.name}|${f.price}|${f.label}`; if (seen.has(dup)) continue; seen.add(dup);
      const free = /gratis/.test(f.label), old = f.old[0] ?? null;
      rows.push({
        id: `vomar-${info.id}-${page}-${rows.length}`, name: f.name, description: f.description || null, deal: f.label || null,
        price: free ? null : f.price, old_price: !free && f.price && old && old > f.price ? old : null, category: null,
        image_url: img(pg[page - 1], "at800"), page, pos: { cx: +f.cx.toFixed(3), cy: +f.cy.toFixed(3), px: +f.px.toFixed(3), py: +f.py.toFixed(3) }, note: f.note, ...period, sort: rows.length,
      });
    }
  }
  console.log(`Vomar: ${rows.length} producten, ${missed} prijzen zonder product`);
  return { rows, meta: { version, folder_url: base, ...period, pages: pg.map((o: any) => img(o, "at1200")) } };
}
