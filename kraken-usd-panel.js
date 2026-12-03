(() => {
  "use strict";

  // Complemento visual de solo lectura para BOLSA-WORLD.
  // Lee la respuesta ya obtenida por kraken-portfolio; no realiza operaciones de trading.
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  }[c]));

  const fmt = (v, currency) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    return new Intl.NumberFormat("es-ES", {
      style: "currency", currency, maximumFractionDigits: 2
    }).format(n);
  };

  const qty = (v) => new Intl.NumberFormat("es-ES", {
    maximumFractionDigits: 8
  }).format(Number(v) || 0);

  // Kraken identifica las xStocks con una "x" minúscula final (p. ej. AAPLx).
  // Mantener la capitalización evita confundir AVAX con una acción tokenizada.
  const assetCode = (x) => String(x?.asset ?? "").trim();
  const isXStock = (x) => /^[A-Z0-9]{1,10}x$/.test(assetCode(x));

  function panelMarkup() {
    const original = document.querySelector("#krakenRows")?.closest(".table-wrap");
    if (!original || document.getElementById("krakenUsdPanel")) return;

    const section = document.createElement("section");
    section.className = "telegram-section";
    section.id = "krakenUsdPanel";
    section.innerHTML = `
      <div class="section-head">
        <div><p class="eyebrow">KRAKEN · USD</p><h2>Saldo en dólares y acciones tokenizadas</h2></div>
        <span class="pill">Solo lectura</span>
      </div>
      <div class="summary-grid">
        <div class="summary-card"><small>SALDO EFECTIVO · USD</small><b id="krakenUsdCash">—</b></div>
        <div class="summary-card"><small>SALDO · USDG (UNIDADES)</small><b id="krakenUsdgBalance">—</b></div>
        <div class="summary-card"><small>VALOR DE xSTOCKS · USD</small><b id="krakenUsdStocks">—</b></div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>ACTIVO</th><th>UNIDADES</th><th>PRECIO USD</th><th>VALOR USD</th></tr></thead>
          <tbody id="krakenUsdRows"><tr><td colspan="4" class="muted">Esperando datos de Kraken…</td></tr></tbody>
        </table>
      </div>
      <p id="krakenUsdInfo" class="tiny muted">USD y USDG se muestran por separado. Los importes de valoración se expresan en USD.</p>`;
    original.parentNode.insertBefore(section, original.nextSibling);
  }

  function render(data) {
    panelMarkup();
    const rows = document.getElementById("krakenUsdRows");
    if (!rows || !data || !Array.isArray(data.balances)) return;

    const all = data.balances;
    // Solo el activo cuyo código es exactamente USD cuenta como efectivo USD.
    const usdCash = all.find(x => assetCode(x).toUpperCase() === "USD");
    // USDG es un activo independiente: se muestra como unidades, no como efectivo USD.
    const usdg = all.find(x => assetCode(x).toUpperCase() === "USDG");
    const stocks = all.filter(isXStock);

    const stockValue = stocks.reduce((sum, x) => {
      const amount = Number(x.amount);
      const price = x.usd_price == null ? NaN : Number(x.usd_price);
      return sum + (Number.isFinite(amount) && Number.isFinite(price) ? amount * price : 0);
    }, 0);

    const cashEl = document.getElementById("krakenUsdCash");
    const usdgEl = document.getElementById("krakenUsdgBalance");
    const stocksEl = document.getElementById("krakenUsdStocks");

    if (cashEl) cashEl.textContent = fmt(usdCash?.amount ?? 0, "USD");
    if (usdgEl) usdgEl.textContent = `${qty(usdg?.amount ?? 0)} USDG`;
    if (stocksEl) stocksEl.textContent = fmt(stockValue, "USD");

    if (!stocks.length) {
      rows.innerHTML = '<tr><td colspan="4" class="muted">No se han encontrado saldos xStocks en la respuesta de Kraken.</td></tr>';
    } else {
      rows.innerHTML = stocks.map(x => {
        const amount = Number(x.amount);
        const price = x.usd_price == null ? NaN : Number(x.usd_price);
        const value = Number.isFinite(amount) && Number.isFinite(price) ? amount * price : NaN;
        return `<tr>
          <td class="asset">${esc(x.asset)}<small>Acción tokenizada · Kraken</small></td>
          <td>${qty(amount)}</td>
          <td>${Number.isFinite(price) ? fmt(price, "USD") : "Precio USD no disponible"}</td>
          <td>${Number.isFinite(value) ? fmt(value, "USD") : "—"}</td>
        </tr>`;
      }).join("");
    }

    const info = document.getElementById("krakenUsdInfo");
    if (info) {
      const missing = stocks.filter(x => x.usd_price == null).length;
      info.textContent = `USD efectivo: ${qty(usdCash?.amount ?? 0)} USD. ` +
        `USDG: ${qty(usdg?.amount ?? 0)} unidades. ` +
        `xStocks detectadas: ${stocks.length}.` +
        (missing ? ` Sin precio USD: ${missing}.` : " Precios USD disponibles.") +
        " USDG no se suma al efectivo USD; no se inventan precios ni valoraciones.";
    }
  }

  // Intercepta únicamente la respuesta de lectura del endpoint de cartera.
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await originalFetch(...args);
    try {
      const requestUrl = typeof args[0] === "string" ? args[0] : args[0]?.url;
      if (requestUrl && requestUrl.includes("/functions/v1/kraken-portfolio") && response.ok) {
        response.clone().json().then(render).catch(() => {});
      }
    } catch (_) {
      // La tabla principal no debe verse afectada por errores del complemento.
    }
    return response;
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", panelMarkup, { once: true });
  } else {
    panelMarkup();
  }
})();
