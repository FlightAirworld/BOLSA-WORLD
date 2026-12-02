// signal-alerts (empaquetado en un solo archivo para desplegar). Código modular en el repo: supabase/functions/_shared + signal-alerts/index.ts

// ===== _shared/config.ts =====
// ============================================================
// CONFIGURACIÓN DEL BOT (edita aquí; es lo único que hay que tocar)
// ============================================================

const CFG = {
  INVEST_EUR: 10,            // importe por defecto de cada compra (€)
  COMMISSION_EUR: 1,         // comisión por operación (€). Trade Republic: 1 €
  MAX_FEE_PCT: 5,            // si la comisión supera este % del importe, se advierte (o se omite)
  FEE_POLICY: "warn" as "warn" | "skip", // "warn": avisa con advertencia · "skip": no avisa de compras caras
  MIN_GAIN_PCT: 0,           // ganancia NETA mínima (tras comisiones) para avisar de VENDER por señal
  TAKE_PROFIT_PCT: 30,       // aviso de "objetivo alcanzado" (ganancia bruta). 0 = desactivado
  LOSS_ALERT_PCT: 10,        // primer aviso informativo de pérdida (bruta)
  LOSS_STEP_PCT: 10,         // nuevos avisos cada X % adicional de caída (-20 %, -30 %...)
  CONFIRMATIONS: 2,          // revisiones seguidas que debe repetirse un cambio de señal
  AUTO_SIM_CONSTANCIA: false // true = al avisar de compra, anota sola una posición simulada
};

// Activos vigilados: símbolo de la web -> símbolo de Yahoo Finance
const WATCH: Record<string, { yahoo: string; name: string; isin: string }> = {
  SAN:  { yahoo: "SAN.MC",  name: "Banco Santander", isin: "ES0113900J37" },
  IBE:  { yahoo: "IBE.MC",  name: "Iberdrola", isin: "ES0144580Y14" },
  ITX:  { yahoo: "ITX.MC",  name: "Inditex", isin: "ES0148396007" },
  AAPL: { yahoo: "AAPL",    name: "Apple", isin: "US0378331005" },
  NVDA: { yahoo: "NVDA",    name: "NVIDIA", isin: "US67066G1040" },
  MSFT: { yahoo: "MSFT",    name: "Microsoft", isin: "US5949181045" },
  ASML: { yahoo: "ASML.AS", name: "ASML", isin: "NL0010273215" },
  SAP:  { yahoo: "SAP.DE",  name: "SAP", isin: "DE0007164600" },
  AIR:  { yahoo: "AIR.PA",  name: "Airbus", isin: "NL0000235190" },
  IWDA: { yahoo: "IWDA.AS", name: "iShares Core MSCI World", isin: "IE00B4L5Y983" }
};
const FX_SYMBOL = { key: "EURUSD", yahoo: "EURUSD=X" };

// ===== _shared/indicators.ts =====
// RSI(14) + MACD(12,26,9) + SMA(20). Misma lógica que la web (app.js).
// Debe recibir SOLO cierres de sesiones completas.
type Signal = "buy" | "sell" | "hold";
interface Indicators { rsi: number; macd: number; macdSignal: number; sma20: number; signal: Signal; samples: number }

function emaSeries(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const k = 2 / (period + 1), out: number[] = [];
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(prev);
  for (let i = period; i < values.length; i++) { prev = values[i] * k + prev * (1 - k); out.push(prev); }
  return out;
}

function calculateIndicators(closes: number[]): Indicators | null {
  if (!Array.isArray(closes) || closes.length < 35) return null;
  const v = closes.map(Number);
  if (v.some((x) => !Number.isFinite(x) || x <= 0)) return null;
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
  const o12 = v.length - e12.length, o26 = v.length - e26.length, start = Math.max(o12, o26);
  const macd: number[] = [];
  for (let i = start; i < v.length; i++) macd.push(e12[i - o12] - e26[i - o26]);
  const sig = emaSeries(macd, 9);
  if (!sig.length) return null;
  const macdValue = macd[macd.length - 1], signalValue = sig[sig.length - 1];
  const sma20 = v.slice(-20).reduce((a, b) => a + b, 0) / 20, price = v[v.length - 1];
  let signal: Signal = "hold";
  if (price > sma20 && macdValue > signalValue && rsi >= 50 && rsi < 70) signal = "buy";
  else if (price < sma20 && macdValue < signalValue && rsi < 50) signal = "sell";
  return { rsi, macd: macdValue, macdSignal: signalValue, sma20, signal, samples: v.length };
}

