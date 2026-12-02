// Webhook de Telegram: /compre /vendi /cartera /ayuda
// Seguridad: solo responde si llega el secret_token del webhook Y el mensaje viene de TELEGRAM_CHAT_ID.
import { CFG, WATCH } from "../_shared/config.ts";
import { feePct, minInvestForFee, netResult, parseCommand, grossPct } from "../_shared/rules.ts";
import { fetchMany } from "../_shared/yahoo.ts";
import { esc, eur, n2, pct, sendTelegram } from "../_shared/telegram.ts";
import { safeEqual } from "../_shared/auth.ts";
import { db } from "../_shared/db.ts";

const AYUDA = `<b>Comandos</b>
/compre SAN — anota una compra al precio actual (${CFG.INVEST_EUR} €)
/compre SAN 25 — con importe de 25 €
/compre SAN 25 4,35 — con importe y precio (en la moneda de cotización)
/vendi SAN — cierra tus posiciones de SAN al precio actual
/vendi SAN 4,60 — con tu precio de venta
/cartera — tus posiciones abiertas y su resultado
Activos: ${Object.keys(WATCH).join(", ")}`;

Deno.serve(async (req) => {
  const secret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET"), chatId = Deno.env.get("TELEGRAM_CHAT_ID");
  if (!secret || !chatId) return new Response("not configured", { status: 500 });
  if (!safeEqual(req.headers.get("x-telegram-bot-api-secret-token") ?? "", secret)) return new Response("forbidden", { status: 403 });

  const update = await req.json().catch(() => null);
  const msg = update?.message;
  // Siempre 200 a Telegram para que no reintente; ignoramos todo lo que no sea de tu chat.
  if (!msg?.text || String(msg.chat?.id) !== String(chatId)) return new Response("ok");

  try {
    const known = Object.keys(WATCH);
    const p = parseCommand(msg.text, known);
    const sb = db();
    if (p.cmd === "ayuda") await sendTelegram(AYUDA);
    else if (p.cmd === "error") await sendTelegram(`⚠️ ${esc(p.message)}`);
    else if (p.cmd === "cartera") {
      const { data } = await sb.from("bw_positions").select("*").eq("status", "open").order("opened_at");
      if (!data?.length) { await sendTelegram("No tienes posiciones abiertas."); }
      else {
        const q = await fetchMany([...new Set(data.map((d: any) => d.symbol))]);
        let total = 0;
        const lines = data.map((d: any) => {
          const price = q[d.symbol]?.price;
          if (!price) return `• ${esc(d.symbol)}: sin cotización`;
          const net = netResult(d.buy_price, price, d.invest_eur); total += net.eur;
          return `• <b>${esc(d.symbol)}</b>${d.source === "sim" ? " (sim.)" : ""}: ${n2(d.buy_price)} → ${n2(price)} · ${pct(grossPct(d.buy_price, price))} · neto ${eur(net.eur)}`;
        });
        await sendTelegram(`<b>Tu cartera</b>\n${lines.join("\n")}\nNeto total (tras comisiones): <b>${eur(total)}</b>`);
      }
    } else if (p.cmd === "compre") {
      const q = (await fetchMany([p.symbol, "EURUSD"]));
      const live = q[p.symbol];
      const price = p.price ?? live?.price;
      if (!price) { await sendTelegram("⚠️ No tengo cotización ahora. Indica el precio: /compre " + p.symbol + " 10 4,35"); }
      else {
        const invest = p.invest ?? CFG.INVEST_EUR, currency = live?.currency ?? "EUR";
        const fx = q.EURUSD?.price;
        if (currency === "USD" && !fx) { await sendTelegram("⚠️ Sin tipo de cambio EUR/USD ahora; inténtalo en un minuto."); }
        else {
          const units = (invest * (currency === "USD" ? fx! : 1)) / price;
          await sb.from("bw_positions").insert({ symbol: p.symbol, source: "manual", buy_price: price, units, invest_eur: invest, currency });
          let m = `✅ Anotada compra de <b>${esc(p.symbol)}</b>: ${eur(invest)} a ${n2(price)} ${currency === "USD" ? "US$" : "€"} (${n2(units, 4)} uds.).`;
          const fp = feePct(invest);
          if (fp > CFG.MAX_FEE_PCT) m += `\n⚠️ La comisión (${eur(CFG.COMMISSION_EUR)}) supone el ${n2(fp, 1)} % del importe. Recomendable ≥ ${minInvestForFee()} €.`;
          await sendTelegram(m);
        }
      }
    } else if (p.cmd === "vendi") {
      const { data } = await sb.from("bw_positions").select("*").eq("status", "open").eq("symbol", p.symbol);
      if (!data?.length) { await sendTelegram(`No tienes ${esc(p.symbol)} abierta.`); }
      else {
        const price = p.price ?? (await fetchMany([p.symbol]))[p.symbol]?.price;
        if (!price) { await sendTelegram("⚠️ No tengo cotización ahora. Indica el precio: /vendi " + p.symbol + " 4,60"); }
        else {
          let total = 0;
          for (const d of data as any[]) {
            total += netResult(d.buy_price, price, d.invest_eur).eur;
            await sb.from("bw_positions").update({ status: "closed", closed_at: new Date().toISOString(), close_price: price }).eq("id", d.id);
          }
          await sendTelegram(`✅ Cerrada ${data.length === 1 ? "la posición" : `${data.length} posiciones`} de <b>${esc(p.symbol)}</b> a ${n2(price)}.\nResultado neto tras comisiones: <b>${eur(total)}</b>.`);
        }
      }
    }
  } catch (e) {
    console.error(e);
    try { await sendTelegram("⚠️ Error procesando el comando. Inténtalo de nuevo."); } catch { /* nada */ }
  }
  return new Response("ok");
});
