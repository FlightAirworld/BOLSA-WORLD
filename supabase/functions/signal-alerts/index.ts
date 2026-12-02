// Revisión periódica (pg_cron cada 30 min). EXIGE la cabecera x-cron-secret.
import { CFG, WATCH } from "../_shared/config.ts";
import { calculateIndicators, type Signal } from "../_shared/indicators.ts";
import { confirmSignal, evaluatePosition, feePct, minInvestForFee, type Position } from "../_shared/rules.ts";
import { fetchMany } from "../_shared/yahoo.ts";
import { esc, eur, n2, pct, sendTelegram } from "../_shared/telegram.ts";
import { safeEqual, json } from "../_shared/auth.ts";
import { db } from "../_shared/db.ts";

let lastTest = 0;
const LABEL: Record<string, string> = { buy: "POSIBLE COMPRA", sell: "POSIBLE VENTA", hold: "MANTENER" };

Deno.serve(async (req) => {
  // --- Seguridad: sin secreto configurado o sin cabecera correcta, no se ejecuta nada ---
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret) return json({ error: "CRON_SECRET no configurado" }, 500);
  if (!safeEqual(req.headers.get("x-cron-secret") ?? "", secret)) return json({ error: "No autorizado" }, 401);

  const url = new URL(req.url);
  if (url.searchParams.get("test") === "1") {
    if (Date.now() - lastTest < 30_000) return json({ error: "Espera 30 segundos" }, 429);
    lastTest = Date.now();
    await sendTelegram("✅ Prueba de BOLSA WORLD: el bot funciona.");
    return json({ ok: true, test: true });
  }

  const sb = db();
  const keys = [...Object.keys(WATCH), "EURUSD"];
  const quotes = await fetchMany(keys);
  const eurusd = quotes.EURUSD?.ok ? quotes.EURUSD.price! : null;

  const { data: states } = await sb.from("bw_signal_state").select("*");
  const stateMap = new Map((states ?? []).map((s: any) => [s.symbol, s]));
  const { data: openPos } = await sb.from("bw_positions").select("*").eq("status", "open");
  const messages: string[] = [];
  const report: Record<string, string> = {};

  for (const [sym, meta] of Object.entries(WATCH)) {
    const q = quotes[sym];
    if (!q?.ok || !q.values) { report[sym] = `sin datos: ${q?.error}`; continue; }
    // Indicadores SOLO con cierres completos (sin la vela a medias del día)
    const ind = calculateIndicators(q.values.map((b) => b.close));
    if (!ind) { report[sym] = "historial insuficiente"; continue; }
    const price = q.price!;
    const prev = stateMap.get(sym) as any;
    const { state, changed } = confirmSignal(prev ? { confirmed: prev.confirmed, pending: prev.pending, count: prev.pending_count } : null, ind.signal);
    await sb.from("bw_signal_state").upsert({ symbol: sym, confirmed: state.confirmed, pending: state.pending, pending_count: state.count, updated_at: new Date().toISOString() });
    report[sym] = `${ind.signal}→${state.confirmed}${state.pending ? ` (pendiente ${state.pending} ${state.count}/${CFG.CONFIRMATIONS})` : ""}`;

    const cur = q.currency === "USD" ? "US$" : "€";
    const mine = ((openPos ?? []) as any[]).filter((p) => p.symbol === sym) as (Position & { id: number })[];

    // --- 1) Cambio de señal a COMPRA ---
    if (changed && state.confirmed === "buy") {
      const fp = feePct(CFG.INVEST_EUR);
      const expensive = fp > CFG.MAX_FEE_PCT;
      if (expensive && CFG.FEE_POLICY === "skip") { report[sym] += " · compra omitida por comisión"; }
      else {
        let m = `🟢 <b>POSIBLE COMPRA · ${esc(sym)}</b> (${esc(meta.name)})\nPrecio: ${n2(price)} ${cur}\nRSI ${n2(ind.rsi, 1)} · MACD ${n2(ind.macd, 3)} · SMA20 ${n2(ind.sma20)}\nSeñal calculada con cierres diarios completos.`;
        if (expensive) m += `\n⚠️ La comisión (${eur(CFG.COMMISSION_EUR)}) se come el ${n2(fp, 1)} % de ${eur(CFG.INVEST_EUR)}. Recomendable ≥ ${minInvestForFee()} €.`;
        m += `\nSi compras de verdad, avísame: /compre ${sym} [importe] [precio]`;
        if (CFG.AUTO_SIM_CONSTANCIA && !mine.length && (q.currency !== "USD" || eurusd)) {
          const units = (CFG.INVEST_EUR * (q.currency === "USD" ? eurusd! : 1)) / price;
          await sb.from("bw_positions").insert({ symbol: sym, source: "sim", buy_price: price, units, invest_eur: CFG.INVEST_EUR, currency: q.currency ?? "EUR" });
          m += `\n📝 Constancia simulada: ${eur(CFG.INVEST_EUR)}.`;
        }
        messages.push(m);
      }
    }
    // --- 2) Cambio de señal a VENTA sin posición: aviso informativo ---
    if (changed && state.confirmed === "sell" && !mine.length) {
      messages.push(`🔴 <b>POSIBLE VENTA · ${esc(sym)}</b>\nPrecio: ${n2(price)} ${cur}. No tienes posición registrada (usa /compre si compraste).`);
    }

    // --- 3) Avisos por posición: venta con ganancia, pérdidas, objetivo ---
    for (const pos of mine) {
      const r = evaluatePosition(pos, price, state.confirmed as Signal);
      for (const ev of r.events) {
        const tag = pos.source === "sim" ? " (simulada)" : "";
        if (ev === "sell") {
          messages.push(`🔴 <b>VENDER · ${esc(sym)}</b>${tag}\nSeñal de venta confirmada. Compra ${n2(pos.buy_price)} → ahora ${n2(price)} ${cur}\nResultado neto tras comisiones: <b>${eur(r.net.eur)}</b> (${pct(r.net.pct)})\nSi vendes: /vendi ${sym} [precio]`);
          if (pos.source === "sim") { r.updates.sell_alerted = true; await sb.from("bw_positions").update({ status: "closed", closed_at: new Date().toISOString(), close_price: price }).eq("id", pos.id); continue; }
        } else if (ev === "loss") {
          messages.push(`ℹ️ <b>Pérdida · ${esc(sym)}</b>${tag}\nCompra ${n2(pos.buy_price)} → ahora ${n2(price)} ${cur} (${pct(r.gross)}).\nSolo informativo: la señal actual es «${LABEL[state.confirmed ?? "hold"]}». Tú decides.`);
        } else if (ev === "target") {
          messages.push(`🎯 <b>Objetivo alcanzado · ${esc(sym)}</b>${tag}\n${pct(r.gross)} desde tu compra (${n2(pos.buy_price)} → ${n2(price)} ${cur}). Neto tras comisiones: ${eur(r.net.eur)}.`);
        }
      }
      if (Object.keys(r.updates).length) await sb.from("bw_positions").update(r.updates).eq("id", pos.id);
    }
  }

  for (const m of messages) await sendTelegram(m);
  return json({ ok: true, sent: messages.length, report });
});
