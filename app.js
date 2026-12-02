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
const isRecoveryUrl = () => {
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return query.get("recovery") === "1" || hash.get("type") === "recovery";
};
let recoveryMode = isRecoveryUrl();
const signOutButton = $("signOut");
const connection = $("connection");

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
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
      authMessage.textContent = "Correo enviado. Abre el enlace desde este dispositivo para crear una contraseña nueva.";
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
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      if (userData.user?.id !== OWNER_UID ||
          String(userData.user?.email || "").toLowerCase() !== OWNER_EMAIL) {
        throw new Error("Esta cuenta no está autorizada para BOLSA-WORLD.");
      }

      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;

      recoveryMode = false;
      await supabase.auth.signOut();
      window.history.replaceState({}, document.title, window.location.pathname);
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
      const { data, error } = await supabase.auth.signInWithPassword({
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

  signOutButton.addEventListener("click", async () => {
    await supabase.auth.signOut();
    showLogin("Has cerrado la sesión.");
  });

  supabase.auth.onAuthStateChange((event, session) => {
    // The recovery query marker also covers PKCE redirects where the URL hash
    // no longer contains type=recovery.
    if (event === "PASSWORD_RECOVERY" || (recoveryMode && session)) {
      recoveryMode = true;
      if (!session?.user || session.user.id !== OWNER_UID ||
          String(session.user.email || "").toLowerCase() !== OWNER_EMAIL) {
        recoveryMode = false;
        supabase.auth.signOut().then(() => showLogin("El enlace no corresponde a la cuenta propietaria."));
        return;
      }
      showPasswordReset();
      return;
    }

    // Defer network work out of the auth callback to avoid locking the auth client.
    if (session) setTimeout(() => validateAndOpen(session), 0);
    else if (!recoveryMode) showLogin();
  });

  supabase.auth.getSession().then(({ data, error }) => {
    const session = data?.session;
    if (recoveryMode) {
      if (!session) {
        showLogin("El enlace de recuperación ha caducado o no es válido. Solicita uno nuevo.");
        return;
      }
      const user = session.user;
      if (user?.id === OWNER_UID && String(user.email || "").toLowerCase() === OWNER_EMAIL) {
        showPasswordReset();
      } else {
        recoveryMode = false;
        supabase.auth.signOut().then(() => showLogin("El enlace no corresponde a la cuenta propietaria."));
      }
      return;
    }
    if (error || !session) {
      showLogin();
      return;
    }
    validateAndOpen(session);
  });
}
