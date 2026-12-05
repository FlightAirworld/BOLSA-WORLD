// Edge Function: kraken-loss-alert — AVISO por Telegram cuando una moneda abierta cae X % bajo tu precio medio de compra.
// - SOLO AVISA: no compra, no vende, no usa claves de Kraken (solo precios públicos).
// - Agrupa los lotes abiertos (bot + manuales) por moneda y compara el valor actual (tras 0,4 % de comisión estimada) con lo invertido.
// - Avisa al cruzar loss_alert_pct (por defecto 15 %) y de nuevo cada loss_alert_step_pct (10 %) de caída adicional.
//   Si la moneda se recupera (pérdida < mitad del umbral) se rearma y volverá a avisar en una nueva caída.
// - loss_alert_pct = 0 desactiva los avisos. Cron con x-cron-secret o propietario con su JWT. verify_jwt=false.
// - Body {"dry": true}: calcula y devuelve el resultado sin enviar Telegram ni guardar estado.
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const KRAKEN = "https://api.kraken.com";
const FEE = 0.004;
const SB = Deno.env.get("SUPABASE_URL")!, SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const same = (a: string, b: string) => { if (!a || !b || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const fmt = (n: number, d = 2) => n.toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
const tgEsc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    if (!token || !chat) return false;
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true }) });
    return r.ok;
  } catch { return false; }
}
async function price(pair: string): Promise<number> {
  const j = await (await fetch(`${KRAKEN}/0/public/Ticker?pair=${encodeURIComponent(pair)}`)).json();
  if (j.error?.length) throw new Error(j.error.join(", "));
  const t: any = Object.values(j.result ?? {})[0];
  return Number(t?.b?.[0] ?? t?.c?.[0]) || 0;
}

Deno.serve(async (req: Request) => {
  const cronOk = same(req.headers.get("x-cron-secret") ?? "", Deno.env.get("AUTOBUY_CRON_SECRET") ?? "");
  if (!cronOk && !(await isOwner(req))) return json({ error: "No autorizado" }, 401);
  let body: any = {}; try { body = await req.json(); } catch { /* sin cuerpo */ }
  const dry = !!body?.dry;

  const cfgRaw = await (await rest("kraken_autobuy_config?id=eq.1&select=loss_alert_pct,loss_alert_step_pct")).json();
  const cfg = Array.isArray(cfgRaw) ? cfgRaw[0] ?? {} : {};
  const thr = Number(cfg.loss_alert_pct ?? 15), step = Math.max(1, Number(cfg.loss_alert_step_pct ?? 10));
  if (!(thr > 0)) return json({ ok: true, enabled: false });

  const lotsRaw = await (await rest("kraken_autobuy_log?status=eq.ok&sold=eq.false&rule=in.(dca,dip,dip10,dip20,dip25,dip30,manual)&volume=not.is.null&select=pair,eur,volume&limit=5000")).json();
  const by = new Map<string, { cost: number; vol: number }>();
  for (const l of Array.isArray(lotsRaw) ? lotsRaw : []) {
    const v = Number(l.volume), c = Number(l.eur);
    if (!(v > 0) || !(c > 0)) continue;
    const g = by.get(l.pair) ?? { cost: 0, vol: 0 }; g.cost += c; g.vol += v; by.set(l.pair, g);
  }
  const stRaw = await (await rest("kraken_loss_alerts?select=*")).json();
  const state = new Map<string, number>((Array.isArray(stRaw) ? stRaw : []).map((s: any) => [s.pair, Number(s.step) || 0]));

  const report: any[] = [], toAlert: any[] = [], errors: string[] = [];
  for (const [pair, g] of by) {
    try {
      const px = await price(pair); await sleep(250);
      if (!(px > 0)) continue;
      const value = g.vol * px * (1 - FEE), lossPct = (value - g.cost) / g.cost * 100, prev = state.get(pair) ?? 0;
      let lvl = 0;
      if (lossPct <= -thr) lvl = 1 + Math.floor((-lossPct - thr) / step);
      const row = { pair, cost: g.cost, value, loss_pct: lossPct, avg_entry: g.cost / g.vol, price: px, level: lvl, prev };
      report.push(row);
      if (lvl > prev) toAlert.push(row);
      else if (prev > 0 && lossPct >= -thr / 2) { if (!dry) await rest("kraken_loss_alerts?pair=eq." + encodeURIComponent(pair), { method: "PATCH", body: JSON.stringify({ step: 0 }), headers: { Prefer: "return=minimal" } }); }
    } catch (e) { errors.push(`${pair}: ${String((e as Error).message ?? e).slice(0, 80)}`); }
  }

  let telegram: boolean | null = null;
  if (toAlert.length && !dry) {
    toAlert.sort((a, b) => a.loss_pct - b.loss_pct);
    const lines = [`⚠️ <b>Alerta de pérdida · Kraken</b> (umbral −${fmt(thr, 0)} %)`];
    for (const r of toAlert) lines.push(`🔻 <b>${tgEsc(r.pair.replace(/EUR$/, ""))}</b> ${fmt(r.loss_pct, 1)} % · ${fmt(r.value - r.cost)} € latentes\n   Invertido ${fmt(r.cost)} € · precio medio ${fmt(r.avg_entry, r.avg_entry < 1 ? 5 : 2)} € · ahora ${fmt(r.price, r.price < 1 ? 5 : 2)} €`);
    lines.push("Solo es un aviso: el bot no vende con pérdida.");
    telegram = await notify(lines.join("\n"));
    if (telegram) await rest("kraken_loss_alerts?on_conflict=pair", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(toAlert.map((r) => ({ pair: r.pair, step: r.level, last_loss_pct: r.loss_pct, alerted_at: new Date().toISOString() }))) });
  }
  return json({ ok: true, dry, threshold_pct: thr, step_pct: step, pairs: by.size, alerts: toAlert.map((r) => ({ pair: r.pair, loss_pct: Math.round(r.loss_pct * 10) / 10, level: r.level })), telegram, errors, ...(dry ? { report } : {}) });
});
