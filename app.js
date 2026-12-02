"use strict";

// BOLSA-WORLD: panel privado. La clave publishable es pública; nunca incluir service_role.
const SUPABASE_URL = "https://fhdhylystuhpzifxorer.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_Dab2BZ5toUqH5e1WCxTJJA_ooiMJQ1o";
const OWNER_UID = "63e9a826-84e7-4c7a-8db9-cf15dab90046";
const OWNER_EMAIL = "toniromerorodriguez@gmail.com";
const $ = (id) => document.getElementById(id);
const authGate = $("authGate");
const privatePanel = $("privatePanel");
const loginForm = $("loginForm");
const authMessage = $("authMessage");
const signOutButton = $("signOut");
const connection = $("connection");
let openingSession = false;

const supabase = window.supabase?.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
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
  privatePanel.hidden = true;
  signOutButton.hidden = true;
  authMessage.textContent = message;
  if (connection) connection.textContent = "Sesión no iniciada";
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

async function validateAndOpen(session) {
  if (!session?.user || session.user.id !== OWNER_UID ||
      String(session.user.email || "").toLowerCase() !== OWNER_EMAIL) {
    if (session) await supabase.auth.signOut();
    showLogin("Esta cuenta no está autorizada para BOLSA-WORLD.");
    return;
  }
  showPrivatePanel();
  await loadTelegramRecords(session.access_token);
}

if (!supabase) {
  showLogin("No se pudo cargar el cliente de autenticación. Comprueba tu conexión e inténtalo de nuevo.");
  loginForm.addEventListener("submit", e => e.preventDefault());
} else {
  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = loginForm.querySelector('button[type="submit"]');
    const email = $("loginEmail").value.trim().toLowerCase();
    if (email !== OWNER_EMAIL) {
      authMessage.textContent = "Este correo no está autorizado.";
      return;
    }
    button.disabled = true;
    authMessage.textContent = "Enviando el enlace seguro a tu correo…";
    try {
      const redirectTo = `${window.location.origin}${window.location.pathname}`;
      const { error } = await supabase.auth.signInWithOtp({
        email: OWNER_EMAIL,
        options: {
          shouldCreateUser: false,
          emailRedirectTo: redirectTo
        }
      });
      if (error) throw error;
      authMessage.textContent = "Si el correo está configurado correctamente, recibirás un enlace de acceso. Revisa también Spam.";
    } catch (error) {
      authMessage.textContent = error.message || "No se pudo enviar el enlace. Comprueba la configuración de correo SMTP de Supabase.";
    } finally {
      button.disabled = false;
    }
  });

  signOutButton.addEventListener("click", async () => {
    await supabase.auth.signOut();
    showLogin("Has cerrado la sesión.");
  });

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_IN" && session && !openingSession) {
      openingSession = true;
      setTimeout(() => validateAndOpen(session).finally(() => { openingSession = false; }), 0);
    } else if (event === "SIGNED_OUT") {
      showLogin("Sesión cerrada.");
    }
  });

  supabase.auth.getSession().then(({ data, error }) => {
    if (error || !data.session) {
      showLogin();
      return;
    }
    validateAndOpen(data.session);
  });
}
