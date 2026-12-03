// Edge Function: kraken-portfolio — SOLO LECTURA de saldos de Kraken.
// - Acepta la sesión de BOLSA-WORLD (JWT de la cuenta propietaria) o la cabecera x-cron-secret (pg_cron).
// - Las claves viven en Secrets de Supabase: KRAKEN_API_KEY y KRAKEN_API_SECRET.
// - Solo llama a /0/private/Balance. No existe ninguna llamada que cree o cancele órdenes.
// - Guarda una instantánea del valor total en public.kraken_equity (máx. 1 cada 25 s) para la gráfica en tiempo real.
// - Desplegar con verify_jwt=false (la función hace su propia autenticación).
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const ALLOWED_ORIGINS = ["https://bolsa-world.onrender.com"];
const KRAKEN = "https://api.kraken.com";
const SB = Deno.env.get("SUPABASE_URL")!, SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const cors = (req: Request) => {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
};
const reply = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" } });

function same(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function isOwner(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const r = await fetch(`${SB}/auth/v1/user`, {
    headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "", Authorization: `Bearer ${token}` },
  });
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
  const pathBytes = new TextEncoder().encode(path);
  const msg = new Uint8Array(pathBytes.length + sha.length);
  msg.set(pathBytes); msg.set(sha, pathBytes.length);
  const hmacKey = await crypto.subtle.importKey("raw", b64ToBytes(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const sign = bytesToB64(await crypto.subtle.sign("HMAC", hmacKey, msg));
  const r = await fetch(KRAKEN + path, {
    method: "POST",
    headers: { "API-Key": key, "API-Sign": sign, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const j = await r.json();
  if (j.error?.length) throw new Error(j.error.join(", "));
  return j.result;
}

// XXBT -> XBT, XETH -> ETH, ZEUR -> EUR, ETH2.S -> ETH, DOT.S -> DOT
function normalize(asset: string): string {
  let a = asset.replace(/\.(S|M|F|B|P)$/i, "");
  if (a.length === 4 && (a[0] === "X" || a[0] === "Z")) a = a.slice(1);
  if (a === "ETH2") a = "ETH";
  return a;
}

// Guarda el valor total para la gráfica (máx. 1 instantánea cada 25 s). Un fallo aquí nunca rompe la respuesta.
async function saveSnapshot(total_eur: number, eur_cash: number) {
  try {
    const h = { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" };
    const last = await (await fetch(`${SB}/rest/v1/kraken_equity?select=ts&order=ts.desc&limit=1`, { headers: h })).json();
    if (Array.isArray(last) && last[0] && Date.now() - Date.parse(last[0].ts) < 25000) return;
    await fetch(`${SB}/rest/v1/kraken_equity`, {
      method: "POST", headers: { ...h, Prefer: "return=minimal" },
      body: JSON.stringify({ total_eur, eur_cash }),
    });
  } catch { /* ignorado */ }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  const cronOk = same(req.headers.get("x-cron-secret") ?? "", Deno.env.get("AUTOBUY_CRON_SECRET") ?? "");
  if (!cronOk && !(await isOwner(req))) return reply(req, { error: "No autorizado" }, 401);

  const key = Deno.env.get("KRAKEN_API_KEY"), secret = Deno.env.get("KRAKEN_API_SECRET");
  if (!key || !secret) return reply(req, { configured: false });

  try {
    const raw: Record<string, string> = await krakenPrivate("/0/private/Balance", key, secret);
    const totals = new Map<string, number>();
    for (const [asset, v] of Object.entries(raw)) {
      const amount = Number(v);
      if (!(amount > 1e-8)) continue;
      const n = normalize(asset);
      totals.set(n, (totals.get(n) ?? 0) + amount);
    }

    // Precios en EUR (públicos). Solo se piden pares que existen.
    const pairsRes = await (await fetch(`${KRAKEN}/0/public/AssetPairs`)).json();
    const byAlt = new Map<string, string>();
    for (const [name, p] of Object.entries<any>(pairsRes.result ?? {})) byAlt.set(p.altname, name);
    const wanted: string[] = [];
    const xstockPairByAsset = new Map<string, { alt: string; key: string }>();
    for (const a of totals.keys()) {
      if (a === "EUR") continue;
      const alt = a === "USD" ? "EURUSD" : `${a}EUR`;
      if (byAlt.has(alt)) wanted.push(alt);
    }

    // Kraken publica las xStocks como pares contra USD, con una "x" minúscula
    // al final del activo base (por ejemplo AAPLxUSD). No convertir esa x a mayúscula.
    for (const [pairName, p] of Object.entries<any>(pairsRes.result ?? {})) {
      const base = String(p.base ?? "");
      if (p.quote === "ZUSD" && p.status === "online" && /^[A-Z0-9]{1,10}x$/.test(base)) {
        const alt = String(p.altname ?? "");
        if (totals.has(base) && alt) {
          xstockPairByAsset.set(base, { alt, key: pairName });
          wanted.push(alt);
        }
      }
    }

    const prices = new Map<string, number>();
    const opens = new Map<string, number>(); // precio de apertura de hoy (00:00 UTC)
    if (wanted.length) {
      const uniqueWanted = [...new Set(wanted)];
      const t = await (await fetch(`${KRAKEN}/0/public/Ticker?pair=${uniqueWanted.join(",")}`)).json();
      for (const [name, v] of Object.entries<any>(t.result ?? {})) {
        for (const [alt, full] of byAlt) if (full === name) { prices.set(alt, Number(v.c?.[0])); opens.set(alt, Number(v.o)); }
        for (const [asset, pair] of xstockPairByAsset) {
          if (pair.alt === name || pair.key === name) prices.set(`USD:${asset}`, Number(v.c?.[0]));
        }
      }
    }

    const balances = [...totals.entries()].map(([asset, amount]) => {
      let eur_price: number | null = null;
      if (asset === "EUR") eur_price = 1;
      else if (asset === "USD") { const p = prices.get("EURUSD"); eur_price = p ? 1 / p : null; }
      else eur_price = prices.get(`${asset}EUR`) ?? null;
      const usd_price = xstockPairByAsset.has(asset) ? (prices.get(`USD:${asset}`) ?? null) : null;
      const open = asset === "EUR" || asset === "USD" ? null : (opens.get(`${asset}EUR`) ?? null);
      const change_pct = eur_price !== null && open && open > 0 ? (eur_price / open - 1) * 100 : null;
      const change_eur = eur_price !== null && open && open > 0 ? amount * (eur_price - open) : null;
      return { asset, amount, eur_price, eur_value: eur_price === null ? null : amount * eur_price, usd_price, change_pct, change_eur };
    }).sort((a, b) => (b.eur_value ?? -1) - (a.eur_value ?? -1));

    const total_eur = balances.reduce((s, b) => s + (b.eur_value ?? 0), 0);
    const change_eur = balances.reduce((s, b) => s + (b.change_eur ?? 0), 0);
    const base = total_eur - change_eur;
    const change_pct = base > 0 ? (change_eur / base) * 100 : null;

    // Solo se guarda si se obtuvieron todos los precios pedidos (evita falsas caídas en la gráfica).
    if (total_eur > 0 && prices.size >= wanted.length) {
      await saveSnapshot(total_eur, totals.get("EUR") ?? 0);
    }
    return reply(req, { configured: true, updated_at: new Date().toISOString(), total_eur, change_eur, change_pct, balances });
  } catch (e) {
    return reply(req, { configured: true, error: String((e as Error).message || e) }, 502);
  }
});
