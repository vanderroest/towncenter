// Leest een pagina van de Vomar-folder (PDF-tekst met posities) en koppelt producten aan prijzen.
export type Raw = [string, number, number, number, number]; // tekst, x, y, lettergrootte, breedte
type It = { s: string; x: number; y: number; z: number; w: number };
type Block = { L: It[]; D: string[]; x: number; x1: number; y0: number; y1: number; z: number; name: string };
export type Found = { name: string; description: string; label: string; price: number | null; old: number[]; note: string | null; cx: number; cy: number; px: number; py: number };

// De prijzen staan in een eigen lettertype van Vomar: "3f" = 3.29, "2JW" = 2.99, "1a" = 1.-
const cents = (c: string) => { const n = c.charCodeAt(0) - 97; return String(n % 2 ? n * 5 + 4 : n * 5).padStart(2, "0"); };
const JUNK = /^(korting|gram|kilo|kg|liter|app\.|per (stuk|pak|kilo|fles|zak|bak))$/i;
const NOT_NAME = /^(prijsvoor|m\.u\.v|acties zijn|per stuk van|alle soorten|kies en mix met|keuze uit|wij |alle scherpe|elke week|gevuld met|lage prijzen|download|activeer|vers van onze|feestelijk|voordelig|supervers|verse vleeswaren uit|geniet van|bekijk|éxtra feest|kik vouchers|vomar-app|max\. )/i;
const UNIT = /^(gram|kilo|stuks|flessen|pakken|zakken|liter|korting|gratis|voor|per (stuk|pak|kilo|fles|zak|bak))$/i;
const PACK = /^(pak|zak|fles|schaal|bak|blik|krat|net|per|circa|inhoud|maat|maten|stuk) .*\d/i;

