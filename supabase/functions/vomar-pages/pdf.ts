// Leest een deel van de Vomar-folder (PDF) uit; haalt alleen de benodigde stukken van het bestand op.
import { getResolvedPDFJS } from "npm:unpdf@0.12.1";
import { parsePage, type Found, type Raw } from "./vomar.ts";

async function get(url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(40000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} gaf HTTP ${r.status}`);
  return r;
}
export async function vomarPages(pdfUrl: string, pages: number[]): Promise<{ page: number; found: Found[]; missed: number }[]> {
  // Alleen de benodigde stukken van de PDF ophalen (de hele folder is ruim 30 MB)
  const head = await get(pdfUrl, { headers: { Range: "bytes=0-65535" } });
  const total = Number(head.headers.get("content-range")?.split("/")[1]);
  const first = new Uint8Array(await head.arrayBuffer());
  if (head.status !== 206 || !total) throw new Error("De Vomar-folder kan niet in delen worden gelezen");
  const { getDocument, PDFDataRangeTransport } = await getResolvedPDFJS() as any;
  let fail: (e: unknown) => void = () => {};
  const failed = new Promise<never>((_, rej) => { fail = rej; });
  class Transport extends PDFDataRangeTransport {
    requestDataRange(b: number, e: number) {
      get(pdfUrl, { headers: { Range: `bytes=${b}-${e - 1}` } }).then((r) => r.arrayBuffer()).then((x) => (this as any).onDataRange(b, new Uint8Array(x))).catch(fail);
    }
  }
  const work = (async () => {
    const doc = await getDocument({ range: new (Transport as any)(total, first), disableAutoFetch: true, disableStream: true, disableFontFace: true, useSystemFonts: false, isEvalSupported: false, verbosity: 0 }).promise;
    const out: { page: number; found: Found[]; missed: number }[] = [];
    for (const n of pages) {
      if (n > doc.numPages) continue;
      const pg = await doc.getPage(n), [, , W, H] = pg.view;
      const tc = await pg.getTextContent();
      const raw = tc.items.filter((i: any) => i.str?.trim()).map((i: any) => [i.str, i.transform[4], i.transform[5], Math.hypot(i.transform[2], i.transform[3]), i.width] as Raw);
      out.push({ page: n, ...parsePage(raw, W, H) });
      pg.cleanup();
    }
    return out;
  })();
  return await Promise.race([work, failed]);
}
