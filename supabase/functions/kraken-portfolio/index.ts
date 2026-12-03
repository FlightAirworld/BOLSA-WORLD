// Edge Function: kraken-portfolio — SOLO LECTURA de saldos de Kraken.
// - Exige sesión de BOLSA-WORLD (JWT) y comprueba que sea la cuenta propietaria.
// - Las claves viven en Secrets de Supabase: KRAKEN_API_KEY y KRAKEN_API_SECRET.
// - Solo llama a /0/private/Balance. No existe ninguna llamada que cree o cancele órdenes.
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const ALLOWED_ORIGINS = ["https://bolsa-world.onrender.com"];
const KRAKEN = "https://api.kraken.com";

const cors = (req: Request) => {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
};
const reply = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function isOwner(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (!(await isOwner(req))) return reply(req, { error: "No autorizado" }, 401);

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
    for (const a of totals.keys()) {
      if (a === "EUR") continue;
      const alt = a === "USD" ? "EURUSD" : `${a}EUR`;
      if (byAlt.has(alt)) wanted.push(alt);
    }
    const prices = new Map<string, number>();
    if (wanted.length) {
      const t = await (await fetch(`${KRAKEN}/0/public/Ticker?pair=${wanted.join(",")}`)).json();
      for (const [name, v] of Object.entries<any>(t.result ?? {})) {
        for (const [alt, full] of byAlt) if (full === name) prices.set(alt, Number(v.c?.[0]));
      }
    }

    const balances = [...totals.entries()].map(([asset, amount]) => {
      let eur_price: number | null = null;
      if (asset === "EUR") eur_price = 1;
      else if (asset === "USD") { const p = prices.get("EURUSD"); eur_price = p ? 1 / p : null; }
      else eur_price = prices.get(`${asset}EUR`) ?? null;
      return { asset, amount, eur_price, eur_value: eur_price === null ? null : amount * eur_price };
    }).sort((a, b) => (b.eur_value ?? -1) - (a.eur_value ?? -1));

    const total_eur = balances.reduce((s, b) => s + (b.eur_value ?? 0), 0);
    return reply(req, { configured: true, updated_at: new Date().toISOString(), total_eur, balances });
  } catch (e) {
    return reply(req, { configured: true, error: String((e as Error).message || e) }, 502);
  }
});
