"use strict";

// BOLSA-WORLD: panel privado. El frontend nunca contiene service_role ni otros secretos.
const SUPABASE_URL = "https://fhdhylystuhpzifxorer.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_Dab2BZ5toUqH5e1WCxTJJA_ooiMJQ1o";
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const $ = (id) => document.getElementById(id);
const authGate = $("authGate");
const privatePanel = $("privatePanel");
const loginForm = $("loginForm");
const resetForm = $("resetForm");
const resetMessage = $("resetMessage");
const authMessage = $("authMessage");
const recoveryQuery = new URLSearchParams(window.location.search);
const recoveryHash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
let recoveryMode = recoveryQuery.get("recovery") === "1" || recoveryHash.get("type") === "recovery";
const signOutButton = $("signOut");
const connection = $("connection");

// ---- Bloqueo por intentos fallidos: 3 fallos = web bloqueada 24 horas (en este dispositivo) ----
const LOCK_MS = 24 * 60 * 60 * 1000, MAX_FAILS = 3;
const lockUntil = () => Number(localStorage.getItem("bw_lock_until") || 0);
let lockTimer = null;
function showLockScreen() {
  let box = $("lockScreen");
  if (!box) {
    box = document.createElement("div"); box.id = "lockScreen";
    box.style.cssText = "position:fixed;inset:0;z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;background:#090d18;color:#fff;font-family:inherit";
    box.innerHTML = '<div style="font-size:56px">🔒</div><div style="font-size:28px;font-weight:800;color:#ff6b6b;letter-spacing:.04em">WEB BLOQUEADA 24 HORAS</div><div style="color:#91a0b8;font-size:15px">Demasiados intentos fallidos.</div><div id="lockLeft" style="font-size:22px;font-weight:700;font-variant-numeric:tabular-nums"></div>';
    document.body.appendChild(box);
  }
  const tick = () => {
    const left = lockUntil() - Date.now();
    if (left <= 0) { clearInterval(lockTimer); box.remove(); localStorage.removeItem("bw_lock_until"); localStorage.removeItem("bw_fails"); return; }
    const h = Math.floor(left / 3.6e6), m = Math.floor(left % 3.6e6 / 6e4), sec = Math.floor(left % 6e4 / 1e3);
    $("lockLeft").textContent = `Se desbloquea en ${h} h ${String(m).padStart(2, "0")} min ${String(sec).padStart(2, "0")} s`;
  };
  clearInterval(lockTimer); tick(); lockTimer = setInterval(tick, 1000);
}
function isLocked() { if (lockUntil() > Date.now()) { showLockScreen(); return true; } return false; }
function registerFail() {
  const n = Number(localStorage.getItem("bw_fails") || 0) + 1;
  if (n >= MAX_FAILS) { localStorage.setItem("bw_lock_until", String(Date.now() + LOCK_MS)); localStorage.setItem("bw_fails", "0"); showLockScreen(); }
  else { localStorage.setItem("bw_fails", String(n)); }
  return MAX_FAILS - n;
}
isLocked();

const sb = window.supabase?.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[c]));
const money = (value, currency="EUR") => {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("es-ES", {
    style:"currency", currency, maximumFractionDigits:2
  }).format(n);
};
const number = (value, digits=4) => new Intl.NumberFormat("es-ES", {
  maximumFractionDigits:digits
}).format(Number(value) || 0);

function showLogin(message = "Acceso reservado a la cuenta propietaria.") {
  authGate.hidden = false;
  loginForm.hidden = false;
  resetForm.hidden = true;
  privatePanel.hidden = true;
  signOutButton.hidden = true;
  authMessage.textContent = message;
  if (connection) connection.textContent = "Sesión no iniciada";
}

function showPasswordReset(message = "La contraseña debe tener al menos 8 caracteres.") {
  authGate.hidden = false;
  loginForm.hidden = true;
  resetForm.hidden = false;
  privatePanel.hidden = true;
  signOutButton.hidden = true;
  resetMessage.textContent = message;
  if (connection) connection.textContent = "Restablecer contraseña";
}

function showPrivatePanel() {
  authGate.hidden = true;
  privatePanel.hidden = false;
  signOutButton.hidden = false;
  if (connection) connection.textContent = "Sesión privada activa";
}

async function loadTelegramRecords(accessToken) {
  const rows = $("telegramRows");
  const status = $("telegramStatus");
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/bot-positions`, {
      method: "GET",
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${accessToken}`
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    const positions = Array.isArray(data.positions) ? data.positions : [];
    if (!positions.length) {
      rows.innerHTML = '<tr><td colspan="7" class="muted">Todavía no hay registros de Telegram.</td></tr>';
    } else {
      rows.innerHTML = positions.map(p => {
        const open = p.status === "open";
        const buy = Number(p.buy_price);
        const price = open ? Number(p.current_price) : Number(p.close_price);
        const currency = p.currency === "USD" ? "USD" : "EUR";
        const change = Number.isFinite(price) && Number.isFinite(buy) && buy > 0
          ? (price / buy - 1) * 100 : null;
        const dateValue = open ? p.opened_at : p.closed_at;
        const date = dateValue ? new Date(dateValue).toLocaleDateString("es-ES") : "—";
        return `<tr>
          <td class="asset">${esc(p.symbol)}<small>Telegram · ${p.source === "sim" ? "registro marcado como simulado" : "anotación"}</small></td>
          <td>${number(p.units)}</td><td>${money(buy,currency)}</td>
          <td>${Number.isFinite(price) ? money(price,currency) : "—"}</td>
          <td class="${change === null ? "" : change >= 0 ? "positive" : "negative"}">${change === null ? "—" : `${change >= 0 ? "+" : ""}${number(change,2)} %`}</td>
          <td><span class="pill ${open ? "" : "pending"}">${open ? "Abierta" : "Cerrada"}</span></td>
          <td>${date}</td></tr>`;
      }).join("");
    }
    status.textContent = `Registros recuperados: ${positions.length}. Telegram se conserva como registro; no ejecuta operaciones.`;
  } catch (error) {
    rows.innerHTML = `<tr><td colspan="7" class="muted">No se pudieron cargar los registros: ${esc(error.message || "error de conexión")}.</td></tr>`;
    status.textContent = "La conexión de lectura de Telegram necesita revisión. No se ha borrado ningún registro.";
  }
}


