// Edge Function: kraken-autobuy — compra única por moneda tras una caída fuerte (dip_pct, configurable) y ventas automáticas en Kraken.
// - Universo: monedas con par XXXEUR online en Kraken (sin stablecoins, divisas ni las monedas excluidas).
// - Solo compra monedas con volumen diario >= min_volume_eur, empezando por las de mayor volumen.
// - Compra UNA sola vez por moneda (cada 30 días) cuando el precio cae dip_pct % desde su máximo de 30 días (kraken_autobuy_config.dip_pct; por defecto 20).
// - STOP DE COMPRA (buy_trail_pct, configurable; 0 = desactivado, compra nada más caer): al caer dip_pct % la moneda se marca en kraken_buy_watch y se sigue su mínimo.
//   Compra cuando sube buy_trail_pct % desde ese mínimo, o cuando el precio vuelve a subir por encima del nivel de caída. Una moneda marcada más de 3 días sin comprar se descarta.
//   Con buy_trail_pct > 0 el modo ligero (sell_only, cada 5 min) también vigila las monedas marcadas y puede comprar (sin compras periódicas).
// - Vigila lotes del bot y compras manuales importadas de Kraken; aplica el mismo sell_pct % a ambos.
// - STOP DE PÉRDIDAS (stop_loss_pct, configurable; 0 = desactivado): vende el lote
//   cuando cae stop_loss_pct % bajo su precio de compra y lleva al menos
//   stop_loss_min_days días abierto. Avisa por Telegram como STOP DE PÉRDIDAS.
// - STOP DINÁMICO (trail_pct, configurable en kraken_autobuy_config): al superar el objetivo de venta NO vende de inmediato; guarda el máximo
//   (peak_price) y sigue aguantando mientras sube. Vende cuando el precio baja trail_pct % desde ese máximo, o si vuelve
//   a caer hasta el objetivo. trail_pct = 0 → vende al llegar al objetivo (comportamiento anterior).
// - OBJETIVO PARA LAS GRANDES (large_cap_sell_pct, configurable; 0 = desactivado):
//   BTC y ETH venden a ese porcentaje en vez del sell_pct general, porque se
//   mueven despacio y el +15 % tarda meses en llegar.
// - DCA (dca_eur, configurable; 0 = desactivado): compra periódica solo en ETH
//   cada dca_interval_days días (desde el 20-12-2026; antes BTC y ETH, hasta que
//   Tony vendió su Bitcoin y pidió parar el DCA de BTC). Antes se aplicaba a
//   todas las monedas líquidas.
//   No importa operaciones manuales, no compra (salvo el stop de compra si está activo) y no actualiza máximos de 30 días. Pensado para correr cada 5 minutos.
// - Detecta VENTAS MANUALES hechas en Kraken: cierra los lotes abiertos de esa moneda (FIFO), calcula ganancia/pérdida real y avisa por Telegram.
// - Nunca cancela ni retira. Solo llama a Balance y AddOrder (buy / sell).
// - Avisa por Telegram de cada compra y venta con el saldo actual, y de errores / falta de saldo.
// - Guarda un informe de cada ejecución en kraken_autobuy_runs y envía un resumen diario (body {"daily_summary": true}).
// - La ejecuta un cron con la cabecera x-cron-secret (o el propietario con su JWT). Desplegar con verify_jwt=false.
// - Secrets: KRAKEN_TRADE_KEY, KRAKEN_TRADE_SECRET, AUTOBUY_CRON_SECRET, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
// - Topes en código: aunque la base de datos diga otra cosa, nunca se superan.
// - Nota: las compras por caída se siguen registrando con la regla "dip20" por compatibilidad, aunque dip_pct sea otro valor.
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const KRAKEN = "https://api.kraken.com";
const HARD_MAX_ORDER_EUR = 25, HARD_MAX_DAY_EUR = 50, HARD_MAX_MONTH_EUR = 500; // tope mensual subido de 300 a 500 € (dic 2026, a petición de Tony)
const DIP_BUY_PCT_DEFAULT = 20; // caída por defecto (%) desde el máximo de 30 días; se configura con dip_pct
const DIP_COOLDOWN_DAYS = 30; // una sola compra por moneda en este periodo
const WATCH_EXPIRE_MS = 3 * 86400000; // una moneda marcada (stop de compra) que supera el nivel de caída pasados 3 días se descarta sin comprar
const BUY_GUARD_MS = 150000; // con stop de compra activo, no vuelve a comprar un par si ya hay una compra suya registrada en los últimos 150 s
const NO_BUY_PAIRS = new Set(["PEPEEUR", "TRUMPEUR", "PUMPEUR", "VIRTUALEUR", "PAXGEUR"]); // nunca se compran (sí se venden si ya hay lotes)
const REFRESH_PER_RUN = 35, REFRESH_PER_PING = 70; // pares cuyo máximo de 30 días se actualiza por ejecución (1 llamada/seg a Kraken)
const MAX_SPREAD = 0.03; // no compra si el diferencial compra/venta supera el 3 %
const ESTIMATED_SELL_FEE_RATE = 0.004; // 0,4 % estimado; la tarifa y el deslizamiento reales pueden variar
const EXCLUDED_BASES = new Set(["ZUSD", "ZGBP", "ZCAD", "ZJPY", "ZAUD", "AUD", "CHF", "DAI", "PYUSD", "TUSD", "FDUSD", "RLUSD", "AUSD", "XUSD"]);
const STOCK_MIN_VOLUME_EUR = 200; // volumen mínimo diario (€) para acciones tokenizadas: se usa el menor entre este y min_volume_eur de la configuración
const INCLUDE_TOKENIZED_STOCKS = false; // Solo criptomonedas; xStocks desactivado
const SELL_GUARD_MS = 150000; // no vuelve a vender un par si ya hay una venta suya registrada en los últimos 150 s (evita ventas dobles entre ejecuciones)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const SB = Deno.env.get("SUPABASE_URL")!, SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) },
  });

const tgEsc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = (n: number, d = 2) => n.toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
async function notify(text: string): Promise<boolean> {
  try {
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = Deno.env.get("TELEGRAM_CHAT_ID");
    if (!token || !chat) return false;
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true }),
    });
    return r.ok;
  } catch { return false; /* un fallo de Telegram nunca debe afectar a las órdenes */ }
}

// Informe de cada ejecución (para el resumen diario y la web). Nunca debe afectar a las órdenes.
async function saveRun(r: { ok: boolean; universe?: number; liquid?: number; actions: any[]; error?: string }) {
  try {
    const buys = r.actions.filter((a) => a.result === "enviada" && a.rule !== "sell");
    const sells = r.actions.filter((a) => a.result === "enviada" && a.rule === "sell");
    const skipped: Record<string, number> = {};
    for (const a of r.actions) if (a.skipped) { const k = a.rule === "sell" ? `Venta: ${a.skipped}` : String(a.skipped); skipped[k] = (skipped[k] ?? 0) + 1; }
    const dipPairs = [...new Set(r.actions.filter((a) => a.rule && a.rule !== "sell").map((a) => a.pair))];
    await rest("kraken_autobuy_runs", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        ok: r.ok, universe: r.universe ?? null, liquid: r.liquid ?? null, in_dip: dipPairs.length,
        bought: buys.length, bought_eur: buys.reduce((s, a) => s + (Number(a.eur) || 0), 0),
        sold: sells.length, sold_eur: sells.reduce((s, a) => s + ((Number(a.volume) * Number(a.price)) || 0), 0),
        errors: r.actions.filter((a) => a.error).length, skipped, dip_pairs: dipPairs.slice(0, 100),
        error: r.error ?? null, actions: r.actions.slice(0, 300),
      }),
    });
  } catch { /* sin efecto sobre las órdenes */ }
}

