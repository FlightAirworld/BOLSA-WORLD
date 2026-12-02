// Edge Function: signal-alerts
// Revisa las señales técnicas (RSI, MACD, SMA20) y avisa por Telegram cuando
// un activo pasa a "posible compra" o "posible venta".
// Secretos necesarios (Supabase > Edge Functions > Secrets):
//   TELEGRAM_BOT_TOKEN  -> token que da @BotFather
//   TELEGRAM_CHAT_ID    -> tu identificador de chat
// Es una señal técnica sencilla: no es una recomendación de inversión.

const ASSETS: Record<string, { y: string; n: string; cur: string; isin: string }> = {
  AAPL: { y: "AAPL", n: "Apple", cur: "US$", isin: "US0378331005" },
  NVDA: { y: "NVDA", n: "NVIDIA", cur: "US$", isin: "US67066G1040" },
  MSFT: { y: "MSFT", n: "Microsoft", cur: "US$", isin: "US5949181045" },
  SAN: { y: "SAN.MC", n: "Banco Santander", cur: "€", isin: "ES0113900J37" },
  IBE: { y: "IBE.MC", n: "Iberdrola", cur: "€", isin: "ES0144580Y14" },
  ITX: { y: "ITX.MC", n: "Inditex", cur: "€", isin: "ES0148396007" },
  ASML: { y: "ASML.AS", n: "ASML", cur: "€", isin: "NL0010273215" },
  SAP: { y: "SAP.DE", n: "SAP", cur: "€", isin: "DE0007164600" },
  AIR: { y: "AIR.PA", n: "Airbus", cur: "€", isin: "NL0000235190" },
  IWDA: { y: "IWDA.AS", n: "iShares Core MSCI World", cur: "€", isin: "IE00B4L5Y983" },
};
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CONFIRM_RUNS = 2; // la nueva señal debe verse en 2 revisiones seguidas (evita avisos falsos por ruido)
const INVEST_EUR = 10; // importe que se invertirá en cada compra (constancia en la tabla planned_positions)
const MIN_GAIN_PCT = 30; // solo se avisa de vender cuando la ganancia llega a este %; con pérdidas o menos ganancia, nunca
const FEE_EUR = 1; // comisión de Trade Republic por operación (compra y venta)
const TRAIL_PCT = 5; // tras alcanzar el objetivo, se avisa de vender si el precio cae este % desde su máximo
const nf = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });

// ---------- Indicadores (misma regla que la web) ----------
function emaSeries(values: number[], period: number) {
  if (values.length < period) return [];
  const k = 2 / (period + 1), out: number[] = [];
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(prev);
  for (let i = period; i < values.length; i++) { prev = values[i] * k + prev * (1 - k); out.push(prev); }
  return out;
}
function calculateIndicators(closes: number[]) {
  if (closes.length < 35 || closes.some((v) => !Number.isFinite(v) || v <= 0)) return null;
  const v = closes;
  const ch = v.slice(1).map((x, i) => x - v[i]);
  const gains = ch.map((x) => Math.max(x, 0)), losses = ch.map((x) => Math.max(-x, 0));
  let ag = gains.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
  let al = losses.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
  let rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = 14; i < gains.length; i++) {
    ag = (ag * 13 + gains[i]) / 14; al = (al * 13 + losses[i]) / 14;
    rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  const e12 = emaSeries(v, 12), e26 = emaSeries(v, 26);
  if (!e12.length || !e26.length) return null;
  const o12 = v.length - e12.length, o26 = v.length - e26.length, start = Math.max(o12, o26), macd: number[] = [];
  for (let i = start; i < v.length; i++) macd.push(e12[i - o12] - e26[i - o26]);
  const sig = emaSeries(macd, 9);
  if (!sig.length) return null;
  const m = macd[macd.length - 1], s = sig[sig.length - 1];
  const sma20 = v.slice(-20).reduce((a, b) => a + b, 0) / 20, price = v[v.length - 1];
  let signal: "buy" | "sell" | "hold" = "hold";
  let reason = "Los indicadores no muestran una coincidencia suficiente.";
  if (price > sma20 && m > s && rsi >= 50 && rsi < 70) { signal = "buy"; reason = "Precio sobre SMA20, MACD sobre su señal y RSI entre 50 y 70."; }
  else if (price < sma20 && m < s && rsi < 50) { signal = "sell"; reason = "Precio bajo SMA20, MACD bajo su señal y RSI inferior a 50."; }
  else if (rsi >= 70) reason = "RSI en sobrecompra; se evita una señal de compra.";
  return { rsi, price, signal, reason };
}