// ---------- Kraken (solo lectura, vía Edge Function) ----------
let krakenStamp = "", krakenMode = "";
function renderKrakenStatus() {
  const st = $("krakenStatus"); if (!st || !krakenStamp) return;
  st.textContent = `Saldo actualizado: ${krakenStamp}.` + (krakenMode ? ` Compra automática: ${krakenMode}.` : "");
}
async function loadKraken(accessToken, silent = false) {
  const pill = $("krakenPill"), status = $("krakenStatus"), rows = $("krakenRows"), total = $("krakenTotal");
  if (!silent) { pill.textContent = "Consultando…"; pill.className = "pill pending"; }
  try {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/kraken-portfolio`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` }
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    if (d.configured === false) {
      pill.textContent = "Faltan claves API";
      status.textContent = "La función está lista, pero faltan los secretos KRAKEN_API_KEY y KRAKEN_API_SECRET en Supabase.";
      rows.innerHTML = '<tr><td colspan="4" class="muted">Sin conexión todavía.</td></tr>';
      total.textContent = "—";
      return;
    }
    const list = Array.isArray(d.balances) ? d.balances : [];
    const pct = (v) => v === null || v === undefined ? "—" : `<span class="${v >= 0 ? "up" : "down"}">${v >= 0 ? "+" : ""}${number(v, 2)}%</span>`;
    rows.innerHTML = list.length ? list.map(b => `<tr>
      <td class="asset">${esc(b.asset)}<br><small class="muted">${number(b.amount, 6)}</small></td>
      <td>${b.eur_price === null ? "—" : money(b.eur_price)}</td>
      <td>${b.asset === "EUR" ? "—" : pct(b.change_pct)}</td>
      <td>${b.eur_value === null ? "sin precio en €" : money(b.eur_value)}</td></tr>`).join("")
      : '<tr><td colspan="4" class="muted">La cuenta no tiene saldo.</td></tr>';
    total.textContent = money(d.total_eur);
    const cashEl = $("krakenCash"); if (cashEl) cashEl.textContent = money(Number((list.find(x => x.asset === "EUR") || {}).amount) || 0);
    krakenPrices = Object.fromEntries(list.filter(b => b.eur_price !== null).map(b => [b.asset, b.eur_price]));
    krakenBalancesOk = true;
    renderPnl();
    addEquityPoint(Date.now(), Number(d.total_eur));
    const ch = $("krakenChange");
    if (ch) ch.innerHTML = d.change_pct === null || d.change_pct === undefined ? "" : `Hoy: ${pct(d.change_pct)} (${d.change_eur >= 0 ? "+" : ""}${money(d.change_eur)})`;
    const live = $("krakenLive"); if (live) live.textContent = "En directo: se actualiza cada 30 s. «Hoy» = variación desde la apertura de las 00:00 UTC.";
    pill.textContent = "Conectado"; pill.className = "pill";
    const pp = $("portfolioPill"); if (pp) { pp.textContent = "En directo"; pp.className = "pill"; }
    krakenStamp = new Date(d.updated_at).toLocaleString("es-ES"); renderKrakenStatus();
  } catch (e) {
    krakenBalancesOk = false;
    pill.textContent = "Error"; pill.className = "pill pending";
    status.textContent = `No se pudo leer Kraken: ${e.message || "error de conexión"}.`;
    rows.innerHTML = '<tr><td colspan="4" class="muted">Sin datos.</td></tr>';
  }
}

