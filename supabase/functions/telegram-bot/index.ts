// Edge Function: telegram-bot — comandos /compre /vendi /cartera /ayuda
// Seguridad: exige el secret_token del webhook (guardado en bw_config) Y que el mensaje venga de TELEGRAM_CHAT_ID.
// (Copia de la versión ya desplegada en Supabase: usa planned_positions.)
const ASSETS: Record<string, { y: string; n: string; cur: string }> = {
  AAPL: { y: "AAPL", n: "Apple", cur: "US$" }, NVDA: { y: "NVDA", n: "NVIDIA", cur: "US$" }, MSFT: { y: "MSFT", n: "Microsoft", cur: "US$" },
  SAN: { y: "SAN.MC", n: "Banco Santander", cur: "€" }, IBE: { y: "IBE.MC", n: "Iberdrola", cur: "€" }, ITX: { y: "ITX.MC", n: "Inditex", cur: "€" },
  ASML: { y: "ASML.AS", n: "ASML", cur: "€" }, SAP: { y: "SAP.DE", n: "SAP", cur: "€" }, AIR: { y: "AIR.PA", n: "Airbus", cur: "€" },
  IWDA: { y: "IWDA.AS", n: "iShares Core MSCI World", cur: "€" },
};
const INVEST_EUR = 10, FEE_EUR = 1, MAX_FEE_PCT = 5;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const nf = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });
const sgn = (n: number) => (n >= 0 ? "+" : "−") + nf.format(Math.abs(n));
const SB = () => Deno.env.get("SUPABASE_URL")!;
const KEY = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = () => ({ apikey: KEY(), Authorization: `Bearer ${KEY()}`, "Content-Type": "application/json" });

function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
async function livePrice(ySym: string): Promise<number | null> {
  for (const host of ["query1", "query2"]) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?range=5d&interval=1d&includePrePost=false`, { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (!r.ok) continue;
      const res = (await r.json())?.chart?.result?.[0];
      const p = Number(res?.meta?.regularMarketPrice);
      if (Number.isFinite(p) && p > 0) return p;
    } catch (_) { /* siguiente */ }
  }
  return null;
}
async function send(text: string) {
  const r = await fetch(`https://api.telegram.org/bot${Deno.env.get("TELEGRAM_BOT_TOKEN")}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: Deno.env.get("TELEGRAM_CHAT_ID"), text, disable_web_page_preview: true }),
  });
  if (!r.ok) throw new Error(`Telegram HTTP ${r.status}`);
}
const num = (s?: string) => { if (s === undefined) return undefined; const n = Number(s.replace(",", ".")); return Number.isFinite(n) && n > 0 ? n : NaN; };

const AYUDA = `Comandos
/compre SAN — anota una compra REAL al precio actual (${INVEST_EUR} €)
/compre SAN 25 — con importe de 25 €
/compre SAN 25 4,35 — con importe y precio (en la moneda de cotización)
/vendi SAN — cierra tu posición de SAN al precio actual
/vendi SAN 4,60 — con tu precio de venta
/cartera — tus posiciones abiertas y su resultado
Activos: ${Object.keys(ASSETS).join(", ")}`;

