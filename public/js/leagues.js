// recall.gg — choix des ligues.
import { $, $$, esc, imgUrl, prefs, save, ui } from "./core.js";
import { mine, render } from "./render.js";
import { setMenu } from "./interactions.js";

// ---------- « Choisis tes ligues » (depuis le menu) ----------
export const LG_GROUPS = [["international", "Internationales"], ["major", "Ligues majeures"], ["regional", "Ligues régionales et académies"]];

// Catalogue de toutes les ligues (une requête, mise en cache) : sert aussi à nommer les ligues hors calendrier
// (« EMEA Masters » et non « EMEA_MASTERS » dans l'historique d'un champion ou d'une équipe).
let catalogP = null;
export function leagueCatalog() {
  catalogP ||= fetch("/api/leagues").then((r) => r.json()).then((c) => { ui.leagueCatalog = c.leagues; return c; }).catch(() => { catalogP = null; return null; });
  return catalogP;
}

// Première visite : pas de fenêtre, on enregistre en silence les ligues proposées par défaut.
export async function applyDefaultLeagues() {
  if (prefs.myLeagues != null) return;
  const cat = await leagueCatalog();
  if (!cat || prefs.myLeagues != null) return;
  prefs.myLeagues = cat.leagues.filter((l) => l.default).map((l) => l.slug);
  save(); render();
}

export async function openLeagues() {
  const d = $("#leagueDialog");
  const box = $("#leagueBody");
  if (!d.open) d.showModal();
  box.innerHTML = `<p class="tm-loading">Chargement…</p>`;
  const cat = await leagueCatalog();
  if (!cat) { box.innerHTML = `<p class="ts-empty">Liste indisponible.</p>`; return; }
  const chosen = new Set(prefs.myLeagues?.length ? prefs.myLeagues : cat.leagues.filter((l) => l.default).map((l) => l.slug));
  const paint = () => {
    box.innerHTML = `<h2>Choisis tes ligues</h2><p class="al-hint">Le calendrier, les résultats et les alertes ne montreront que celles-ci (plus les matchs de tes équipes suivies). Modifiable à tout moment depuis le menu.</p>
      ${LG_GROUPS.map(([g, label]) => `<h3 class="al-h">${label}</h3><div class="lg-grid">${cat.leagues.filter((l) => l.group === g).map((l) => `<button type="button" class="lg-pick" data-lgpick="${esc(l.slug)}" aria-pressed="${chosen.has(l.slug)}"><i style="background-image:url('${imgUrl(l.image)}')"></i><span>${esc(l.name)}<small>${esc(l.region)}</small></span></button>`).join("")}</div>`).join("")}
      <div class="al-actions"><button type="button" class="btn primary" id="lgSave">Enregistrer (${chosen.size})</button><button type="button" class="btn ghost" id="lgAll">Tout cocher</button></div>`;
    $$("[data-lgpick]", box).forEach((b) => b.addEventListener("click", () => { const k = b.dataset.lgpick; chosen.has(k) ? chosen.delete(k) : chosen.add(k); paint(); }));
    $("#lgAll").onclick = () => { cat.leagues.forEach((l) => chosen.add(l.slug)); paint(); };
    $("#lgSave").onclick = () => {
      prefs.myLeagues = chosen.size === cat.leagues.length ? [] : [...chosen];
      prefs.leagues = prefs.leagues.filter(mine);
      save(); d.close(); render();
    };
  };
  paint();
}

document.addEventListener("click", (e) => { if (e.target.closest?.("#leaguesBtn")) { setMenu(false); openLeagues(); } });

// Une page (joueur, équipe, champion) affichée avant l'arrivée du catalogue est redessinée avec les vrais noms.
leagueCatalog().then((c) => { if (c && ui.route) render(); });