// ---------- Kraken · compra automática (estado y pausa) ----------
let abEnabled = false;
const ruleLabel = (r) => r === "dca" ? "Periódica" : r === "sell" ? "Venta" : r === "manual" ? "Compra manual" : r === "info" ? "Info" : r === "dip10" ? "Caída −10%" : r === "dip20" ? "Caída −20%" : r === "dip25" ? "Caída −25%" : r === "dip30" ? "Caída −30%" : "Caída";
async function loadAutobuy() {
  const pill = $("abPill"), rows = $("abRows"), btn = $("abToggle"), st = $("abStatus");
  try {
    const { data: cfg, error } = await sb.from("kraken_autobuy_config").select("*").eq("id", 1).maybeSingle();
    if (error) throw error;
    if (!cfg) { pill.textContent = "Sin configurar"; rows.innerHTML = '<tr><td colspan="5" class="muted">Ejecuta la migración SQL de kraken_autobuy.</td></tr>'; return; }
    abEnabled = !!cfg.enabled;
    abSellPct = Number(cfg.sell_pct) || 0;
    abTrailPct = Number(cfg.trail_pct) || 0;
    const { data: lots, error: lotsErr } = await sb.from("kraken_autobuy_log").select("*").in("rule", ["dca", "dip", "dip10", "dip20", "dip25", "dip30", "manual"]).eq("status", "ok").order("created_at", { ascending: false }).limit(1000);
    if (!lotsErr) { botLots = lots || []; renderPnl(); }
    pill.textContent = !abEnabled ? "Pausada" : "Activa";
    krakenMode = !abEnabled ? "pausada" : "activa (compra en caídas y vende con beneficio, con topes de gasto)"; renderKrakenStatus();
    pill.className = abEnabled ? "pill" : "pill pending";
    btn.hidden = false; btn.textContent = abEnabled ? "Pausar" : "Activar";
    const d = Math.min(Number(cfg.dip_eur) || 0, Number(cfg.max_order_eur) || 0);
    st.textContent = `Vigila criptomonedas EUR líquidas cada hora · Solo monedas que mueven más de ${money(cfg.min_volume_eur)} al día (primero las más grandes) · Compra única de ${money(d)} por moneda cuando cae un 20% desde su máximo de 30 días (una vez cada 30 días por moneda) · Venta al +${cfg.sell_pct}% sobre precio medio ponderado` + (Number(cfg.dca_eur) > 0 ? ` · Periódica adicional: ${money(cfg.dca_eur)} cada ${cfg.dca_interval_days} d` : "") + ` · Topes: ${money(cfg.max_order_eur)}/orden, ${money(cfg.max_day_eur)}/día, ${money(cfg.max_month_eur)}/mes.`;
    const { data: log } = await sb.from("kraken_autobuy_log").select("*").order("created_at", { ascending: false }).limit(10);
    const label = { ok: "Hecha", error: "Error", pending: "Pendiente", sin_saldo: "Sin saldo", aviso: "Aviso" };
    rows.innerHTML = (log || []).length ? log.map(l => `<tr><td>${esc(new Date(l.created_at).toLocaleString("es-ES"))}</td><td>${esc(l.pair)}</td><td>${ruleLabel(l.rule)}</td><td>${money(l.eur)}</td><td>${esc(label[l.status] || l.status)}</td></tr>`).join("")
      : '<tr><td colspan="5" class="muted">Todavía no hay órdenes.</td></tr>';
  } catch (e) {
    pill.textContent = "No disponible"; rows.innerHTML = `<tr><td colspan="5" class="muted">${esc(e.message || "error")}</td></tr>`;
  }
}
// Recarga solo la lista de compras (nuevas compras, número fijo, stop aplicado) sin tocar el resto del panel.
async function refreshLots() {
  try {
    const { data: lots, error } = await sb.from("kraken_autobuy_log").select("*").in("rule", ["dca", "dip", "dip10", "dip20", "dip25", "dip30", "manual"]).eq("status", "ok").order("created_at", { ascending: false }).limit(1000);
    if (!error && lots) { botLots = lots; renderPnl(); }
  } catch { /* se reintenta en 30 s */ }
}
async function toggleAutobuy() {
  const btn = $("abToggle"); btn.disabled = true;
  try {
    const { error } = await sb.from("kraken_autobuy_config").update({ enabled: !abEnabled, updated_at: new Date().toISOString() }).eq("id", 1);
    if (error) throw error;
    await loadAutobuy();
  } catch (e) { $("abStatus").textContent = `No se pudo cambiar: ${e.message || "error"}.`; }
  finally { btn.disabled = false; }
}

// ---------- Resumen de las últimas 24 h (informes de cada ejecución del bot) ----------
async function loadDailySummary() {
  const pill = $("sumPill"), box = $("sumCards"), reasons = $("sumReasons"), runsEl = $("sumRuns");
  if (!pill) return;
  try {
    const since = new Date(Date.now() - 86400e3).toISOString();
    const [r1, r2] = await Promise.all([
      sb.from("kraken_autobuy_runs").select("run_at,ok,liquid,in_dip,bought,sold,errors,skipped,dip_pairs,error").gte("run_at", since).order("run_at", { ascending: false }),
      sb.from("kraken_autobuy_log").select("pair,rule,eur,status,created_at").gte("created_at", since)
    ]);
    if (r1.error) throw r1.error;
    if (r2.error) throw r2.error;
    const R = r1.data || [], L = r2.data || [];
    const buys = L.filter(l => l.status === "ok" && ["dca", "dip", "dip10", "dip20", "dip30"].includes(l.rule));
    const sells = L.filter(l => l.status === "ok" && l.rule === "sell");
    const errs = L.filter(l => l.status === "error");
    const sum = (a) => a.reduce((s, l) => s + (Number(l.eur) || 0), 0);
    const dip = new Set(); R.forEach(r => (Array.isArray(r.dip_pairs) ? r.dip_pairs : []).forEach(p => dip.add(p)));
    const skipped = {}; R.forEach(r => Object.entries(r.skipped || {}).forEach(([k, v]) => { skipped[k] = (skipped[k] || 0) + Number(v); }));
    const liquid = R.length ? Math.max(...R.map(r => Number(r.liquid) || 0)) : 0;
    const failed = R.filter(r => !r.ok).length;
    const totalSkip = Object.values(skipped).reduce((s, v) => s + v, 0);
    const dipTxt = dip.size ? [...dip].slice(0, 6).join(", ") + (dip.size > 6 ? "…" : "") : "Ninguna";
    box.innerHTML = [
      ["EJECUCIONES", R.length, failed ? `${failed} con error` : `${liquid} monedas vigiladas`],
      ["CON CAÍDA PARA COMPRAR", dip.size, dipTxt],
      ["COMPRAS", buys.length, money(sum(buys))],
      ["VENTAS", sells.length, money(sum(sells))],
      ["DESCARTADAS", totalSkip, errs.length ? `${errs.length} error${errs.length === 1 ? "" : "es"}` : "Sin errores"]
    ].map(([t, v, s]) => `<div class="summary-card"><small>${t}</small><b>${esc(v)}</b><span class="tiny muted">${esc(s)}</span></div>`).join("");
    const sk = Object.entries(skipped).sort((a, b) => b[1] - a[1]);
    reasons.innerHTML = sk.length ? sk.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join("")
      : '<tr><td colspan="2" class="muted">Nada descartado en las últimas 24 h.</td></tr>';
    runsEl.innerHTML = R.length ? R.slice(0, 24).map(r => `<tr><td>${esc(new Date(r.run_at).toLocaleString("es-ES"))}</td><td>${r.ok ? "Bien" : `Error${r.error ? ": " + esc(String(r.error).slice(0, 60)) : ""}`}</td><td>${r.in_dip || 0}</td><td>${r.bought || 0}</td><td>${r.sold || 0}</td><td>${Object.values(r.skipped || {}).reduce((s, v) => s + Number(v), 0)}</td></tr>`).join("")
      : '<tr><td colspan="6" class="muted">Todavía no hay informes. El primero llega con la próxima ejecución (minuto 5 de cada hora).</td></tr>';
    pill.textContent = R.length ? "Actualizado" : "Esperando datos"; pill.className = R.length ? "pill" : "pill pending";
  } catch (e) {
    pill.textContent = "No disponible"; pill.className = "pill pending";
    box.innerHTML = `<p class="muted">${esc(e.message || "error")}</p>`;
  }
}

