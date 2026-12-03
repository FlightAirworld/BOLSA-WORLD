// Edge Function: kraken-autobuy — compras escalonadas −10/−20/−30% y ventas automáticas en Kraken.
// - Universo: monedas con par XXXEUR online en Kraken (sin stablecoins ni divisas).
// - No opera acciones ni ETF tokenizados (xStocks).
// - Compra cuando el precio cae dip_pct % (20) desde su máximo de 30 días.
// - Vigila lotes del bot y compras manuales importadas de Kraken; aplica el mismo sell_pct % a ambos.
// - Nunca cancela ni retira. Solo llama a Balance y AddOrder (buy / sell).
// - Avisa por Telegram de cada compra y venta con el saldo actual, y de errores / falta de saldo.
// - La ejecuta un cron con la cabecera x-cron-secret (o el propietario con su JWT). Desplegar con verify_jwt=false.
// - Secrets: KRAKEN_TRADE_KEY, KRAKEN_TRADE_SECRET, AUTOBUY_CRON_SECRET, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
// - Topes en código: aunque la base de datos diga otra cosa, nunca se superan.
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const KRAKEN = "https://api.kraken.com";
const HARD_MAX_ORDER_EUR = 25, HARD_MAX_DAY_EUR = 50, HARD_MAX_MONTH_EUR = 300;
const REFRESH_PER_RUN = 35, REFRESH_PER_PING = 70; // pares cuyo máximo de 30 días se actualiza por ejecución (1 llamada/seg a Kraken)
const MAX_SPREAD = 0.03; // no compra si el diferencial compra/venta supera el 3 %
const ESTIMATED_SELL_FEE_RATE = 0.004; // 0,4 % estimado; la tarifa y el deslizamiento reales pueden variar
const EXCLUDED_BASES = new Set(["ZUSD", "ZGBP", "ZCAD", "ZJPY", "ZAUD", "AUD", "CHF", "DAI", "PYUSD", "TUSD", "FDUSD", "RLUSD", "AUSD", "XUSD"]);
const STOCK_MIN_VOLUME_EUR = 200; // volumen mínimo diario (€) para acciones tokenizadas: se usa el menor entre este y min_volume_eur de la configuración
const INCLUDE_TOKENIZED_STOCKS = false; // Solo criptomonedas; xStocks desactivado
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
  const dipDays = Math.min(Math.max(Number(cfg.dip_cooldown_days) || 7, 1), 30);
  const dipPct = Math.min(Math.max(Number(cfg.dip_pct) || 20, 1), 90);
  const sellPct = Math.min(Math.max(Number(cfg.sell_pct) || 0, 0), 500); // 0 = no vende
  const minVol = Math.max(Number(cfg.min_volume_eur) || 0, 0);
  // xStocks: límites y umbrales independientes en USD.
  const stockEnabled = cfg.stock_enabled === true;
  const stockMaxOrderUsd = Math.min(Number(cfg.stock_max_order_usd) || 5, 5);
  const stockMaxDayUsd = Math.min(Number(cfg.stock_max_day_usd) || 15, 15);
  const stockMaxMonthUsd = Math.min(Number(cfg.stock_max_month_usd) || 20, 20);
  const stockDipUsd = Math.min(Number(cfg.stock_dip_usd) || 5, stockMaxOrderUsd);
  const stockDipPct = Math.min(Math.max(Number(cfg.stock_dip_pct) || 10, 1), 90);
  const stockSellPct = Math.min(Math.max(Number(cfg.stock_sell_pct) || 15, 0), 500);
  const stockMinReserveUsd = Math.max(Number(cfg.stock_min_reserve_usd) || 0, 0);

  const actions: any[] = [];
  const cache = new Map<string, any>();
  try {
    const bal0 = await krakenPrivate("/0/private/Balance", key, secret);

    // Pares válidos: solo contra EUR, en línea, criptomonedas (sin stablecoins, divisas ni acciones tokenizadas).
    const allPairs = await pub("/0/public/AssetPairs");
    const meta = new Map<string, any>();
    for (const [k, p] of Object.entries<any>(allPairs)) {
      if (p.quote !== "ZEUR" || p.status !== "online" || k.endsWith(".d")) continue;
      const base = String(p.base);
      // Se admiten las acciones tokenizadas de Kraken (xStocks: AAPLx, TSLAx…); se excluye cualquier otra base con minúsculas.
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
        // Si una acción tiene par en EUR y en USD, solo se usa el de EUR.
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
    // Cambio EUR/USD (dólares por euro) para contar en euros las compras de acciones con par en USD.
    const fx = Number((tickers["ZEURZUSD"] ?? tickers["EURUSD"])?.c?.[0]) || 0;
    if (!(fx > 0)) {
      for (const [a, m] of [...meta]) if (m.qc === "USD") meta.delete(a);
      if (tokInfo.usd) tokInfo.error = tokInfo.error ?? "Sin cotización EUR/USD: acciones en USD desactivadas";
    }
    const toEur = (m: any, x: number) => (m.qc === "USD" && fx > 0 ? x / fx : x);
    // Saldo de una moneda: en las acciones tokenizadas puede aparecer como XXXx o XXXx.T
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
    const liquid = [...meta.values()].filter((m) => {
      const t = tickOf(m); if (!t) return false;
      const ask = Number(t.a?.[0]), bid = Number(t.b?.[0]);
      return (!m.tok || stockEnabled) && toEur(m, eurVol(t)) >= (m.tok ? Math.min(minVol, STOCK_MIN_VOLUME_EUR) : minVol) && ask > 0 && bid > 0 && (ask - bid) / ask <= MAX_SPREAD;
    });

    if (ping) {
      const s = await snapshot();
      await refreshCache(liquid, REFRESH_PER_PING);
      const tokLiquid = liquid.filter((m) => m.tok).length;
      const ok = await notify(`✅ <b>Bot Kraken en modo REAL</b>\nMonedas vigiladas: ${liquid.length} (de ${meta.size} pares en EUR)\nAcciones tokenizadas: ${tokLiquid} vigiladas (de ${tokInfo.eur} pares en EUR y ${tokInfo.usd} en USD${tokInfo.other_quote ? `; ${tokInfo.other_quote} solo en otra divisa, ignoradas` : ""})${tokInfo.error ? `\n⚠️ ${tgEsc(tokInfo.error)}` : ""}\nCripto: compras −10/−20/−30% (40/30/30) · venta +${sellPct}%\nxStocks: compras −10/−20/−30% (hasta 5 USD por tramo) · venta +${stockSellPct}%${saldoTxt(s)}`);
      return json({ ok: true, ping: true, telegram: ok, enabled: !!cfg.enabled, universe: meta.size, liquid: liquid.length, cached: cache.size, eur: s.eur, total: s.total,
        xstocks: tokLiquid, xstock_pairs: liquid.filter((m) => m.tok).map((m) => m.altname),
        tokenized: { pairs_total: tokInfo.total, pairs_eur: tokInfo.eur, pairs_usd: tokInfo.usd, usd_balance: s.usd, eurusd: fx, other_quote_ignored: tokInfo.other_quote, liquid: tokLiquid, sample: liquid.filter((m) => m.tok).slice(0, 8).map((m) => m.altname), error: tokInfo.error } });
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
    // Acciones tokenizadas con un error de compra en las últimas 24 h (p. ej. cuenta sin acceso): no se reintentan cada hora.
    const errRows = await (await rest(`kraken_autobuy_log?status=eq.error&rule=in.(dca,dip,dip10,dip20,dip30)&created_at=gte.${new Date(now - day).toISOString()}&select=pair`)).json();
    const errPairs = new Set<string>((Array.isArray(errRows) ? errRows : []).map((r: any) => r.pair));
    // Importa compras manuales recientes de Kraken. Requiere permiso "Query Closed Orders & Trades" y "Query ledger entries".
    // Se excluyen órdenes ya registradas por el bot y se deduplica por trade ID.
    let manualSync: any = { imported: 0, checked: 0, buy_trades: 0, already_known: 0, bot_trades: 0, unmatched_pair: 0, skipped_invalid: 0, error: null, pairs: [] as string[] };
    try {
      const manualRows = await (await rest("kraken_autobuy_log?rule=eq.manual&select=txid,external_trade_id")).json();
      const knownManual = new Set<string>();
      for (const r of Array.isArray(manualRows) ? manualRows : []) {
        if (r.txid) knownManual.add(String(r.txid));
        if (r.external_trade_id) knownManual.add(String(r.external_trade_id));
      }
      const botRows = await (await rest("kraken_autobuy_log?rule=in.(dca,dip,dip10,dip20,dip30)&select=txid")).json();
      const botOrderIds = new Set<string>();
      for (const l of Array.isArray(botRows) ? botRows : []) for (const id of String(l.txid ?? "").split(",")) if (id) botOrderIds.add(id);
      // Conserva también los ordertxid y los trade IDs de TradesHistory para no reimportarlos desde Ledgers.
      const seenOrderIds = new Set<string>(botOrderIds);
      const start = String(Math.floor((now - 365 * day) / 1000));
      for (let page = 0; page < 10; page++) {
        const hist = await krakenPrivate("/0/private/TradesHistory", key, secret, { type: "all", start, ofs: String(page * 50) });
        const trades = hist?.trades ?? {};
        const entries = Object.entries<any>(trades);
        manualSync.checked += entries.length;
        for (const [tradeId, tr] of entries) {
          seenOrderIds.add(tradeId); // el refid de un movimiento tipo trade en Ledgers es el ID de la operación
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

      // Respaldo para compras hechas con el botón Comprar/Buy de Kraken:
      // aparecen en Ledgers (tipo trade, o spend + receive) aunque no estén en TradesHistory.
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

      // Saldo de cada moneda que aún no pertenece a ningún lote: una compra solo se importa si todavía está en la cuenta
      // (así no aparecen compras antiguas ya vendidas). Se reparte de la más reciente a la más antigua.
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
    const lotsRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip30,manual)&volume=not.is.null&select=*")).json();
    const lots: any[] = Array.isArray(lotsRaw) ? lotsRaw : [];

    // Modo de comprobación: importa compras manuales y sale sin enviar órdenes de compra/venta.
    if (body?.sync_only === true) {
      return json({ ok: true, sync_only: true, manual_sync: manualSync,
        open_lots: lots.length, manual_open_lots: lots.filter((l) => l.rule === "manual").length,
        sell_target_pct: sellPct, estimated_sell_fee_pct: ESTIMATED_SELL_FEE_RATE * 100 });
    }

    // ---- VENTAS: lotes comprados por el bot que ya suben sell_pct % (cualquier par, aunque ya no sea líquido) ----
    if (sellPct > 0 || stockSellPct > 0) {
      for (const pair of [...new Set(lots.map((l) => l.pair))]) {
        try {
          const m = meta.get(pair); if (!m) { actions.push({ pair, rule: "sell", skipped: "Par no disponible" }); continue; }
          const ticker = tickOf(m);
          const price = Number(ticker?.b?.[0] ?? ticker?.c?.[0]);
          if (!(price > 0)) continue;
          const targetSellPct = m.tok ? stockSellPct : sellPct;
          const candidates = targetSellPct > 0 ? lots
            .filter((l) => l.pair === pair && Number(l.volume) > 0 && Number(l.eur) > 0 &&
              price >= (Number(l.eur) / Number(l.volume)) * (1 + targetSellPct / 100) / (1 - ESTIMATED_SELL_FEE_RATE))
            .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)) : [];
          if (!candidates.length) continue;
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
          if (!ready.length) { actions.push({ pair, rule: "sell", skipped: "Saldo insuficiente para cubrir un lote completo" }); continue; }
          const want = ready.reduce((sum, l) => sum + Number(l.volume), 0);
          const vol = Math.floor(want * f) / f;
          if (!(vol > 0) || vol + 1e-12 < want) { actions.push({ pair, rule: "sell", skipped: "Volumen no ajustable a la precisión de Kraken" }); continue; }
          if (vol < min) { actions.push({ pair, rule: "sell", skipped: "Por debajo del mínimo de Kraken" }); continue; }
          const cost = ready.reduce((sum, l) => sum + Number(l.eur), 0);
          const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: "sell", eur: toEur(m, vol * price), price, volume: vol, status: "pending" }) });
          const id = (await ins.json())?.[0]?.id;
          const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
          try {
            const res = await krakenPrivate("/0/private/AddOrder", key, secret, { pair, type: "sell", ordertype: "market", volume: vol.toFixed(dec), ...(m.tok ? { asset_class: "tokenized_asset" } : {}) });
            const txid = res?.txid?.join(",") ?? null;
            await patch({ status: "ok", txid, note: res?.descr?.order ?? null });
            await rest(`kraken_autobuy_log?id=in.(${ready.map((l) => l.id).join(",")})`, {
              method: "PATCH", body: JSON.stringify({ sold: true, sold_at: new Date().toISOString(), sell_price: price, sell_txid: txid }),
            });
            for (const l of ready) lots.splice(lots.indexOf(l), 1);
            actions.push({ pair, rule: "sell", volume: vol, price, result: "enviada" });
            await sleep(1500);
            const s = await snapshot().catch(() => null);
            if (s) { eurBalance = s.eur; usdBalance = s.usd; }
            await notify(`🔵 <b>VENTA Kraken</b>\n${tgEsc(pair)}: ${fmt(vol, 6)} a ${fmt(price, price < 1 ? 5 : 2)} ${m.qc === "USD" ? "$" : "€"} (+${sellPct}% sobre la compra)\nCoste de los lotes: ${fmt(cost)} € · Ingreso aprox.: ${fmt(toEur(m, vol * price))} € · Beneficio aprox.: ${fmt(toEur(m, vol * price) - cost)} €${s ? saldoTxt(s) : ""}`);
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

    // ---- COMPRAS: caída de dip_pct % desde el máximo de 30 días (rotando el orden cada hora) ----
    const off = liquid.length ? Math.floor(now / 3600000) % liquid.length : 0;
    const ordered = liquid.slice(off).concat(liquid.slice(0, off));
    let tokHalt = false; // si Kraken rechaza una orden de acción (p. ej. mercado cerrado), no se insiste con el resto de acciones en esta ejecución
    for (const m of ordered) {
      const pair = m.altname as string;
      if (m.tok && tokHalt) continue;
      try {
        const tick = tickOf(m);
        const price = Number(tick?.c?.[0]);
        if (!(price > 0)) continue;
        const last = (rule: string) => Math.max(0, ...log.filter((l) => l.pair === pair && l.rule === rule).map((l) => Date.parse(l.created_at)));

        const todo: { rule: string; eur: number }[] = [];
        if (!m.tok && Number(cfg.dca_eur) > 0 && now - last("dca") >= dcaDays * day) todo.push({ rule: "dca", eur: Number(cfg.dca_eur) });
        const activeDipEur = m.tok ? (stockDipUsd / fx) : Number(cfg.dip_eur);
        const highRow = cache.get(pair);
        if (activeDipEur > 0 && highRow) {
          const high = Math.max(Number(highRow.high), Number(tick?.h?.[1]) || 0);
          const tiers = [
            { rule: "dip10", pct: 10, weight: 0.40 },
            { rule: "dip20", pct: 20, weight: 0.30 },
            { rule: "dip30", pct: 30, weight: 0.30 },
          ];
          // Cada tramo solo se compra una vez cada 30 días. En xStocks cada tramo es de hasta 5 USD;
          // en cripto, dip_eur es el presupuesto total del ciclo y se reparte 40/30/30.
          for (const tier of tiers) {
            if (now - last(tier.rule) < 30 * day) continue;
            if (price <= high * (1 - tier.pct / 100)) {
              todo.push({ rule: tier.rule, eur: m.tok ? activeDipEur : activeDipEur * tier.weight });
            }
          }
        }

        for (const a of todo) {
          if ((m.tok || isXStock(String(m.base))) && errPairs.has(pair)) { actions.push({ pair, rule: a.rule, skipped: "Error reciente (24 h)" }); continue; }
          const isStock = !!m.tok;
          const eur = Math.floor(Math.min(a.eur, isStock ? stockMaxOrderUsd / fx : maxOrder) * 100) / 100;
          const isUsd = m.qc === "USD";
          const q = isUsd ? Math.floor(eur * fx * 100) / 100 : eur; // importe en la divisa del par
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

          // Acciones tokenizadas: volumen en unidades de la acción (con margen del 0,5 % para la comisión).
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
          try {
            // Criptomonedas: importe en EUR (viqc). Acciones tokenizadas: volumen en la moneda base (con margen del 0,5 % para la comisión).
            let orderParams: Record<string, string> = { pair, type: "buy", ordertype: "market", volume: eur.toFixed(2), oflags: "viqc" };
            if (m.tok) orderParams = { pair, type: "buy", ordertype: "market", volume: tokVol.toFixed(tdec), asset_class: "tokenized_asset" };
            const res = await krakenPrivate("/0/private/AddOrder", key, secret, orderParams);
            await patch({ status: "ok", txid: res?.txid?.join(",") ?? null, note: res?.descr?.order ?? null });
            if (isStock) { spentStockDayUsd += stockOrderUsd; spentStockMonthUsd += stockOrderUsd; } else { spentDay += eur; spentMonth += eur; } if (isUsd) usdBalance -= q; else eurBalance -= eur;
            actions.push({ pair, rule: a.rule, eur, price, result: "enviada" });
            await sleep(1500);
            const s = await snapshot().catch(() => null);
            if (s) { eurBalance = s.eur; usdBalance = s.usd; }
            const tierLabel = a.rule === "dip10" ? "caída −10%" : a.rule === "dip20" ? "caída −20%" : a.rule === "dip30" ? "caída −30%" : "compra periódica";
            await notify(`🟢 <b>COMPRA Kraken</b>\n${tgEsc(pair)}: ${isUsd ? `${fmt(q)} $ (≈ ${fmt(eur)} €)` : `${fmt(eur)} €`} a ${fmt(price, price < 1 ? 5 : 2)} ${isUsd ? "$" : "€"} (${tierLabel} desde el máximo de 30 días)\nObjetivo de venta: ${fmt(price * (1 + (isStock ? stockSellPct : sellPct) / 100), price < 1 ? 5 : 2)} ${isUsd ? "$" : "€"} (+${isStock ? stockSellPct : sellPct}%)${s ? saldoTxt(s) : ""}`);
          } catch (e) {
            if (m.tok) tokHalt = true;
            await patch({ status: "error", note: String((e as Error).message).slice(0, 300) });
            actions.push({ pair, rule: a.rule, error: String((e as Error).message) });
            await notify(`🔴 <b>Error Kraken</b> (compra ${tgEsc(pair)})\n${tgEsc(String((e as Error).message).slice(0, 200))}`);
          }
        }
      } catch (e) {
        actions.push({ pair, error: String((e as Error).message || e) });
      }
    }

    await refreshCache(liquid, REFRESH_PER_RUN);
    return json({ ok: true, universe: meta.size, pairs_checked: ordered.length, cached: cache.size, manual_sync: manualSync, actions });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e), actions }, 502);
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
