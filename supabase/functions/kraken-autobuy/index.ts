// Edge Function: kraken-autobuy — SOLO COMPRA (spot, mercado, en EUR).
// - Nunca vende, cancela ni retira: solo llama a Balance y AddOrder (type "buy").
// - La ejecuta un cron con la cabecera x-cron-secret (o el propietario con su JWT).
// - Desplegar con --no-verify-jwt: la función hace su propia autenticación.
// - Secrets: KRAKEN_TRADE_KEY, KRAKEN_TRADE_SECRET (clave API NUEVA, solo operar), AUTOBUY_CRON_SECRET.
// - Topes en código: aunque la base de datos diga otra cosa, nunca se superan.
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const KRAKEN = "https://api.kraken.com";
const ALLOWED_PAIRS = ["XBTEUR", "ETHEUR", "SOLEUR"];
const HARD_MAX_ORDER_EUR = 25, HARD_MAX_DAY_EUR = 50, HARD_MAX_MONTH_EUR = 300;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const SB = Deno.env.get("SUPABASE_URL")!, SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) },
  });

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

Deno.serve(async (req: Request) => {
  const cronOk = same(req.headers.get("x-cron-secret") ?? "", Deno.env.get("AUTOBUY_CRON_SECRET") ?? "");
  if (!cronOk && !(await isOwner(req))) return json({ error: "No autorizado" }, 401);

  const key = Deno.env.get("KRAKEN_TRADE_KEY"), secret = Deno.env.get("KRAKEN_TRADE_SECRET");
  if (!key || !secret) return json({ error: "Faltan KRAKEN_TRADE_KEY / KRAKEN_TRADE_SECRET" }, 500);

  const cfgRes = await rest("kraken_autobuy_config?id=eq.1&select=*");
  const cfg = (await cfgRes.json())?.[0];
  if (!cfg) return json({ error: "Falta la configuración (ejecuta la migración SQL)" }, 500);
  if (!cfg.enabled) return json({ skipped: "Pausado" });

  const now = Date.now(), day = 86400000;
  const dry = cfg.dry_run !== false;
  const maxOrder = Math.min(Number(cfg.max_order_eur) || 0, HARD_MAX_ORDER_EUR);
  const maxDay = Math.min(Number(cfg.max_day_eur) || 0, HARD_MAX_DAY_EUR);
  const maxMonth = Math.min(Number(cfg.max_month_eur) || 0, HARD_MAX_MONTH_EUR);
  const reserve = Number(cfg.min_reserve_eur) || 0;
  const dcaDays = Math.min(Math.max(Number(cfg.dca_interval_days) || 7, 1), 30);
  const dipDays = Math.min(Math.max(Number(cfg.dip_cooldown_days) || 7, 1), 30);
  const dipPct = Math.min(Math.max(Number(cfg.dip_pct) || 10, 1), 90);

  const logRes = await rest(`kraken_autobuy_log?created_at=gte.${new Date(now - 62 * day).toISOString()}&status=in.(ok,pending,dry_run)&select=*`);
  const log: any[] = await logRes.json();
  const t = new Date(now), monthStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1), dayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  let spentDay = 0, spentMonth = 0;
  for (const l of log) {
    const ts = Date.parse(l.created_at);
    if (ts >= dayStart) spentDay += Number(l.eur);
    if (ts >= monthStart) spentMonth += Number(l.eur);
  }

  const actions: any[] = [];
  try {
    const bal = await krakenPrivate("/0/private/Balance", key, secret);
    let eurBalance = Number(bal.ZEUR ?? bal.EUR ?? 0);

    for (const pair of (cfg.pairs as string[]).filter((p) => ALLOWED_PAIRS.includes(p))) {
      const tick = Object.values<any>(await pub(`/0/public/Ticker?pair=${pair}`))[0];
      const price = Number(tick?.c?.[0]);
      if (!(price > 0)) { actions.push({ pair, skipped: "Sin precio" }); continue; }
      const last = (rule: string) => Math.max(0, ...log.filter((l) => l.pair === pair && l.rule === rule).map((l) => Date.parse(l.created_at)));

      const todo: { rule: string; eur: number }[] = [];
      if (Number(cfg.dca_eur) > 0 && now - last("dca") >= dcaDays * day) todo.push({ rule: "dca", eur: Number(cfg.dca_eur) });
      if (Number(cfg.dip_eur) > 0 && now - last("dip") >= dipDays * day) {
        const candles = Object.values<any>(await pub(`/0/public/OHLC?pair=${pair}&interval=1440`))[0] as any[];
        const high = Math.max(...candles.slice(-30).map((c) => Number(c[2])));
        if (price <= high * (1 - dipPct / 100)) todo.push({ rule: "dip", eur: Number(cfg.dip_eur) });
      }

      for (const a of todo) {
        const eur = Math.floor(Math.min(a.eur, maxOrder) * 100) / 100;
        const why = eur < 1 ? "Importe demasiado bajo"
          : spentDay + eur > maxDay ? "Tope diario"
          : spentMonth + eur > maxMonth ? "Tope mensual"
          : eurBalance - eur < reserve ? "Saldo por debajo de la reserva" : null;
        if (why) { actions.push({ pair, rule: a.rule, skipped: why }); continue; }

        const ins = await rest("kraken_autobuy_log", { method: "POST", body: JSON.stringify({ pair, rule: a.rule, eur, price, status: "pending" }) });
        const id = (await ins.json())?.[0]?.id;
        const patch = (b: unknown) => rest(`kraken_autobuy_log?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(b) });
        try {
          const params: Record<string, string> = { pair, type: "buy", ordertype: "market", volume: eur.toFixed(2), oflags: "viqc" };
          if (dry) params.validate = "true";
          const res = await krakenPrivate("/0/private/AddOrder", key, secret, params);
          await patch({ status: dry ? "dry_run" : "ok", txid: res?.txid?.join(",") ?? null, note: res?.descr?.order ?? null });
          spentDay += eur; spentMonth += eur; eurBalance -= eur;
          actions.push({ pair, rule: a.rule, eur, price, result: dry ? "simulada" : "enviada" });
        } catch (e) {
          await patch({ status: "error", note: String((e as Error).message).slice(0, 300) });
          actions.push({ pair, rule: a.rule, error: String((e as Error).message) });
        }
      }
    }
    return json({ ok: true, dry_run: dry, actions });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e), actions }, 502);
  }
});