// ---------- Yahoo ----------
async function getCloses(ySym: string, minLen = 35): Promise<number[] | null> {
  for (const host of ["query1", "query2"]) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?range=6mo&interval=1d&includePrePost=false`,
        { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (!r.ok) continue;
      const j = await r.json();
      const res = j?.chart?.result?.[0];
      const closes: Array<number | null> = res?.indicators?.quote?.[0]?.close || [];
      const out = closes.filter((c): c is number => typeof c === "number" && Number.isFinite(c) && c > 0);
      if (out.length >= minLen) return out;
    } catch (_) { /* siguiente host */ }
  }
  return null;
}

// ---------- Base de datos (REST con la clave de servicio) ----------
const SB_URL = () => Deno.env.get("SUPABASE_URL")!;
const SB_KEY = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sbHeaders = () => ({ apikey: SB_KEY(), Authorization: `Bearer ${SB_KEY()}`, "Content-Type": "application/json" });
async function loadState(): Promise<Record<string, any>> {
  const r = await fetch(`${SB_URL()}/rest/v1/signal_state?select=*`, { headers: sbHeaders() });
  if (!r.ok) throw new Error(`Base de datos HTTP ${r.status}`);
  const rows = await r.json();
  return Object.fromEntries(rows.map((x: any) => [x.symbol, x]));
}
async function saveState(rows: any[]) {
  const r = await fetch(`${SB_URL()}/rest/v1/signal_state?on_conflict=symbol`, {
    method: "POST", headers: { ...sbHeaders(), Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(rows),
  });
  if (!r.ok) throw new Error(`No se pudo guardar el estado (HTTP ${r.status})`);
}

// ---------- Posiciones (constancia de las compras de 10 €) ----------
async function loadOpenPositions(): Promise<Record<string, any>> {
  const r = await fetch(`${SB_URL()}/rest/v1/planned_positions?status=eq.open&select=*`, { headers: sbHeaders() });
  if (!r.ok) throw new Error(`Posiciones HTTP ${r.status}`);
  const rows = await r.json();
  return Object.fromEntries(rows.map((x: any) => [x.symbol, x]));
}
async function savePositions(rows: any[]) {
  // Nuevas compras (sin id) se insertan; ventas (con id) actualizan su fila
  for (const group of [rows.filter((x) => !x.id), rows.filter((x) => x.id)]) {
    if (!group.length) continue;
    const r = await fetch(`${SB_URL()}/rest/v1/planned_positions`, {
      method: "POST", headers: { ...sbHeaders(), Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(group),
    });
    if (!r.ok) throw new Error(`No se pudo guardar la posición (HTTP ${r.status})`);
  }
}
let fxPromise: Promise<number | null> | null = null;
function getEurUsd(): Promise<number | null> {
  fxPromise ??= (async () => {
    const c = await getCloses("EURUSD=X", 2);
    const v = c?.[c.length - 1];
    return v && v > 0.5 && v < 2 ? v : null;
  })();
  return fxPromise;
}

// ---------- Telegram ----------
async function sendTelegram(text: string) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = Deno.env.get("TELEGRAM_CHAT_ID");
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(`Telegram: ${j.description || "HTTP " + r.status}`);
}
const DISCLAIMER = "⚠️ Señal técnica sencilla (RSI, MACD y media de 20 días). No es una recomendación ni tiene en cuenta noticias. El precio viene de Yahoo y puede ir con ~15 min de retraso: comprueba el precio real y las comisiones en Trade Republic antes de operar.";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

export async function handler(req: Request) {
  try {
    if (!Deno.env.get("TELEGRAM_BOT_TOKEN") || !Deno.env.get("TELEGRAM_CHAT_ID")) {
      return json({ ok: false, error: "Faltan los secretos TELEGRAM_BOT_TOKEN y TELEGRAM_CHAT_ID" });
    }
    const body = await req.json().catch(() => ({}));
    const state = await loadState();
    const positions = await loadOpenPositions();
    const posRows: any[] = [];
    const now = Date.now();

    // Freno anti-abuso: la función es pública
    const guardKey = body?.test ? "_last_test" : "_last_run";
    const minGap = body?.test ? 30_000 : 3 * 60_000;
    const last = state[guardKey]?.updated_at ? Date.parse(state[guardKey].updated_at) : 0;
    if (now - last < minGap) return json({ ok: true, skipped: "Demasiado pronto, espera un poco" });

    if (body?.test) {
      await sendTelegram("✅ BOLSA WORLD conectado. Te avisaré de las compras (10 € por operación) y de las ventas solo cuando ganes un 30 % (y te diré si conviene esperar más).\n\n" + DISCLAIMER);
      await saveState([{ symbol: guardKey, signal: "-", updated_at: new Date().toISOString() }]);
      return json({ ok: true, test: "enviado" });
    }

    const lines: string[] = [];
    const rows: any[] = [{ symbol: guardKey, signal: "-", updated_at: new Date().toISOString() }];
    const checked: Record<string, string> = {};
    await Promise.all(Object.entries(ASSETS).map(async ([sym, a]) => {
      const closes = await getCloses(a.y);
      const ind = closes ? calculateIndicators(closes) : null;
      if (!ind) return;
      checked[sym] = ind.signal;
      const prev = state[sym];
      let signal = prev?.signal, candidate: string | null = null, runs = 0, notify = false;
      if (!prev) { signal = ind.signal; notify = ind.signal !== "hold"; }
      else if (ind.signal === prev.signal) { /* sin cambios */ }
      else {
        candidate = ind.signal;
        runs = prev.candidate === ind.signal ? (prev.runs || 0) + 1 : 1;
        if (runs >= CONFIRM_RUNS) { signal = ind.signal; candidate = null; runs = 0; notify = true; }
      }
      rows.push({ symbol: sym, signal, candidate, runs, updated_at: new Date().toISOString() });
      const pos = positions[sym];
      const price = ind.price;
      const head = (t: string) => `${t} · ${sym} (${a.n})\nISIN: ${a.isin} (búscalo por el ISIN en Trade Republic)\nPrecio: ${nf.format(price)} ${a.cur} · RSI ${nf.format(ind.rsi)}`;
      if (notify && ind.signal === "buy") {
        let note = "";
        if (!pos) {
          const fx = a.cur === "€" ? 1 : await getEurUsd();
          if (fx) {
            const units = INVEST_EUR / (price / fx);
            posRows.push({ symbol: sym, status: "open", amount_eur: INVEST_EUR, entry_price: price, currency: a.cur, units, entry_fx: fx, opened_at: new Date().toISOString() });
            note = `\n📝 Constancia: inversión de ${INVEST_EUR} € (≈ ${nf.format(units)} uds.) a ${nf.format(price)} ${a.cur}. Te avisaré de vender cuando ganes un ${MIN_GAIN_PCT} % (neto ≈ +${nf.format(INVEST_EUR * MIN_GAIN_PCT / 100 - 2 * FEE_EUR)} € tras ${2 * FEE_EUR} € de comisiones).\n💸 Comisiones: comprar y vender cuesta ≈ ${nf.format(2 * FEE_EUR)} € (${nf.format(2 * FEE_EUR / INVEST_EUR * 100)} % de ${INVEST_EUR} €). Necesitas subir más de un ${nf.format(2 * FEE_EUR / INVEST_EUR * 100)} % solo para no perder.`;
          } else note = `\n⚠️ No pude obtener EUR/USD; no he registrado la compra de ${INVEST_EUR} €.`;
        }
        // Si ya hay una compra abierta en este activo, no se repite el aviso de compra (evita mensajes duplicados)
        if (!pos) lines.push(`${head("🟢 POSIBLE COMPRA")}\n${ind.reason}${note}`);
      } else if (notify && ind.signal === "hold") {
        lines.push(`${head("⚪ YA NO HAY SEÑAL (mantener)")}\n${ind.reason}`);
      }
      // Venta: solo con ganancias. Al llegar a MIN_GAIN_PCT se avisa; si la tendencia sigue al alza se deja correr
      // y se avisa de vender cuando la señal gira o el precio cae TRAIL_PCT % desde su máximo.
      if (pos) {
        const pct = (price / pos.entry_price - 1) * 100;
        const gross = INVEST_EUR * pct / 100, net = gross - 2 * FEE_EUR;
        const peak = Math.max(Number(pos.peak_price) || pos.entry_price, price);
        const txt = `Compraste a ${nf.format(pos.entry_price)} ${a.cur} → ahora ${nf.format(price)} ${a.cur}: +${nf.format(pct)} %\nGanancia ≈ +${nf.format(gross)} € brutos, ≈ +${nf.format(net)} € netos tras ${2 * FEE_EUR} € de comisiones.`;
        const nowIso = new Date().toISOString();
        const sold = { ...pos, peak_price: peak, status: "closed", exit_price: price, closed_at: nowIso };
        if (!pos.target_alerted_at) {
          if (pct >= MIN_GAIN_PCT) {
            const up = ind.signal !== "sell";
            lines.push(`${head(`🎯 +${MIN_GAIN_PCT} % ALCANZADO`)}\n${txt}\n` + (up
              ? `📈 No hay señal de venta: puedes esperar para ganar más. Te avisaré cuando la tendencia gire o caiga un ${TRAIL_PCT} % desde el máximo (${nf.format(peak)} ${a.cur}).`
              : `📉 La tendencia ya no es alcista: es buen momento para vender.`));
            posRows.push(up ? { ...pos, peak_price: peak, target_alerted_at: nowIso } : { ...sold, target_alerted_at: nowIso });
          } else if (peak > (Number(pos.peak_price) || 0)) posRows.push({ ...pos, peak_price: peak });
        } else {
          const turned = signal === "sell" && ind.signal === "sell";
          const dropped = price <= peak * (1 - TRAIL_PCT / 100);
          if ((turned || dropped) && net > 0) {
            lines.push(`${head("🔴 VENDE AHORA (la subida se frena)")}\n${txt}\nMáximo alcanzado: ${nf.format(peak)} ${a.cur}. ${turned ? ind.reason : `Ha caído un ${TRAIL_PCT} % o más desde el máximo.`}`);
            posRows.push(sold);
          } else if (peak > (Number(pos.peak_price) || 0)) posRows.push({ ...pos, peak_price: peak });
        }
      }
    }));

    if (lines.length) await sendTelegram("📊 BOLSA WORLD · señales\n\n" + lines.join("\n\n") + "\n\n" + DISCLAIMER);
    await savePositions(posRows);
    await saveState(rows); // solo se guarda si el aviso salió bien
    return json({ ok: true, checked, notified: lines.length, positions_changed: posRows.length });
  } catch (e) {
    return json({ ok: false, error: e instanceof Error ? e.message : "Error interno" }, 500);
  }
}
Deno.serve(handler);
