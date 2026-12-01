// BOLSA-WORLD: proxy seguro de Twelve Data.
// La clave TWELVE_DATA_API_KEY permanece exclusivamente en los secretos de Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const SYMBOLS: Record<string, string> = {
  AAPL: "AAPL",
  NVDA: "NVDA",
  MSFT: "MSFT",
  IWDA: "IWDA:AMS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Método no permitido" }), { status: 405, headers: corsHeaders });
  }

  const apiKey = Deno.env.get("TWELVE_DATA_API_KEY");
  if (!apiKey) {
    return new Response(JSON.stringify({ error: "Falta TWELVE_DATA_API_KEY en Supabase" }), { status: 500, headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const requested = Array.isArray(body?.symbols) ? body.symbols : [];
    const symbols = [...new Set(requested
      .filter((s: unknown): s is string => typeof s === "string")
      .map((s: string) => s.trim().toUpperCase())
      .filter((s: string) => Object.hasOwn(SYMBOLS, s)))].slice(0, 4);

    if (!symbols.length) {
      return new Response(JSON.stringify({ error: "No hay símbolos válidos" }), { status: 400, headers: corsHeaders });
    }

    const results: Record<string, unknown> = {};
    for (const symbol of symbols) {
      const url = new URL("https://api.twelvedata.com/time_series");
      url.searchParams.set("symbol", SYMBOLS[symbol]);
      url.searchParams.set("interval", "1day");
      url.searchParams.set("outputsize", "100");
      url.searchParams.set("apikey", apiKey);

      const response = await fetch(url);
      const payload = await response.json();

      if (!response.ok || payload?.status === "error" || payload?.code || !Array.isArray(payload?.values)) {
        results[symbol] = { ok: false, error: payload?.message || `Twelve Data HTTP ${response.status}` };
        continue;
      }

      const rows = payload.values
        .filter((row: any) => row?.datetime && Number.isFinite(Number(row.close)) && Number(row.close) > 0)
        .sort((a: any, b: any) => String(a.datetime).localeCompare(String(b.datetime)));

      if (rows.length < 35) {
        results[symbol] = { ok: false, error: "Historial diario insuficiente: se necesitan 35 cierres" };
        continue;
      }

      results[symbol] = {
        ok: true,
        values: rows.map((row: any) => ({ datetime: String(row.datetime), close: Number(row.close) })),
      };
    }

    return new Response(JSON.stringify({
      source: "Twelve Data",
      requested: symbols,
      results,
      generated_at: new Date().toISOString(),
    }), { status: 200, headers: corsHeaders });
  } catch {
    return new Response(JSON.stringify({ error: "Solicitud no válida al servicio de datos" }), { status: 400, headers: corsHeaders });
  }
});
