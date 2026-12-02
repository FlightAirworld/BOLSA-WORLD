// Edge Function: bot-positions — SOLO LECTURA, para la pestaña «Bot Telegram» de la web.
// Devuelve datos de operaciones (sin secretos ni chat id).
// (Copia de la versión ya desplegada en Supabase: lee planned_positions.)
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const H = () => ({ apikey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!}` });
const COLS = "id,symbol,status,opened_at,entry_price,units,amount_eur,currency,closed_at,exit_price,real";
const map = (p: any) => ({
  id: p.id, symbol: p.symbol, status: p.status, source: p.real ? "manual" : "sim", opened_at: p.opened_at,
  buy_price: Number(p.entry_price), units: Number(p.units), invest_eur: Number(p.amount_eur),
  currency: p.currency === "€" ? "EUR" : "USD", closed_at: p.closed_at, close_price: p.exit_price === null ? null : Number(p.exit_price),
});
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const base = `${Deno.env.get("SUPABASE_URL")}/rest/v1/planned_positions`;
  const [o, c] = await Promise.all([
    fetch(`${base}?status=eq.open&select=${COLS}&order=opened_at.desc`, { headers: H() }),
    fetch(`${base}?status=eq.closed&select=${COLS}&order=closed_at.desc&limit=15`, { headers: H() }),
  ]);
  if (!o.ok || !c.ok) return new Response(JSON.stringify({ error: "No se pudo leer la base de datos" }), { status: 500, headers: { ...CORS, "Content-Type": "application/json" } });
  const positions = [...(await o.json()), ...(await c.json())].map(map);
  return new Response(JSON.stringify({ positions }), { headers: { ...CORS, "Content-Type": "application/json" } });
});
