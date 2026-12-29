// recall.gg — rendu global.
import { $, $$, colorize, esc, imgUrl, prefs, sel, ui } from "./core.js";
import { isFav } from "./fragments.js";
import { renderPage } from "./pages.js";
import { renderTeamsView } from "./teams.js";
import { loadStandings, standingsHtml } from "./standings.js";
import { renderNuit, weekendRange, whenHtml } from "./timeline.js";

// ---------- rendu global ----------
export const mine = (slug) => !prefs.myLeagues?.length || prefs.myLeagues.includes(slug);

export function visible(ev) {
  if (!mine(ev.league) && !isFav(ev)) return false; // un match d'une équipe suivie reste visible
  if (prefs.leagues.length && !prefs.leagues.includes(ev.league)) return false;
  if (prefs.favOnly && !isFav(ev)) return false;
  return true;
}

// Puces de ligues : celles qui ont du contenu dans la vue courante.
export function chipLeagues() {
  if (prefs.view === "standings") return ui.standingsData?.leagues || [];
  if (prefs.view !== "teams") return ui.data.leagues.filter((l) => mine(l.slug));
  return (ui.teamsData?.leagues || []).filter((l) => ui.teamsData.teams.some((t) => t.homeLeague === l.slug || t.playingIn.includes(l.slug)));
}

export function renderChrome() {
  $$(".tabs button").forEach((b, i) => {
    b.setAttribute("aria-selected", b.dataset.view === prefs.view);
    if (b.dataset.view === prefs.view) $(".tabs").style.setProperty("--i", i);
  });
  $("#favOnly").setAttribute("aria-pressed", prefs.favOnly);
  $("#spoil").setAttribute("aria-pressed", prefs.spoil);
  const standings = prefs.view === "standings";
  $("#leagues").classList.toggle("scroll", standings);
  $("#leagues").innerHTML = [standings ? "" : `<button class="chip all" aria-pressed="${!sel().length}" data-league="">Toutes les ligues</button>`,
    ...chipLeagues().map((l) => `<button class="chip" aria-pressed="${standings ? prefs.standLeague === l.slug : sel().includes(l.slug)}" data-league="${esc(l.slug)}"><i style="background-image:url('${imgUrl(l.image)}')"></i>${esc(l.name)}</button>`)].join("");
  const when = $("#when");
  when.hidden = prefs.view !== "upcoming";
  when.innerHTML = when.hidden ? "" : whenHtml();
}

export function render() {
  renderChrome();
  const app = $("#app");
  document.body.classList.toggle("paged", !!ui.route);
  if (ui.route) { renderPage(app); return; }
  if (prefs.view === "teams") { renderTeamsView(app); return; }
  if (prefs.view === "standings") {
    if (!ui.standingsData) loadStandings();
    app.innerHTML = standingsHtml();
    return;
  }
  let evs = ui.data.events.filter(visible);
  if (prefs.view === "upcoming" && prefs.when === "weekend") {
    const [a, b] = weekendRange();
    evs = evs.filter((e) => e.state === "inProgress" || (Date.parse(e.start) >= a && Date.parse(e.start) <= b));
  }
  app.innerHTML = renderNuit(evs);
  colorize(app);
}