// Resumen de las últimas 24 h por Telegram.
async function dailySummary() {
  const since = new Date(Date.now() - 86400000).toISOString();
  const runsRaw = await (await rest(`kraken_autobuy_runs?run_at=gte.${since}&select=*&order=run_at.asc`)).json();
  const logsRaw = await (await rest(`kraken_autobuy_log?created_at=gte.${since}&select=*&order=created_at.asc`)).json();
  const R: any[] = Array.isArray(runsRaw) ? runsRaw : [], L: any[] = Array.isArray(logsRaw) ? logsRaw : [];
  const failRuns = R.filter((r) => !r.ok).length;
  const liquid = R.length ? Math.max(...R.map((r) => Number(r.liquid) || 0)) : 0;
  const skipped: Record<string, number> = {};
  for (const r of R) for (const [k, v] of Object.entries<any>(r.skipped ?? {})) skipped[k] = (skipped[k] ?? 0) + Number(v);
  const dip = new Set<string>(); for (const r of R) for (const p of (Array.isArray(r.dip_pairs) ? r.dip_pairs : [])) dip.add(String(p));
  const buys = L.filter((l) => l.status === "ok" && ["dca", "dip", "dip10", "dip20", "dip30"].includes(l.rule));
  const sells = L.filter((l) => l.status === "ok" && l.rule === "sell");
  const manual = L.filter((l) => l.status === "ok" && l.rule === "manual");
  const errs = L.filter((l) => l.status === "error");
  const tier = (r: string) => r === "dip10" ? "−10%" : r === "dip20" ? "caída" : r === "dip30" ? "−30%" : r === "dca" ? "periódica" : "caída";
  const sum = (a: any[]) => a.reduce((s, l) => s + (Number(l.eur) || 0), 0);
  const lines: string[] = ["📊 <b>Resumen diario · Bot Kraken</b> (últimas 24 h)"];
  if (!R.length) lines.push("⚠️ No hay informes de ejecución en las últimas 24 h.");
  else lines.push(`Ejecuciones: ${R.length}${failRuns ? ` (${failRuns} con error)` : ""} · Monedas vigiladas: ${liquid}`);
  lines.push(`📉 Con caída para comprar: ${dip.size}${dip.size ? ` (${tgEsc([...dip].slice(0, 10).join(", "))}${dip.size > 10 ? "…" : ""})` : ""}`);
  lines.push(`🟢 Compras: ${buys.length}${buys.length ? ` · ${fmt(sum(buys))} €` : ""}`);
  for (const b of buys.slice(0, 10)) lines.push(`   • ${tgEsc(b.pair)} ${fmt(Number(b.eur))} € (${tier(b.rule)})`);
  lines.push(`🔵 Ventas: ${sells.length}${sells.length ? ` · ${fmt(sum(sells))} €` : ""}`);
  for (const s of sells.slice(0, 10)) lines.push(`   • ${tgEsc(s.pair)} ${fmt(Number(s.eur))} €`);
  if (manual.length) lines.push(`✋ Compras manuales detectadas: ${manual.length} · ${fmt(sum(manual))} €`);
  const sk = Object.entries(skipped).sort((a, b) => b[1] - a[1]);
  lines.push(`⏭️ Descartadas: ${sk.reduce((s, [, v]) => s + v, 0)}`);
  for (const [k, v] of sk.slice(0, 8)) lines.push(`   • ${tgEsc(k)}: ${v}`);
  lines.push(`🔴 Errores: ${errs.length}`);
  for (const e of errs.slice(0, 5)) lines.push(`   • ${tgEsc(String(e.pair))}: ${tgEsc(String(e.note ?? "").slice(0, 80))}`);
  const telegram = await notify(lines.join("\n"));
  return { ok: true, daily_summary: true, telegram, runs: R.length, buys: buys.length, sells: sells.length };
}

