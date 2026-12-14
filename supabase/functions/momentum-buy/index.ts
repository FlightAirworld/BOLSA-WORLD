// Edge Function: momentum-buy — compra REAL por momentum (criptomonedas que suben >= 5 % en ~1 h).
// - Lee las señales de momentum_signals (las genera momentum-scan cada 5 min) de los últimos 15 min.
// - Compra a mercado con importe fijo (kraken_autobuy_config.momentum_eur, 5 €) y como máximo momentum_max_day compras al día (4).
// - Respeta los mismos topes que kraken-autobuy: orden, día, mes, 8 compras/día, reserva, max_pair_eur, volumen mínimo y diferencial máximo del 3 %.
// - No persigue: si el precio actual ya cedió más de un 1 % desde la señal o se ha disparado más de un 3 %, no compra.
// - Registra cada compra en kraken_autobuy_log con rule="dca" y una nota que empieza por "Momentum": así kraken-autobuy, la web y las alertas
//   la tratan como un lote más y la venden con las mismas reglas (objetivo sell_pct %, stop dinámico trail_pct %, venta a la 3.ª aplicación).
// - Interruptor: kraken_autobuy_config.momentum_enabled (y el enabled general). La ejecuta un cron con la cabecera x-cron-secret.
// - Solo llama a Balance y AddOrder (buy). Nunca cancela ni retira.
const KRAKEN = "https://api.kraken.com";
const HARD_MAX_ORDER_EUR = 25, HARD_MAX_DAY_EUR = 50, HARD_MAX_MONTH_EUR = 1240;
const MAX_BUYS_PER_DAY = 8;
const SIGNAL_MAX_AGE_MS = 15 * 60000;
const PAIR_COOLDOWN_MS = 24 * 3600000;
const ERROR_COOLDOWN_MS = 30 * 60000;
const PRICE_KEEP = 0.99, PRICE_CHASE = 1.03;
const MAX_SPREAD = 0.03;
const NO_BUY_PAIRS = new Set(["PEPEEUR", "TRUMPEUR", "PUMPEUR", "VIRTUALEUR", "PAXGEUR"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const SB = Deno.env.get("SUPABASE_URL")!, SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) },
  });
const arr = async (r: Response) => { const j = await r.json(); return Array.isArray(j) ? j : []; };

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
const num = (v: unknown, d: number) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));
const iso = (ms: number) => new Date(ms).toISOString();

