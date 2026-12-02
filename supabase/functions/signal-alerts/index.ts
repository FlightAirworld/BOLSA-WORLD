// Revisión periódica (pg_cron cada 30 min). EXIGE la cabecera x-cron-secret.
// Usa tus tablas: planned_positions, signal_state y bw_config (donde está cron_secret).
import { CFG, WATCH } from "../_shared/config.ts";
import { calculateIndicators, type Signal } from "../_shared/indicators.ts";
import { confirmSignal, evaluatePosition, feePct, minInvestForFee } from "../_shared/rules.ts";
import { fetchMany } from "../_shared/yahoo.ts";
import { esc, eur, n2, pct, sendTelegram } from "../_shared/telegram.ts";
import { safeEqual, json } from "../_shared/auth.ts";
import { closePosition, getConfig, insertSimPosition, loadOpenPositions, loadSignalStates, saveSignalState, updatePosition } from "../_shared/store.ts";

let lastTest = 0;
const LABEL: Record<string, string> = { buy: "POSIBLE COMPRA", sell: "POSIBLE VENTA", hold: "MANTENER" };

Deno.serve(async (req) => {
  try {
    // --- Seguridad: sin secreto o sin cabecera correcta, no se ejecuta nada ---
    const secret = Deno.env.get("CRON_SECRET") ?? await getConfig("cron_secret");
    if (!secret) return json({ error: "CRON_SECRET no configurado" }, 500);
    if (!safeEqual(req.headers.get("x-cron-secret") ?? "", secret)) return json({ error: "No autorizado" }, 401);

    const body = await req.json().catch(() => ({}));
    if (new URL(req.url).searchParams.get("test") === "1" || body?.test) {
      if (Date.now() - lastTest < 30_000) return json({ error: "Espera 30 segundos" }, 429);
      lastTest = Date.now();
      await sendTelegram("✅ Prueba de BOLSA WORLD: el bot funciona.");
      return json({ ok: true, test: true });
    }

    const quotes = await fetchMany([...Object.keys(WATCH), "EURUSD"]);
    const eurusd = quotes.EURUSD?.ok ? quotes.EURUSD.price! : null;
    const states = await loadSignalStates();
    const openPos = await loadOpenPositions();
    const messages: string[] = [];
    const writes: Array<() => Promise<void>> = []; // se ejecutan DESPUÉS de enviar los avisos
    const report: Record<string, string> = {};

    for (const [sym, meta] of Object.entries(WATCH)) {
      const q = quotes[sym];
      if (!q?.ok || !q.values) { report[sym] = `sin datos: ${q?.error}`; continue; }
      // Indicadores SOLO con cierres completos (sin la vela a medias del día)
      const ind = calculateIndicators(q.values.map((b) => b.close));
      if (!ind) { report[sym] = "historial insuficiente"; continue; }
      const price = q.price!;
      const { state, changed } = confirmSignal(states.get(sym) ?? null, ind.signal);
      writes.push(() => saveSignalState(sym, state));
      report[sym] = `${ind.signal}→${state.confirmed}${state.pending ? ` (pendiente ${state.pending} ${state.count}/${CFG.CONFIRMATIONS})` : ""}`;

      const cur = q.currency === "USD" ? "US$" : "€";
      const mine = openPos.filter((p) => p.symbol === sym);

      // 1) Cambio de señal a COMPRA
      if (changed && state.confirmed === "buy") {
        const fp = feePct(CFG.INVEST_EUR);
        const expensive = fp > CFG.MAX_FEE_PCT;
        if (expensive && CFG.FEE_POLICY === "skip") { report[sym] += " · compra omitida por comisión"; }
        else {
          let m = `🟢 <b>POSIBLE COMPRA · ${esc(sym)}</b> (${esc(meta.name)})\nISIN: <code>${meta.isin}</code>\nPrecio: ${n2(price)} ${cur}\nRSI ${n2(ind.rsi, 1)} · MACD ${n2(ind.macd, 3)} · SMA20 ${n2(ind.sma20)}\nSeñal calculada con cierres diarios completos.`;
          if (expensive) m += `\n⚠️ La comisión (${eur(CFG.COMMISSION_EUR)}) se come el ${n2(fp, 1)} % de ${eur(CFG.INVEST_EUR)}. Recomendable ≥ ${minInvestForFee()} €.`;
          m += `\nSi compras de verdad, avísame: /compre ${sym} [importe] [precio]`;
          if (CFG.AUTO_SIM_CONSTANCIA && !mine.length && (q.currency !== "USD" || eurusd)) {
            const fx = q.currency === "USD" ? eurusd! : 1;
            const units = (CFG.INVEST_EUR * fx) / price;
            writes.push(() => insertSimPosition({ symbol: sym, price, units, investEur: CFG.INVEST_EUR, currency: cur, fx }));
            m += `\n📝 Constancia simulada: ${eur(CFG.INVEST_EUR)}.`;
          }
          messages.push(m);
        }
      }
      // 2) Cambio de señal a VENTA sin posición: aviso informativo
      if (changed && state.confirmed === "sell" && !mine.length) {
        messages.push(`🔴 <b>POSIBLE VENTA · ${esc(sym)}</b>\nISIN: <code>${meta.isin}</code>\nPrecio: ${n2(price)} ${cur}. No tienes posición registrada (usa /compre si compraste).`);
      }

      // 3) Avisos por posición: venta con ganancia, pérdidas, objetivo
      for (const pos of mine) {
        const r = evaluatePosition(pos, price, state.confirmed as Signal);
        const tag = pos.source === "sim" ? " (simulada)" : "";
        let closing = false;
        for (const ev of r.events) {
          if (ev === "sell") {
            messages.push(`🔴 <b>VENDER · ${esc(sym)}</b>${tag}\nISIN: <code>${meta.isin}</code>\nSeñal de venta confirmada. Compra ${n2(pos.buy_price)} → ahora ${n2(price)} ${cur}\nResultado neto tras comisiones: <b>${eur(r.net.eur)}</b> (${pct(r.net.pct)})\nSi vendes: /vendi ${sym} [precio]`);
            if (pos.source === "sim") closing = true; // la simulada se cierra sola; la real la cierras tú con /vendi
          } else if (ev === "loss") {
            messages.push(`ℹ️ <b>Pérdida · ${esc(sym)}</b>${tag}\nCompra ${n2(pos.buy_price)} → ahora ${n2(price)} ${cur} (${pct(r.gross)}).\nSolo informativo: la señal actual es «${LABEL[state.confirmed ?? "hold"]}». Tú decides.`);
          } else if (ev === "target") {
            messages.push(`🎯 <b>Objetivo alcanzado · ${esc(sym)}</b>${tag}\nISIN: <code>${meta.isin}</code>\n${pct(r.gross)} desde tu compra (${n2(pos.buy_price)} → ${n2(price)} ${cur}). Neto tras comisiones: ${eur(r.net.eur)}.`);
          }
        }
        if (closing) writes.push(() => closePosition(pos.id, price));
        else if (Object.keys(r.updates).length) writes.push(() => updatePosition(pos.id, r.updates));
      }
    }

    // Primero se avisa; el estado solo se guarda si el aviso salió bien (si Telegram falla, se reintenta en la próxima revisión)
    for (const m of messages) await sendTelegram(m);
    for (const w of writes) await w();
    return json({ ok: true, sent: messages.length, report });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: e instanceof Error ? e.message : "Error interno" }, 500);
  }
});
