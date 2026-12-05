// Edge Function: kraken-withdraw — transfiere GANANCIAS de Kraken a tu cuenta bancaria (p. ej. Trade Republic).
// SEGURIDAD
// - Solo el propietario (JWT de BOLSA-WORLD). Nunca por cron.
// - Usa claves PROPIAS, distintas de las del bot (el bot no puede retirar): KRAKEN_WITHDRAW_KEY y KRAKEN_WITHDRAW_SECRET
//   (permisos de Kraken: Query Funds + Withdraw Funds). Sin ellas la función no mueve nada.
// - El destino lo fija KRAKEN_WITHDRAW_METHOD: el NOMBRE de la cuenta bancaria ya guardada y verificada en Kraken
//   (Fondos > Retirar > EUR). La web no puede enviar dinero a ningún otro destino.
// - Importe máximo = ganancia neta realizada − lo ya transferido, limitado por el saldo en EUR y por WITHDRAW_MAX_EUR (200 por defecto).
// - Doble confirmación: la web pide confirmar y el cuerpo debe llevar confirm:"TRANSFERIR". Cada intento queda en kraken_transfers.
// Acciones (POST): {"action":"quote"} · {"action":"send","amount":12.34,"confirm":"TRANSFERIR"} · {"action":"setup"} (lista métodos/cuentas guardadas).
// Secrets: KRAKEN_WITHDRAW_KEY, KRAKEN_WITHDRAW_SECRET, KRAKEN_WITHDRAW_METHOD, [WITHDRAW_MAX_EUR, WITHDRAW_MIN_EUR], TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID. verify_jwt=false.
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const ALLOWED_ORIGINS = ["https://bolsa-world.onrender.com"];
const KRAKEN = "https://api.kraken.com";
const FEE = 0.004;
const SB = Deno.env.get("SUPABASE_URL")!, SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MAX_EUR = Number(Deno.env.get("WITHDRAW_MAX_EUR") ?? 200), MIN_EUR = Number(Deno.env.get("WITHDRAW_MIN_EUR") ?? 5);
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) } });
const cors = (req: Request) => ({ "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(req.headers.get("origin") ?? "") ? req.headers.get("origin")! : ALLOWED_ORIGINS[0], "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" });
const reply = (req: Request, b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" } });
const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => n.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function isOwner(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "", Authorization: `Bearer ${token}` } });
  if (!r.ok) return false;
  const u = await r.json();
  return u?.id === OWNER_UID && String(u?.email ?? "").toLowerCase() === OWNER_EMAIL;
}
async function notify(text: string) {
  try {
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = Deno.env.get("TELEGRAM_CHAT_ID");
    if (!token || !chat) return;
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML" }) });
  } catch { /* nunca afecta a la transferencia */ }
}
const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
async function kraken(path: string, key: string, secret: string, params: Record<string, string> = {}) {
  const nonce = (BigInt(Date.now()) * 1000n).toString();
  const body = new URLSearchParams({ nonce, ...params }).toString();
  const sha = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(nonce + body)));
  const pb = new TextEncoder().encode(path), msg = new Uint8Array(pb.length + sha.length); msg.set(pb); msg.set(sha, pb.length);
  const k = await crypto.subtle.importKey("raw", b64ToBytes(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const sign = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, msg))));
  const r = await fetch(KRAKEN + path, { method: "POST", headers: { "API-Key": key, "API-Sign": sign, "Content-Type": "application/x-www-form-urlencoded" }, body });
  const j = await r.json();
  if (j.error?.length) throw new Error(j.error.join(", "));
  return j.result;
}