// ===== _shared/rules.ts =====
// Reglas puras (sin red ni base de datos): fáciles de probar.

const feePct = (investEur: number, fee = CFG.COMMISSION_EUR) => investEur > 0 ? (fee / investEur) * 100 : Infinity;
const minInvestForFee = (fee = CFG.COMMISSION_EUR, maxPct = CFG.MAX_FEE_PCT) => Math.ceil(fee / (maxPct / 100));

const grossPct = (buyPrice: number, price: number) => Math.round((price / buyPrice - 1) * 100 * 1e6) / 1e6; // redondeo: evita que -10 % exacto salga como -9,9999

/** Resultado neto en € y % tras comisión de compra y de venta. */
function netResult(buyPrice: number, price: number, investEur: number, fee = CFG.COMMISSION_EUR) {
  const proceeds = investEur * (price / buyPrice) - fee;
  const cost = investEur + fee;
  return { eur: proceeds - cost, pct: ((proceeds - cost) / cost) * 100 };
}

interface SignalState { confirmed: Signal | null; pending: Signal | null; count: number }
/** Un cambio de señal solo se confirma tras N revisiones seguidas. La primera vez no avisa. */
function confirmSignal(prev: SignalState | null, sig: Signal, n = CFG.CONFIRMATIONS) {
  if (!prev || !prev.confirmed) return { state: { confirmed: sig, pending: null, count: 0 } as SignalState, changed: false };
  if (sig === prev.confirmed) return { state: { confirmed: sig, pending: null, count: 0 } as SignalState, changed: false };
  const count = prev.pending === sig ? prev.count + 1 : 1;
  if (count >= n) return { state: { confirmed: sig, pending: null, count: 0 } as SignalState, changed: true };
  return { state: { confirmed: prev.confirmed, pending: sig, count } as SignalState, changed: false };
}

interface Position {
  id?: number | string; symbol: string; source: string; buy_price: number; units: number; invest_eur: number;
  sell_alerted: boolean; last_loss_step: number; target_alerted: boolean;
}
type PosEvent = "sell" | "loss" | "target";

/** Qué avisos corresponden a una posición abierta y cómo cambian sus marcas. */
function evaluatePosition(pos: Position, price: number, confirmed: Signal | null) {
  const g = grossPct(pos.buy_price, price);
  const net = netResult(pos.buy_price, price, pos.invest_eur);
  const events: PosEvent[] = [];
  const updates: Partial<Position> = {};

  if (confirmed === "sell" && !pos.sell_alerted && net.pct > CFG.MIN_GAIN_PCT) { events.push("sell"); updates.sell_alerted = true; }
  if (confirmed !== "sell" && pos.sell_alerted) updates.sell_alerted = false;

  const step = g <= -CFG.LOSS_ALERT_PCT ? 1 + Math.floor((-g - CFG.LOSS_ALERT_PCT) / CFG.LOSS_STEP_PCT) : 0;
  if (step > pos.last_loss_step) { events.push("loss"); updates.last_loss_step = step; }
  if (step === 0 && pos.last_loss_step !== 0) updates.last_loss_step = 0;

  if (CFG.TAKE_PROFIT_PCT > 0 && g >= CFG.TAKE_PROFIT_PCT && !pos.target_alerted) { events.push("target"); updates.target_alerted = true; }
  return { events, updates, gross: g, net, lossStep: step };
}

type Parsed =
  | { cmd: "compre"; symbol: string; invest?: number; price?: number }
  | { cmd: "vendi"; symbol: string; price?: number }
  | { cmd: "cartera" | "ayuda" }
  | { cmd: "error"; message: string };

const num = (s?: string) => { if (s === undefined) return undefined; const n = Number(s.replace(",", ".")); return Number.isFinite(n) && n > 0 ? n : NaN; };

