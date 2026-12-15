"use strict";
// BOLSA-WORLD · Apartados plegables.
// Toca el título de un apartado para abrirlo o cerrarlo. Por defecto todos están cerrados y la web
// recuerda en este dispositivo cuáles dejaste abiertos. Solo muestra u oculta contenido: no lee ni
// cambia datos, no toca el código de ningún apartado y no puede enviar órdenes.
(function () {
  const panel = document.getElementById("privatePanel");
  if (!panel) return;
  const KEY = "bw_fold_v1";
  let state = {};
  try { state = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch { state = {}; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* sin espacio */ } };

  const style = document.createElement("style");
  style.textContent =
    ".bw-head{cursor:pointer;-webkit-tap-highlight-color:transparent;user-select:none}" +
    ".bw-head:focus-visible{outline:2px solid #e7bd63;outline-offset:4px;border-radius:8px}" +
    ".bw-chev{display:inline-block;margin-right:10px;font-size:.7em;color:#91a0b8;transition:transform .15s}" +
    ".bw-head[aria-expanded=\"true\"] .bw-chev{transform:rotate(90deg)}" +
    ".bw-hide{display:none!important}";
  document.head.appendChild(style);

  const isLoose = (n) => n.tagName === "SECTION" && n.classList.contains("section-head");
  const isBox = (n) => n.tagName === "SECTION" && n.classList.contains("telegram-section");

  function setOpen(g, open, persist) {
    g.items.forEach((i) => i.classList.toggle("bw-hide", !open));
    g.head.setAttribute("aria-expanded", String(open));
    if (persist) { state[g.key] = open ? 1 : 0; save(); }
    // Las gráficas necesitan recalcular su tamaño al aparecer.
    if (open) setTimeout(() => window.dispatchEvent(new Event("resize")), 60);
  }

  function attach(head, items, tag) {
    if (head.dataset.bwFold) return;
    const h2 = head.querySelector("h2");
    const title = (h2 ? h2.textContent : head.textContent).trim().replace(/\s+/g, " ");
    if (!h2 || !title || !items.length) return;
    head.dataset.bwFold = "1";
    const g = { head, items, key: `${tag}:${title}` };
    const chev = document.createElement("span");
    chev.className = "bw-chev"; chev.setAttribute("aria-hidden", "true"); chev.textContent = "▸";
    h2.insertBefore(chev, h2.firstChild);
    head.classList.add("bw-head");
    head.setAttribute("role", "button");
    head.setAttribute("tabindex", "0");
    const toggle = () => setOpen(g, head.getAttribute("aria-expanded") !== "true", true);
    head.addEventListener("click", (e) => {
      // Los botones, selectores y enlaces dentro del título (rangos de la gráfica, CSV…) siguen funcionando igual.
      if (e.target.closest("button, select, input, a, label, option")) return;
      toggle();
    });
    head.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target === head) { e.preventDefault(); toggle(); }
    });
    // Primera visita (sin nada guardado): abrir Cartera y Ganancias, el resto cerrado.
    // Después, se respeta lo que el usuario dejó abierto en este dispositivo.
    const firstVisit = Object.keys(state).length === 0;
    const openByDefault = firstVisit && /Cartera|Ganancias/.test(title);
    setOpen(g, state[g.key] === 1 || openByDefault, false);
  }

  function enhance() {
    const kids = Array.from(panel.children);
    kids.forEach((n, idx) => {
      if (isBox(n)) {
        // Apartado en caja: el título es su primer bloque; lo demás se pliega.
        const head = n.firstElementChild;
        if (head && head.classList.contains("section-head"))
          attach(head, Array.from(n.children).filter((c) => c !== head), "box");
      } else if (isLoose(n)) {
        // Título suelto (Cartera, Ganancias y pérdidas, Estado de la plataforma): se pliega lo que le sigue hasta el siguiente apartado.
        const items = [];
        for (let j = idx + 1; j < kids.length; j++) {
          const s = kids[j];
          if (isLoose(s) || isBox(s) || s.tagName === "FOOTER") break;
          items.push(s);
        }
        attach(n, items, "head");
      }
    });
  }

  enhance();
  // Algunos apartados se crean después (p. ej. el de momentum): se enganchan cuando aparecen.
  let t = null;
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(enhance, 100); }).observe(panel, { childList: true });
})();