Deno.serve(async (req: Request) => {
  const secretRows = await (await fetch(`${SB()}/rest/v1/bw_config?key=eq.webhook_secret&select=value`, { headers: H() })).json().catch(() => []);
  const secret = secretRows?.[0]?.value, chatId = Deno.env.get("TELEGRAM_CHAT_ID");
  if (!secret || !chatId) return new Response("not configured", { status: 500 });
  if (!safeEqual(req.headers.get("x-telegram-bot-api-secret-token") ?? "", secret)) return new Response("forbidden", { status: 403 });
  const msg = (await req.json().catch(() => null))?.message;
  if (!msg?.text || String(msg.chat?.id) !== String(chatId)) return new Response("ok"); // siempre 200: Telegram no reintenta

  try {
    const parts = msg.text.trim().split(/\s+/);
    const cmd = (parts[0] || "").toLowerCase().replace(/^\//, "").replace(/@.*$/, "");
    const sym = (parts[1] || "").toUpperCase();
    const open = async (s: string) => (await (await fetch(`${SB()}/rest/v1/planned_positions?status=eq.open&symbol=eq.${encodeURIComponent(s)}&select=*`, { headers: H() })).json())?.[0];

    if (["ayuda", "help", "start"].includes(cmd)) await send(AYUDA);
    else if (cmd === "cartera" || cmd === "posiciones") {
      const rows: any[] = await (await fetch(`${SB()}/rest/v1/planned_positions?status=eq.open&select=*&order=opened_at`, { headers: H() })).json();
      if (!rows.length) { await send("No tienes posiciones abiertas."); }
      else {
        let total = 0;
        const lines = await Promise.all(rows.map(async (p) => {
          const a = ASSETS[p.symbol], price = a ? await livePrice(a.y) : null;
          if (!price) return `• ${p.symbol}: sin cotización`;
          const pct = (price / p.entry_price - 1) * 100, invest = Number(p.amount_eur), net = invest * pct / 100 - 2 * FEE_EUR;
          total += net;
          return `• ${p.symbol}${p.real ? "" : " (simulada)"}: ${nf.format(p.entry_price)} → ${nf.format(price)} ${a.cur} · ${sgn(pct)} % · neto ${sgn(net)} €`;
        }));
        await send(`Tu cartera\n${lines.join("\n")}\nNeto total tras comisiones: ${sgn(total)} €`);
      }
    } else if (cmd === "compre" || cmd === "vendi") {
      const a = ASSETS[sym];
      if (!sym) await send(`Falta el símbolo. Ejemplo: /${cmd} SAN`);
      else if (!a) await send(`No vigilo «${sym}». Disponibles: ${Object.keys(ASSETS).join(", ")}`);
      else if (cmd === "compre") {
        const invest = num(parts[2]), price0 = num(parts[3]);
        if (Number.isNaN(invest) || Number.isNaN(price0)) { await send("Importe o precio no válidos. Ejemplo: /compre SAN 20 4,35"); return new Response("ok"); }
        const price = price0 ?? await livePrice(a.y);
        const amount = invest ?? INVEST_EUR;
        const existing = await open(sym);
        if (existing?.real) { await send(`Ya tienes una compra real abierta de ${sym}. Ciérrala antes con /vendi ${sym}.`); return new Response("ok"); }
        if (!price) { await send(`No tengo cotización ahora. Indica el precio: /compre ${sym} ${amount} 4,35`); return new Response("ok"); }
        let fx = 1;
        if (a.cur !== "€") {
          const f = await livePrice("EURUSD=X");
          if (!f || f < 0.5 || f > 2) { await send("Sin tipo de cambio EUR/USD ahora; inténtalo en un minuto."); return new Response("ok"); }
          fx = f;
        }
        const row = { symbol: sym, status: "open", amount_eur: amount, entry_price: price, currency: a.cur, units: amount / (price / fx), entry_fx: fx,
          opened_at: new Date().toISOString(), real: true, exit_price: null, closed_at: null, peak_price: null, target_alerted_at: null, loss_alerted_at: null, last_loss_step: 0, sell_alerted_at: null };
        const r = existing
          ? await fetch(`${SB()}/rest/v1/planned_positions?id=eq.${existing.id}`, { method: "PATCH", headers: H(), body: JSON.stringify(row) })
          : await fetch(`${SB()}/rest/v1/planned_positions`, { method: "POST", headers: H(), body: JSON.stringify(row) });
        if (!r.ok) throw new Error(`BD HTTP ${r.status}`);
        let m = `✅ Anotada compra REAL de ${sym}: ${nf.format(amount)} € a ${nf.format(price)} ${a.cur}${existing ? " (sustituye a la constancia simulada)" : ""}.`;
        const fp = FEE_EUR / amount * 100;
        if (fp > MAX_FEE_PCT) m += `\n⚠️ La comisión (${nf.format(FEE_EUR)} €) es el ${nf.format(fp)} % del importe. Recomendable ≥ ${Math.ceil(FEE_EUR / (MAX_FEE_PCT / 100))} €.`;
        await send(m);
      } else {
        const price0 = num(parts[2]);
        if (Number.isNaN(price0)) { await send("Precio no válido. Ejemplo: /vendi SAN 4,60"); return new Response("ok"); }
        const p = await open(sym);
        if (!p) { await send(`No tienes ${sym} abierta.`); return new Response("ok"); }
        const price = price0 ?? await livePrice(a.y);
        if (!price) { await send(`No tengo cotización ahora. Indica el precio: /vendi ${sym} 4,60`); return new Response("ok"); }
        const pct = (price / p.entry_price - 1) * 100, net = Number(p.amount_eur) * pct / 100 - 2 * FEE_EUR;
        const r = await fetch(`${SB()}/rest/v1/planned_positions?id=eq.${p.id}`, { method: "PATCH", headers: H(), body: JSON.stringify({ status: "closed", exit_price: price, closed_at: new Date().toISOString() }) });
        if (!r.ok) throw new Error(`BD HTTP ${r.status}`);
        await send(`✅ Cerrada ${sym}${p.real ? "" : " (simulada)"} a ${nf.format(price)} ${a.cur} (${sgn(pct)} %).\nResultado neto tras comisiones: ${sgn(net)} €.`);
      }
    } else await send("Comando no reconocido. Escribe /ayuda");
  } catch (e) {
    console.error(e);
    try { await send("⚠️ Error procesando el comando. Inténtalo de nuevo."); } catch (_) { /* nada */ }
  }
  return new Response("ok");
});