// ---------- Ganancias y pérdidas de la compra automática ----------
const FEE = 0.004; // comisión estimada por operación (aprox.)
let krakenPrices = {};   // activo -> precio en EUR (de kraken-portfolio)
let krakenBalancesOk = false; // true cuando la última lectura de saldos de Kraken fue bien
let botLots = null;      // compras del bot y manuales (kraken_autobuy_log)
let abSellPct = 25;
let abTrailPct = 0;     // stop dinámico de venta (trail_pct de la configuración del bot)
const signed = (v) => `${v >= 0 ? "+" : "−"}${money(Math.abs(v))}`;
const cls = (v) => (v >= 0 ? "up" : "down");
// Señal de venta por compra abierta (misma lógica que el bot, lote a lote):
//   verde    = ya superó el objetivo: el bot lo vigila y vende al bajar trail_pct % desde el máximo (o si vuelve al objetivo)
//   amarillo = falta poco para el objetivo (SIG_NEAR % o menos)
//   rojo     = todavía lejos del objetivo
const SIG_NEAR = 3;
function sellSignal(l, px) {
  const cost = Number(l.eur), vol = Number(l.volume);
  if (!(px > 0) || !(cost > 0) || !(vol > 0) || !(abSellPct > 0)) return '<td class="sig" title="Sin precio u objetivo">—</td>';
  const target = (cost / vol) * (1 + abSellPct / 100) / (1 - FEE);
  const peak = Number(l.peak_price) || 0;
  const eu = (v) => `${number(v, v < 1 ? 6 : 4)} €`;
  if (peak >= target || px >= target) {
    const top = Math.max(peak, px);
    const back = peak >= target && px < target;           // superó el objetivo y ha vuelto a él: el bot vende en la próxima revisión
    const stopTxt = abTrailPct > 0 ? `Vende si baja a ${eu(top * (1 - abTrailPct / 100))} (−${abTrailPct} % desde el máximo ${eu(top)}) o si vuelve a ${eu(target)}.` : `Vende al llegar a ${eu(target)}.`;
    const label = back || abTrailPct <= 0 ? "Venta inminente" : "En seguimiento";
    return `<td class="sig sig-g" title="${esc(`Objetivo ${eu(target)} alcanzado. ${stopTxt} El bot revisa cada 5 minutos.`)}"><i></i>${label}</td>`;
  }
  const gap = (target / px - 1) * 100;
  const near = gap <= SIG_NEAR;
  return `<td class="sig ${near ? "sig-y" : "sig-r"}" title="${esc(`Objetivo ${eu(target)}. Precio actual ${eu(px)}.`)}"><i></i>Falta ${number(gap, 1)} %</td>`;
}
// Aplicaciones del stop (stop_hits del lote): 1 rojo, 2 amarillo, 3 verde (el bot vende). Sin aplicaciones: «—».
const STOP_HITS_TO_SELL = 3; // igual que en la función kraken-autobuy
let openTotal = 0; // compras abiertas ahora (se recalcula en cada renderPnl)
function stopHitsCell(l) {
  const n = Math.min(Math.max(Number(l.stop_hits) || 0, 0), STOP_HITS_TO_SELL);
  // Primer número: posición fija que le asignó el bot al entrar (1 = la que más ganaba). Segundo: total de compras abiertas ahora (sube con cada compra nueva y baja con cada venta).
  const rk = Number(l.entry_rank);
  const rank = Number.isFinite(rk) && rk > 0 && l.entry_rank !== null
    ? `<div class="entry-rank" title="Posición fija al entrar: ${rk}. Compras abiertas ahora: ${openTotal}.">${rk}/${openTotal}</div>` : "";
  if (n <= 0) return `<td class="hits" title="Sin aplicaciones del stop">—${rank}</td>`;
  const c = n >= 3 ? "g" : n === 2 ? "y" : "r";
  const tip = n >= 3 ? "Stop aplicado 3/3: el bot vende en la próxima revisión." : `Stop aplicado ${n}/${STOP_HITS_TO_SELL}. Si el precio se recupera, vuelve a 0.`;
  return `<td class="hits" title="${esc(tip)}"><span class="ball ball-${c}">${n}</span>${rank}</td>`;
}
// Nombre real de la moneda a partir del par de Kraken (XDGEUR → Dogecoin). Si no está en la lista, se muestra el símbolo.
const COIN_NAMES = {XBT:"Bitcoin",BTC:"Bitcoin",ETH:"Ethereum",XDG:"Dogecoin",DOGE:"Dogecoin",SOL:"Solana",XRP:"XRP",ADA:"Cardano",BNB:"BNB",TRX:"TRON",AVAX:"Avalanche",DOT:"Polkadot",LINK:"Chainlink",LTC:"Litecoin",BCH:"Bitcoin Cash",XLM:"Stellar",ATOM:"Cosmos",UNI:"Uniswap",AAVE:"Aave",ALGO:"Algorand",HBAR:"Hedera",SUI:"Sui",TAO:"Bittensor",INJ:"Injective",ARB:"Arbitrum",OP:"Optimism",STRK:"Starknet",QNT:"Quant",PEPE:"Pepe",SHIB:"Shiba Inu",APE:"ApeCoin",ENA:"Ethena",CRV:"Curve DAO",PAXG:"PAX Gold",XAUT:"Tether Gold",AR:"Arweave",ASTER:"Aster",AVA:"Travala",WELL:"Moonwell",XDC:"XDC Network",VVV:"Venice Token",WIN:"WINkLink",KAITO:"Kaito",NIGHT:"Midnight",MON:"Monad",FHE:"Mind Network",NEAR:"NEAR Protocol",FIL:"Filecoin",ICP:"Internet Computer",APT:"Aptos",RUNE:"THORChain",MKR:"Maker",SAND:"The Sandbox",MANA:"Decentraland",GRT:"The Graph",FET:"Fetch.ai",RENDER:"Render",IMX:"Immutable",SEI:"Sei",TIA:"Celestia",JUP:"Jupiter",WLD:"Worldcoin",ONDO:"Ondo",POL:"Polygon",MATIC:"Polygon",ETC:"Ethereum Classic",XMR:"Monero",ZEC:"Zcash",DASH:"Dash",EOS:"EOS",KSM:"Kusama",FLR:"Flare",TON:"Toncoin",BONK:"Bonk",WIF:"dogwifhat",TRUMP:"Official Trump",USDT:"Tether",USDC:"USD Coin"};
const pairBase = (pair) => String(pair || "").replace(/(EUR|USD)$/, "");
const coinName = (pair) => COIN_NAMES[pairBase(pair)] || pairBase(pair);
const coinCell = (pair) => { const b = pairBase(pair), n = COIN_NAMES[b]; return n ? `${esc(n)}<small>${esc(b)}</small>` : esc(b); };
// Máximo y mínimo alcanzados por cada compra abierta (resultado en € y %). Se guardan en el navegador por id de compra.
const MM_KEY = "bw_minmax_v1";
let minMax = {};
try { minMax = JSON.parse(localStorage.getItem(MM_KEY) || "{}") || {}; } catch { minMax = {}; }
function trackMinMax(l, res, cost, vol) {
  const id = l.id;
  if (id == null || !Number.isFinite(res) || !(cost > 0)) return null;
  const k = String(id), m = minMax[k] || { max: res, min: res };
  let changed = !minMax[k];
  // Valores guardados por el bot en Supabase (precio máx./mín.) convertidos a resultado, para que coincidan en todos los dispositivos.
  const toRes = (p) => (Number(p) > 0 ? vol * Number(p) * (1 - FEE) - cost : null);
  const dbMax = toRes(l.max_price), dbMin = toRes(l.min_price);
  if (dbMax !== null && dbMax > m.max) { m.max = dbMax; changed = true; }
  if (dbMin !== null && dbMin < m.min) { m.min = dbMin; changed = true; }
  if (res > m.max) { m.max = res; changed = true; }
  if (res < m.min) { m.min = res; changed = true; }
  minMax[k] = m;
  if (changed) { try { localStorage.setItem(MM_KEY, JSON.stringify(minMax)); } catch { /* sin espacio */ } }
  return m;
}
const mmPct = (v, cost) => `${v >= 0 ? "+" : "−"}${number(Math.abs(v / cost * 100), 1)} %`;
function renderPnl() {
  if (!botLots) return;
  // Lotes abiertos sin saldo en Kraken (vendidos a mano fuera del bot): si la lectura
  // de saldos está al día y la moneda no tiene precio, es un resto vacío y no se muestra.
  const priceOf = (l) => Number(krakenPrices[String(l.pair).replace(/EUR$/, "")]) || 0;
  const shownLots = botLots.filter(l => l.sold || !krakenBalancesOk || priceOf(l) > 0);
  openTotal = shownLots.filter(l => !l.sold).length;
  let gain = 0, loss = 0, nSold = 0, nLoss = 0, openCost = 0, openPnl = 0, nOpen = 0, noPrice = 0;
  const rowItems = shownLots.map(l => {
    const cost = Number(l.eur), vol = Number(l.volume);
    const when = new Date(l.sold ? (l.sold_at || l.created_at) : l.created_at).toLocaleString("es-ES");
    const openPairLots = botLots.filter(x => x.pair === l.pair && !x.sold);
    const pairCost = openPairLots.reduce((s, x) => s + Number(x.eur || 0), 0);
    const pairVol = openPairLots.reduce((s, x) => s + Number(x.volume || 0), 0);
    const avgEntry = pairVol > 0 ? pairCost / pairVol : Number(l.price);
    const target = (l.sold ? Number(l.price) : avgEntry) * (1 + abSellPct / 100) / (1 - FEE);
    const tgt = Number.isFinite(target) && abSellPct > 0 ? `${number(target, target < 1 ? 6 : 4)} €` : "—";
    let state, value = "—", res = null, sig = "", hits = "", mm = null;
    if (l.sold) {
      value = vol * Number(l.sell_price) * (1 - FEE);
      res = value - cost; nSold++;
      if (res >= 0) gain += res; else { loss += -res; nLoss++; }
      state = '<span class="pill">Vendida</span>';
    } else {
      const px = krakenPrices[String(l.pair).replace(/EUR$/, "")];
      nOpen++; openCost += cost; sig = sellSignal(l, px); hits = stopHitsCell(l);
      if (px > 0) { value = vol * px * (1 - FEE); res = value - cost; openPnl += res; mm = trackMinMax(l, res, cost, vol); } else noPrice++;
      state = '<span class="pill pending">Abierta</span>';
    }
    const pct = res === null ? "" : ` <small>(${res >= 0 ? "+" : ""}${number(res / cost * 100, 1)} %)</small>`;
    return { res, pct: res === null ? null : res / cost * 100, html: `<tr><td class="c-fecha">${esc(when)}</td><td class="asset" title="${esc(l.pair)}">${coinCell(l.pair)}<span class="row-chev" aria-hidden="true">▸</span></td><td class="c-origen">${l.rule === "manual" ? '<span class="pill">Manual</span>' : '<span class="pill pending">Bot</span>'}</td><td class="c-cost">${money(cost)}</td><td class="c-estado">${state}</td><td class="c-objetivo">${tgt}</td>
      <td class="c-valor">${typeof value === "number" ? money(value) : "—"}</td>${sig}${hits}
      <td class="c-resultado ${res === null ? "" : cls(res)}">${mm ? `<div class="mm-max" title="Máximo alcanzado">▲ ${signed(Math.max(mm.max, res))} (${mmPct(Math.max(mm.max, res), cost)})</div>` : ""}${res === null ? "—" : signed(res) + pct}${mm ? `<div class="mm-min" title="Mínimo alcanzado">▼ ${signed(Math.min(mm.min, res))} (${mmPct(Math.min(mm.min, res), cost)})</div>` : ""}</td>
      ${l.sold ? '<td class="row-act muted">—</td>' : `<td class="row-act"><button type="button" class="ra-buy" data-act="buy" data-pair="${esc(l.pair)}">COMPRA</button><button type="button" class="ra-sell" data-act="sell" data-pair="${esc(l.pair)}">VENDE</button></td>`}</tr>`, sold: !!l.sold, at: Date.parse(l.sold_at || l.created_at) || 0 };
  });
  // Abiertas arriba por % de resultado (mayor ganancia primero, mayores pérdidas abajo); sin precio ("—") al final. Vendidas por fecha de venta, la última arriba.
  const openItems = rowItems.filter(r => !r.sold).sort((x, y) => (x.pct === null) - (y.pct === null) || (y.pct ?? -Infinity) - (x.pct ?? -Infinity));
  const soldItems = rowItems.filter(r => r.sold).sort((x, y) => y.at - x.at);
  $("pnlRows").innerHTML = openItems.length ? openItems.map(r => r.html).join("")
    : `<tr><td colspan="11" class="muted">${soldItems.length ? "No hay compras abiertas." : "Todavía no hay compras registradas."}</td></tr>`;
  const soldBody = $("pnlSoldRows");
  if (soldBody) soldBody.innerHTML = soldItems.length ? soldItems.map(r => r.html).join("") : '<tr><td colspan="9" class="muted">Todavía no hay ventas cerradas.</td></tr>';
  const g = $("pnlGain"); g.textContent = money(gain); g.className = "up";
  $("pnlGainSub").textContent = `${nSold} venta${nSold === 1 ? "" : "s"} cerrada${nSold === 1 ? "" : "s"}`;
  const lo = $("pnlLoss"); lo.textContent = money(loss); lo.className = loss > 0 ? "down" : "up";
  $("pnlLossSub").textContent = nLoss ? `${nLoss} venta${nLoss === 1 ? "" : "s"} con pérdida` : "Ninguna venta con pérdida";
  const op = $("pnlOpen"); op.textContent = signed(openPnl); op.className = cls(openPnl);
  $("pnlOpenSub").textContent = `${nOpen} compra${nOpen === 1 ? "" : "s"} abierta${nOpen === 1 ? "" : "s"} · ${money(openCost)} invertidos · latente`;
  const total = gain - loss + openPnl, t = $("pnlTotal"); t.textContent = signed(total); t.className = cls(total);
  $("pnlTotalSub").textContent = `Realizado ${signed(gain - loss)} · latente ${signed(openPnl)}`;
  const pill = $("pnlPill"); pill.textContent = noPrice ? "Faltan precios" : "Actualizado"; pill.className = noPrice ? "pill pending" : "pill";
}