Deno.serve(async (req: Request) => {
  if (!same(req.headers.get("x-cron-secret") ?? "", Deno.env.get("AUTOBUY_CRON_SECRET") ?? "")) return json({ error: "No autorizado" }, 401);
  const key = Deno.env.get("KRAKEN_TRADE_KEY"), secret = Deno.env.get("KRAKEN_TRADE_SECRET");
  if (!key || !secret) return json({ error: "Faltan KRAKEN_TRADE_KEY / KRAKEN_TRADE_SECRET" }, 500);

  const actions: any[] = [];
  try {
    const cfg = (await arr(await rest("kraken_autobuy_config?id=eq.1&select=*")))[0];
    if (!cfg) return json({ skipped: "Falta la configuración" });
    if (cfg.enabled !== true || cfg.momentum_enabled !== true) return json({ skipped: "Pausado" });

    const now = Date.now();
    const sigs = await arr(await rest(`momentum_signals?simulated=eq.true&created_at=gte.${iso(now - SIGNAL_MAX_AGE_MS)}&select=*&order=created_at.asc`));
    if (!sigs.length) return json({ ok: true, signals: 0 });

    const eur = Math.floor(Math.min(num(cfg.momentum_eur, 5), num(cfg.max_order_eur, 0), HARD_MAX_ORDER_EUR) * 100) / 100;
    const maxMomDay = Math.min(Math.max(num(cfg.momentum_max_day, 4), 0), MAX_BUYS_PER_DAY);
    const maxDay = Math.min(num(cfg.max_day_eur, 0), HARD_MAX_DAY_EUR);
    const maxMonth = Math.min(num(cfg.max_month_eur, 0), HARD_MAX_MONTH_EUR);
    const reserve = num(cfg.min_reserve_eur, 0);
    const maxPair = num(cfg.max_pair_eur, 0);
    const minVol = Math.max(num(cfg.min_volume_eur, 0), 0);
    const sellPct = num(cfg.sell_pct, 0), trailPct = num(cfg.trail_pct, 0);
    if (!(eur >= 1) || maxMomDay <= 0) return json({ skipped: "Importe o tope diario de momentum a 0" });

    // Compras ya hechas hoy / este mes (todas las reglas de compra cuentan para los topes comunes).
    const t = new Date(now);
    const monthStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1), dayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
    const log = await arr(await rest(`kraken_autobuy_log?created_at=gte.${iso(monthStart)}&status=in.(ok,pending)&select=pair,rule,eur,note,created_at&limit=5000`));
    let spentDay = 0, spentMonth = 0, buysDay = 0, momDay = 0;
    const lastMom = new Map<string, number>();
    for (const l of log) {
      if (l.rule === "sell" || l.rule === "manual") continue;
      const ts = Date.parse(l.created_at), e = Number(l.eur) || 0;
      if (ts >= monthStart) spentMonth += e;
      if (ts >= dayStart) { spentDay += e; buysDay++; }
      if (l.rule === "dca" && String(l.note ?? "").startsWith("Momentum")) {
        if (ts >= dayStart) momDay++;
        lastMom.set(String(l.pair), Math.max(lastMom.get(String(l.pair)) ?? 0, ts));
      }
    }
    if (momDay >= maxMomDay) return json({ ok: true, signals: sigs.length, skipped: `Tope diario de momentum (${maxMomDay})` });

    // Señales todavía pendientes de comprar (sin repetir el mismo par en 24 h ni pares excluidos).
    const fresh = sigs.filter((s: any) => !NO_BUY_PAIRS.has(String(s.pair)) && !(now - (lastMom.get(String(s.pair)) ?? 0) < PAIR_COOLDOWN_MS));
    if (!fresh.length) return json({ ok: true, signals: sigs.length, skipped: "Sin señales nuevas" });

    // Lotes abiertos por moneda (para el tope max_pair_eur).
    const lotsRaw = await arr(await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip25,dip30,manual)&volume=not.is.null&select=pair,eur&limit=5000"));
    const openEur = new Map<string, number>();
    for (const l of lotsRaw) openEur.set(String(l.pair), (openEur.get(String(l.pair)) ?? 0) + (Number(l.eur) || 0));

    const want = [...new Set(fresh.map((s: any) => String(s.pair)))];
    const apairs = await pub(`/0/public/AssetPairs?pair=${want.join(",")}`);
    const meta = new Map<string, any>();
    for (const [k, p] of Object.entries<any>(apairs)) {
      if (p.quote !== "ZEUR" || p.status !== "online" || k.endsWith(".d")) continue;
      meta.set(String(p.altname), { key: k, ...p });
    }
    const tickers: Record<string, any> = await pub(`/0/public/Ticker?pair=${want.join(",")}`);
    const bal0 = await krakenPrivate("/0/private/Balance", key, secret);
    let eurBalance = Number(bal0.ZEUR ?? bal0.EUR ?? 0);

    for (const s of fresh) {
      const pair = String(s.pair);
      const skip = (why: string) => actions.push({ pair, skipped: why });
      const m = meta.get(pair);
      if (!m) { skip("Par no disponible"); continue; }
      const tk = tickers[m.key] ?? tickers[m.altname] ?? (m.wsname ? tickers[m.wsname] : undefined);
      const price = Number(tk?.c?.[0]), ask = Number(tk?.a?.[0]), bid = Number(tk?.b?.[0]);
      if (!(price > 0) || !(ask > 0) || !(bid > 0)) { skip("Sin cotización"); continue; }
      const vol = Number(tk?.v?.[1] ?? 0) * Number(tk?.p?.[1] ?? price);
      const sigPrice = Number(s.price), pct = Number(s.pct_1h) || 0;
      const why = vol < minVol ? "Volumen bajo"
        : (ask - bid) / ask > MAX_SPREAD ? "Diferencial superior al 3 %"
        : price < sigPrice * PRICE_KEEP ? "El precio ya ha cedido desde la señal"
        : price > sigPrice * PRICE_CHASE ? "El precio ya se ha disparado (no se persigue)"
        : momDay >= maxMomDay ? `Tope diario de momentum (${maxMomDay})`
        : buysDay >= MAX_BUYS_PER_DAY ? `Tope de ${MAX_BUYS_PER_DAY} compras al día`
        : spentDay + eur > maxDay ? "Tope diario cripto"
        : spentMonth + eur > maxMonth ? "Tope mensual cripto"
        : maxPair > 0 && (openEur.get(pair) ?? 0) + eur > maxPair ? "Tope por moneda"
        : eurBalance - eur < reserve ? "Saldo por debajo de la reserva"
        : eur < Number(m.costmin ?? 0) || eur / price < Number(m.ordermin ?? 0) ? "Por debajo del mínimo de Kraken"
        : null;
      if (why) { skip(why); continue; }

      // Protección contra compras dobles entre ejecuciones solapadas, y no reintentar durante 30 min tras un error.
      const dup = await arr(await rest(`kraken_autobuy_log?pair=eq.${pair}&rule=eq.dca&note=like.Momentum*&status=in.(pending,ok)&created_at=gte.${iso(now - PAIR_COOLDOWN_MS)}&select=id&limit=1`));
      if (dup.length) { skip("Ya comprado por momentum (24 h)"); continue; }
      const errs = await arr(await rest(`kraken_autobuy_log?pair=eq.${pair}&rule=eq.dca&note=like.Momentum*&status=eq.error&created_at=gte.${iso(now - ERROR_COOLDOWN_MS)}&select=id&limit=1`));
      if (errs.length) { skip("Error reciente (30 min)"); continue; }

      // Nunca se compra sin dejar antes el registro en la base de datos.
      const tag = `Momentum +${pct.toFixed(2)} % en 1 h (señal ${s.id})`;
      const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: "dca", eur, price, volume: (eur * 0.996) / price, status: "pending", note: tag }) });
      const id = (await ins.json())?.[0]?.id;
      if (!id) { actions.push({ pair, error: "No se pudo registrar la compra en la base de datos; no se compra" }); continue; }
      const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
      try {
        const res = await krakenPrivate("/0/private/AddOrder", key, secret, { pair, type: "buy", ordertype: "market", volume: eur.toFixed(2), oflags: "viqc" });
        await patch({ status: "ok", txid: res?.txid?.join(",") ?? null, note: `${tag} · ${res?.descr?.order ?? ""}` });
        spentDay += eur; spentMonth += eur; buysDay++; momDay++; eurBalance -= eur;
        openEur.set(pair, (openEur.get(pair) ?? 0) + eur);
        actions.push({ pair, rule: "momentum", eur, price, result: "enviada" });
        await sleep(1500);
        const b2 = await krakenPrivate("/0/private/Balance", key, secret).catch(() => null);
        if (b2) eurBalance = Number(b2.ZEUR ?? b2.EUR ?? 0);
        await notify(`🟢 <b>COMPRA Kraken · Momentum</b>\n${tgEsc(pair)}: ${fmt(eur)} € a ${fmt(price, price < 1 ? 5 : 2)} € (subió +${fmt(pct)} % en 1 h)\nVenta: mismas reglas que las demás (objetivo +${sellPct}%${trailPct > 0 ? `, stop dinámico −${trailPct}%` : ""})\n💰 Saldo EUR: <b>${fmt(eurBalance)} €</b>`);
      } catch (e) {
        const msg = String((e as Error).message || e);
        await patch({ status: "error", note: `Momentum · error: ${msg.slice(0, 250)}` });
        actions.push({ pair, error: msg });
        await notify(`🔴 <b>Error Kraken</b> (compra momentum ${tgEsc(pair)})\n${tgEsc(msg.slice(0, 200))}`);
      }
    }
    return json({ ok: true, signals: sigs.length, eur, actions });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e), actions }, 502);
  }
});