function parseCommand(text: string, known: string[]): Parsed {
  const parts = text.trim().split(/\s+/);
  const cmd = (parts[0] || "").toLowerCase().replace(/^\//, "").replace(/@.*$/, "");
  if (cmd === "cartera" || cmd === "posiciones") return { cmd: "cartera" };
  if (cmd === "ayuda" || cmd === "help" || cmd === "start") return { cmd: "ayuda" };
  if (cmd === "compre" || cmd === "vendi") {
    const symbol = (parts[1] || "").toUpperCase();
    if (!symbol) return { cmd: "error", message: `Falta el símbolo. Ejemplo: /${cmd} SAN` };
    if (!known.includes(symbol)) return { cmd: "error", message: `No vigilo «${symbol}». Disponibles: ${known.join(", ")}` };
    if (cmd === "compre") {
      const invest = num(parts[2]), price = num(parts[3]);
      if (Number.isNaN(invest) || Number.isNaN(price)) return { cmd: "error", message: "Importe o precio no válidos. Ejemplo: /compre SAN 20 4,35" };
      return { cmd: "compre", symbol, invest, price };
    }
    const price = num(parts[2]);
    if (Number.isNaN(price)) return { cmd: "error", message: "Precio no válido. Ejemplo: /vendi SAN 4,60" };
    return { cmd: "vendi", symbol, price };
  }
  return { cmd: "error", message: "Comando no reconocido. Escribe /ayuda" };
}

// ===== _shared/yahoo.ts =====
// Descarga de Yahoo Finance con solo sesiones COMPLETAS para los indicadores.

interface Bar { datetime: string; close: number }
interface Quote {
  ok: boolean; error?: string; currency?: string; values?: Bar[]; // values = solo cierres completos
  price?: number; previousClose?: number; marketState?: string; partialDropped?: boolean;
}

/** Separa la vela del día en curso (incompleta) de los cierres completos. Pura: se puede probar. */
function splitClosedBars(ts: number[], closes: (number | null)[], meta: any, nowSec: number) {
  const bars: { t: number; c: number }[] = [];
  for (let i = 0; i < ts.length; i++) { const c = closes[i]; if (typeof c === "number" && Number.isFinite(c) && c > 0) bars.push({ t: ts[i], c }); }
  const off = Number(meta?.gmtoffset ?? 0), day = (t: number) => Math.floor((t + off) / 86400);
  const regEnd = Number(meta?.currentTradingPeriod?.regular?.end ?? 0);
  const last = bars[bars.length - 1];
  const partial = !!last && day(last.t) === day(nowSec) && regEnd > 0 && nowSec < regEnd;
  const closed = partial ? bars.slice(0, -1) : bars;
  return { closed, partial, live: last?.c };
}

const cache = new Map<string, { at: number; q: Quote }>();
const TTL = 5 * 60 * 1000;

async function fetchQuote(yahooSymbol: string): Promise<Quote> {
  const hit = cache.get(yahooSymbol);
  if (hit && Date.now() - hit.at < TTL) return hit.q;
  let q: Quote;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=6mo&interval=1d`;
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; BolsaWorld/2.0)", "Accept": "application/json" } });
    if (!r.ok) throw new Error(`Yahoo HTTP ${r.status}`);
    const j = await r.json();
    const res = j?.chart?.result?.[0];
    if (!res) throw new Error(j?.chart?.error?.description || "Sin datos");
    const meta = res.meta ?? {};
    const { closed, partial, live } = splitClosedBars(res.timestamp ?? [], res.indicators?.quote?.[0]?.close ?? [], meta, Date.now() / 1000);
    if (closed.length < 2) throw new Error("Historial insuficiente");
    const lastClosed = closed[closed.length - 1].c;
    const livePrice = Number(meta.regularMarketPrice);
    q = {
      ok: true,
      currency: meta.currency,
      values: closed.map((b) => ({ datetime: new Date(b.t * 1000).toISOString().slice(0, 10), close: b.c })),
      price: Number.isFinite(livePrice) && livePrice > 0 ? livePrice : (live ?? lastClosed),
      previousClose: partial ? lastClosed : closed[closed.length - 2].c,
      marketState: meta.marketState ?? meta.exchangeName,
      partialDropped: partial
    };
  } catch (e) {
    q = { ok: false, error: (e as Error).message || "Error de red" };
  }
  if (q.ok) cache.set(yahooSymbol, { at: Date.now(), q });
  return q;
}

async function fetchMany(keys: string[]): Promise<Record<string, Quote>> {
  const map: Record<string, string> = { [FX_SYMBOL.key]: FX_SYMBOL.yahoo };
  for (const [k, v] of Object.entries(WATCH)) map[k] = v.yahoo;
  const out: Record<string, Quote> = {};
  await Promise.all(keys.map(async (k) => { out[k] = map[k] ? await fetchQuote(map[k]) : { ok: false, error: "Símbolo no permitido" }; }));
  return out;
}

// ===== _shared/telegram.ts =====
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n2 = (n: number, d = 2) => n.toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = (n: number) => `${n >= 0 ? "" : "−"}${n2(Math.abs(n))} €`;
const pct = (n: number) => `${n >= 0 ? "+" : "−"}${n2(Math.abs(n))} %`;

async function sendTelegram(text: string, chatId?: string) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = chatId ?? Deno.env.get("TELEGRAM_CHAT_ID");
  if (!token || !chat) throw new Error("Faltan TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID");
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true })
  });
  if (!r.ok) throw new Error(`Telegram HTTP ${r.status}`);
}

// ===== _shared/auth.ts =====
/** Comparación en tiempo constante de dos textos. */
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...extra } });

// ===== _shared/store.ts =====
// Acceso a TUS tablas de Supabase: planned_positions, signal_state y bw_config.
// Usa la API REST con la clave de servicio (no hace falta ninguna librería).

type StoredPosition = Position & { id: string; currency: string };

// ---------- Conversión fila <-> modelo del bot (funciones puras, con pruebas) ----------
function fromRow(r: any): StoredPosition {
  return {
    id: String(r.id), symbol: r.symbol, source: r.real ? "manual" : "sim",
    buy_price: Number(r.entry_price), units: Number(r.units ?? 0), invest_eur: Number(r.amount_eur),
    currency: r.currency ?? "€",
    sell_alerted: !!r.sell_alerted_at, last_loss_step: Number(r.last_loss_step ?? 0), target_alerted: !!r.target_alerted_at
  };
}
/** Cambios del modelo del bot -> columnas de planned_positions. */
function toRowUpdate(u: Partial<Position>, nowIso = new Date().toISOString()) {
  const o: Record<string, unknown> = {};
  if (u.sell_alerted !== undefined) o.sell_alerted_at = u.sell_alerted ? nowIso : null;
  if (u.target_alerted !== undefined) o.target_alerted_at = u.target_alerted ? nowIso : null;
  if (u.last_loss_step !== undefined) o.last_loss_step = u.last_loss_step;
  return o;
}
function simRow(p: { symbol: string; price: number; units: number; investEur: number; currency: string; fx: number }) {
  return { symbol: p.symbol, status: "open", amount_eur: p.investEur, entry_price: p.price, currency: p.currency, units: p.units, entry_fx: p.fx, real: false };
}

// ---------- REST ----------
const base = () => `${Deno.env.get("SUPABASE_URL")}/rest/v1`;
const hdr = (extra: Record<string, string> = {}) => {
  const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json", ...extra };
};
async function rest(path: string, init: RequestInit & { prefer?: string } = {}) {
  const r = await fetch(`${base()}/${path}`, { ...init, headers: hdr(init.prefer ? { Prefer: init.prefer } : {}) });
  if (!r.ok) throw new Error(`BD ${path.split("?")[0]} HTTP ${r.status}`);
  return r;
}

async function getConfig(key: string): Promise<string | null> {
  const rows = await (await rest(`bw_config?key=eq.${encodeURIComponent(key)}&select=value`)).json();
  return rows?.[0]?.value ?? null;
}

async function loadSignalStates(): Promise<Map<string, SignalState>> {
  const rows: any[] = await (await rest("signal_state?select=symbol,signal,candidate,runs")).json();
  return new Map(rows.map((s) => [s.symbol, { confirmed: (s.signal ?? null) as Signal | null, pending: (s.candidate ?? null) as Signal | null, count: Number(s.runs ?? 0) }]));
}
async function saveSignalState(symbol: string, st: SignalState) {
  await rest("signal_state?on_conflict=symbol", { method: "POST", prefer: "resolution=merge-duplicates",
    body: JSON.stringify({ symbol, signal: st.confirmed, candidate: st.pending, runs: st.count, updated_at: new Date().toISOString() }) });
}

async function loadOpenPositions(): Promise<StoredPosition[]> {
  const rows: any[] = await (await rest("planned_positions?status=eq.open&select=*")).json();
  return rows.map(fromRow);
}
async function insertSimPosition(p: Parameters<typeof simRow>[0]) {
  await rest("planned_positions", { method: "POST", body: JSON.stringify(simRow(p)) });
}
async function updatePosition(id: string, u: Partial<Position>) {
  const body = toRowUpdate(u);
  if (Object.keys(body).length) await rest(`planned_positions?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
}
async function closePosition(id: string, price: number) {
  await rest(`planned_positions?id=eq.${encodeURIComponent(id)}`, { method: "PATCH",
    body: JSON.stringify({ status: "closed", exit_price: price, closed_at: new Date().toISOString(), sell_alerted_at: new Date().toISOString() }) });
}

// ===== signal-alerts/index.ts =====
// Revisión periódica (pg_cron cada 30 min). EXIGE la cabecera x-cron-secret.
// Usa tus tablas: planned_positions, signal_state y bw_config (donde está cron_secret).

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