// Botones COMPRA / VENDE de cada fila (usan el mismo flujo con confirmación que «Criptomonedas más activas»).
$("pnlRows").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn || btn.disabled) return;
  const pair = btn.dataset.pair, base = String(pair).replace(/EUR$/, "");
  if (!window.clTrade) return;
  window.clTrade[btn.dataset.act]({ pair, base, name: base, last: Number(krakenPrices[base]) || 0 });
});

// Listado compacto en móvil: tocar una fila despliega la tarjeta completa con
// todos los datos y los botones; tocarla otra vez la vuelve a plegar.
for (const body of [$("pnlRows"), $("pnlSoldRows")]) {
  if (!body) continue;
  body.addEventListener("click", (e) => {
    if (e.target.closest("button, a, input, select")) return;
    const tr = e.target.closest("tr");
    if (tr) tr.classList.toggle("open");
  });
}

// ---------- Gráfica en tiempo real del valor de la cartera ----------
const RANGE_MS = { "1h": 3600e3, "24h": 86400e3, "7d": 7 * 86400e3, "todo": Infinity };
let eqChart = null, eqRange = "24h";
const fmtTime = (ms, long) => new Date(ms).toLocaleString("es-ES", long
  ? { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }
  : (eqRange === "1h" || eqRange === "24h" ? { hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "short" }));
