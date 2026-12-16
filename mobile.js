"use strict";
// BOLSA-WORLD · Mejoras solo de móvil / diseño. v2 (ronda 2).
// - Etiqueta cada celda con su columna (data-label) para que en móvil
//   las tablas se vean como tarjetas legibles, sin scroll lateral.
// - Añade un buscador a "Saldos", "Resultado por compra" y "Ventas
//   cerradas", con contador de resultados, para encontrar una moneda
//   sin bajar por toda la lista. Letra de 16px para que el iPhone
//   no haga zoom al tocar el buscador.
// - El texto de ayuda de «Resultado por compra» queda plegado en móvil.
// No lee ni cambia datos, no toca trading ni claves.
(function () {
  const panel = document.getElementById("privatePanel");
  if (!panel) return;

  // 1) data-label en cada celda, a partir de la cabecera de su tabla.
  function labelTable(table) {
    if (!table || table.dataset.bwLabels) return;
    table.dataset.bwLabels = "1";
    const heads = Array.from(table.querySelectorAll("thead th")).map((th) =>
      th.textContent.trim().replace(/\s+/g, " ")
    );
    const apply = () => {
      table.querySelectorAll("tbody tr").forEach((tr) => {
        Array.from(tr.children).forEach((td, i) => {
          if (!td.hasAttribute("data-label") && heads[i]) td.setAttribute("data-label", heads[i]);
        });
      });
    };
    apply();
    // Las filas se rellenan por JS después de cargar: re-etiquetar cuando cambien.
    new MutationObserver(apply).observe(table.querySelector("tbody") || table, {
      childList: true, subtree: true,
    });
  }
  document.querySelectorAll("table").forEach(labelTable);
  new MutationObserver(() => document.querySelectorAll("table").forEach(labelTable))
    .observe(panel, { childList: true, subtree: true });

  // 2) Buscador simple para dos tablas largas.
  function addSearch(tbodyId, placeholder) {
    const tbody = document.getElementById(tbodyId);
    if (!tbody || tbody.dataset.bwSearch) return;
    tbody.dataset.bwSearch = "1";
    const table = tbody.closest("table");
    const wrap = table.closest(".table-wrap");
    if (!wrap) return;
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = placeholder;
    input.setAttribute("aria-label", placeholder);
    input.style.cssText =
      "width:100%;margin:0 0 6px;padding:12px 14px;border:1px solid #3b4962;border-radius:10px;background:#0b1120;color:#eef3ff;font:inherit;font-size:16px;outline:none;min-height:48px";
    input.addEventListener("focus", () => (input.style.borderColor = "#e7bd63"));
    input.addEventListener("blur", () => (input.style.borderColor = "#3b4962"));
    const count = document.createElement("p");
    count.className = "tiny muted";
    count.style.cssText = "margin:0 0 10px";
    const filter = () => {
      const q = input.value.trim().toLowerCase();
      let shown = 0, total = 0;
      tbody.querySelectorAll("tr").forEach((tr) => {
        total++;
        const hit = !q || tr.textContent.toLowerCase().includes(q);
        tr.style.display = hit ? "" : "none";
        if (hit) shown++;
      });
      count.textContent =
        total > 1 ? (q ? `${shown} de ${total}` : `${total} en total`) : "";
    };
    input.addEventListener("input", filter);
    // Cuando llegan datos nuevos, volver a aplicar el filtro.
    new MutationObserver(filter).observe(tbody, { childList: true });
    wrap.parentNode.insertBefore(input, wrap);
    wrap.parentNode.insertBefore(count, wrap);
  }
  addSearch("krakenRows", "Buscar moneda en Saldos…");
  addSearch("pnlRows", "Buscar moneda en Resultado por compra…");
  addSearch("pnlSoldRows", "Buscar moneda en Ventas cerradas…");

  // 3) Botón "volver arriba" solo en móvil, aparece al bajar.
  if (window.matchMedia("(max-width:700px)").matches) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "↑ Arriba";
    btn.setAttribute("aria-label", "Volver arriba");
    btn.style.cssText =
      "position:fixed;right:14px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:20;display:none;padding:12px 16px;border-radius:999px;border:1px solid #3b4962;background:#111827ee;color:#eef3ff;font:inherit;font-size:13px;font-weight:750;box-shadow:0 10px 30px #0009;cursor:pointer";
    btn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    document.body.appendChild(btn);
    const onScroll = () => { btn.style.display = window.scrollY > 600 ? "block" : "none"; };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  // 4) El texto de ayuda de «Resultado por compra» queda plegado en móvil
  // (en escritorio sigue abierto). Se puede abrir tocando el título.
  if (window.matchMedia("(max-width:700px)").matches) {
    document.querySelectorAll("details.read-more[open]").forEach((d) => d.removeAttribute("open"));
  }
})();
