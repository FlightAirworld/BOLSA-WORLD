import { eligibleCryptoTiers, weightedAveragePosition } from "../_shared/crypto-strategy.ts";

// Edge Function: kraken-autobuy — compra en caídas y vende con beneficio (spot, mercado, EN REAL, en EUR).
// - Universo cripto: TODAS las monedas con par XXXEUR online en Kraken (sin stablecoins ni divisas), con saldo en EUR.
// - Universo acciones (opcional, stock_enabled): acciones tokenizadas (xStocks) con par XXXxUSD, con saldo en USD y topes PROPIOS en dólares.
// - Cripto EUR: tres compras por ciclo al -10/-20/-30 % del máximo móvil de 30 días,
//   repartiendo dip_eur (presupuesto TOTAL del ciclo) en 40/30/30.
// - Vigila compras del bot y compras manuales detectadas en Kraken; vende al objetivo configurado
//   sobre su precio medio ponderado (cripto EUR). Las acciones USD conservan su regla por lote.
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
const HARD_MAX_ORDER_USD = 5, HARD_MAX_DAY_USD = 15, HARD_MAX_MONTH_USD = 20; // topes duros de las acciones (USD)
const REFRESH_STOCK_PER_RUN = 15, REFRESH_STOCK_PER_PING = 25;
const MAX_SPREAD_STOCK = 0.02; // las acciones exigen un diferencial más estrecho (2 %)
const isUsd = (pair: string) => pair.endsWith("USD"); // los pares cripto acaban en EUR, las acciones en USD
const MAX_SPREAD = 0.03; // no compra si el diferencial compra/venta supera el 3 %
const EXCLUDED_BASES = new Set(["ZUSD", "ZGBP", "ZCAD", "ZJPY", "ZAUD", "AUD", "CHF", "DAI", "PYUSD", "TUSD", "FDUSD", "RLUSD", "AUSD", "XUSD"]);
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
function normalize(asset: string): string {
  let a = asset.replace(/\.(S|M|F|B|P)$/i, "");
  if (a.length === 4 && (a[0] === "X" || a[0] === "Z")) a = a.slice(1);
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
  const HIGH30_MAX_AGE_MS = 36 * 60 * 60 * 1000; // no operar con máximos desactualizados
  const sellPct = Math.min(Math.max(Number(cfg.sell_pct) || 0, 0), 500); // 0 = no vende
  const minVol = Math.max(Number(cfg.min_volume_eur) || 0, 0);
  // Acciones (USD): desactivadas salvo que la columna stock_enabled exista y sea true.
  const stockOn = cfg.stock_enabled === true;
  const sMaxOrder = Math.min(Number(cfg.stock_max_order_usd) || 0, HARD_MAX_ORDER_USD);
  const sMaxDay = Math.min(Number(cfg.stock_max_day_usd) || 0, HARD_MAX_DAY_USD);
  const sMaxMonth = Math.min(Number(cfg.stock_max_month_usd) || 0, HARD_MAX_MONTH_USD);
  const sReserve = Number(cfg.stock_min_reserve_usd) || 0;
  const sDipUsd = Number(cfg.stock_dip_usd) || 0;
  const sDipPct = Math.min(Math.max(Number(cfg.stock_dip_pct) || 10, 1), 90);
  const sSellPct = Math.min(Math.max(Number(cfg.stock_sell_pct) || 0, 0), 500); // 0 = no vende
  const sMinVol = Math.max(Number(cfg.stock_min_volume_usd) || 0, 0);
  const C: Record<"EUR" | "USD", any> = {
    EUR: { sym: "€", maxOrder, maxDay, maxMonth, reserve, dipPct, sellPct, spentDay: 0, spentMonth: 0, bal: 0 },
    USD: { sym: "$", maxOrder: sMaxOrder, maxDay: sMaxDay, maxMonth: sMaxMonth, reserve: sReserve, dipPct: sDipPct, sellPct: sSellPct, spentDay: 0, spentMonth: 0, bal: 0 },
  };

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
      if (EXCLUDED_BASES.has(base) || /^(USD|EUR)[A-Z0-9]{0,2}$/.test(base) || /[a-z]/.test(base)) continue;
      meta.set(p.altname, { key: k, ...p });
    }
    // Acciones tokenizadas (xStocks): par contra USD, base con minúscula final "x" (p. ej. AAPLx).
    const metaUsd = new Map<string, any>();
    for (const [k, p] of Object.entries<any>(allPairs)) {
      if (p.quote !== "ZUSD" || p.status !== "online" || k.endsWith(".d")) continue;
      const base = String(p.base);
      if (!/^[A-Z0-9]{1,10}x$/.test(base)) continue;
      metaUsd.set(p.altname, { key: k, ...p });
    }
    const metaOf = (pair: string) => meta.get(pair) ?? metaUsd.get(pair) ?? [...meta.values(), ...metaUsd.values()].find((m: any) => m.key === pair);
    const tickers: Record<string, any> = await pub("/0/public/Ticker");
    const tickOf = (m: any) => tickers[m.key] ?? tickers[m.altname];

    // Saldo actual (EUR y valor total aproximado de la cuenta) para los avisos.
    async function snapshot() {
      const bal = await krakenPrivate("/0/private/Balance", key!, secret!);
      const eurBal = Number(bal.ZEUR ?? bal.EUR ?? 0);
      const usdBal = Number(bal.ZUSD ?? bal.USD ?? 0);
      const rate = Number((tickers["ZEURZUSD"] ?? tickers["EURUSD"])?.c?.[0]) || 0; // USD por 1 EUR
      let total = eurBal + (rate > 0 ? usdBal / rate : 0);
      const totals = new Map<string, number>();
      for (const [asset, v] of Object.entries<any>(bal)) {
        const amt = Number(v); if (!(amt > 1e-8)) continue;
        const n = normalize(asset); if (n === "EUR" || n === "USD") continue;
        totals.set(n, (totals.get(n) ?? 0) + amt);
      }
      for (const [n, amt] of totals) {
        const m = meta.get(`${n}EUR`);
        if (m) { const px = Number(tickOf(m)?.c?.[0]); if (px > 0) total += amt * px; continue; }
        const mu = metaUsd.get(`${n}USD`);
        if (mu && rate > 0) { const px = Number(tickOf(mu)?.c?.[0]); if (px > 0) total += (amt * px) / rate; }
      }
      return { eur: eurBal, usd: usdBal, total, bal };
    }
    const saldoTxt = (s: { eur: number; usd: number; total: number }) =>
      `\n💰 Saldo EUR: <b>${fmt(s.eur)} €</b>${stockOn || s.usd > 0 ? ` · Saldo USD: <b>${fmt(s.usd)} $</b>` : ""} · Valor total cuenta: <b>${fmt(s.total)} €</b>`;

    // Caché de máximos de 30 días (se refresca poco a poco para respetar el límite de la API).
    const cacheRows: any[] = await (await rest("kraken_high30?select=*")).json();
    for (const r of Array.isArray(cacheRows) ? cacheRows : []) cache.set(r.pair, r);
    const eurVol = (t: any) => Number(t?.v?.[1] ?? 0) * Number(t?.p?.[1] ?? t?.c?.[0] ?? 0);
    const liquid = [...meta.values()].filter((m) => {
      const t = tickOf(m); if (!t) return false;
      const ask = Number(t.a?.[0]), bid = Number(t.b?.[0]);
      return eurVol(t) >= minVol && ask > 0 && bid > 0 && (ask - bid) / ask <= MAX_SPREAD;
    });

    const liquidStock = stockOn ? [...metaUsd.values()].filter((m) => {
      const t = tickOf(m); if (!t) return false;
      const ask = Number(t.a?.[0]), bid = Number(t.b?.[0]);
      return eurVol(t) >= sMinVol && ask > 0 && bid > 0 && (ask - bid) / ask <= MAX_SPREAD_STOCK;
    }) : [];

    if (ping) {
      const s = await snapshot();
      await refreshCache(liquid, REFRESH_PER_PING);
      if (stockOn) await refreshCache(liquidStock, REFRESH_STOCK_PER_PING);
      const ok = await notify(`✅ <b>Bot Kraken en modo REAL</b>\nMonedas vigiladas: ${liquid.length} (de ${meta.size} pares en EUR)\n${stockOn ? `Acciones vigiladas: ${liquidStock.length} (de ${metaUsd.size} pares en USD) · caída −${sDipPct}% · venta ${sSellPct > 0 ? `+${sSellPct}%` : "manual"}\n` : "Acciones: desactivadas\n"}Cripto: compras −20/−25/−30% desde máximo 30d (40/30/30) · Venta +${sellPct}% sobre media ponderada${saldoTxt(s)}`);
      return json({ ok: true, ping: true, telegram: ok, enabled: !!cfg.enabled, universe: meta.size, liquid: liquid.length, stocks_universe: metaUsd.size, stocks_liquid: liquidStock.length, stocks_enabled: stockOn, usd: s.usd, cached: cache.size, eur: s.eur, total: s.total });
    }

    // Importa compras manuales reales de Kraken (QueryTrades). Solo pares cripto cotizados en EUR.
    // La clave externa única evita duplicados entre ejecuciones del cron.
    const knownBotOrdersRaw = await (await rest("kraken_autobuy_log?rule=in.(dca,dip,dip10,dip20,dip25,dip30)&txid=not.is.null&select=txid&limit=5000")).json();
    const knownBotOrders = new Set((Array.isArray(knownBotOrdersRaw) ? knownBotOrdersRaw : []).map((x: any) => String(x.txid ?? "").split(",")[0]).filter(Boolean));
    let importedManual = 0;
    try {
      // Solo se importa lo que SIGUE en la cuenta: las compras manuales se asignan, de la más reciente a la más antigua,
      // al saldo de la moneda que aún no pertenece a ningún lote. Así no aparecen compras viejas ya vendidas.
      const openRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip25,dip30,manual)&volume=not.is.null&select=pair,volume&limit=5000")).json();
      const openVol = new Map<string, number>();
      for (const l of Array.isArray(openRaw) ? openRaw : []) openVol.set(l.pair, (openVol.get(l.pair) ?? 0) + Number(l.volume));
      const knownExtRaw = await (await rest("kraken_autobuy_log?external_trade_id=not.is.null&select=external_trade_id&limit=5000")).json();
      const knownExt = new Set((Array.isArray(knownExtRaw) ? knownExtRaw : []).map((x: any) => String(x.external_trade_id)));
      const lastManualRaw = await (await rest("kraken_autobuy_log?rule=eq.manual&select=created_at&order=created_at.desc&limit=1")).json();
      const lastTs = Array.isArray(lastManualRaw) && lastManualRaw[0]?.created_at ? Math.floor(Date.parse(lastManualRaw[0].created_at) / 1000) - 1 : 0;
      const free = new Map<string, number>(); // saldo libre (sin lote) por par
      // TradesHistory cuesta 2 puntos de la cuota de Kraken: máximo 4 páginas por ejecución y pausa entre ellas.
      for (let ofs = 0; ofs < 200; ofs += 50) {
        if (ofs > 0) await sleep(2500);
        const params: Record<string, string> = { ofs: String(ofs) };
        if (lastTs > 0) params.start = String(lastTs);
        const history: any = await krakenPrivate("/0/private/TradesHistory", key, secret, params);
        const entries = Object.entries<any>(history?.trades ?? {}).sort((x, y) => Number(y[1].time) - Number(x[1].time));
        for (const [tradeId, tr] of entries) {
          if (String(tr.type).toLowerCase() !== "buy") continue;
          const rawPair = String(tr.pair ?? "");
          const pairMeta = metaOf(rawPair);
          if (!pairMeta || pairMeta.quote !== "ZEUR") continue;
          const pair = String(pairMeta.altname ?? rawPair);
          const orderId = String(tr.ordertxid ?? "");
          if (orderId && knownBotOrders.has(orderId)) continue; // las compras del bot ya están registradas
          if (knownExt.has(tradeId)) continue;                  // ya importada
          const volume = Number(tr.vol), price = Number(tr.price), cost = Number(tr.cost), fee = Number(tr.fee ?? 0);
          if (!(volume > 0 && price > 0 && cost > 0)) continue;
          if (!free.has(pair)) free.set(pair, Math.max(0, Number(bal0[pairMeta.base] ?? 0) - (openVol.get(pair) ?? 0)));
          const room = free.get(pair)!;
          if (!(room > 1e-8)) continue; // ya no queda saldo de esta moneda sin asignar: esa compra se vendió o se movió
          const take = Math.min(volume, room), ratio = take / volume;
          free.set(pair, room - take);
          const createdAt = new Date(Number(tr.time) * 1000).toISOString();
          const inserted = await rest("kraken_autobuy_log", {
            method: "POST",
            headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
            body: JSON.stringify({ created_at: createdAt, pair, rule: "manual", eur: (cost + fee) * ratio, price, volume: take, status: "ok", txid: orderId || null, external_trade_id: tradeId, note: "Compra manual importada de Kraken" }),
          });
          if (inserted.ok) { importedManual++; knownExt.add(tradeId); }
        }
        if (entries.length < 50) break;
      }
    } catch (e) {
      // Si la API key no tiene permiso Query Funds (o Kraken limita la cuota), no bloqueamos las compras del bot;
      // el error queda visible en el resultado del cron.
      actions.push({ rule: "manual_import", warning: String((e as Error).message || e) });
    }

    const logRes = await rest(`kraken_autobuy_log?created_at=gte.${new Date(now - 62 * day).toISOString()}&status=in.(ok,pending)&select=*`);
    const log: any[] = await logRes.json();
    const t = new Date(now), monthStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1), dayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
    for (const l of log) {
      if (l.rule === "sell" || l.rule === "manual") continue; // las compras manuales no consumen el presupuesto del bot
      const c = C[isUsd(l.pair) ? "USD" : "EUR"], ts = Date.parse(l.created_at); // la columna "eur" guarda USD en las acciones
      if (ts >= dayStart) c.spentDay += Number(l.eur);
      if (ts >= monthStart) c.spentMonth += Number(l.eur);
    }
    C.EUR.bal = Number(bal0.ZEUR ?? bal0.EUR ?? 0);
    C.USD.bal = Number(bal0.ZUSD ?? bal0.USD ?? 0);
    const lotsRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip25,dip30,manual)&volume=not.is.null&select=*")).json();
    const lots: any[] = Array.isArray(lotsRaw) ? lotsRaw : [];

    // ---- VENTAS: lotes del bot y compras manuales que alcanzan el objetivo ----
    if (sellPct > 0 || sSellPct > 0) {
      for (const pair of [...new Set(lots.map((l) => l.pair))]) {
        try {
          const cur = isUsd(pair) ? "USD" : "EUR", c = C[cur], pct = c.sellPct;
          if (!(pct > 0)) continue;
          const m = metaOf(pair); if (!m) { actions.push({ pair, rule: "sell", skipped: "Par no disponible" }); continue; }
          const saleTicker = tickOf(m);
          const price = Number(saleTicker?.b?.[0] ?? saleTicker?.c?.[0]);
          if (!(price > 0)) continue;
          const pairLots = lots.filter((l) => l.pair === pair);
          // Cripto: cerrar la posición completa cuando el precio alcanza el objetivo neto configurado.
          // Acciones tokenizadas USD: mantener el comportamiento anterior por lote.
          const ready = cur === "EUR"
            ? pairLots
            : pairLots.filter((l) => price >= Number(l.price) * (1 + pct / 100));
          if (!ready.length) continue;
          const dec = Number(m.lot_decimals ?? 8), min = Number(m.ordermin ?? 0), f = 10 ** dec;
          const have = Number(bal0[m.base] ?? 0);
          const want = ready.reduce((sum, l) => sum + Number(l.volume), 0);
          const position = weightedAveragePosition(ready);
          const cost = position.cost;
          const avg = position.average;
          const target = avg * (1 + pct / 100) / (1 - 0.004); // objetivo neto aproximado tras comisión de venta
          if (cur === "EUR" && (!(avg > 0) || price < target)) continue;
          const vol = Math.floor(Math.min(want, have) * f) / f;
          if (!(vol > 0)) { actions.push({ pair, rule: "sell", skipped: "Sin saldo de la moneda" }); continue; }
          if (cur === "EUR" && vol + (1 / f) < want) {
            actions.push({ pair, rule: "sell", skipped: "Saldo insuficiente para cerrar toda la posición del bot" });
            continue;
          }
          if (vol < min) { actions.push({ pair, rule: "sell", skipped: "Por debajo del mínimo de Kraken" }); continue; }
          const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: "sell", eur: vol * price, price, volume: vol, status: "pending" }) });
          const id = (await ins.json())?.[0]?.id;
          const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
          try {
            const res = await krakenPrivate("/0/private/AddOrder", key, secret, { pair, type: "sell", ordertype: "market", volume: vol.toFixed(dec) });
            const txid = res?.txid?.join(",") ?? null;
            await patch({ status: "ok", txid, note: res?.descr?.order ?? null });
            await rest(`kraken_autobuy_log?id=in.(${ready.map((l) => l.id).join(",")})`, {
              method: "PATCH", body: JSON.stringify({ sold: true, sold_at: new Date().toISOString(), sell_price: price, sell_txid: txid }),
            });
            for (const l of ready) lots.splice(lots.indexOf(l), 1);
            actions.push({ pair, rule: "sell", volume: vol, price, result: "enviada" });
            await sleep(1500);
            const s = await snapshot().catch(() => null);
            if (s) { C.EUR.bal = s.eur; C.USD.bal = s.usd; }
            await notify(`🔵 <b>VENTA Kraken</b>\n${tgEsc(pair)}: ${fmt(vol, 6)} a ${fmt(price, price < 1 ? 5 : 2)} ${c.sym} (${cur === "EUR" ? `objetivo +${pct}% sobre media ${fmt(avg, avg < 1 ? 6 : 2)}` : `+${pct}% sobre lote`})\nCoste de los lotes: ${fmt(cost)} ${c.sym} · Ingreso aprox.: ${fmt(vol * price)} ${c.sym} · Beneficio aprox.: ${fmt(vol * price - cost)} ${c.sym}${s ? saldoTxt(s) : ""}`);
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
    // Cripto (EUR) y, si stock_enabled, acciones (USD). Cada divisa usa su saldo, sus topes y sus porcentajes.
    const rot = (arr: any[]) => { const o = arr.length ? Math.floor(now / 3600000) % arr.length : 0; return arr.slice(o).concat(arr.slice(0, o)); };
    const ordered = rot(liquid);
    const orderedStock = rot(liquidStock);
    const items: { m: any; cur: "EUR" | "USD" }[] = [
      ...ordered.map((m) => ({ m, cur: "EUR" as const })),
      ...orderedStock.map((m) => ({ m, cur: "USD" as const })),
    ];
    for (const { m, cur } of items) {
      const pair = m.altname as string;
      const c = C[cur];
      try {
        const tick = tickOf(m);
        const price = Number(tick?.a?.[0] ?? tick?.c?.[0]);
        if (!(price > 0)) continue;
        const last = (rule: string) => Math.max(0, ...log.filter((l) => l.pair === pair && l.rule === rule).map((l) => Date.parse(l.created_at)));

        const todo: { rule: string; amt: number; referenceHigh?: number }[] = [];
        // La compra periódica (dca) sigue siendo opcional y solo existe para cripto.
        if (cur === "EUR" && Number(cfg.dca_eur) > 0 && now - last("dca") >= dcaDays * day) {
          todo.push({ rule: "dca", amt: Number(cfg.dca_eur) });
        }

        const dipAmt = cur === "EUR" ? Number(cfg.dip_eur) : sDipUsd;
        const cc = cache.get(pair);
        const cacheAge = cc?.refreshed_at ? now - Date.parse(cc.refreshed_at) : Infinity;
        const cacheFresh = !!cc && Number.isFinite(cacheAge) && cacheAge >= 0 && cacheAge <= HIGH30_MAX_AGE_MS;
        if (dipAmt > 0 && cur === "EUR") {
          const activeDipLots = lots.filter((l) => l.pair === pair && ["dip", "dip10", "dip20", "dip25", "dip30"].includes(l.rule));
          const legacyWithoutAnchor = activeDipLots.some((l) => !(Number(l.reference_high) > 0));
          const savedAnchor = Number(activeDipLots.find((l) => Number(l.reference_high) > 0)?.reference_high) || 0;
          if (legacyWithoutAnchor) {
            actions.push({ pair, rule: "dip", skipped: "Posición antigua sin máximo de referencia; se esperan su cierre antes de iniciar compras escalonadas" });
          } else if (!cacheFresh && !savedAnchor) {
            actions.push({ pair, rule: "dip", skipped: "Máximo de 30 días pendiente de actualizar; no se compra con datos antiguos" });
          } else {
            const rollingHigh = cacheFresh
              ? Math.max(Number(cc.high), Number(tick?.h?.[1]) || 0)
              : 0;
            // El máximo se congela al comenzar el ciclo y se reutiliza para sus tres tramos.
            const referenceHigh = savedAnchor || rollingHigh;
            const boughtRules = new Set(activeDipLots.map((l) => l.rule));
            if (referenceHigh > 0) {
              for (const tier of eligibleCryptoTiers(price, referenceHigh, boughtRules)) {
                todo.push({ rule: tier.rule, amt: dipAmt * tier.weight, referenceHigh });
              }
            }
          }
        } else if (dipAmt > 0 && cur === "USD") {
          // xStocks: tres tramos independientes −10/−20/−30 %, hasta 5 USD por tramo.
          if (cacheFresh) {
            const high = Math.max(Number(cc.high), Number(tick?.h?.[1]) || 0);
            const stockTiers = [
              { rule: "dip10", pct: 10 },
              { rule: "dip20", pct: 20 },
              { rule: "dip30", pct: 30 },
            ];
            for (const tier of stockTiers) {
              if (now - last(tier.rule) < 30 * day) continue;
              if (price <= high * (1 - tier.pct / 100)) todo.push({ rule: tier.rule, amt: dipAmt });
            }
          }
        }

        for (const a of todo) {
          const tieredCrypto = cur === "EUR" && Number(a.referenceHigh) > 0;
          const eur = Math.floor((tieredCrypto ? a.amt : Math.min(a.amt, c.maxOrder)) * 100) / 100;
          const costmin = Number(m.costmin ?? 0), ordermin = Number(m.ordermin ?? 0);
          const why = tieredCrypto && a.amt > c.maxOrder ? "Tramo superior al máximo por orden; reduce el presupuesto del ciclo o aumenta el límite permitido"
            : eur < 1 ? "Importe demasiado bajo"
            : eur < costmin || eur / price < ordermin ? "Por debajo del mínimo de Kraken"
            : c.spentDay + eur > c.maxDay ? "Tope diario"
            : c.spentMonth + eur > c.maxMonth ? "Tope mensual"
            : c.bal - eur < c.reserve ? "Saldo por debajo de la reserva" : null;
          if (why) {
            actions.push({ pair, rule: a.rule, skipped: why });
            if (why === "Saldo por debajo de la reserva") {
              const since = new Date(now - day).toISOString();
              const noteTxt = `Saldo insuficiente en ${cur}`;
              const prev = await (await rest(`kraken_autobuy_log?status=eq.sin_saldo&note=eq.${encodeURIComponent(noteTxt)}&created_at=gte.${since}&select=id&limit=1`)).json();
              if (Array.isArray(prev) && !prev.length) {
                await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: a.rule, eur, price, status: "sin_saldo", note: noteTxt }) });
                await notify(`🟡 <b>Saldo insuficiente en Kraken</b>\nToca comprar ${tgEsc(pair)} (${fmt(eur)} ${c.sym}) pero el saldo en ${cur} es ${fmt(c.bal)} ${c.sym}. Ingresa fondos para que compre.`);
              }
            }
            continue;
          }

          const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: a.rule, eur, price, volume: (eur * 0.996) / price, reference_high: a.referenceHigh ?? null, status: "pending" }) });
          const id = (await ins.json())?.[0]?.id;
          const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
          try {
            const res = await krakenPrivate("/0/private/AddOrder", key, secret, { pair, type: "buy", ordertype: "market", volume: eur.toFixed(2), oflags: "viqc" });
            await patch({ status: "ok", txid: res?.txid?.join(",") ?? null, note: res?.descr?.order ?? null });
            c.spentDay += eur; c.spentMonth += eur; c.bal -= eur;
            actions.push({ pair, rule: a.rule, eur, price, cur, result: "enviada" });
            await sleep(1500);
            const s = await snapshot().catch(() => null);
            if (s) { C.EUR.bal = s.eur; C.USD.bal = s.usd; }
            const sellTxt = c.sellPct > 0 ? `Objetivo de venta: ${fmt(price * (1 + c.sellPct / 100), price < 1 ? 5 : 2)} ${c.sym} (+${c.sellPct}%)` : "Sin venta automática (la vendes tú)";
            await notify(`🟢 <b>COMPRA Kraken</b>${cur === "USD" ? " (acción)" : ""}\n${tgEsc(pair)}: ${fmt(eur)} ${c.sym} a ${fmt(price, price < 1 ? 5 : 2)} ${c.sym} (${a.rule.startsWith("dip") ? `caída ${a.rule === "dip10" ? "−10%" : a.rule === "dip20" ? "−20%" : a.rule === "dip25" ? "−25%" : a.rule === "dip30" ? "−30%" : `≥ ${c.dipPct}%`} desde el máximo de 30 días` : "compra periódica"})\n${sellTxt}${s ? saldoTxt(s) : ""}`);
          } catch (e) {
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
    if (stockOn) await refreshCache(liquidStock, REFRESH_STOCK_PER_RUN);
    return json({ ok: true, universe: meta.size, stocks_universe: metaUsd.size, pairs_checked: items.length, cached: cache.size, imported_manual: importedManual, actions });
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
        const oh = await pub(`/0/public/OHLC?pair=${m.altname}&interval=1440`);
        const candles = (oh[m.key] ?? Object.values<any>(oh).find((v) => Array.isArray(v))) as any[];
        const high = Math.max(...candles.slice(-30).map((x) => Number(x[2])));
        if (!(high > 0)) continue;
        await rest("kraken_high30", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ pair: m.altname, high, refreshed_at: new Date().toISOString() }) });
        cache.set(m.altname, { pair: m.altname, high });
      } catch { /* se reintenta en la siguiente ejecución */ }
    }
  }
});
