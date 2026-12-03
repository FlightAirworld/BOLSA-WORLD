// Edge Function: kraken-autobuy — compra en caídas y vende con beneficio (spot, mercado, EN REAL, en EUR).
// - Universo: TODAS las monedas con par XXXEUR online en Kraken (sin stablecoins ni divisas) + TODAS las acciones/ETF tokenizados (xStocks) con par en EUR.
//   Las acciones tokenizadas no salen en AssetPairs/Ticker por defecto: hay que pedirlas con aclass_base / asset_class = tokenized_asset (también en OHLC y AddOrder).
// - Compra cuando el precio cae dip_pct % (20) desde su máximo de 30 días.
// - Vende SOLO lo que este bot compró (lotes de kraken_autobuy_log) cuando sube sell_pct % (25) sobre el precio de compra de ese lote.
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
const EXCLUDED_BASES = new Set(["ZUSD", "ZGBP", "ZCAD", "ZJPY", "ZAUD", "AUD", "CHF", "DAI", "PYUSD", "TUSD", "FDUSD", "RLUSD", "AUSD", "XUSD"]);
const STOCK_MIN_VOLUME_EUR = 200; // volumen mínimo diario (€) para acciones tokenizadas: se usa el menor entre este y min_volume_eur de la configuración
const INCLUDE_TOKENIZED_STOCKS = true; // false = vuelve a operar solo con criptomonedas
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
  let a = asset.replace(/\.(S|M|F|B|P)$/i, "");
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
    const tokInfo = { total: 0, eur: 0, other_quote: 0, error: null as string | null };
    if (INCLUDE_TOKENIZED_STOCKS) {
      try {
        const tokPairs = await pub("/0/public/AssetPairs?aclass_base=tokenized_asset");
        for (const [k, p] of Object.entries<any>(tokPairs)) {
          if (p.status !== "online" || k.endsWith(".d")) continue;
          tokInfo.total++;
          if (p.quote !== "ZEUR" && p.quote !== "EUR") { tokInfo.other_quote++; continue; }
          tokInfo.eur++;
          meta.set(p.altname, { key: k, ...p, tok: true });
        }
      } catch (e) { tokInfo.error = String((e as Error).message || e).slice(0, 200); }
    }
    const tickers: Record<string, any> = await pub("/0/public/Ticker");
    if (INCLUDE_TOKENIZED_STOCKS) {
      try { Object.assign(tickers, await pub("/0/public/Ticker?asset_class=tokenized_asset")); }
      catch (e) { tokInfo.error = tokInfo.error ?? String((e as Error).message || e).slice(0, 200); }
    }
    const tickOf = (m: any) => tickers[m.key] ?? tickers[m.altname] ?? (m.wsname ? tickers[m.wsname] : undefined);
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
        const m = meta.get(`${n}EUR`); const px = m ? Number(tickOf(m)?.c?.[0]) : 0;
        if (px > 0) total += amt * px;
      }
      return { eur: eurBal, total, bal };
    }
    const saldoTxt = (s: { eur: number; total: number }) => `\n💰 Saldo EUR: <b>${fmt(s.eur)} €</b> · Valor total cuenta: <b>${fmt(s.total)} €</b>`;

    // Caché de máximos de 30 días (se refresca poco a poco para respetar el límite de la API).
    const cacheRows: any[] = await (await rest("kraken_high30?select=*")).json();
    for (const r of Array.isArray(cacheRows) ? cacheRows : []) cache.set(r.pair, r);
    const eurVol = (t: any) => Number(t?.v?.[1] ?? 0) * Number(t?.p?.[1] ?? t?.c?.[0] ?? 0);
    const liquid = [...meta.values()].filter((m) => {
      const t = tickOf(m); if (!t) return false;
      const ask = Number(t.a?.[0]), bid = Number(t.b?.[0]);
      return eurVol(t) >= (m.tok ? Math.min(minVol, STOCK_MIN_VOLUME_EUR) : minVol) && ask > 0 && bid > 0 && (ask - bid) / ask <= MAX_SPREAD;
    });

    if (ping) {
      const s = await snapshot();
      await refreshCache(liquid, REFRESH_PER_PING);
      const tokLiquid = liquid.filter((m) => m.tok).length;
      const ok = await notify(`✅ <b>Bot Kraken en modo REAL</b>\nMonedas vigiladas: ${liquid.length} (de ${meta.size} pares en EUR)\nAcciones tokenizadas: ${tokLiquid} vigiladas (de ${tokInfo.eur} pares en EUR${tokInfo.other_quote ? `; ${tokInfo.other_quote} solo en otra divisa, ignoradas` : ""})${tokInfo.error ? `\n⚠️ ${tgEsc(tokInfo.error)}` : ""}\nCompra al −${dipPct}% desde el máximo de 30 días · Venta al +${sellPct}% sobre el precio de compra${saldoTxt(s)}`);
      return json({ ok: true, ping: true, telegram: ok, enabled: !!cfg.enabled, universe: meta.size, liquid: liquid.length, cached: cache.size, eur: s.eur, total: s.total,
        xstocks: tokLiquid, xstock_pairs: liquid.filter((m) => m.tok).map((m) => m.altname),
        tokenized: { pairs_total: tokInfo.total, pairs_eur: tokInfo.eur, other_quote_ignored: tokInfo.other_quote, liquid: tokLiquid, sample: liquid.filter((m) => m.tok).slice(0, 8).map((m) => m.altname), error: tokInfo.error } });
    }

    const logRes = await rest(`kraken_autobuy_log?created_at=gte.${new Date(now - 62 * day).toISOString()}&status=in.(ok,pending)&select=*`);
    const log: any[] = await logRes.json();
    const t = new Date(now), monthStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1), dayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
    let spentDay = 0, spentMonth = 0;
    for (const l of log) {
      if (l.rule === "sell") continue;
      const ts = Date.parse(l.created_at);
      if (ts >= dayStart) spentDay += Number(l.eur);
      if (ts >= monthStart) spentMonth += Number(l.eur);
    }
    let eurBalance = Number(bal0.ZEUR ?? bal0.EUR ?? 0);
    // Acciones tokenizadas con un error de compra en las últimas 24 h (p. ej. cuenta sin acceso): no se reintentan cada hora.
    const errRows = await (await rest(`kraken_autobuy_log?status=eq.error&rule=in.(dca,dip)&created_at=gte.${new Date(now - day).toISOString()}&select=pair`)).json();
    const errPairs = new Set<string>((Array.isArray(errRows) ? errRows : []).map((r: any) => r.pair));
    const lotsRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip)&volume=not.is.null&select=*")).json();
    const lots: any[] = Array.isArray(lotsRaw) ? lotsRaw : [];

    // ---- VENTAS: lotes comprados por el bot que ya suben sell_pct % (cualquier par, aunque ya no sea líquido) ----
    if (sellPct > 0) {
      for (const pair of [...new Set(lots.map((l) => l.pair))]) {
        try {
          const m = meta.get(pair); if (!m) { actions.push({ pair, rule: "sell", skipped: "Par no disponible" }); continue; }
          const price = Number(tickOf(m)?.c?.[0]);
          if (!(price > 0)) continue;
          const ready = lots.filter((l) => l.pair === pair && price >= Number(l.price) * (1 + sellPct / 100));
          if (!ready.length) continue;
          const dec = Number(m.lot_decimals ?? 8), min = Number(m.ordermin ?? 0), f = 10 ** dec;
          const have = haveOf(bal0, m);
          const want = ready.reduce((sum, l) => sum + Number(l.volume), 0);
          const vol = Math.floor(Math.min(want, have) * f) / f;
          if (!(vol > 0)) { actions.push({ pair, rule: "sell", skipped: "Sin saldo de la moneda" }); continue; }
          if (vol < min) { actions.push({ pair, rule: "sell", skipped: "Por debajo del mínimo de Kraken" }); continue; }
          const cost = ready.reduce((sum, l) => sum + Number(l.eur), 0);
          const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: "sell", eur: vol * price, price, volume: vol, status: "pending" }) });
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
            if (s) eurBalance = s.eur;
            await notify(`🔵 <b>VENTA Kraken</b>\n${tgEsc(pair)}: ${fmt(vol, 6)} a ${fmt(price, price < 1 ? 5 : 2)} € (+${sellPct}% sobre la compra)\nCoste de los lotes: ${fmt(cost)} € · Ingreso aprox.: ${fmt(vol * price)} € · Beneficio aprox.: ${fmt(vol * price - cost)} €${s ? saldoTxt(s) : ""}`);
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
        if (Number(cfg.dca_eur) > 0 && now - last("dca") >= dcaDays * day) todo.push({ rule: "dca", eur: Number(cfg.dca_eur) });
        if (Number(cfg.dip_eur) > 0 && now - last("dip") >= dipDays * day) {
          const c = cache.get(pair);
          if (c) {
            const high = Math.max(Number(c.high), Number(tick?.h?.[1]) || 0);
            if (price <= high * (1 - dipPct / 100)) todo.push({ rule: "dip", eur: Number(cfg.dip_eur) });
          }
        }

        for (const a of todo) {
          if ((m.tok || isXStock(String(m.base))) && errPairs.has(pair)) { actions.push({ pair, rule: a.rule, skipped: "Error reciente (24 h)" }); continue; }
          const eur = Math.floor(Math.min(a.eur, maxOrder) * 100) / 100;
          const costmin = Number(m.costmin ?? 0), ordermin = Number(m.ordermin ?? 0);
          const why = eur < 1 ? "Importe demasiado bajo"
            : eur < costmin || eur / price < ordermin ? "Por debajo del mínimo de Kraken"
            : spentDay + eur > maxDay ? "Tope diario"
            : spentMonth + eur > maxMonth ? "Tope mensual"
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

          const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: a.rule, eur, price, volume: (eur * 0.996) / price, status: "pending" }) });
          const id = (await ins.json())?.[0]?.id;
          const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
          try {
            // Criptomonedas: importe en EUR (viqc). Acciones tokenizadas: volumen en la moneda base (con margen del 0,5 % para la comisión).
            let orderParams: Record<string, string> = { pair, type: "buy", ordertype: "market", volume: eur.toFixed(2), oflags: "viqc" };
            if (m.tok) {
              const dec = Number(m.lot_decimals ?? 8), f = 10 ** dec;
              const ask = Number(tick?.a?.[0]) || price;
              const vol = Math.floor(((eur * 0.995) / ask) * f) / f;
              if (!(vol > 0) || vol < ordermin) { await patch({ status: "error", note: "Volumen por debajo del mínimo" }); actions.push({ pair, rule: a.rule, skipped: "Por debajo del mínimo de Kraken" }); continue; }
              orderParams = { pair, type: "buy", ordertype: "market", volume: vol.toFixed(dec), asset_class: "tokenized_asset" };
            }
            const res = await krakenPrivate("/0/private/AddOrder", key, secret, orderParams);
            await patch({ status: "ok", txid: res?.txid?.join(",") ?? null, note: res?.descr?.order ?? null });
            spentDay += eur; spentMonth += eur; eurBalance -= eur;
            actions.push({ pair, rule: a.rule, eur, price, result: "enviada" });
            await sleep(1500);
            const s = await snapshot().catch(() => null);
            if (s) eurBalance = s.eur;
            await notify(`🟢 <b>COMPRA Kraken</b>\n${tgEsc(pair)}: ${fmt(eur)} € a ${fmt(price, price < 1 ? 5 : 2)} € (${a.rule === "dip" ? `caída ≥ ${dipPct}% desde el máximo de 30 días` : "compra periódica"})\nObjetivo de venta: ${fmt(price * (1 + sellPct / 100), price < 1 ? 5 : 2)} € (+${sellPct}%)${s ? saldoTxt(s) : ""}`);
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
    return json({ ok: true, universe: meta.size, pairs_checked: ordered.length, cached: cache.size, actions });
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
