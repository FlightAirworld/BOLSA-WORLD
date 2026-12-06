"use strict";
// BOLSA-WORLD · Alerta de pérdida (Telegram) y botón «Transferencia» de ganancias a tu cuenta bancaria (Trade Republic).
// La web nunca ve claves de Kraken: la transferencia la hace la función kraken-withdraw de Supabase,
// con destino fijo (la cuenta guardada en Kraken) y límite = ganancia neta realizada aún no transferida.
(function () {
  const el = (id) => document.getElementById(id);
  const eur = (v) => (typeof money === "function" ? money(v) : `${v.toFixed(2)} €`);
  let cfg = null;

  async function token() { const { data } = await sb.auth.getSession(); return data?.session?.access_token || null; }
  async function call(action, extra) {
    const t = await token(); if (!t) throw new Error("Sesión caducada");
    const r = await fetch(`${SUPABASE_URL}/functions/v1/kraken-withdraw`, {
      method: "POST", headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...(extra || {}) })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
  }

  // ---------- Alerta de pérdida ----------
  async function loadLoss() {
    const { data } = await sb.from("kraken_autobuy_config").select("loss_alert_pct").eq("id", 1).maybeSingle();
    if (!data) return;
    cfg = data; el("lossPct").value = Number(data.loss_alert_pct);
    el("lossInfo").textContent = Number(data.loss_alert_pct) > 0
      ? `Te aviso por Telegram si una moneda cae ${number(Number(data.loss_alert_pct), 0)} % o más bajo tu precio medio de compra, y otra vez cada 10 % extra. Solo avisa: nunca vende.`
      : "Avisos de pérdida desactivados.";
  }
  async function saveLoss() {
    const v = Number(el("lossPct").value);
    if (!(v >= 0 && v <= 90)) { el("lossInfo").textContent = "Pon un número entre 0 y 90 (0 = sin avisos)."; return; }
    const { error } = await sb.from("kraken_autobuy_config").update({ loss_alert_pct: v, updated_at: new Date().toISOString() }).eq("id", 1);
    el("lossInfo").textContent = error ? "No se pudo guardar." : "Guardado.";
    if (!error) setTimeout(loadLoss, 1200);
  }

  // ---------- Transferencia ----------
  let quote = null;
  const feeOf = () => (quote && Number(quote.fee_eur) > 0 ? Number(quote.fee_eur) : 1); // SEPA: 1 € por retirada si Kraken no informa otra
  async function loadQuote() {
    const pill = el("trPill"), box = el("trInfo"), btn = el("trBtn");
    try {
      quote = await call("quote");
      el("trProfit").textContent = eur(quote.profit);
      el("trSent").textContent = eur(quote.transferred);
      el("trAvail").textContent = eur(quote.available);
      const hist = (quote.recent || []);
      el("trRows").innerHTML = hist.length ? hist.map(t => `<tr><td>${new Date(t.created_at).toLocaleString("es-ES")}</td><td>${eur(Number(t.amount_eur))}</td><td>${esc(t.status === "ok" ? "Enviada" : t.status === "pending" ? "Pendiente" : "Error")}</td><td>${esc(t.note || "")}</td></tr>`).join("")
        : '<tr><td colspan="4" class="muted">Todavía no hay transferencias.</td></tr>';
      if (!quote.configured) {
        pill.textContent = "Sin configurar"; pill.className = "pill pending"; btn.disabled = true;
        box.textContent = "Para activarla hay que dar de alta en Supabase una clave de Kraken propia para retiradas y el nombre de tu cuenta de Trade Republic guardada en Kraken (ver instrucciones en LEEME-ALERTAS.txt). Hasta entonces el botón no mueve dinero.";
        return;
      }
      pill.textContent = "Lista"; pill.className = "pill";
      const max = quote.max_now || 0;
      btn.disabled = !(max >= quote.min_eur);
      box.textContent = max >= quote.min_eur
        ? `Puedes transferir hasta ${eur(max)} ahora (límite por transferencia ${eur(quote.max_per_transfer)}; saldo en Kraken ${quote.balance_eur === null ? "—" : eur(quote.balance_eur)}; comisión de Kraken ${eur(feeOf())}).`
        : `Mínimo ${eur(quote.min_eur)}. Ahora mismo no hay ganancia suficiente disponible${quote.balance_error ? ` (${quote.balance_error})` : ""}.`;
    } catch (e) { pill.textContent = "Error"; pill.className = "pill pending"; box.textContent = String(e.message || e); btn.disabled = true; }
  }
  async function send() {
    if (!quote || !quote.configured) return;
    const max = quote.max_now || 0;
    const ans = prompt(`¿Cuántos euros de ganancias quieres transferir a tu cuenta de Trade Republic?\nDisponible ahora: ${max.toFixed(2)} €\nComisión de Kraken: ${feeOf().toFixed(2)} € (se descuenta del importe)`, max.toFixed(2));
    if (ans === null) return;
    const amount = Math.round(Number(String(ans).replace(",", ".")) * 100) / 100;
    if (!(amount >= quote.min_eur) || amount > max + 0.005) { alert(`Importe no válido. Mínimo ${quote.min_eur} €, máximo ${max.toFixed(2)} €.`); return; }
    if (!confirm(`CONFIRMAR TRANSFERENCIA\n\nImporte: ${amount.toFixed(2)} € de Kraken a tu cuenta bancaria guardada (Trade Republic).\nComisión de Kraken: ${feeOf().toFixed(2)} €\nTe llegarán aprox.: ${Math.max(0, amount - feeOf()).toFixed(2)} €\nLas retiradas bancarias no se pueden cancelar desde aquí.\n\n¿Transferir ahora?`)) return;
    const btn = el("trBtn"); btn.disabled = true; el("trInfo").textContent = "Enviando…";
    try { const d = await call("send", { amount, confirm: "TRANSFERIR" }); el("trInfo").textContent = `Transferencia solicitada: ${eur(d.amount)}. Referencia ${d.refid || "—"}. Kraken la procesa en 0-3 días laborables.`; }
    catch (e) { el("trInfo").textContent = `No se hizo la transferencia: ${e.message || e}`; }
    setTimeout(loadQuote, 1500);
  }

  function start() {
    if (!el("trBtn")) return;
    el("lossSave").addEventListener("click", saveLoss);
    el("trBtn").addEventListener("click", send);
    let done = false;
    const t = setInterval(() => {
      const p = el("privatePanel");
      if (p && !p.hidden && !done && typeof sb !== "undefined" && sb) { done = true; clearInterval(t); loadLoss(); loadQuote(); setInterval(() => { if (!document.hidden) loadQuote(); }, 120000); }
    }, 1000);
  }
  start();
})();
