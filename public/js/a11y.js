// recall.gg — accessibilité.

// ---------- accessibilité : liens « div » atteignables au clavier, onglets aux flèches ----------
export const a11yObserver = new MutationObserver(() => {
  for (const el of document.querySelectorAll("[data-plink]:not([tabindex]), [data-goto]:not(button):not([tabindex])")) { el.tabIndex = 0; el.setAttribute("role", "link"); }
});

a11yObserver.observe(document.body, { childList: true, subtree: true });

document.addEventListener("keydown", (e) => {
  const el = e.target;
  if ((e.key === "Enter" || e.key === " ") && el.matches?.("[data-plink][role=link], [data-goto][role=link]")) { e.preventDefault(); el.click(); return; }
  // Onglets : flèches gauche / droite entre les onglets d'un même groupe.
  if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && el.getAttribute?.("role") === "tab") {
    const tabs = [...el.closest("[role=tablist]").querySelectorAll("[role=tab]")];
    const next = tabs[(tabs.indexOf(el) + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next.focus(); next.click(); e.preventDefault();
  }
});
