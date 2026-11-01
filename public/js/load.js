// recall.gg — chargement des données.
import { $, prefs, save, ui } from "./core.js";
import { render } from "./render.js";
import { deepLink, openDeepLink, status, updateBadge } from "./interactions.js";
import { liveStats, pollLive } from "./livescore.js";
import { cmpQuery } from "./compare.js";
import { paintTeams, teamsListHtml } from "./teams.js";

// ---------- chargement ----------
ui.lastSig = "";

export async function load() {
  try {
    const r = await fetch("/api/schedule?v=2");
    const d = await r.json();
    for (const e of d.events) if (e.streams.set != null) e.streams.list = d.streamSets[e.streams.set];
    const sig = JSON.stringify(d.events.map((e) => [e.id, e.state, e.teams.map((t) => t.wins), e.currentGame, e.streams.source]));
    ui.data = d;
    ui.byId = new Map(d.events.map((e) => [e.id, e]));
    // Un filtre sur une ligue sans match ici n'aurait pas de puce pour le décocher : on l'oublie.
    const kept = prefs.leagues.filter((slug) => d.leagues.some((l) => l.slug === slug));
    if (kept.length !== prefs.leagues.length) { prefs.leagues = kept; save(); ui.lastSig = ""; }
    if (sig !== ui.lastSig) { ui.lastSig = sig; render(); }
    updateBadge();
    if (deepLink) openDeepLink();
    if (!Object.keys(liveStats).length) pollLive();
    status();
  } catch {
    $("#status").textContent = "Serveur injoignable — nouvel essai dans 30 s.";
  }
}

document.addEventListener("change", (e) => {
  if (e.target.id === "playerSort") { prefs.playerSort = e.target.value; save(); render(); }
  if (e.target.id === "metaSort") { prefs.metaSort = e.target.value; save(); render(); }
  if (e.target.id === "teamSort") { prefs.teamSort = e.target.value; save(); render(); }
});

document.addEventListener("input", (e) => {
  if (e.target.dataset.cmpQ) { cmpQuery(e.target.dataset.cmpQ, e.target.value); return; }
  if (e.target.id !== "teamSearch") return;
  ui.teamQuery = e.target.value;
  $("#teamList").innerHTML = teamsListHtml();
  paintTeams($("#teamList"));
});

document.addEventListener("click", (e) => {
  const w = e.target.closest?.("[data-when]");
  if (!w) return;
  prefs.when = w.dataset.when; save(); render();
});
