// Descarga de Yahoo Finance con solo sesiones COMPLETAS para los indicadores.
import { FX_SYMBOL, WATCH } from "./config.ts";

export interface Bar { datetime: string; close: number }
export interface Quote {
  ok: boolean; error?: string; currency?: string; values?: Bar[]; // values = solo cierres completos
  price?: number; previousClose?: number; marketState?: string; partialDropped?: boolean;
}

/** Separa la vela del día en curso (incompleta) de los cierres completos. Pura: se puede probar. */
export function splitClosedBars(ts: number[], closes: (number | null)[], meta: any, nowSec: number) {
  const bars: { t: number; c: number }[] = [];
  for (let i = 0; i < ts.length; i++) { const c = closes[i]; if (typeof c === "number" && Number.isFinite(c) && c > 0) bars.push({ t: ts[i], c }); }
  const off = Number(meta?.gmtoffset ?? 0), day = (t: number) => Math.floor((t + off) / 86400);
  const regEnd = Number(meta?.currentTradingPeriod?.regular?.end ?? 0);
  const last = bars[bars.length - 1];
  const partial = !!last && day(last.t) === day(nowSec) && regEnd > 0 && nowSec < regEnd;
  const closed = partial ? bars.slice(0, -1) : bars;
  return { closed, partial, live: last?.c };
}

const cache = new Map<string, { at: number; q: Quote }>();
const TTL = 5 * 60 * 1000;

export async function fetchQuote(yahooSymbol: string): Promise<Quote> {
  const hit = cache.get(yahooSymbol);
  if (hit && Date.now() - hit.at < TTL) return hit.q;
  let q: Quote;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=6mo&interval=1d`;
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; BolsaWorld/2.0)", "Accept": "application/json" } });
    if (!r.ok) throw new Error(`Yahoo HTTP ${r.status}`);
    const j = await r.json();
    const res = j?.chart?.result?.[0];
    if (!res) throw new Error(j?.chart?.error?.description || "Sin datos");
    const meta = res.meta ?? {};
    const { closed, partial, live } = splitClosedBars(res.timestamp ?? [], res.indicators?.quote?.[0]?.close ?? [], meta, Date.now() / 1000);
    if (closed.length < 2) throw new Error("Historial insuficiente");
    const lastClosed = closed[closed.length - 1].c;
    const livePrice = Number(meta.regularMarketPrice);
    q = {
      ok: true,
      currency: meta.currency,
      values: closed.map((b) => ({ datetime: new Date(b.t * 1000).toISOString().slice(0, 10), close: b.c })),
      price: Number.isFinite(livePrice) && livePrice > 0 ? livePrice : (live ?? lastClosed),
      previousClose: partial ? lastClosed : closed[closed.length - 2].c,
      marketState: meta.marketState ?? meta.exchangeName,
      partialDropped: partial
    };
  } catch (e) {
    q = { ok: false, error: (e as Error).message || "Error de red" };
  }
  if (q.ok) cache.set(yahooSymbol, { at: Date.now(), q });
  return q;
}

export async function fetchMany(keys: string[]): Promise<Record<string, Quote>> {
  const map: Record<string, string> = { [FX_SYMBOL.key]: FX_SYMBOL.yahoo };
  for (const [k, v] of Object.entries(WATCH)) map[k] = v.yahoo;
  const out: Record<string, Quote> = {};
  await Promise.all(keys.map(async (k) => { out[k] = map[k] ? await fetchQuote(map[k]) : { ok: false, error: "Símbolo no permitido" }; }));
  return out;
}
