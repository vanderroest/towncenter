// Leest de aanbiedingen uit van ah.nl, dekamarkt.nl en de online Vomar-folder.

const UA = { "User-Agent": "Mozilla/5.0 (compatible; TownCenter/1.0; persoonlijke boodschappenlijst)", "Accept-Language": "nl-NL,nl;q=0.9" };
type Row = { id: string; name: string; description: string | null; deal: string | null; price: number | null; old_price: number | null; category: string | null; image_url: string | null; page?: number; pos?: unknown; note?: string | null; valid_from: string | null; valid_to: string | null; sort: number; in_list?: boolean };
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

/* ---------- Online folders (Publitas) ---------- */
// Een klikpunt in de folder: pagina, plek op de pagina, titel en de productlink van de winkel zelf
type Hot = { p: number; x: number; y: number; t: string; u: string };
export type Folder = { title: string; version: string; url: string; start: number; count: number; ratio: number; pages: string[]; hots: Hot[] };
const clean = (t: string) => t.replace(/^Bekijk /, "").replace(/([a-zà-ü])- (?!en |of )([a-zà-ü])/g, "$1$2").replace(/\s+/g, " ").trim();

async function readFolder(url: string, start: number, prev: Folder[]): Promise<Folder> {
  const base = url.replace(/\/?$/, "/");
  const info = await (await get(base + "data.json")).json(), version = `${info.id}-${info.cacheToken}`;
  const same = prev.find((f) => f.version === version);
  if (same) return { ...same, start };
  const pg = (await (await get(base + "spreads.json")).json()).flatMap((s: any) => s.pages);
  const pages = pg.map((o: any) => new URL(o.images.at1200, "https://view.publitas.com").href), hots: Hot[] = [];
  for (let i = 0; i < pages.length; i += 6) { // zes pagina's tegelijk
    const part = await Promise.all(pages.slice(i, i + 6).map((_: string, k: number) => get(`${base}page/${i + k + 1}/hotspots_data.json`).then((r) => r.json())));
    part.forEach((list: any[], k: number) => {
      for (const h of list) {
        if (!h.url || !h.position) continue;
        const q = h.position, x = q.left + q.width * (q.iconLeft ?? .5), y = q.top + q.height * (q.iconTop ?? .5);
        if (x < .01 || x > .985 || y < 0 || y > 1) continue; // hoort bij de pagina ernaast
        const at = (v: number) => +Math.min(Math.max(v, .06), .94).toFixed(3);
        hots.push({ p: i + k + 1, x: at(x), y: at(y), t: clean(h.title ?? ""), u: h.url });
      }
    });
  }
  return { title: info.config?.publicationOriginalTitle ?? "Folder", version, url: base, start, count: pages.length, ratio: +(info.size.width / info.size.height).toFixed(4), pages, hots };
}
// Leest de folders en hangt de plekken aan de producten. `find` zoekt bij een klikpunt het product (of maakt er een voor alleen de folder).
// Lukt de folder niet, dan blijft de lijst met aanbiedingen gewoon werken.
async function addFolders(urls: string[], prev: Folder[], find: (h: Hot) => Row | null) {
  const folders: Folder[] = []; let start = 1;
  for (const u of urls) {
    try { const f = await readFolder(u, start, prev); folders.push(f); start += f.count; } catch (e) { console.error("Folder", u, String((e as Error)?.message ?? e)); }
  }
  for (const f of folders) for (const h of f.hots) {
    const row = find(h); if (!row) continue;
    const pos = (row.pos ??= { spots: [] }) as { spots: [number, number, number][] }, page = f.start + h.p - 1;
    if (!pos.spots.some((q) => q[0] === page)) pos.spots.push([page, h.x, h.y]);
  }
  return { folders: folders.length ? folders : null, pages: folders.length ? folders.flatMap((f) => f.pages) : null };
}
const isoWeek = (ymd: string) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7)); return { w: Math.ceil(((+d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7), y: d.getUTCFullYear() }; };

/* ---------- Albert Heijn ---------- */
async function ahFolders(): Promise<string[]> {
  const html = await (await get("https://www.ah.nl/bonus/folder")).text(), { w, y } = isoWeek(today());
  const slugs = [...new Set([...html.matchAll(/\/bonus\/folder\/([a-z0-9-]+)/g)].map((m) => m[1]))].filter((x) => !/voordeelshop|gall|etos/.test(x));
  const now = slugs.filter((x) => new RegExp(`week-0?${w}(-${y})?$`).test(x));
  return (now.length ? now : slugs.slice(0, 1)).map((x) => `https://folder.ah.nl/${x}`);
}
export async function syncAH(prev: Folder[]): Promise<Result> {
  const html = await (await get("https://www.ah.nl/bonus")).text();
  let s = "";
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) s += JSON.parse(m[1]);
  const key = '{"__typename":"Promotion","id"', seen = new Set<string>(), rows: Row[] = [], now = today();
  const byId = new Map<string, Row>(), byProduct = new Map<string, Row>(), promos = new Map<string, any>(), promoByProduct = new Map<string, any>();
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
    promos.set(String(o.id), o); if (o.product?.id) promoByProduct.set(String(o.product.id), o);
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
    byId.set(String(o.id), rows.at(-1)!); if (o.product?.id) byProduct.set(String(o.product.id), rows.at(-1)!);
  }
  const week = rows.filter((r) => r.valid_from! <= now).map((r) => r.valid_to!).sort();
  const valid_to = week[Math.floor(week.length / 2)] ?? null;
  // Producten die alleen in de folder staan (zoals feestfavorieten): wel aan te tikken in de folder, niet in de lijst met acties
  const extra = (id: string, name: string, promo: any) => {
    const now2 = Number(promo?.product?.priceV2?.now?.amount) || null;
    const row: Row = { id, name, description: promo?.salesUnitSize || null, deal: null, price: now2, old_price: null, category: null, image_url: promo?.images?.[0]?.url ?? null, valid_from: null, valid_to: promo?.periodEnd ?? valid_to, sort: rows.length, in_list: false };
    rows.push(row); return row;
  };
  const urls = await ahFolders().catch((e) => { console.error("AH-folder", String(e?.message ?? e)); return []; });
  const f = await addFolders(urls, prev, (h) => {
    const g = h.u.match(/\/bonus\/groep\/(\d+)/)?.[1], w = h.u.match(/\/product\/wi(\d+)/)?.[1];
    if (!g && !w) return null;
    const hit = g ? byId.get(g) : byProduct.get(w!); if (hit) return hit;
    const promo = g ? promos.get(g) : promoByProduct.get(w!), name = promo?.title ?? h.t; if (!name) return null;
    const row = extra(`ah-x-${g ? "g" : "w"}${g ?? w}`, name, promo);
    if (g) byId.set(g, row); else byProduct.set(w!, row);
    return row;
  });
  return { rows, meta: { folder_url: f.folders?.[0]?.url ?? "https://www.ah.nl/bonus", valid_from: null, valid_to, ...f } };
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
const plain = (t: string) => t.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
async function dekaFolders(): Promise<string[]> {
  const html = (await (await get("https://www.dekamarkt.nl/meer/folder")).text()).replace(/\\u002F/gi, "/");
  return [...new Set([...html.matchAll(/folder\.dekamarkt\.nl\/([\w-]+)/g)].map((m) => m[1]))].slice(0, 4).map((x) => `https://folder.dekamarkt.nl/${x}`);
}
export async function syncDeka(prev: Folder[]): Promise<Result> {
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
  const valid_to = ends[Math.floor(ends.length / 2)] ?? null, byId = new Map(rows.map((x) => [x.id, x])), byName = new Map(rows.map((x) => [plain(x.name), x]));
  const urls = await dekaFolders().catch((e) => { console.error("Deka-folder", String(e?.message ?? e)); return []; });
  const f = await addFolders(urls, prev, (h) => {
    const m = h.u.match(/\/aanbiedingen\/([^/]+)\/(\d+)/); if (!m) return null;
    const id = `deka-${m[2]}`, hit = byId.get(id); if (hit) return hit;
    let name = m[1]; try { name = decodeURIComponent(name); } catch { /* al leesbaar */ }
    if (/[ÃÂ]/.test(name)) try { name = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(name, (c) => c.charCodeAt(0))); } catch { /* laat staan */ }
    name = name.replace(/-/g, " ").trim(); if (!name) return null;
    // Dezelfde actie heeft in een andere folder soms een ander nummer: dan op naam terugvinden
    const twin = byName.get(plain(name)); if (twin) { byId.set(id, twin); return twin; }
    const row: Row = { id, name: name[0].toUpperCase() + name.slice(1), description: null, deal: null, price: null, old_price: null, category: null, image_url: null, valid_from: null, valid_to, sort: rows.length, in_list: false };
    rows.push(row); byId.set(id, row); return row;
  });
  return { rows, meta: { folder_url: f.folders?.[0]?.url ?? "https://www.dekamarkt.nl/aanbiedingen", valid_from: null, valid_to, ...f } };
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
  return { rows, meta: { version, folder_url: base, ...period, pages: pg.map((o: any) => img(o, "at1200")), folders: [{ title: info.config?.publicationOriginalTitle ?? "Folder", version, url: base, start: 1, count: pg.length, ratio: +(info.size.width / info.size.height).toFixed(4) }] } };
}