// Flecha de tendencia: verde ▲ si sube, roja ▼ si baja, amarilla ▶ si se queda igual (comparado al céntimo).
const TREND = { up: { a: "▲", c: "#4ade80" }, down: { a: "▼", c: "#f87171" }, flat: { a: "▶", c: "#e7bd63" } };
const trendOf = (prev, cur) => {
  if (!Number.isFinite(prev) || !Number.isFinite(cur)) return TREND.flat;
  const d = Math.round(cur * 100) - Math.round(prev * 100);
  return d > 0 ? TREND.up : d < 0 ? TREND.down : TREND.flat;
};
const trendAt = (data, i) => trendOf(data[i - 1]?.y, data[i]?.y);
function ensureChart() {
  if (eqChart || !window.Chart) return eqChart;
  const ctx = $("equityChart").getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 0, 300);
  grad.addColorStop(0, "rgba(231,189,99,.30)"); grad.addColorStop(1, "rgba(231,189,99,0)");
  eqChart = new Chart(ctx, {
    type: "line",
    data: { datasets: [{ data: [], borderColor: "#e7bd63", backgroundColor: grad, fill: true, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: .25 }] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        title: (items) => fmtTime(items[0].parsed.x, true),
        label: (item) => `${money(item.parsed.y)}  ${trendAt(item.dataset.data, item.dataIndex).a}`,
        labelTextColor: (item) => trendAt(item.dataset.data, item.dataIndex).c } } },
      scales: {
        x: { type: "linear", grid: { color: "#25324933" }, ticks: { color: "#91a0b8", maxTicksLimit: 6, callback: (v) => fmtTime(v, false) } },
        y: { grace: "5%", grid: { color: "#253249" }, ticks: { color: "#91a0b8", callback: (v) => money(v) } }
      }
    }
  });
  return eqChart;
}
function updateChartInfo() {
  const d = eqChart?.data.datasets[0].data || [], info = $("chartInfo");
  if (!d.length) { info.textContent = "Aún no hay historial. Se guarda un punto cada 5 min (y cada 30 s con el panel abierto)."; return; }
  const first = d[0].y, last = d[d.length - 1].y, diff = last - first;
  const t = trendAt(d, d.length - 1);
  info.innerHTML = `Ahora: <b>${money(last)}</b> <span style="color:${t.c};font-weight:800">${t.a}</span> · Variación en el periodo: <span class="${cls(diff)}">${signed(diff)}</span> · ${d.length} puntos. Incluye ingresos o retiradas de fondos si los hubo.`;
}
function addEquityPoint(ms, v) {
  const c = ensureChart(); if (!c || !Number.isFinite(v)) return;
  const data = c.data.datasets[0].data, last = data[data.length - 1];
  if (last && Math.abs(ms - last.x) < 20000) return; // evita duplicados (función + tiempo real)
  data.push({ x: ms, y: v });
  const lim = RANGE_MS[eqRange]; if (lim !== Infinity) while (data.length && data[0].x < Date.now() - lim) data.shift();
  c.update("none"); updateChartInfo();
}
async function loadEquity() {
  const info = $("chartInfo");
  if (!ensureChart()) { info.textContent = "No se pudo cargar la librería de gráficas."; return; }
  try {
    let q = sb.from("kraken_equity").select("ts,total_eur").order("ts", { ascending: false }).limit(5000);
    if (RANGE_MS[eqRange] !== Infinity) q = q.gte("ts", new Date(Date.now() - RANGE_MS[eqRange]).toISOString());
    const { data, error } = await q; if (error) throw error;
    eqChart.data.datasets[0].data = (data || []).reverse().map(r => ({ x: Date.parse(r.ts), y: Number(r.total_eur) }));
    eqChart.update("none"); updateChartInfo();
  } catch (e) { info.textContent = `No se pudo leer el historial: ${e.message || "error"}.`; }
}
function subscribeEquity() {
  if (window.__eqChan) return;
  const pill = $("chartPill");
  window.__eqChan = sb.channel("equity-live")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "kraken_equity" },
        (p) => addEquityPoint(Date.parse(p.new.ts), Number(p.new.total_eur)))
    .subscribe((st) => {
      const ok = st === "SUBSCRIBED";
      pill.textContent = ok ? "En directo" : "Reconectando…"; pill.className = ok ? "pill" : "pill pending";
    });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest?.("#rangeBtns button"); if (!b) return;
  eqRange = b.dataset.range;
  document.querySelectorAll("#rangeBtns button").forEach(x => x.classList.toggle("active", x === b));
  loadEquity();
});

