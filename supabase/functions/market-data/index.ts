// Edge Function: market-data-yahoo
// Fuente gratuita y sin clave: Yahoo Finance (endpoint público /v8/finance/chart).
// Cubre EE. UU., España (BME), Euronext, Xetra, ETFs y más.
// Se hace desde el servidor porque Yahoo no permite llamadas directas desde el navegador (CORS).
// Entrada:  POST { "symbols": ["AAPL","SAN", ...] }
// Salida:   { "results": { "SAN": { ok, currency, values:[{datetime, close}] } } }

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Símbolo de la app -> símbolo de Yahoo Finance
const MAP: Record<string, string> = {
  AAPL: "AAPL",
  NVDA: "NVDA",
  MSFT: "MSFT",
  SAN: "SAN.MC",     // Banco Santander · Bolsa de Madrid
  IBE: "IBE.MC",     // Iberdrola · Bolsa de Madrid
  ITX: "ITX.MC",     // Inditex · Bolsa de Madrid
  ASML: "ASML.AS",   // ASML · Euronext Ámsterdam
  SAP: "SAP.DE",     // SAP · Xetra (Fráncfort)
  AIR: "AIR.PA",     // Airbus · Euronext París
  IWDA: "IWDA.AS",   // iShares Core MSCI World · Euronext Ámsterdam
  EURUSD: "EURUSD=X", // Tipo de cambio: dólares por 1 euro (para convertir la cartera)
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const TTL_MS = 5 * 60 * 1000; // caché de 5 min para no saturar a Yahoo
const cache = new Map<string, { t: number; data: unknown }>();

async function fetchSymbol(sym: string) {
  const ySym = MAP[sym];
  if (!ySym) return { ok: false, error: "Símbolo no admitido" };

  const hit = cache.get(sym);
  if (hit && Date.now() - hit.t < TTL_MS) return hit.data;

  let lastError = "Sin datos";
  for (const host of ["query1", "query2"]) {
    try {
      const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?range=6mo&interval=1d&includePrePost=false`;
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (!r.ok) {
        lastError = `Yahoo HTTP ${r.status}`;
        continue;
      }
      const j = await r.json();
      const res = j?.chart?.result?.[0];
      if (!res) {
        lastError = j?.chart?.error?.description || "Sin datos";
        continue;
      }
      const ts: number[] = res.timestamp || [];
      const closes: Array<number | null> = res.indicators?.quote?.[0]?.close || [];
      const values: Array<{ datetime: string; close: number }> = [];
      for (let i = 0; i < ts.length; i++) {
        const c = closes[i];
        if (typeof c === "number" && Number.isFinite(c) && c > 0) {
          values.push({ datetime: new Date(ts[i] * 1000).toISOString().slice(0, 10), close: c });
        }
      }
      if (values.length < 2) {
        lastError = "Historial insuficiente";
        continue;
      }
      const data = {
        ok: true,
        yahooSymbol: ySym,
        currency: res.meta?.currency || null,
        exchange: res.meta?.exchangeName || null,
        values, // orden ascendente: el último es el más reciente
      };
      cache.set(sym, { t: Date.now(), data });
      return data;
    } catch (e) {
      lastError = e instanceof Error ? e.message : "Error de conexión";
    }
  }
  return { ok: false, error: lastError };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const symbols: string[] = Array.isArray(body?.symbols) ? body.symbols.slice(0, 20) : [];
    if (!symbols.length) {
      return new Response(JSON.stringify({ error: "Falta la lista de símbolos" }), {
        status: 400,
        headers: { ...CORS, "Content-Type": "application/json" },
      });
    }
    const entries = await Promise.all(symbols.map(async (s) => [s, await fetchSymbol(String(s))] as const));
    return new Response(JSON.stringify({ results: Object.fromEntries(entries) }), {
      headers: { ...CORS, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "Error interno" }), {
      status: 500,
      headers: { ...CORS, "Content-Type": "application/json" },
    });
  }
});
