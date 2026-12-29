// recall.gg — front, point d'entrée : charge les modules de public/js/ (un par vue ou fonction) puis démarre.
import { $$, countdown, markWhiteLogo, prefs, ui } from "./js/core.js";
import "./js/fragments.js";
import "./js/timeline.js";
import { pollLive } from "./js/livescore.js";
import "./js/standings.js";
import "./js/prematch.js";
import "./js/pronos.js";
import "./js/alerts.js";
import { loadTeams } from "./js/teams.js";
import "./js/pages.js";
import "./js/player-charts.js";
import "./js/stats.js";
import "./js/champion.js";
import "./js/team-charts.js";
import "./js/compare.js";
import { renderChrome } from "./js/render.js";
import "./js/vods.js";
import "./js/interactions.js";
import { load } from "./js/load.js";
import { applyDefaultLeagues } from "./js/leagues.js";
import "./js/a11y.js";
import "./js/search.js";

renderChrome();

load().then(applyDefaultLeagues);

setInterval(() => { if (ui.teamsData) loadTeams(); }, 30 * 60e3);

setInterval(load, 30e3);

setInterval(pollLive, 15e3);

// Installable sur l'écran d'accueil + ouverture hors ligne.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// Compteurs à la seconde ; à l'heure du match, on recharge toutes les 10 s jusqu'à ce qu'il passe en direct.
let lastLoad = 0;

setInterval(() => {
  let due = false;
  $$(".cd").forEach((c) => { const ms = Date.parse(c.dataset.start) - Date.now(); c.textContent = countdown(ms); if (ms <= 0 && ms > -30 * 60e3) due = true; });
  if (due && Date.now() - lastLoad > 10e3) { lastLoad = Date.now(); load(); }
}, 1000);

// Logos blancs repérés à leur chargement (l'événement load ne remonte pas : écoute en capture).
document.addEventListener("load", (e) => { if (e.target.matches?.("img:is(.logo, .pg-logo, .sr-img)")) markWhiteLogo(e.target); }, true);