async function validateAndOpen(session) {
  if (!session?.user || session.user.id !== OWNER_UID ||
      String(session.user.email || "").toLowerCase() !== OWNER_EMAIL) {
    if (session) await sb.auth.signOut();
    showLogin("Esta cuenta no está autorizada para BOLSA-WORLD.");
    return;
  }
  showPrivatePanel();
  if (!window.__krakenTimer) {
    const tick = async () => {
      if (document.hidden) return;
      const { data } = await sb.auth.getSession();
      if (data.session) { loadKraken(data.session.access_token, true); refreshLots(); }
    };
    window.__krakenTimer = setInterval(tick, 30000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
  }
  await Promise.all([
    loadTelegramRecords(session.access_token),
    loadKraken(session.access_token),
    loadAutobuy(),
    loadDailySummary(),
    loadEquity()
  ]);
  subscribeEquity();
}

if (!sb) {
  showLogin("No se pudo cargar el cliente de autenticación. Comprueba tu conexión e inténtalo de nuevo.");
  loginForm.addEventListener("submit", e => e.preventDefault());
} else {
  const forgotPasswordButton = $("forgotPassword");
  forgotPasswordButton?.addEventListener("click", async () => {
    if (isLocked()) return;
    const email = $("loginEmail").value.trim().toLowerCase();
    if (email !== OWNER_EMAIL) {
      authMessage.textContent = "Introduce el correo autorizado de BOLSA-WORLD.";
      return;
    }

    forgotPasswordButton.disabled = true;
    authMessage.textContent = "Enviando el correo de recuperación…";
    try {
      const redirectTo = `${window.location.origin}${window.location.pathname}?recovery=1`;
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
      authMessage.textContent = "Correo enviado. Abre el enlace para crear una contraseña nueva.";
    } catch (error) {
      authMessage.textContent = error.message || "No se pudo enviar el correo de recuperación.";
    } finally {
      forgotPasswordButton.disabled = false;
    }
  });

  resetForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const password = $("newPassword").value;
    const confirmation = $("confirmPassword").value;
    const button = resetForm.querySelector("button[type=submit]");

    if (password.length < 8) {
      resetMessage.textContent = "La contraseña debe tener al menos 8 caracteres.";
      return;
    }
    if (password !== confirmation) {
      resetMessage.textContent = "Las contraseñas no coinciden.";
      return;
    }

    button.disabled = true;
    resetMessage.textContent = "Guardando la nueva contraseña…";
    try {
      const { data: userData, error: userError } = await sb.auth.getUser();
      if (userError) throw userError;
      if (userData.user?.id !== OWNER_UID ||
          String(userData.user?.email || "").toLowerCase() !== OWNER_EMAIL) {
        throw new Error("Esta cuenta no está autorizada para BOLSA-WORLD.");
      }

      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;

      recoveryMode = false;
      await sb.auth.signOut();
      resetForm.reset();
      showLogin("Contraseña actualizada correctamente. Ya puedes iniciar sesión con tu nueva clave.");
    } catch (error) {
      resetMessage.textContent = error.message || "No se pudo actualizar la contraseña. Solicita un nuevo enlace de recuperación.";
    } finally {
      button.disabled = false;
    }
  });

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isLocked()) return;
    const button = loginForm.querySelector("button[type=submit]");
    button.disabled = true;
    authMessage.textContent = "Comprobando credenciales…";
    try {
      const { data, error } = await sb.auth.signInWithPassword({
        email: $("loginEmail").value.trim(),
        password: $("loginPassword").value
      });
      if (error) throw error;
      await validateAndOpen(data.session);
      localStorage.setItem("bw_fails", "0");
    } catch (error) {
      const network = /fetch|network|retryable/i.test(String(error?.name) + String(error?.message));
      const left = network ? null : registerFail();
      showLogin(network ? (error.message || "Error de conexión.") : (left > 0 ? `Correo o contraseña incorrectos. Te quedan ${left} intento${left === 1 ? "" : "s"}.` : "WEB BLOQUEADA 24 HORAS"));
    } finally {
      button.disabled = false;
    }
  });

  $("abToggle")?.addEventListener("click", toggleAutobuy);

  signOutButton.addEventListener("click", async () => {
    await sb.removeAllChannels(); window.__eqChan = null;
    await sb.auth.signOut();
    showLogin("Has cerrado la sesión.");
  });

  sb.auth.onAuthStateChange((event, session) => {
    // Supabase emits PASSWORD_RECOVERY after the email recovery link is consumed.
    if (event === "PASSWORD_RECOVERY") {
      recoveryMode = true;
      if (!session?.user || session.user.id !== OWNER_UID ||
          String(session.user.email || "").toLowerCase() !== OWNER_EMAIL) {
        recoveryMode = false;
        sb.auth.signOut().then(() => showLogin("El enlace no corresponde a la cuenta propietaria."));
        return;
      }
      showPasswordReset();
      return;
    }

    // While the recovery flow is active, never redirect the user to the normal panel.
    if (recoveryMode && session) {
      showPasswordReset();
      return;
    }

    // Defer network work out of the auth callback to avoid locking the auth client.
    if (session) setTimeout(() => validateAndOpen(session), 0);
    else if (!recoveryMode) showLogin();
  });

  sb.auth.getSession().then(({ data, error }) => {
    if (error || !data.session) {
      showLogin();
      return;
    }
    const isRecoveryUrl = recoveryMode || /(?:^|[&#])type=recovery(?:&|$)/i.test(window.location.hash);
    if (isRecoveryUrl) {
      recoveryMode = true;
      const user = data.session.user;
      if (user?.id === OWNER_UID && String(user.email || "").toLowerCase() === OWNER_EMAIL) {
        showPasswordReset();
      } else {
        recoveryMode = false;
        sb.auth.signOut().then(() => showLogin("El enlace no corresponde a la cuenta propietaria."));
      }
      return;
    }
    if (recoveryMode) showPasswordReset();
    else validateAndOpen(data.session);
  });
}