function same(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function isOwner(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "", Authorization: `Bearer ${token}` } });
  if (!r.ok) return false;
  const u = await r.json();
  return u?.id === OWNER_UID && String(u?.email ?? "").toLowerCase() === OWNER_EMAIL;
}

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const bytesToB64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
async function krakenPrivate(path: string, key: string, secret: string, params: Record<string, string> = {}) {
  const nonce = (BigInt(Date.now()) * 1000n).toString();
  const body = new URLSearchParams({ nonce, ...params }).toString();
  const sha = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(nonce + body)));
  const pb = new TextEncoder().encode(path);
  const msg = new Uint8Array(pb.length + sha.length); msg.set(pb); msg.set(sha, pb.length);
  const k = await crypto.subtle.importKey("raw", b64ToBytes(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const sign = bytesToB64(await crypto.subtle.sign("HMAC", k, msg));
  const r = await fetch(KRAKEN + path, {
    method: "POST",
    headers: { "API-Key": key, "API-Sign": sign, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const j = await r.json();
  if (j.error?.length) throw new Error(j.error.join(", "));
  return j.result;
}
const pub = async (path: string) => {
  const j = await (await fetch(KRAKEN + path)).json();
  if (j.error?.length) throw new Error(j.error.join(", "));
  return j.result;
};

// XXBT -> XBT, XETH -> ETH, ZEUR -> EUR, DOT.S -> DOT
const isXStock = (base: string) => /^[A-Z0-9]{1,10}x$/.test(base);
function normalize(asset: string): string {
  let a = asset.replace(/\.(S|M|F|B|P|T)$/i, "");
  if (a.length === 4 && (a[0] === "X" || a[0] === "Z") && !/[a-z]/.test(a)) a = a.slice(1);
  if (a === "ETH2") a = "ETH";
  return a;
}

Deno.serve(async (req: Request) => {
  const cronOk = same(req.headers.get("x-cron-secret") ?? "", Deno.env.get("AUTOBUY_CRON_SECRET") ?? "");
  if (!cronOk && !(await isOwner(req))) return json({ error: "No autorizado" }, 401);

  const key = Deno.env.get("KRAKEN_TRADE_KEY"), secret = Deno.env.get("KRAKEN_TRADE_SECRET");
  if (!key || !secret) return json({ error: "Faltan KRAKEN_TRADE_KEY / KRAKEN_TRADE_SECRET" }, 500);

  let body: any = {};
  try { body = await req.json(); } catch { /* sin cuerpo */ }
  const ping = body?.ping === true;
  const sellOnly = body?.sell_only === true;
  if (body?.daily_summary === true) {
    try { return json(await dailySummary()); }
    catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
  }

  const cfgRes = await rest("kraken_autobuy_config?id=eq.1&select=*");
  const cfg = (await cfgRes.json())?.[0];
  if (!cfg) return json({ error: "Falta la configuración (ejecuta la migración SQL)" }, 500);
  if (!cfg.enabled && !ping) return json({ skipped: "Pausado" });

  const now = Date.now(), day = 86400000;
  const maxOrder = Math.min(Number(cfg.max_order_eur) || 0, HARD_MAX_ORDER_EUR);
  const maxDay = Math.min(Number(cfg.max_day_eur) || 0, HARD_MAX_DAY_EUR);
  const maxMonth = Math.min(Number(cfg.max_month_eur) || 0, HARD_MAX_MONTH_EUR);
  const reserve = Number(cfg.min_reserve_eur) || 0;
  const dcaDays = Math.min(Math.max(Number(cfg.dca_interval_days) || 7, 1), 30);
  const sellPct = Math.min(Math.max(Number(cfg.sell_pct) || 0, 0), 500); // 0 = no vende
  // VENTA PARCIAL (partial_sell_pct, configurable; 0 o 100 = vende el lote entero):
  // al alcanzar el objetivo se vende solo ese % del volumen y el resto sigue
  // abierto, aguantando mientras sube con el stop dinámico. Así una subida fuerte
  // no se corta del todo en el primer +15 %: se asegura parte y se deja correr
  // el resto. No se aplica a las ventas por stop de pérdidas (esas son enteras).
  const partialSellPct = Math.min(Math.max(Number(cfg.partial_sell_pct) || 0, 0), 100);
  // OBJETIVO PARA LAS GRANDES: BTC y ETH se mueven despacio y un +15 % puede tardar
  // meses. Si large_cap_sell_pct > 0, esas dos venden antes, a ese porcentaje.
  // 0 = desactivado, usan el sell_pct general.
  const largeCapSellPct = Math.min(Math.max(Number(cfg.large_cap_sell_pct) || 0, 0), 500);
  const LARGE_CAP_PAIRS = new Set(["XBTEUR", "ETHEUR"]);
  // STOP DE PÉRDIDAS: 0 = desactivado. Si > 0, vende el lote cuando el precio cae
  // stop_loss_pct % bajo su precio de compra y lleva al menos stop_loss_min_days días
  // abierto. Así una moneda muerta no se queda para siempre en cartera.
  const stopLossPct = Math.min(Math.max(Number(cfg.stop_loss_pct) || 0, 0), 90);
  const stopLossMinDays = Math.min(Math.max(Number(cfg.stop_loss_min_days) || 7, 0), 365);
  const trailPct = Math.min(Math.max(Number(cfg.trail_pct) || 0, 0), 50); // stop dinámico: 0 = vende al llegar al objetivo
  const buyTrail = Math.min(Math.max(Number(cfg.buy_trail_pct) || 0, 0), 20); // stop de compra: 0 = compra nada más caer dip_pct %
  const dipPct = Math.min(Math.max(Number(cfg.dip_pct) || DIP_BUY_PCT_DEFAULT, 5), 70); // caída (%) desde el máximo de 30 días para comprar
  const minVol = Math.max(Number(cfg.min_volume_eur) || 0, 0);
  // xStocks: límites y umbrales independientes en USD.
  const stockEnabled = cfg.stock_enabled === true;
  const stockMaxOrderUsd = Math.min(Number(cfg.stock_max_order_usd) || 5, 5);
  const stockMaxDayUsd = Math.min(Number(cfg.stock_max_day_usd) || 15, 15);
  const stockMaxMonthUsd = Math.min(Number(cfg.stock_max_month_usd) || 20, 20);
  const stockDipUsd = Math.min(Number(cfg.stock_dip_usd) || 5, stockMaxOrderUsd);
  const stockSellPct = Math.min(Math.max(Number(cfg.stock_sell_pct) || 15, 0), 500);
  const stockMinReserveUsd = Math.max(Number(cfg.stock_min_reserve_usd) || 0, 0);

  const actions: any[] = [];
  const cache = new Map<string, any>();
  let runUniverse: number | undefined, runLiquid: number | undefined;
  try {
    const bal0 = await krakenPrivate("/0/private/Balance", key, secret);

    // Pares válidos: solo contra EUR, en línea, criptomonedas (sin stablecoins, divisas ni acciones tokenizadas).
    const allPairs = await pub("/0/public/AssetPairs");
    const meta = new Map<string, any>();
    for (const [k, p] of Object.entries<any>(allPairs)) {
      if (p.quote !== "ZEUR" || p.status !== "online" || k.endsWith(".d")) continue;
      const base = String(p.base);
      if (EXCLUDED_BASES.has(base) || /^(USD|EUR)[A-Z0-9]{0,2}$/.test(base) || (/[a-z]/.test(base) && !isXStock(base))) continue;
      meta.set(p.altname, { key: k, ...p });
    }
    // Acciones / ETF tokenizados (xStocks): misma lógica que las criptomonedas, solo pares en EUR.
    const tokInfo = { total: 0, eur: 0, usd: 0, other_quote: 0, error: null as string | null };
    if (INCLUDE_TOKENIZED_STOCKS) {
      try {
        const tokPairs = await pub("/0/public/AssetPairs?aclass_base=tokenized_asset");
        const tokList: { k: string; p: any; q: string }[] = [];
        for (const [k, p] of Object.entries<any>(tokPairs)) {
          if (p.status !== "online" || k.endsWith(".d")) continue;
          tokInfo.total++;
          const q = p.quote === "ZEUR" || p.quote === "EUR" ? "EUR" : p.quote === "ZUSD" || p.quote === "USD" ? "USD" : null;
          if (!q) { tokInfo.other_quote++; continue; }
          tokList.push({ k, p, q });
        }
        const eurBases = new Set(tokList.filter((x) => x.q === "EUR").map((x) => x.p.base));
        for (const { k, p, q } of tokList) {
          if (q === "USD" && eurBases.has(p.base)) continue;
          if (q === "EUR") tokInfo.eur++; else tokInfo.usd++;
          meta.set(p.altname, { key: k, ...p, tok: true, qc: q });
        }
      } catch (e) { tokInfo.error = String((e as Error).message || e).slice(0, 200); }
    }
    const tickers: Record<string, any> = await pub("/0/public/Ticker");
    if (INCLUDE_TOKENIZED_STOCKS) {
      try { Object.assign(tickers, await pub("/0/public/Ticker?asset_class=tokenized_asset")); }
      catch (e) { tokInfo.error = tokInfo.error ?? String((e as Error).message || e).slice(0, 200); }
    }
    const tickOf = (m: any) => tickers[m.key] ?? tickers[m.altname] ?? (m.wsname ? tickers[m.wsname] : undefined);
    const fx = Number((tickers["ZEURZUSD"] ?? tickers["EURUSD"])?.c?.[0]) || 0;
    if (!(fx > 0)) {
      for (const [a, m] of [...meta]) if (m.qc === "USD") meta.delete(a);
      if (tokInfo.usd) tokInfo.error = tokInfo.error ?? "Sin cotización EUR/USD: acciones en USD desactivadas";
    }
    const toEur = (m: any, x: number) => (m.qc === "USD" && fx > 0 ? x / fx : x);
    const haveOf = (bal: Record<string, any>, m: any) =>
      m.tok ? Number(bal[m.base] ?? 0) + Number(bal[`${m.base}.T`] ?? 0) : Number(bal[m.base] ?? 0);

    // Saldo actual (EUR y valor total aproximado de la cuenta) para los avisos.
    async function snapshot() {
      const bal = await krakenPrivate("/0/private/Balance", key!, secret!);
      const eurBal = Number(bal.ZEUR ?? bal.EUR ?? 0);
      let total = eurBal;
      const totals = new Map<string, number>();
      for (const [asset, v] of Object.entries<any>(bal)) {
        const amt = Number(v); if (!(amt > 1e-8)) continue;
        const n = normalize(asset); if (n === "EUR") continue;
        totals.set(n, (totals.get(n) ?? 0) + amt);
      }
      for (const [n, amt] of totals) {
        const m = meta.get(`${n}EUR`) ?? meta.get(`${n}USD`); const px = m ? toEur(m, Number(tickOf(m)?.c?.[0])) : 0;
        if (px > 0) total += amt * px;
      }
      const usdBal = Number(bal.ZUSD ?? bal.USD ?? 0);
      if (fx > 0) total += usdBal / fx;
      return { eur: eurBal, usd: usdBal, total, bal };
    }
    const saldoTxt = (s: { eur: number; total: number }) => `\n💰 Saldo EUR: <b>${fmt(s.eur)} €</b> · Valor total cuenta: <b>${fmt(s.total)} €</b>`;

    // Caché de máximos de 30 días (se refresca poco a poco para respetar el límite de la API).
    const cacheRows: any[] = await (await rest("kraken_high30?select=*")).json();
    for (const r of Array.isArray(cacheRows) ? cacheRows : []) cache.set(r.pair, r);
    const eurVol = (t: any) => Number(t?.v?.[1] ?? 0) * Number(t?.p?.[1] ?? t?.c?.[0] ?? 0);
    const volOf = (m: any) => toEur(m, eurVol(tickOf(m)));
    // Pares bloqueados (kraken_blocked_pairs): no se compran durante 30 días desde
    // su bloqueo. La tabla existía pero el bot nunca la consultaba: XDC llevaba
    // bloqueada desde el 8 de diciembre sin que eso impidiera reintentarlo.
    const blockedRaw: any[] = await (await rest("kraken_blocked_pairs?select=pair,blocked_at")).json();
    const blocked = new Set<string>();
    for (const r of Array.isArray(blockedRaw) ? blockedRaw : []) {
      if (r?.pair && Date.parse(r.blocked_at ?? 0) > now - 30 * day) blocked.add(String(r.pair));
    }
    // Monedas candidatas a compra: volumen suficiente, diferencial bajo y no excluidas; ordenadas de mayor a menor volumen.
    const liquid = [...meta.values()].filter((m) => {
      const t = tickOf(m); if (!t) return false;
      if (NO_BUY_PAIRS.has(m.altname)) return false;
      if (blocked.has(m.altname)) return false;
      const ask = Number(t.a?.[0]), bid = Number(t.b?.[0]);
      return (!m.tok || stockEnabled) && volOf(m) >= (m.tok ? Math.min(minVol, STOCK_MIN_VOLUME_EUR) : minVol) && ask > 0 && bid > 0 && (ask - bid) / ask <= MAX_SPREAD;
    }).sort((a, b) => volOf(b) - volOf(a));
    runUniverse = meta.size; runLiquid = liquid.length;

    if (ping) {
      const s = await snapshot();
      await refreshCache(liquid, REFRESH_PER_PING);
      const ok = await notify(`✅ <b>Bot Kraken en modo REAL</b>\nMonedas vigiladas: ${liquid.length} (volumen ≥ ${fmt(minVol, 0)} €/día)\nCompra única de ${fmt(Math.min(Number(cfg.dip_eur) || 0, maxOrder))} € al −${dipPct}% del máximo de 30 días${buyTrail > 0 ? ` con stop de compra +${buyTrail}% desde el mínimo` : ""} (una vez cada ${DIP_COOLDOWN_DAYS} días por moneda, primero las más grandes) · venta +${sellPct}%${trailPct > 0 ? ` con stop dinámico −${trailPct}% desde el máximo` : ""}${saldoTxt(s)}`);
      return json({ ok: true, ping: true, telegram: ok, enabled: !!cfg.enabled, universe: meta.size, liquid: liquid.length, pairs: liquid.map((m) => m.altname), cached: cache.size, eur: s.eur, total: s.total });
    }

    const logRes = await rest(`kraken_autobuy_log?created_at=gte.${new Date(now - 62 * day).toISOString()}&status=in.(ok,pending)&select=*`);
    const log: any[] = await logRes.json();
    const t = new Date(now), monthStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1), dayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
    let spentDay = 0, spentMonth = 0, spentStockDayUsd = 0, spentStockMonthUsd = 0;
    for (const l of log) {
      if (l.rule === "sell" || l.rule === "manual") continue;
      const ts = Date.parse(l.created_at), eurSpent = Number(l.eur) || 0;
      const stockLog = !!meta.get(l.pair)?.tok;
      if (stockLog) {
        const usdSpent = eurSpent * fx;
        if (ts >= dayStart) spentStockDayUsd += usdSpent;
        if (ts >= monthStart) spentStockMonthUsd += usdSpent;
      } else {
        if (ts >= dayStart) spentDay += eurSpent;
        if (ts >= monthStart) spentMonth += eurSpent;
      }
    }
    let eurBalance = Number(bal0.ZEUR ?? bal0.EUR ?? 0);
    let usdBalance = Number(bal0.ZUSD ?? bal0.USD ?? 0);
    const errRows = await (await rest(`kraken_autobuy_log?status=eq.error&rule=in.(dca,dip,dip10,dip20,dip30)&created_at=gte.${new Date(now - day).toISOString()}&select=pair`)).json();
    const errPairs = new Set<string>((Array.isArray(errRows) ? errRows : []).map((r: any) => r.pair));
    // Ventas manuales candidatas (se rellenan al leer TradesHistory y Ledgers; se procesan después de importar las compras).
    const sellCands: { key: string; order: string; pair: string; time: number; vol: number; proceeds: number; fee: number }[] = [];
    // Importa compras manuales recientes de Kraken. Requiere permiso "Query Closed Orders & Trades" y "Query ledger entries".
    // En modo ligero (sell_only) se omite entera: así no se consultan TradesHistory ni Ledgers cada 5 minutos.
    let manualSync: any = { imported: 0, checked: 0, buy_trades: 0, already_known: 0, bot_trades: 0, unmatched_pair: 0, skipped_invalid: 0, error: null, pairs: [] as string[] };
    if (!sellOnly) try {
      const manualRows = await (await rest("kraken_autobuy_log?rule=eq.manual&select=txid,external_trade_id")).json();
      const knownManual = new Set<string>();
      for (const r of Array.isArray(manualRows) ? manualRows : []) {
        if (r.txid) knownManual.add(String(r.txid));
        if (r.external_trade_id) knownManual.add(String(r.external_trade_id));
      }
      const botRows = await (await rest("kraken_autobuy_log?rule=in.(dca,dip,dip10,dip20,dip30)&select=txid")).json();
      const botOrderIds = new Set<string>();
      for (const l of Array.isArray(botRows) ? botRows : []) for (const id of String(l.txid ?? "").split(",")) if (id) botOrderIds.add(id);
      const seenOrderIds = new Set<string>(botOrderIds);
      const start = String(Math.floor((now - 365 * day) / 1000));
      for (let page = 0; page < 10; page++) {
        const hist = await krakenPrivate("/0/private/TradesHistory", key, secret, { type: "all", start, ofs: String(page * 50) });
        const trades = hist?.trades ?? {};
        const entries = Object.entries<any>(trades);
        manualSync.checked += entries.length;
        for (const [tradeId, tr] of entries) {
          seenOrderIds.add(tradeId);
          if (String(tr.type).toLowerCase() === "sell") {
            // Venta (del bot o manual): se decide más abajo si es manual comparando con lo ya registrado.
            const sm = [...meta.values()].find((x: any) => x.key === tr.pair || x.altname === tr.pair);
            if (sm && !sm.tok && sm.quote === "ZEUR" && Number(tr.vol) > 0 && Number(tr.cost) > 0)
              sellCands.push({ key: tradeId, order: String(tr.ordertxid ?? ""), pair: String(sm.altname), time: Number(tr.time), vol: Number(tr.vol), proceeds: Number(tr.cost), fee: Math.abs(Number(tr.fee ?? 0)) });
            continue;
          }
          if (String(tr.type).toLowerCase() !== "buy") continue;
          manualSync.buy_trades++;
          if (tr.ordertxid) seenOrderIds.add(String(tr.ordertxid));
          if (knownManual.has(tradeId)) { manualSync.already_known++; continue; }
          if (botOrderIds.has(String(tr.ordertxid ?? ""))) { manualSync.bot_trades++; continue; }
          const m = [...meta.values()].find((x: any) => x.key === tr.pair || x.altname === tr.pair);
          if (!m || m.tok || m.quote !== "ZEUR") {
            manualSync.unmatched_pair++;
            if (manualSync.pairs.length < 20) manualSync.pairs.push(String(tr.pair ?? "sin-par"));
            continue;
          }
          const price = Number(tr.price), volume = Number(tr.vol);
          const cost = Number(tr.cost), fee = Number(tr.fee ?? 0);
          if (!(price > 0) || !(volume > 0) || !(cost > 0)) { manualSync.skipped_invalid++; continue; }
          const ins = await rest("kraken_autobuy_log", {
            method: "POST",
            body: JSON.stringify({
              pair: m.altname, rule: "manual", eur: cost + fee, price, volume,
              status: "ok", txid: tradeId, external_trade_id: tradeId,
              created_at: new Date(Number(tr.time) * 1000).toISOString(),
              note: "Compra manual importada de Kraken; ordertxid=" + String(tr.ordertxid ?? "")
            })
          });
          if (!ins.ok) throw new Error("No se pudo registrar la compra manual en Supabase: " + (await ins.text()).slice(0, 180));
          knownManual.add(tradeId);
          manualSync.imported++;
          const targetPrice = price * (1 + sellPct / 100) / (1 - ESTIMATED_SELL_FEE_RATE);
          await notify(`🟢 <b>COMPRA MANUAL DETECTADA EN KRAKEN</b>\n${tgEsc(m.altname)}\nImporte: <b>${fmt(cost + fee)} €</b> · Cantidad: ${fmt(volume, 8)}\nPrecio de compra: ${fmt(price, price < 1 ? 8 : 4)} €\nObjetivo aproximado de venta: <b>${fmt(targetPrice, targetPrice < 1 ? 8 : 4)} €</b> (+${sellPct}% neto estimado tras comisión de venta)`);
        }
        const total = Number(hist?.count ?? 0);
        if (entries.length < 50 || (page + 1) * 50 >= total) break;
        await sleep(1100);
      }

      // Respaldo para compras hechas con el botón Comprar/Buy de Kraken (aparecen en Ledgers).
      manualSync.ledger_checked = 0;
      manualSync.ledger_imported = 0;
      manualSync.ledger_types = {} as Record<string, number>;
      manualSync.ledger_unmatched = [] as any[];
      const ledgerGroups = new Map<string, any[]>();
      for (let page = 0; page < 10; page++) {
        const ledgerResult = await krakenPrivate("/0/private/Ledgers", key, secret, {
          type: "all", start, ofs: String(page * 50)
        });
        const ledgerEntries = Object.entries<any>(ledgerResult?.ledger ?? {});
        manualSync.ledger_checked += ledgerEntries.length;
        for (const [ledgerId, entry] of ledgerEntries) {
          const lt = String(entry.type ?? "").toLowerCase();
          manualSync.ledger_types[lt] = (manualSync.ledger_types[lt] ?? 0) + 1;
          if (lt !== "trade" && lt !== "spend" && lt !== "receive") continue;
          const ref = String(entry.refid ?? "");
          if (!ref) continue;
          if (!ledgerGroups.has(ref)) ledgerGroups.set(ref, []);
          ledgerGroups.get(ref)!.push({ id: ledgerId, ...entry });
        }
        const total = Number(ledgerResult?.count ?? 0);
        if (ledgerEntries.length < 50 || (page + 1) * 50 >= total) break;
        await sleep(1100);
      }

      const openRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip30,manual)&volume=not.is.null&select=pair,volume&limit=5000")).json();
      const openVol = new Map<string, number>();
      for (const l of Array.isArray(openRaw) ? openRaw : []) openVol.set(l.pair, (openVol.get(l.pair) ?? 0) + Number(l.volume));
      const freeVol = new Map<string, number>();

      const groups = [...ledgerGroups.entries()].map(([refid, entries]) => ({ refid, entries, time: Math.max(...entries.map((x: any) => Number(x.time) || 0)) }))
        .sort((a, b) => b.time - a.time);
      for (const { refid, entries, time } of groups) {
        if (seenOrderIds.has(refid) || knownManual.has(refid) || knownManual.has("ledger:" + refid)) continue;
        const eurEntry = entries.find((x) => normalize(String(x.asset ?? "")) === "EUR" && Number(x.amount) < 0);
        const cryptoEntry = entries.find((x) => {
          const n = normalize(String(x.asset ?? ""));
          return n !== "EUR" && n !== "USD" && Number(x.amount) > 0;
        });
        if (!eurEntry || !cryptoEntry) {
          // ¿Es una venta hecha con el botón Vender/Convertir de Kraken? (sale cripto, entra EUR)
          const eurIn = entries.find((x) => normalize(String(x.asset ?? "")) === "EUR" && Number(x.amount) > 0);
          const cryptoOut = entries.find((x) => {
            const n = normalize(String(x.asset ?? ""));
            return n !== "EUR" && n !== "USD" && Number(x.amount) < 0;
          });
          if (eurIn && cryptoOut) {
            const sm = meta.get(`${normalize(String(cryptoOut.asset))}EUR`);
            const sVol = Math.abs(Number(cryptoOut.amount)) + Math.abs(Number(cryptoOut.fee ?? 0));
            if (sm && !sm.tok && sm.quote === "ZEUR" && sVol > 0 && Number(eurIn.amount) > 0)
              sellCands.push({ key: refid, order: "", pair: String(sm.altname), time, vol: sVol, proceeds: Number(eurIn.amount), fee: Math.abs(Number(eurIn.fee ?? 0)) });
            continue;
          }
          if (manualSync.ledger_unmatched.length < 5) manualSync.ledger_unmatched.push({ types: entries.map((x) => x.type), assets: entries.map((x) => x.asset), amounts: entries.map((x) => x.amount) });
          continue;
        }
        const base = normalize(String(cryptoEntry.asset));
        const pairMeta = meta.get(`${base}EUR`);
        if (!pairMeta || pairMeta.tok || pairMeta.quote !== "ZEUR") { manualSync.unmatched_pair++; if (manualSync.pairs.length < 20) manualSync.pairs.push(base + "EUR"); continue; }
        const cost = Math.abs(Number(eurEntry.amount)) + Math.abs(Number(eurEntry.fee ?? 0));
        const volume = Number(cryptoEntry.amount) - Math.abs(Number(cryptoEntry.fee ?? 0));
        if (!(cost > 0) || !(volume > 0)) { manualSync.skipped_invalid++; continue; }
        const pair = String(pairMeta.altname);
        if (!freeVol.has(pair)) freeVol.set(pair, Math.max(0, haveOf(bal0, pairMeta) - (openVol.get(pair) ?? 0)));
        const room = freeVol.get(pair)!;
        if (!(room > 1e-8)) { manualSync.skipped_sold = (manualSync.skipped_sold ?? 0) + 1; continue; }
        const take = Math.min(volume, room), ratio = take / volume;
        freeVol.set(pair, room - take);
        const importCost = cost * ratio, price = cost / volume;
        const ins = await rest("kraken_autobuy_log", {
          method: "POST",
          body: JSON.stringify({
            pair, rule: "manual", eur: importCost, price, volume: take,
            status: "ok", txid: refid, external_trade_id: "ledger:" + refid,
            created_at: new Date(time * 1000).toISOString(),
            note: "Compra manual importada desde Ledgers de Kraken (" + String(cryptoEntry.type) + ")"
          })
        });
        if (!ins.ok) throw new Error("No se pudo registrar la compra desde Ledgers: " + (await ins.text()).slice(0, 180));
        knownManual.add(refid);
        manualSync.imported++;
        manualSync.ledger_imported++;
        const targetPrice = price * (1 + sellPct / 100) / (1 - ESTIMATED_SELL_FEE_RATE);
        await notify(`🟢 <b>COMPRA MANUAL DETECTADA EN KRAKEN</b>\n${tgEsc(pair)}\nImporte: <b>${fmt(importCost)} €</b> · Cantidad: ${fmt(take, 8)}\nPrecio de compra: ${fmt(price, price < 1 ? 8 : 2)} €\nObjetivo aproximado de venta: <b>${fmt(targetPrice, targetPrice < 1 ? 8 : 2)} €</b> (+${sellPct}% neto estimado tras comisión de venta)`);
      }
    } catch (e) {
      manualSync.error = String((e as Error).message || e).slice(0, 240);
    }

    // ---- VENTAS MANUALES: cierra lotes abiertos (el más antiguo primero), calcula ganancia/pérdida real y avisa ----
    // Solo se cierran lotes comprados ANTES de la venta; las ventas de monedas sin lotes registrados se ignoran.
    // Las ventas del bot ya están registradas (sell_txid / txid de la orden) y no se vuelven a contar.
    const manualSellSync: any = { candidates: sellCands.length, imported: 0, closed_lots: 0, already_known: 0, no_lots: 0, error: null as string | null };
    try {
      if (sellCands.length) {
        const kRows = await (await rest("kraken_autobuy_log?or=(rule.eq.sell,sold.eq.true)&select=rule,txid,sell_txid,external_trade_id&limit=5000")).json();
        const knownSell = new Set<string>();
        for (const r of Array.isArray(kRows) ? kRows : []) {
          if (r.rule === "sell") for (const id of String(r.txid ?? "").split(",")) if (id) knownSell.add(id);
          for (const id of String(r.sell_txid ?? "").split(",")) if (id) knownSell.add(id);
          if (r.external_trade_id && String(r.external_trade_id).startsWith("sell:")) knownSell.add(String(r.external_trade_id).slice(5));
        }
        const openLotsRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip30,manual)&volume=not.is.null&select=*&order=created_at.asc&limit=5000")).json();
        let openLots: any[] = Array.isArray(openLotsRaw) ? openLotsRaw : [];
        const ok = (r: Response, what: string) => { if (!r.ok) throw new Error(what); return r; };
        for (const s of sellCands.sort((a, b) => a.time - b.time)) {
          if (knownSell.has(s.key) || (s.order && knownSell.has(s.order))) { manualSellSync.already_known++; continue; }
          const pairLots = openLots.filter((l) => l.pair === s.pair && Number(l.volume) > 1e-12 && Date.parse(l.created_at) <= s.time * 1000 + 120000)
            .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
          if (!pairLots.length) { manualSellSync.no_lots++; continue; }
          const netPrice = (s.proceeds - s.fee) / s.vol;
          const sellAt = new Date(s.time * 1000).toISOString();
          let remaining = s.vol, closedVol = 0, closedCost = 0, lotsClosed = 0;
          for (const l of pairLots) {
            if (remaining <= 1e-9) break;
            const lv = Number(l.volume), le = Number(l.eur);
            let take = Math.min(remaining, lv);
            const full = lv - take <= Math.max(1e-9, lv * 0.002);
            if (full) take = lv;
            const costPart = le * (take / lv);
            if (full) {
              ok(await rest(`kraken_autobuy_log?id=eq.${l.id}`, { method: "PATCH", body: JSON.stringify({ sold: true, sold_at: sellAt, sell_price: netPrice, sell_txid: s.key }) }), "No se pudo cerrar el lote " + l.id);
              openLots = openLots.filter((x) => x.id !== l.id);
            } else {
              // Venta parcial: el lote original conserva lo que queda y se crea otra fila con la parte vendida.
              ok(await rest(`kraken_autobuy_log?id=eq.${l.id}`, { method: "PATCH", body: JSON.stringify({ volume: lv - take, eur: le - costPart }) }), "No se pudo dividir el lote " + l.id);
              ok(await rest("kraken_autobuy_log", {
                method: "POST", headers: { Prefer: "return=minimal" },
                body: JSON.stringify({
                  pair: l.pair, rule: l.rule, eur: costPart, price: l.price, volume: take, status: "ok", txid: l.txid, external_trade_id: null,
                  created_at: l.created_at, note: l.note, reference_high: l.reference_high ?? null,
                  sold: true, sold_at: sellAt, sell_price: netPrice, sell_txid: s.key,
                }),
              }), "No se pudo registrar la parte vendida del lote " + l.id);
              l.volume = lv - take; l.eur = le - costPart;
            }
            remaining -= take; closedVol += take; closedCost += costPart; lotsClosed++;
          }
          if (!(closedVol > 0)) { manualSellSync.no_lots++; continue; }
          // Fila de venta (igual que las ventas del bot) para que quede registrada y no se cuente dos veces.
          ok(await rest("kraken_autobuy_log", {
            method: "POST", headers: { Prefer: "return=minimal" },
            body: JSON.stringify({
              pair: s.pair, rule: "sell", eur: closedVol * netPrice, price: netPrice, volume: closedVol, status: "ok",
              txid: s.key, external_trade_id: "sell:" + s.key, created_at: sellAt, note: "Venta manual importada de Kraken",
            }),
          }), "No se pudo registrar la venta manual");
          knownSell.add(s.key);
          manualSellSync.imported++; manualSellSync.closed_lots += lotsClosed;
          const proceedsNet = closedVol * netPrice, profit = proceedsNet - closedCost;
          const extra = remaining > 1e-8 ? `\nℹ️ ${fmt(remaining, 8)} de lo vendido no correspondía a compras registradas por el bot.` : "";
          await notify(`🔵 <b>VENTA MANUAL DETECTADA EN KRAKEN</b>\n${tgEsc(s.pair)}: ${fmt(closedVol, 8)} a ${fmt(netPrice, netPrice < 1 ? 8 : 4)} €\nCoste de los lotes: ${fmt(closedCost)} € · Ingreso neto: ${fmt(proceedsNet)} €\n${profit >= 0 ? "✅ Beneficio" : "🔻 Pérdida"}: <b>${profit >= 0 ? "+" : "−"}${fmt(Math.abs(profit))} €</b>${extra}`);
        }
      }
    } catch (e) {
      manualSellSync.error = String((e as Error).message || e).slice(0, 240);
    }

    const lotsRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip30,manual)&volume=not.is.null&select=*")).json();
    const lots: any[] = Array.isArray(lotsRaw) ? lotsRaw : [];

    if (body?.sync_only === true) {
      return json({ ok: true, sync_only: true, buy_candidates: liquid.map((m) => m.altname), manual_sync: manualSync, manual_sell_sync: manualSellSync,
        open_lots: lots.length, manual_open_lots: lots.filter((l) => l.rule === "manual").length,
        sell_target_pct: sellPct, estimated_sell_fee_pct: ESTIMATED_SELL_FEE_RATE * 100 });
    }

    // ---- VENTAS: lotes que ya suben sell_pct % (cualquier par, aunque ya no sea candidato a compra) ----
    // Con stop dinámico (trail_pct > 0): al superar el objetivo se guarda el máximo (peak_price) y se aguanta mientras sube;
    // se vende cuando el precio baja trail_pct % desde ese máximo, o si vuelve a caer hasta el objetivo tras haberlo superado.
    if (sellPct > 0 || stockSellPct > 0) {
      for (const pair of [...new Set(lots.map((l) => l.pair))]) {
        try {
          const m = meta.get(pair); if (!m) { actions.push({ pair, rule: "sell", skipped: "Par no disponible" }); continue; }
          const ticker = tickOf(m);
          const price = Number(ticker?.b?.[0] ?? ticker?.c?.[0]);
          if (!(price > 0)) continue;
          const targetSellPct = m.tok ? stockSellPct : (LARGE_CAP_PAIRS.has(pair) && largeCapSellPct > 0 ? largeCapSellPct : sellPct);
          const targetOf = (l: any) => (Number(l.eur) / Number(l.volume)) * (1 + targetSellPct / 100) / (1 - ESTIMATED_SELL_FEE_RATE);
          const candidates: any[] = [];
          let holding = 0, holdPeak = 0;
          if (targetSellPct > 0) {
            for (const l of lots.filter((x) => x.pair === pair && Number(x.volume) > 0 && Number(x.eur) > 0)) {
              const target = targetOf(l), storedPeak = Number(l.peak_price) || 0;
              if (price >= target) {
                if (!(trailPct > 0)) { candidates.push(l); continue; }
                const peak = Math.max(storedPeak, price);
                if (peak > storedPeak) {
                  l.peak_price = peak;
                  await rest(`kraken_autobuy_log?id=eq.${l.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ peak_price: peak }) });
                }
                if (price <= peak * (1 - trailPct / 100)) candidates.push(l);
                else { holding++; holdPeak = Math.max(holdPeak, peak); }
              } else if (trailPct > 0 && storedPeak >= target) {
                candidates.push(l); // ya superó el objetivo y ha vuelto a caer hasta él: asegura la ganancia
              } else if (stopLossPct > 0) {
                // STOP DE PÉRDIDAS: vende el lote si cae stopLossPct % bajo su precio de
                // compra y lleva al menos stopLossMinDays días abierto (para no vender una
                // compra por caída que sigue bajando nada más entrar).
                const buyPrice = Number(l.eur) / Number(l.volume);
                const ageDays = (now - Date.parse(l.created_at)) / day;
                if (price <= buyPrice * (1 - stopLossPct / 100) && ageDays >= stopLossMinDays) {
                  (l as any)._stop = true;
                  candidates.push(l);
                }
              }
            }
            candidates.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
          }
          if (!candidates.length) {
            if (holding) actions.push({ pair, rule: "sell", skipped: `Aguantando: sigue subiendo (stop dinámico −${trailPct} %, máx ${holdPeak})` });
            continue;
          }
          const dec = Number(m.lot_decimals ?? 8), min = Number(m.ordermin ?? 0), f = 10 ** dec;
          const have = haveOf(bal0, m);
          const ready: any[] = [];
          let selectedVolume = 0;
          for (const lot of candidates) {
            const lotVolume = Number(lot.volume);
            if (selectedVolume + lotVolume <= have + 1e-12) {
              ready.push(lot);
              selectedVolume += lotVolume;
            }
          }
          // Si el saldo no cubre ni un lote completo, se vende lo que haya cuando
          // lo que falta es poco (p. ej. la comisión de la compra se cobró en la
          // moneda y el apunte quedó un poco por encima del saldo real). Si falta
          // mucho, se mantiene el bloqueo: puede ser una venta manual o staking
          // y no se vende a ciegas. El lote se marca vendido entero: lo que falta
          // no está en Kraken.
          let shortfallEur = 0;
          if (!ready.length) {
            const first = candidates[0];
            const shortVol = Number(first.volume) - have;
            shortfallEur = shortVol * price;
            if (!(have > 0) || shortfallEur > 0.5) { actions.push({ pair, rule: "sell", skipped: "Saldo insuficiente para cubrir un lote completo" }); continue; }
            ready.push(first);
          }
          const want = shortfallEur > 0 ? have : ready.reduce((sum, l) => sum + Number(l.volume), 0);
          const fullVol = Math.floor(want * f) / f;
          // Kraken solo acepta el volumen con lot_decimals decimales (p. ej. NIGHT: 5).
          // Si el lote está apuntado con más decimales, se redondea hacia abajo y se
          // vende igual: el resto es polvo que vale menos de 0,01 € y no puede venderse
          // solo (mínimo de Kraken). Solo se mantiene el bloqueo si el resto vale más.
          const dustEur = (want - fullVol) * price;
          if (!(fullVol > 0) || dustEur > 0.01) { actions.push({ pair, rule: "sell", skipped: "Volumen no ajustable a la precisión de Kraken" }); continue; }
          // Venta parcial: se vende partialSellPct % del volumen, empezando por los
          // lotes más antiguos; el último lote puede quedar partido (se reduce su
          // volumen y su coste y sigue abierto). Las ventas por stop son enteras.
          let vol = fullVol;
          let cost = ready.reduce((sum, l) => sum + Number(l.eur), 0);
          let fullySold: any[] = ready;
          let splitLot: any = null, splitVol = 0;
          const isStopSale = ready.some((l: any) => l._stop);
          if (partialSellPct > 0 && partialSellPct < 100 && !isStopSale) {
            vol = Math.floor(want * (partialSellPct / 100) * f) / f;
            if (!(vol > 0)) { actions.push({ pair, rule: "sell", skipped: "Venta parcial demasiado pequeña" }); continue; }
            let remaining = vol; cost = 0; fullySold = [];
            for (const l of ready) {
              if (remaining <= 0) break;
              const lv = Number(l.volume), bp = Number(l.eur) / lv;
              if (lv <= remaining + 1e-12) { fullySold.push(l); cost += Number(l.eur); remaining -= lv; }
              else { splitLot = l; splitVol = remaining; cost += remaining * bp; remaining = 0; }
            }
          }
          if (vol < min) { actions.push({ pair, rule: "sell", skipped: "Por debajo del mínimo de Kraken" }); continue; }
          // Protección contra ventas dobles: si ya hay una venta de este par registrada hace menos de SELL_GUARD_MS (p. ej. de otra ejecución solapada), no se repite.
          const recentSell = await (await rest(`kraken_autobuy_log?pair=eq.${pair}&rule=eq.sell&status=in.(pending,ok)&created_at=gte.${new Date(Date.now() - SELL_GUARD_MS).toISOString()}&select=id&limit=1`)).json();
          if (Array.isArray(recentSell) && recentSell.length) { actions.push({ pair, rule: "sell", skipped: "Venta reciente en curso" }); continue; }
          const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: "sell", eur: toEur(m, vol * price), price, volume: vol, status: "pending" }) });
          const id = (await ins.json())?.[0]?.id;
          const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
          // Candado: igual que en las compras, el control previo puede pasarlo
          // otra ejecución solapada; la fila "pending" ya insertada es la
          // reclamación y gana la registrada antes (id menor).
          if (id != null) {
            const dupSell = await (await rest(`kraken_autobuy_log?pair=eq.${pair}&rule=eq.sell&status=in.(pending,ok)&created_at=gte.${new Date(Date.now() - SELL_GUARD_MS).toISOString()}&id=lt.${id}&select=id&limit=1`)).json();
            if (Array.isArray(dupSell) && dupSell.length) {
              await patch({ status: "error", note: "Venta duplicada: otra ejecución ya vende este par" });
              actions.push({ pair, rule: "sell", skipped: "Venta duplicada (otra ejecución)" });
              continue;
            }
          }
          try {
            const res = await krakenPrivate("/0/private/AddOrder", key, secret, { pair, type: "sell", ordertype: "market", volume: vol.toFixed(dec), ...(m.tok ? { asset_class: "tokenized_asset" } : {}) });
            const txid = res?.txid?.join(",") ?? null;
            await patch({ status: "ok", txid, note: res?.descr?.order ?? null });
            if (splitLot) {
              // El lote partido sigue abierto con lo que queda (mismo precio de compra).
              const remVol = Number(splitLot.volume) - splitVol, remEur = Number(splitLot.eur) - splitVol * (Number(splitLot.eur) / Number(splitLot.volume));
              await rest(`kraken_autobuy_log?id=eq.${splitLot.id}`, { method: "PATCH", body: JSON.stringify({ volume: remVol, eur: remEur }) });
              splitLot.volume = remVol; splitLot.eur = remEur;
            }
            await rest(`kraken_autobuy_log?id=in.(${fullySold.map((l) => l.id).join(",")})`, {
              method: "PATCH", body: JSON.stringify({ sold: true, sold_at: new Date().toISOString(), sell_price: price, sell_txid: txid }),
            });
            for (const l of fullySold) lots.splice(lots.indexOf(l), 1);
            const stopCount = ready.filter((l: any) => l._stop).length;
            if (stopCount > 0) {
              // La moneda acaba de saltar el stop de pérdidas: se bloquea 30 días
              // para no recomprarla mientras sigue cayendo (lista kraken_blocked_pairs).
              await rest("kraken_blocked_pairs", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ pair, reason: `Stop de pérdidas −${stopLossPct}% (auto)`, blocked_at: new Date().toISOString() }) });
              blocked.add(pair);
            }
            actions.push({ pair, rule: "sell", volume: vol, price, result: "enviada", ...(dustEur > 0 ? { dust_eur: Number(dustEur.toFixed(6)) } : {}), ...(shortfallEur > 0 ? { shortfall_eur: Number(shortfallEur.toFixed(6)) } : {}), ...(stopCount ? { stop_loss: true, stop_lots: stopCount } : {}) });
            await sleep(1500);
            const s = await snapshot().catch(() => null);
            if (s) { eurBalance = s.eur; usdBalance = s.usd; }
            const peakSeen = Math.max(0, ...ready.map((l) => Number(l.peak_price) || 0));
            const trailTxt = trailPct > 0 && peakSeen > 0 ? ` · máximo alcanzado ${fmt(peakSeen, peakSeen < 1 ? 5 : 2)} ${m.qc === "USD" ? "$" : "€"} (stop dinámico −${trailPct}%)` : "";
            const stopTxt = stopCount ? `🛑 <b>STOP DE PÉRDIDAS −${stopLossPct}%</b> (${stopCount} de ${ready.length} lotes) · ${tgEsc(pair)} bloqueada 30 días\n` : "";
            const partialTxt = (partialSellPct > 0 && partialSellPct < 100 && !isStopSale) ? ` · venta parcial ${partialSellPct}% (${fmt(vol, 6)} de ${fmt(want, 6)})` : "";
            const shortTxt = shortfallEur > 0 ? ` · saldo corto: faltaban ${fmt(shortfallEur)} € del lote, se vendió lo que había` : "";
            await notify(`${stopCount ? "🔴" : "🔵"} <b>VENTA Kraken</b>\n${stopTxt}${tgEsc(pair)}: ${fmt(vol, 6)} a ${fmt(price, price < 1 ? 5 : 2)} ${m.qc === "USD" ? "$" : "€"} (+${targetSellPct}% sobre la compra)${trailTxt}${partialTxt}${shortTxt}\nCoste de los lotes: ${fmt(cost)} € · Ingreso aprox.: ${fmt(toEur(m, vol * price))} € · Beneficio aprox.: ${fmt(toEur(m, vol * price) - cost)} €${s ? saldoTxt(s) : ""}`);
          } catch (e) {
            await patch({ status: "error", note: String((e as Error).message).slice(0, 300) });
            actions.push({ pair, rule: "sell", error: String((e as Error).message) });
            await notify(`🔴 <b>Error Kraken</b> (venta ${tgEsc(pair)})\n${tgEsc(String((e as Error).message).slice(0, 200))}`);
          }
        } catch (e) {
          actions.push({ pair, rule: "sell", error: String((e as Error).message || e) });
        }
      }
    }

    // Modo ligero: aquí termina (salvo que el stop de compra esté activo). Solo guarda informe si hubo una venta o un error (así no llena la tabla de informes cada 5 minutos).
    if (sellOnly && !(buyTrail > 0)) {
      if (actions.some((a) => a.result === "enviada" || a.error)) await saveRun({ ok: true, universe: meta.size, liquid: liquid.length, actions });
      return json({ ok: true, sell_only: true, open_lots: lots.length, trail_pct: trailPct, actions });
    }

    // Stop de compra: monedas marcadas (han caído dip_pct % y esperan el rebote). Solo se carga si buy_trail_pct > 0.
    const watch = new Map<string, any>();
    if (buyTrail > 0) {
      const wr = await (await rest("kraken_buy_watch?select=*")).json();
      for (const r of Array.isArray(wr) ? wr : []) watch.set(r.pair, r);
    }

    // ---- COMPRAS: una sola compra por moneda al caer dip_pct % desde su máximo de 30 días (primero las de mayor volumen) ----
    const ordered = liquid;
    let tokHalt = false;
    for (const m of ordered) {
      const pair = m.altname as string;
      if (m.tok && tokHalt) continue;
      try {
        const tick = tickOf(m);
        const price = Number(tick?.c?.[0]);
        if (!(price > 0)) continue;
        const last = (rule: string) => Math.max(0, ...log.filter((l) => l.pair === pair && l.rule === rule).map((l) => Date.parse(l.created_at)));

        const todo: { rule: string; eur: number }[] = [];
        // DCA solo en ETH (desde el 20-12-2026, a petición de Tony: vendió su BTC
        // y no quiere más compras semanales de Bitcoin; antes era BTC y ETH).
        // La compra periódica se aplicaba a TODAS las monedas líquidas cada
        // dca_interval_days, lo que agotaba el tope mensual en decenas de
        // monedas pequeñas. Limitado primero a las dos grandes (v39) y ahora
        // solo a ETH.
        const DCA_PAIRS = new Set(["ETHEUR"]);
        if (!sellOnly && !m.tok && DCA_PAIRS.has(pair) && Number(cfg.dca_eur) > 0 && now - last("dca") >= dcaDays * day) todo.push({ rule: "dca", eur: Number(cfg.dca_eur) });
        const activeDipEur = m.tok ? (stockDipUsd / fx) : Number(cfg.dip_eur);
        const highRow = cache.get(pair);
        if (activeDipEur > 0 && highRow) {
          const high = Math.max(Number(highRow.high), Number(tick?.h?.[1]) || 0);
          // Cualquier compra por caída anterior (incluidos los tramos antiguos) bloquea la moneda durante 30 días.
          const lastDip = Math.max(last("dip"), last("dip10"), last("dip20"), last("dip30"));
          // RECOMPRA: aunque pasen los 30 días, no se vuelve a comprar la moneda hasta
          // que caiga otro dipPct % desde el precio de la última compra por caída.
          // (Esta regla existía en la versión desplegada antes y no estaba en el código
          // de GitHub; se restaura aquí para no perderla.)
          const lastDipBuy = log.filter((l) => l.pair === pair && ["dip", "dip10", "dip20", "dip30"].includes(l.rule)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
          const lastDipPrice = lastDipBuy ? Number(lastDipBuy.price) || 0 : 0;
          if (now - lastDip >= DIP_COOLDOWN_DAYS * day) {
            if (lastDipPrice > 0 && price > lastDipPrice * (1 - dipPct / 100)) {
              actions.push({ pair, rule: "dip20", skipped: `Recompra: espera caer −${dipPct} % desde su última compra` });
            } else {
              const trigger = high * (1 - dipPct / 100);
            if (buyTrail > 0) {
              // Stop de compra: marca la moneda al caer, sigue su mínimo y compra al rebotar buyTrail % o al recuperar el nivel de caída.
              const w = watch.get(pair);
              if (price <= trigger) {
                const low = w ? Math.min(Number(w.low), price) : price;
                if (!w || low < Number(w.low)) {
                  const nw = { pair, low, armed_at: w?.armed_at ?? new Date(now).toISOString(), updated_at: new Date(now).toISOString() };
                  await rest("kraken_buy_watch", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(nw) });
                  watch.set(pair, nw);
                }
                if (price >= low * (1 + buyTrail / 100)) todo.push({ rule: "dip20", eur: activeDipEur });
                else actions.push({ pair, rule: "dip20", skipped: "Vigilando: esperando rebote" });
              } else if (w) {
                // El precio ha vuelto por encima del nivel de caída: rebote confirmado → compra (salvo marca muy antigua).
                if (now - Date.parse(w.armed_at) <= WATCH_EXPIRE_MS) todo.push({ rule: "dip20", eur: activeDipEur });
                else {
                  await rest(`kraken_buy_watch?pair=eq.${pair}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
                  watch.delete(pair);
                }
              }
            } else if (price <= trigger) {
              todo.push({ rule: "dip20", eur: activeDipEur });
            }
            }
          }
        }

        for (const a of todo) {
          // Antes solo se bloqueaban las acciones tokenizadas con error reciente.
          // Las criptos con error (p. ej. XDC: "trading restricted for ES") reintentaban
          // en cada ejecución porque los errores no cuentan para el cooldown de compra.
          if (errPairs.has(pair)) { actions.push({ pair, rule: a.rule, skipped: "Error reciente (24 h)" }); continue; }
          const isStock = !!m.tok;
          const eur = Math.floor(Math.min(a.eur, isStock ? stockMaxOrderUsd / fx : maxOrder) * 100) / 100;
          const isUsd = m.qc === "USD";
          const q = isUsd ? Math.floor(eur * fx * 100) / 100 : eur;
          const stockOrderUsd = eur * fx;
          const costmin = Number(m.costmin ?? 0), ordermin = Number(m.ordermin ?? 0);
          const why = eur < 1 ? "Importe demasiado bajo"
            : q < costmin || q / price < ordermin ? "Por debajo del mínimo de Kraken"
            : isStock && spentStockDayUsd + stockOrderUsd > stockMaxDayUsd ? "Tope diario xStocks (USD)"
            : isStock && spentStockMonthUsd + stockOrderUsd > stockMaxMonthUsd ? "Tope mensual xStocks (USD)"
            : !isStock && spentDay + eur > maxDay ? "Tope diario cripto"
            : !isStock && spentMonth + eur > maxMonth ? "Tope mensual cripto"
            : isUsd ? (usdBalance - q < 0 || (isStock && usdBalance - q < stockMinReserveUsd) ? "Saldo en USD insuficiente o por debajo de reserva" : null)
            : eurBalance - eur < reserve ? "Saldo por debajo de la reserva" : null;
          if (why) {
            actions.push({ pair, rule: a.rule, skipped: why });
            if (why === "Saldo por debajo de la reserva") {
              const since = new Date(now - day).toISOString();
              const prev = await (await rest(`kraken_autobuy_log?status=eq.sin_saldo&created_at=gte.${since}&select=id&limit=1`)).json();
              if (Array.isArray(prev) && !prev.length) {
                await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: a.rule, eur, price, status: "sin_saldo", note: "Saldo insuficiente en EUR" }) });
                await notify(`🟡 <b>Saldo insuficiente en Kraken</b>\nToca comprar ${tgEsc(pair)} (${fmt(eur)} €) pero el saldo en EUR es ${fmt(eurBalance)} €. Ingresa fondos para que compre.`);
              }
            }
            continue;
          }

          // Protección contra compras dobles (solo con stop de compra activo): si ya hay una compra por caída de este par hace menos de BUY_GUARD_MS (p. ej. de otra ejecución solapada), no se repite.
          if (buyTrail > 0 && a.rule !== "dca") {
            const recentBuy = await (await rest(`kraken_autobuy_log?pair=eq.${pair}&rule=in.(dip,dip10,dip20,dip30)&status=in.(pending,ok)&created_at=gte.${new Date(Date.now() - BUY_GUARD_MS).toISOString()}&select=id&limit=1`)).json();
            if (Array.isArray(recentBuy) && recentBuy.length) { actions.push({ pair, rule: a.rule, skipped: "Compra reciente en curso" }); continue; }
          }

          const tdec = Number(m.lot_decimals ?? 8);
          let tokVol = 0;
          if (m.tok) {
            const f = 10 ** tdec, ask = Number(tick?.a?.[0]) || price;
            tokVol = Math.floor(((q * 0.995) / ask) * f) / f;
            if (!(tokVol > 0) || tokVol < ordermin) { actions.push({ pair, rule: a.rule, skipped: "Por debajo del mínimo de Kraken" }); continue; }
          }
          const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: a.rule, eur, price, volume: m.tok ? tokVol : (eur * 0.996) / price, status: "pending" }) });
          const id = (await ins.json())?.[0]?.id;
          const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
          // Candado contra compras dobles de ejecuciones solapadas: el control
          // previo lee el registro antes de que la otra ejecución inserte su
          // fila "pending", así que dos ejecuciones pueden pasarlo a la vez
          // (WLD comprado 2 veces el 17-12-2026, ARKM 3 veces el 04-12-2026).
          // La fila "pending" ya insertada es la reclamación: si hay otra
          // compra por caída del mismo par registrada antes que la mía dentro
          // de la ventana, la mía es la duplicada y no se envía la orden.
          // Gana la insertada antes (id menor); la perdedora queda como error
          // para que no cuente como gasto ni bloquee la recompra.
          if (buyTrail > 0 && a.rule !== "dca" && id != null) {
            const dup = await (await rest(`kraken_autobuy_log?pair=eq.${pair}&rule=in.(dip,dip10,dip20,dip30)&status=in.(pending,ok)&created_at=gte.${new Date(Date.now() - BUY_GUARD_MS).toISOString()}&id=lt.${id}&select=id&limit=1`)).json();
            if (Array.isArray(dup) && dup.length) {
              await patch({ status: "error", note: "Compra duplicada: otra ejecución ya compró este par" });
              actions.push({ pair, rule: a.rule, skipped: "Compra duplicada (otra ejecución)" });
              continue;
            }
          }
          try {
            let orderParams: Record<string, string> = { pair, type: "buy", ordertype: "market", volume: eur.toFixed(2), oflags: "viqc" };
            if (m.tok) orderParams = { pair, type: "buy", ordertype: "market", volume: tokVol.toFixed(tdec), asset_class: "tokenized_asset" };
            const res = await krakenPrivate("/0/private/AddOrder", key, secret, orderParams);
            await patch({ status: "ok", txid: res?.txid?.join(",") ?? null, note: res?.descr?.order ?? null });
            if (isStock) { spentStockDayUsd += stockOrderUsd; spentStockMonthUsd += stockOrderUsd; } else { spentDay += eur; spentMonth += eur; } if (isUsd) usdBalance -= q; else eurBalance -= eur;
            actions.push({ pair, rule: a.rule, eur, price, result: "enviada" });
            if (buyTrail > 0 && a.rule !== "dca") {
              // Compra hecha: la moneda deja de estar marcada.
              watch.delete(pair);
              await rest(`kraken_buy_watch?pair=eq.${pair}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
            }
            await sleep(1500);
            const s = await snapshot().catch(() => null);
            if (s) { eurBalance = s.eur; usdBalance = s.usd; }
            const tierLabel = a.rule === "dca" ? "compra periódica" : `caída −${dipPct}%${buyTrail > 0 ? ` + rebote confirmado (stop de compra ${buyTrail}%)` : ""}`;
            await notify(`🟢 <b>COMPRA Kraken</b>\n${tgEsc(pair)}: ${isUsd ? `${fmt(q)} $ (≈ ${fmt(eur)} €)` : `${fmt(eur)} €`} a ${fmt(price, price < 1 ? 5 : 2)} ${isUsd ? "$" : "€"} (${tierLabel} desde el máximo de 30 días)\nObjetivo de venta: ${fmt(price * (1 + (isStock ? stockSellPct : sellPct) / 100), price < 1 ? 5 : 2)} ${isUsd ? "$" : "€"} (+${isStock ? stockSellPct : sellPct}%)${s ? saldoTxt(s) : ""}`);
          } catch (e) {
            if (m.tok) tokHalt = true;
            await patch({ status: "error", note: String((e as Error).message).slice(0, 300) });
            // Permiso denegado / moneda restringida (p. ej. XDC en ES): no es un fallo
            // transitorio. Desarmar la vigilancia para que no reintente en cada ejecución.
            if (/invalid permissions|restricted|permission denied/i.test(String((e as Error).message || ""))) {
              watch.delete(pair);
              await rest(`kraken_buy_watch?pair=eq.${pair}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }).catch(() => null);
            }
            actions.push({ pair, rule: a.rule, error: String((e as Error).message) });
            await notify(`🔴 <b>Error Kraken</b> (compra ${tgEsc(pair)})\n${tgEsc(String((e as Error).message).slice(0, 200))}`);
          }
        }
      } catch (e) {
        actions.push({ pair, error: String((e as Error).message || e) });
      }
    }

    // Modo ligero con stop de compra: termina aquí (no actualiza máximos). Guarda informe solo si hubo una orden o un error.
    if (sellOnly) {
      if (actions.some((a) => a.result === "enviada" || a.error)) await saveRun({ ok: true, universe: meta.size, liquid: liquid.length, actions });
      return json({ ok: true, sell_only: true, buy_trail_pct: buyTrail, watching: watch.size, open_lots: lots.length, trail_pct: trailPct, actions });
    }

    await refreshCache(liquid, REFRESH_PER_RUN);
    await saveRun({ ok: true, universe: meta.size, liquid: liquid.length, actions });
    return json({ ok: true, universe: meta.size, pairs_checked: ordered.length, cached: cache.size, manual_sync: manualSync, manual_sell_sync: manualSellSync, actions });
  } catch (e) {
    const msg = String((e as Error).message || e);
    await saveRun({ ok: false, universe: runUniverse, liquid: runLiquid, actions, error: msg.slice(0, 300) });
    return json({ ok: false, error: msg, actions }, 502);
  }

  // Actualiza el máximo de 30 días de los pares más antiguos de la caché (los que faltan, primero).
  async function refreshCache(pairs: any[], n: number) {
    const rows: any[] = await (await rest("kraken_high30?select=*")).json();
    const c = new Map<string, any>((Array.isArray(rows) ? rows : []).map((r) => [r.pair, r]));
    const queue = [...pairs].sort((a, b) => (Date.parse(c.get(a.altname)?.refreshed_at ?? "1970-01-01")) - (Date.parse(c.get(b.altname)?.refreshed_at ?? "1970-01-01"))).slice(0, n);
    for (const m of queue) {
      try {
        await sleep(1100);
        const oh = await pub(`/0/public/OHLC?pair=${m.altname}&interval=1440${m.tok ? "&asset_class=tokenized_asset" : ""}`);
        const candles = (oh[m.key] ?? Object.values<any>(oh).find((v) => Array.isArray(v))) as any[];
        const high = Math.max(...candles.slice(-30).map((x) => Number(x[2])));
        if (!(high > 0)) continue;
        await rest("kraken_high30", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ pair: m.altname, high, refreshed_at: new Date().toISOString() }) });
        cache.set(m.altname, { pair: m.altname, high });
      } catch { /* se reintenta en la siguiente ejecución */ }
    }
  }
});
