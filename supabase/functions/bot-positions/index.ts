// Solo lectura: posiciones del bot para mostrarlas en la web.
// Devuelve únicamente datos de operaciones (sin secretos ni chat id).
import { db } from "../_shared/db.ts";
import { json } from "../_shared/auth.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};
const COLS = "id,symbol,source,status,opened_at,buy_price,units,invest_eur,currency,closed_at,close_price";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const sb = db();
  const open = await sb.from("bw_positions").select(COLS).eq("status", "open").order("opened_at", { ascending: false });
  const closed = await sb.from("bw_positions").select(COLS).eq("status", "closed").order("closed_at", { ascending: false }).limit(15);
  if (open.error || closed.error) return json({ error: "No se pudo leer la base de datos" }, 500, CORS);
  return json({ positions: [...(open.data ?? []), ...(closed.data ?? [])] }, 200, CORS);
});
