// Proxy de cotizaciones para la web. Público (la web no puede guardar secretos),
// pero solo sirve los símbolos de la lista blanca y cachea 5 min.
import { FX_SYMBOL, WATCH } from "../_shared/config.ts";
import { fetchMany } from "../_shared/yahoo.ts";
import { json } from "../_shared/auth.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405, CORS);
  const body = await req.json().catch(() => ({}));
  const allowed = new Set([...Object.keys(WATCH), FX_SYMBOL.key]);
  const symbols = (Array.isArray(body.symbols) ? body.symbols : []).map((s: unknown) => String(s).toUpperCase())
    .filter((s: string) => allowed.has(s)).slice(0, 12);
  if (!symbols.length) return json({ error: "Sin símbolos válidos" }, 400, CORS);
  return json({ results: await fetchMany(symbols) }, 200, CORS);
});
