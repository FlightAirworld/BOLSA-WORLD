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
    const ch = $("krakenChange");
    if (ch) ch.innerHTML = d.change_pct === null || d.change_pct === undefined ? "" : `Hoy: ${pct(d.change_pct)} (${d.change_eur >= 0 ? "+" : ""}${money(d.change_eur)})`;
    const live = $("krakenLive"); if (live) live.textContent = "En directo: se actualiza cada 30 s. «Hoy» = variación desde la apertura de las 00:00 UTC.";
    pill.textContent = "Conectado · solo lectura"; pill.className = "pill";
    const pp = $("portfolioPill"); if (pp) { pp.textContent = "En directo"; pp.className = "pill"; }
    krakenStamp = new Date(d.updated_at).toLocaleString("es-ES"); renderKrakenStatus();
  } catch (e) {
    pill.textContent = "Error"; pill.className = "pill pending";
    status.textContent = `No se pudo leer Kraken: ${e.message || "error de conexión"}.`;
    rows.innerHTML = '<tr><td colspan="4" class="muted">Sin datos.</td></tr>';
  }
}

// ---------- Trade Republic (importación CSV) ----------
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, "");
  const first = text.split(/\r?\n/, 1)[0] || "";
  const delim = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : ",";
  const out = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); cur = ""; if (row.some(x => x !== "")) out.push(row); row = [];
    } else cur += c;
  }
  row.push(cur); if (row.some(x => x !== "")) out.push(row);
  return out;
}
const normKey = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
function parseNum(v) {
  if (v === undefined || v === null) return null;
  let s = String(v).replace(/[^\d.,\-]/g, "");
  if (!s || s === "-") return null;
  const lc = s.lastIndexOf(","), ld = s.lastIndexOf(".");
  if (lc > -1 && ld > -1) s = lc > ld ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (lc > -1) s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function parseDate(v) {
  const s = String(v || "").trim(); if (!s) return null;
  const m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
  const d = m ? new Date(`${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}T12:00:00Z`) : new Date(s);
  return isNaN(d) ? null : d.toISOString();
}
function mapTrRows(table) {
  if (table.length < 2) throw new Error("El archivo está vacío.");
  const head = table[0].map(normKey);
  const col = (names) => { for (const n of names) { const i = head.indexOf(n); if (i > -1) return i; } return -1; };
  const C = {
    date: col(["datetime", "date", "fecha", "timestamp"]),
    type: col(["type", "tipo", "category", "categoria"]),
    name: col(["name", "nombre", "asset", "activo"]),
    symbol: col(["symbol", "isin", "simbolo"]),
    shares: col(["shares", "cantidad", "acciones", "quantity", "unidades"]),
    price: col(["price", "precio", "precio por accion"]),
    amount: col(["amount", "importe", "total", "valor"]),
    fee: col(["fee", "comision", "comisiones"]),
    cur: col(["currency", "moneda", "divisa"]),
    id: col(["transaction_id", "id", "id de transaccion"])
  };
  if (C.type < 0 || C.date < 0) throw new Error("No reconozco las columnas. Exporta las transacciones desde la app de Trade Republic.");
  const g = (r, i) => (i > -1 ? r[i] : undefined);
  const items = [];
  for (const r of table.slice(1)) {
    const t = normKey(g(r, C.type));
    const kind = /buy|compra/.test(t) ? "buy" : /sell|venta/.test(t) ? "sell" : /dividend/.test(t) ? "dividend" : null;
    if (!kind) continue;
    const executed_at = parseDate(g(r, C.date));
    const shares = parseNum(g(r, C.shares)), price = parseNum(g(r, C.price));
    const amount = parseNum(g(r, C.amount)), fee = parseNum(g(r, C.fee));
    const name = (g(r, C.name) || "").trim() || null, symbol = (g(r, C.symbol) || "").trim() || null;
    if (kind !== "dividend" && (!shares || shares === 0)) continue;
    const ext = (g(r, C.id) || "").trim() ||
      [executed_at, kind, symbol || name, shares, amount].join("|");
    items.push({
      external_id: ext, executed_at, kind, name, symbol,
      shares: shares === null ? null : Math.abs(shares), price: price === null ? null : Math.abs(price),
      amount: amount === null ? null : Math.abs(amount), fee: fee === null ? null : Math.abs(fee),
      currency: (g(r, C.cur) || "EUR").trim().toUpperCase().slice(0, 3) || "EUR"
    });
  }
  if (!items.length) throw new Error("No he encontrado compras, ventas ni dividendos en el archivo.");
  return items;
}
async function loadTradeRepublic() {
  const rows = $("trRows"), pill = $("trPill"), total = $("trTotal"), summary = $("trSummary");
  try {
    let all = [], from = 0;
    for (;;) {
      const { data, error } = await sb.from("tr_transactions").select("*")
        .order("executed_at", { ascending: true }).range(from, from + 999);
      if (error) throw error;
      all = all.concat(data); if (data.length < 1000) break; from += 1000;
    }
    if (!all.length) {
      rows.innerHTML = '<tr><td colspan="3" class="muted">Todavía no has importado ningún CSV.</td></tr>';
      pill.textContent = "Sin importar"; pill.className = "pill pending"; total.textContent = "—"; summary.textContent = "";
      return;
    }
    const pos = new Map(); let dividends = 0;
    for (const t of all) {
      if (t.kind === "dividend") { dividends += Number(t.amount) || 0; continue; }
      const k = t.symbol || t.name || "?";
      const p = pos.get(k) || { name: t.name || t.symbol || k, shares: 0, cost: 0 };
      const sh = Number(t.shares) || 0;
      const value = Number(t.amount) || sh * (Number(t.price) || 0);
      if (t.kind === "buy") { p.shares += sh; p.cost += value + (Number(t.fee) || 0); }
      else { const avg = p.shares > 0 ? p.cost / p.shares : 0; p.cost -= avg * Math.min(sh, p.shares); p.shares = Math.max(0, p.shares - sh); }
      pos.set(k, p);
    }
    const open = [...pos.values()].filter(p => p.shares > 1e-6).sort((a, b) => b.cost - a.cost);
    const totalCost = open.reduce((s, p) => s + p.cost, 0);
    rows.innerHTML = open.length ? open.map(p => `<tr><td class="asset">${esc(p.name)}<br><small class="muted">${number(p.shares, 6)} uds · medio ${money(p.cost / p.shares)}</small></td>
      <td>${money(p.cost)}</td><td>${totalCost > 0 ? number(p.cost / totalCost * 100, 1) : "0"}%</td></tr>`).join("")
      : '<tr><td colspan="3" class="muted">No hay posiciones abiertas en el archivo.</td></tr>';
    total.textContent = money(open.reduce((s, p) => s + p.cost, 0));
    pill.textContent = `${all.length} movimientos`; pill.className = "pill";
    summary.textContent = `Coste medio calculado con compras y ventas del CSV (incluye comisiones). Dividendos cobrados: ${money(dividends)}. Sin precio de mercado: Trade Republic no ofrece API oficial.`;
  } catch (e) {
    rows.innerHTML = `<tr><td colspan="3" class="muted">No se pudieron cargar: ${esc(e.message || "error")}.</td></tr>`;
  }
}
async function importTrFile(file) {
  const status = $("trStatus"), btn = $("trImport");
  btn.disabled = true; status.textContent = "Leyendo el archivo…";
  try {
    const items = mapTrRows(parseCSV(await file.text()));
    for (let i = 0; i < items.length; i += 200) {
      const { error } = await sb.from("tr_transactions")
        .upsert(items.slice(i, i + 200), { onConflict: "user_id,external_id", ignoreDuplicates: true });
      if (error) throw error;
    }
    status.textContent = `Importados ${items.length} movimientos (los repetidos se ignoran). Puedes volver a importar sin duplicar.`;
    await loadTradeRepublic();
  } catch (e) {
    status.textContent = `No se pudo importar: ${e.message || "error"}.`;
  } finally { btn.disabled = false; $("trFile").value = ""; }
}

// ---------- Kraken · compra automática (estado y pausa) ----------
let abEnabled = false;
async function loadAutobuy() {
  const pill = $("abPill"), rows = $("abRows"), btn = $("abToggle"), st = $("abStatus");
  try {
    const { data: cfg, error } = await sb.from("kraken_autobuy_config").select("*").eq("id", 1).maybeSingle();
    if (error) throw error;
    if (!cfg) { pill.textContent = "Sin configurar"; rows.innerHTML = '<tr><td colspan="5" class="muted">Ejecuta la migración SQL de kraken_autobuy.</td></tr>'; return; }
    abEnabled = !!cfg.enabled;
    pill.textContent = !abEnabled ? "Pausada" : "Activa";
    krakenMode = !abEnabled ? "pausada" : "activa (compra en caídas y vende con beneficio, con topes de gasto)"; renderKrakenStatus();
    pill.className = abEnabled ? "pill" : "pill pending";
    btn.hidden = false; btn.textContent = abEnabled ? "Pausar" : "Activar";
    st.textContent = `${(cfg.pairs || []).length} monedas vigiladas · Compra ${money(cfg.dip_eur)} si baja ${cfg.dip_pct}% desde el máximo de 30 d` + (Number(cfg.dca_eur) > 0 ? ` · Periódica: ${money(cfg.dca_eur)} cada ${cfg.dca_interval_days} d` : "") + (Number(cfg.sell_pct) > 0 ? ` · Vende lo comprado al subir ${cfg.sell_pct}%` : "") + ` · Topes: ${money(cfg.max_order_eur)}/orden, ${money(cfg.max_day_eur)}/día, ${money(cfg.max_month_eur)}/mes.`;
    const { data: log } = await sb.from("kraken_autobuy_log").select("*").order("created_at", { ascending: false }).limit(10);
    const label = { ok: "Hecha", error: "Error", pending: "Pendiente", sin_saldo: "Sin saldo", aviso: "Aviso" };
    rows.innerHTML = (log || []).length ? log.map(l => `<tr><td>${esc(new Date(l.created_at).toLocaleString("es-ES"))}</td><td>${esc(l.pair)}</td><td>${l.rule === "dca" ? "Periódica" : l.rule === "sell" ? "Venta" : l.rule === "info" ? "Info" : "Caída"}</td><td>${money(l.eur)}</td><td>${esc(label[l.status] || l.status)}</td></tr>`).join("")
      : '<tr><td colspan="5" class="muted">Todavía no hay órdenes.</td></tr>';
  } catch (e) {
    pill.textContent = "No disponible"; rows.innerHTML = `<tr><td colspan="5" class="muted">${esc(e.message || "error")}</td></tr>`;
  }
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
      if (data.session) loadKraken(data.session.access_token, true);
    };
    window.__krakenTimer = setInterval(tick, 30000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
  }
  await Promise.all([
    loadTelegramRecords(session.access_token),
    loadKraken(session.access_token),
    loadTradeRepublic(),
    loadAutobuy()
  ]);
}

if (!sb) {
  showLogin("No se pudo cargar el cliente de autenticación. Comprueba tu conexión e inténtalo de nuevo.");
  loginForm.addEventListener("submit", e => e.preventDefault());
} else {
  const forgotPasswordButton = $("forgotPassword");
  forgotPasswordButton?.addEventListener("click", async () => {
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
    } catch (error) {
      showLogin(error.message || "No se pudo iniciar sesión.");
    } finally {
      button.disabled = false;
    }
  });

  $("krakenRefresh")?.addEventListener("click", async () => {
    const { data } = await sb.auth.getSession();
    if (data.session) loadKraken(data.session.access_token);
  });
  $("abToggle")?.addEventListener("click", toggleAutobuy);
  $("trImport")?.addEventListener("click", () => $("trFile").click());
  $("trFile")?.addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) importTrFile(f); });

  signOutButton.addEventListener("click", async () => {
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