export function parsePage(raw: Raw[], W: number, H: number): { found: Found[]; missed: number } {
  const seen = new Set<string>();
  const it: It[] = [];
  for (const [t, x, y, z, w] of raw) {
    const s = t.trim(), k = `${s}|${Math.round(x)}|${Math.round(y)}`;
    if (!s || seen.has(k)) continue;
    seen.add(k); it.push({ s, x, y, z, w });
  }
  const all = it.map((i) => i.s).join(" ");
  if (/volle spaarkaart|spaar mee|spaarkaart/i.test(all)) return { found: [], missed: 0 };
  const note = /activeer jouw vouchers/i.test(all) ? "Voucher activeren in de Vomar-app" : /dagacties/i.test(all) ? "Dagknaller: geldig op één vaste dag" : null;

  // 1. Prijzen
  const prices: { x: number; y: number; z: number; w: number; v: number }[] = [];
  const used = new Set<It>();
  const add = (i: It, v: number, w?: number) => { prices.push({ x: i.x, y: i.y, z: i.z, w: w ?? i.w, v }); used.add(i); };
  for (const i of it) {
    if (i.z < 26) continue;
    let m;
    if ((m = i.s.match(/^(\d{1,2})([A-J])([N-W])$/))) add(i, Number(`${m[1]}.${m[2].charCodeAt(0) - 65}${m[3].charCodeAt(0) - 78}`));
    else if ((m = i.s.match(/^(\d{1,2})([a-t])$/))) add(i, Number(`${m[1]}.${cents(m[2])}`));
    else if ((m = i.s.match(/^(\d{1,2})\.-$/))) add(i, Number(m[1]));
  }
  for (const i of it) {
    if (i.z < 26 || used.has(i) || !/^\d{1,2}\.?$/.test(i.s)) continue;
    const dot = /\.$/.test(i.s) || it.some((k) => k.s === "." && k.z > 20 && k.x >= i.x - 5 && k.x - i.x < i.z * 1.2 && Math.abs(k.y - i.y) < i.z * .4);
    if (!dot) continue;
    const c = it.find((k) => k !== i && /^(\d\d|-)$/.test(k.s) && k.z > 18 && k.x > i.x && k.x - i.x < i.z * 1.5 && k.y >= i.y - 6 && k.y - i.y < i.z * .7);
    if (c) { used.add(c); add(i, c.s === "-" ? parseInt(i.s) : Number(`${parseInt(i.s)}.${c.s}`), c.x + c.w - i.x); }
  }
  if (!prices.length) return { found: [], missed: 0 };

  // 2. Productblokken: naam (groter lettertype) met omschrijving eronder
  const free = it.filter((i) => !used.has(i));
  const txt = free.filter((i) => i.s.length > 1);
  const isName = (i: It) => i.z >= 6.4 && i.z <= 19 && /[a-zà-ü]{2}/i.test(i.s) && i.s !== i.s.toUpperCase() && !JUNK.test(i.s) && !PACK.test(i.s);
  const big = txt.filter(isName).sort((a, b) => Math.abs(b.z - a.z) > .7 ? b.z - a.z : b.y - a.y);
  const taken = new Set<It>();
  let blocks: Block[] = [];
  const below = (x: number, y: number, max: number, ok: (k: It) => boolean) =>
    txt.filter((k) => !taken.has(k) && Math.abs(k.x - x) < 4 && y - k.y > 0 && y - k.y < max && ok(k)).sort((a, b) => b.y - a.y)[0];
  for (const s of big) {
    if (taken.has(s)) continue;
    const b: Block = { L: [s], D: [], x: s.x, x1: s.x + s.w, y1: s.y + s.z, y0: s.y, z: s.z, name: "" };
    taken.add(s);
    let ly = s.y;
    for (;;) { const n = below(s.x, ly, s.z * 1.45, (k) => Math.abs(k.z - s.z) < .6 && !PACK.test(k.s)); if (!n) break; b.L.push(n); taken.add(n); ly = n.y; b.x1 = Math.max(b.x1, n.x + n.w); }
    for (;;) { const n = below(s.x, ly, s.z * 1.35, (k) => k.z < s.z - .8 && k.z > 4 && /[a-z\d]/i.test(k.s)); if (!n) break; b.D.push(n.s); taken.add(n); ly = n.y; b.x1 = Math.max(b.x1, n.x + n.w); }
    b.y0 = ly; b.name = b.L.map((l) => l.s).join(" ");
    blocks.push(b);
  }
  // Vervolgregels samenvoegen: "of Capsules" hoort bij de naam erboven, opsommingen bij de omschrijving
  blocks.sort((a, b) => b.y1 - a.y1);
  for (const b of [...blocks]) {
    const near = (dx: number, gap: number) => blocks.filter((k) => k !== b && Math.abs(k.x - b.x) < dx && k.y0 > b.y0 && k.y0 - b.y1 < gap && k.y0 - b.y1 > -6).sort((k, l) => k.y0 - l.y0)[0];
    const cont = /^(of|en|&|met) /.test(b.name);
    const a = cont ? near(4, 14) : near(14, 22);
    if (!a) continue;
    if (cont) { a.name += " " + b.name; a.D.push(...b.D); }
    else if (b.z <= a.z - .8 && !NOT_NAME.test(a.name)) a.D.push(b.name, ...b.D);
    else continue;
    a.y0 = b.y0; a.x1 = Math.max(a.x1, b.x1); blocks = blocks.filter((k) => k !== b);
  }
  blocks = blocks.filter((b) => !NOT_NAME.test(b.name) && !/product volgt/i.test(b.name));

  // 3. Koppelen: de prijs staat altijd onder of rechts van de productnaam
  const cost = blocks.map((b) => prices.map((p) => {
    const dx = Math.max(0, p.x - 8 - b.x1, b.x - (p.x + p.w + 8)), dy = Math.max(0, p.y - 5 - b.y1, b.y0 - (p.y + p.z * 1.9));
    let c = Math.hypot(dx, dy);
    if (dx === 0 && c > 200) c = 200 + (c - 200) * .3; // zelfde kolom, bijvoorbeeld de wijnpagina
    if (b.x > p.x + p.w * .6) c += 150;
    if (b.y1 < p.y - 6) c += 120;
    if (Math.abs(b.y0 - p.y) > p.z * 2.6) c += 15;
    if (!b.D.length) c += 12;
    return c;
  }));
  const order: [number, number, number][] = [];
  cost.forEach((r, bi) => r.forEach((c, pi) => order.push([c, bi, pi])));
  order.sort((a, b) => a[0] - b[0]);
  const byPrice = new Map<number, number>(), usedB = new Set<number>();
  for (const [c, bi, pi] of order) { if (c > 330 || usedB.has(bi) || byPrice.has(pi)) continue; usedB.add(bi); byPrice.set(pi, bi); }
  for (let r = 0, ch = true; ch && r < 20; r++) {
    ch = false;
    const ps = [...byPrice.keys()];
    for (const p of ps) for (const q of ps) {
      if (p >= q) continue;
      const a = byPrice.get(p)!, b = byPrice.get(q)!;
      if (cost[a][p] + cost[b][q] > cost[b][p] + cost[a][q] + .01) { byPrice.set(p, b); byPrice.set(q, a); ch = true; }
    }
  }

  const clean = (s: string) => s.replace(/([a-zà-ü])- (?!of |en )([a-zà-ü])/g, "$1$2").replace(/([a-zà-ü])- ([A-Z])/g, "$1-$2").replace(/\s+/g, " ").trim();
  const found: Found[] = [...byPrice].map(([pi, bi]) => {
    const b = blocks[bi], p = prices[pi];
    const old = txt.filter((k) => /^\d+\.\d\d$/.test(k.s) && k.x >= p.x - 20 && k.x <= p.x + p.w + 10 && k.y > p.y + p.z * .3 && k.y < p.y + p.z * 1.35).sort((a, c) => a.x - c.x).map((k) => Number(k.s));
    const lt = free.filter((k) => (k.z >= 12 || UNIT.test(k.s)) && k.x >= p.x - 32 && k.x + k.w <= p.x + p.w + 34 && k.y > p.y + p.z * .95 && k.y < p.y + p.z * 3 && (UNIT.test(k.s) || /^[A-Z\d+%.\- &]+$/.test(k.s)) && !/^([.\-]|\d+\.\d\d)$/.test(k.s)).sort((a, c) => c.y - a.y);
    const rows: { y: number; t: It[] }[] = [];
    for (const k of lt) { const r = rows.find((r) => Math.abs(r.y - k.y) < Math.max(6, k.z * .35)); if (r) r.t.push(k); else rows.push({ y: k.y, t: [k] }); }
    const label = rows.map((r) => r.t.sort((a, c) => a.x - c.x).map((k) => k.s).join(" ")).join(" ").replace(/(\d) \+ (\d)/, "$1+$2").replace(/ -/, "-").toLowerCase().trim().replace(/^(\d+)$/, "$1 stuks").replace(/^1 stuks$/, "");
    const x0 = Math.min(b.x, p.x), x1 = Math.max(b.x1, p.x + p.w), y0 = Math.min(b.y0, p.y), y1 = Math.max(b.y1, p.y + p.z * 2);
    return {
      name: clean(b.name), description: clean(b.D.join(" ")), label,
      // Een actieprijs die niet lager is dan de oude prijs is verkeerd gelezen: dan liever geen prijs
      price: old.length && p.v >= Math.max(...old) ? null : p.v, old, note,
      cx: (x0 + x1) / 2 / W, cy: 1 - ((y0 + y1) / 2 + 25) / H, px: (p.x + p.w / 2) / W, py: 1 - (p.y + p.z * .4) / H,
    };
  }).sort((a, b) => a.py - b.py || a.px - b.px);
  return { found, missed: prices.length - found.length };
}