async function money() {
  const lots = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.true&sell_price=not.is.null&volume=not.is.null&select=eur,volume,sell_price&limit=10000")).json();
  const profit = (Array.isArray(lots) ? lots : []).reduce((s: number, l: any) => s + Number(l.volume) * Number(l.sell_price) * (1 - FEE) - Number(l.eur), 0);
  const tr = await (await rest("kraken_transfers?status=in.(pending,ok)&select=amount_eur")).json();
  const transferred = (Array.isArray(tr) ? tr : []).reduce((s: number, t: any) => s + Number(t.amount_eur), 0);
  return { profit: r2(profit), transferred: r2(transferred), available: Math.max(0, r2(profit - transferred)) };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return reply(req, { error: "Método no permitido" }, 405);
  if (!(await isOwner(req))) return reply(req, { error: "No autorizado" }, 401);
  let body: any = {}; try { body = await req.json(); } catch { /* sin cuerpo */ }
  const action = String(body.action ?? "quote");
  const wk = Deno.env.get("KRAKEN_WITHDRAW_KEY"), ws = Deno.env.get("KRAKEN_WITHDRAW_SECRET"), method = Deno.env.get("KRAKEN_WITHDRAW_METHOD");
  const configured = !!(wk && ws && method);
  const m = await money();

  try {
    if (action === "setup") {
      if (!wk || !ws) return reply(req, { configured: false, error: "Faltan KRAKEN_WITHDRAW_KEY y KRAKEN_WITHDRAW_SECRET" });
      let methods: unknown = null, addresses: unknown = null;
      try { methods = await kraken("/0/private/WithdrawMethods", wk, ws, { asset: "EUR" }); } catch (e) { methods = String((e as Error).message); }
      try { addresses = await kraken("/0/private/WithdrawAddresses", wk, ws, { asset: "EUR" }); } catch (e) { addresses = String((e as Error).message); }
      return reply(req, { configured, method_name_set: !!method, methods, addresses });
    }

    let balance: number | null = null, fee: number | null = null, balErr: string | null = null;
    if (configured) {
      try {
        const b = await kraken("/0/private/Balance", wk!, ws!);
        balance = Number(b.ZEUR ?? b.EUR ?? 0);
      } catch (e) { balErr = String((e as Error).message).slice(0, 120); }
    }

    if (action === "quote") {
      const max = r2(Math.min(m.available, MAX_EUR, balance ?? Infinity));
      if (configured && balance !== null && max >= MIN_EUR) {
        try { const wi = await kraken("/0/private/WithdrawInfo", wk!, ws!, { asset: "EUR", key: method!, amount: String(max) }); fee = Number(wi?.fee ?? 0); } catch { /* la comisión es solo informativa */ }
      }
      const tr = await (await rest("kraken_transfers?select=created_at,amount_eur,status,note&order=created_at.desc&limit=10")).json();
      return reply(req, { configured, ...m, balance_eur: balance, balance_error: balErr, max_now: Number.isFinite(max) ? max : 0, min_eur: MIN_EUR, max_per_transfer: MAX_EUR, fee_eur: fee, destination: method ? "cuenta guardada en Kraken" : null, recent: Array.isArray(tr) ? tr : [] });
    }

    if (action === "send") {
      if (!configured) return reply(req, { error: "Transferencias sin configurar: faltan claves de retirada o el destino en Supabase." }, 400);
      if (body.confirm !== "TRANSFERIR") return reply(req, { error: "Falta la confirmación" }, 400);
      const amount = r2(Number(body.amount));
      if (!(amount >= MIN_EUR)) return reply(req, { error: `El mínimo es ${fmt(MIN_EUR)} €` }, 400);
      if (amount > MAX_EUR) return reply(req, { error: `El máximo por transferencia es ${fmt(MAX_EUR)} €` }, 400);
      if (amount > m.available + 0.005) return reply(req, { error: `Solo hay ${fmt(m.available)} € de ganancia disponible` }, 400);
      if (balance === null) return reply(req, { error: `No se pudo leer el saldo de Kraken: ${balErr}` }, 502);
      if (amount > balance + 0.005) return reply(req, { error: `Saldo en EUR insuficiente (${fmt(balance)} €)` }, 400);
      const recent = await (await rest(`kraken_transfers?created_at=gte.${new Date(Date.now() - 120000).toISOString()}&select=id`)).json();
      if (Array.isArray(recent) && recent.length) return reply(req, { error: "Ya hay una transferencia reciente (espera 2 minutos)" }, 429);
      const ins = await (await rest("kraken_transfers", { method: "POST", body: JSON.stringify({ amount_eur: amount, status: "pending", note: "Solicitada desde la web" }) })).json();
      const id = Array.isArray(ins) ? ins[0]?.id : null;
      try {
        const res = await kraken("/0/private/Withdraw", wk!, ws!, { asset: "EUR", key: method!, amount: String(amount) });
        if (id) await rest(`kraken_transfers?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "ok", refid: res?.refid ?? null, note: "Enviada a Kraken para su retirada" }) });
        await notify(`💸 <b>Transferencia solicitada</b>\n${fmt(amount)} € de ganancias → tu cuenta bancaria guardada en Kraken.\nRef: ${String(res?.refid ?? "—")}`);
        return reply(req, { ok: true, amount, refid: res?.refid ?? null });
      } catch (e) {
        const msg = String((e as Error).message).slice(0, 160);
        if (id) await rest(`kraken_transfers?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "error", note: msg }) });
        return reply(req, { error: `Kraken rechazó la retirada: ${msg}` }, 502);
      }
    }
    return reply(req, { error: "Acción desconocida" }, 400);
  } catch (e) {
    return reply(req, { error: String((e as Error).message).slice(0, 160) }, 500);
  }
});
