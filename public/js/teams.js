// recall.gg — onglet Équipes.
import { $, $$, esc, fmtHour, fmtWdShort, imgUrl, prefs, relDay, teamHue, ui } from "./core.js";
import { render } from "./render.js";
import { codeOf, logo, star } from "./fragments.js";

// ======================================================================
// Équipes : effectifs groupés par ligue, recherche équipe / joueur
// ======================================================================
ui.teamsData = null;

ui.teamQuery = "";

export const ROLE = { top: "TOP", jungle: "JGL", mid: "MID", bottom: "ADC", support: "SUP", none: "—" };

export const INTERNATIONAL = ["worlds", "msi", "first_stand", "ewc_lol"];

export async function loadTeams() {
  try {
    const r = await fetch("/api/teams");
    if (!r.ok) throw new Error();
    ui.teamsData = await r.json();
  } catch {
    ui.teamsData = ui.teamsData || { leagues: [], teams: [], error: true };
  }
  if (prefs.view === "teams") render();
}

// Même équipe dans le calendrier = même sigle et même nom (les sigles se répètent entre équipes).
export const sameTeam = (a, b) => a.code === b.code && a.name.toLowerCase() === b.name.toLowerCase();

export function nextMatchHtml(team) {
  const ev = ui.data.events.find((e) => e.state !== "completed" && e.teams.some((t) => sameTeam(t, team)));
  if (!ev) return "";
  const opp = ev.teams.find((t) => !sameTeam(t, team));
  const vs = opp ? `contre ${esc(codeOf(opp))}` : "";
  if (ev.state === "inProgress") return `<footer class="tm-next live"><i class="dot"></i>En direct ${vs}</footer>`;
  const d = new Date(ev.start);
  return `<footer class="tm-next">Prochain match · ${esc(relDay(d) || fmtWdShort.format(d) + " " + d.getDate())} ${fmtHour.format(d)} ${vs}</footer>`;
}

export function teamMatches(team) {
  if (prefs.favOnly && !prefs.favs.includes(team.code)) return false;
  const q = ui.teamQuery.trim().toLowerCase();
  if (!q) return true;
  return [team.name, team.code, ...[...team.players, ...team.bench].flatMap((p) => [p.name, p.real])].some((x) => x && x.toLowerCase().includes(q));
}

export function teamCard(team) {
  const q = ui.teamQuery.trim().toLowerCase();
  const hit = (p) => q && (p.name.toLowerCase().includes(q) || p.real.toLowerCase().includes(q));
  const row = (p) => `<li class="${hit(p) ? "hit" : ""}" ${p.id ? `data-player="${esc(p.id)}" data-pname="${esc(p.name)}"` : ""}>
      <span class="tm-role">${ROLE[p.role] || "—"}</span>
      ${p.image ? `<img class="tm-ph" src="${imgUrl(p.image)}" alt="" loading="lazy">` : '<span class="tm-ph"></span>'}
      <b>${esc(p.name)}</b><span>${esc(p.real)}</span></li>`;
  // Titulaires = les 5 de la dernière game ; le reste de l'effectif (remplaçants, académie) est replié.
  const bench = team.bench.length ? `<details class="tm-bench"${team.bench.some(hit) ? " open" : ""}>
      <summary>Remplaçants et académie · ${team.bench.length}</summary>
      <ul class="tm-roster">${team.bench.map(row).join("")}</ul></details>` : "";
  return `<article class="tm-card ${prefs.favs.includes(team.code) ? "is-fav" : ""}" data-team="${esc(team.slug)}">
    <header>${logo(team)}<div><b>${esc(team.name)}</b><span>${esc(team.code)}${team.league ? " · " + esc(team.league) : ""}</span></div>${star(team)}</header>
    <ul class="tm-roster">${team.players.map(row).join("")}</ul>
    ${bench}
    ${nextMatchHtml(team)}
  </article>`;
}

export function teamsListHtml() {
  if (ui.teamsData.error && !ui.teamsData.teams.length) return `<div class="empty"><strong>Effectifs indisponibles</strong><p>Le serveur n'a pas pu récupérer les équipes. Réessaie dans quelques minutes.</p></div>`;
  let h = "";
  for (const l of ui.teamsData.leagues) {
    if (prefs.teamLeagues.length && !prefs.teamLeagues.includes(l.slug)) continue;
    const members = ui.teamsData.teams.filter((t) => (t.playingIn.includes(l.slug) || t.homeLeague === l.slug) && teamMatches(t));
    if (!members.length) continue;
    const label = INTERNATIONAL.includes(l.slug) ? `${l.name} — équipes en lice` : l.name;
    h += `<h2 class="nt-day"><span>${esc(label)} · ${members.length}</span></h2><section class="tm-grid">${members.map(teamCard).join("")}</section>`;
  }
  if (h) return h;
  const filtered = prefs.teamLeagues.length || prefs.favOnly || ui.teamQuery.trim();
  return `<div class="empty"><strong>Aucune équipe trouvée</strong><p>${filtered ? "Rien ne correspond à la recherche ou aux filtres actifs." : "Aucune équipe pour les ligues suivies."}</p>
    ${filtered ? '<button class="btn" data-reset>Tout afficher</button>' : ""}</div>`;
}

export function paintTeams(root) {
  for (const card of $$(".tm-card", root)) {
    const team = ui.teamsData.teams.find((t) => t.slug === card.dataset.team);
    if (team) teamHue(team).then(({ h, s }) => { card.style.setProperty("--ah", h); card.style.setProperty("--as", s); });
  }
}

export function renderTeamsView(app) {
  if (!ui.teamsData) { app.innerHTML = `<p class="tm-loading">Chargement des effectifs…</p>`; loadTeams(); return; }
  // On garde le champ de recherche (et son focus) d'un rendu à l'autre.
  if (!$("#teamSearch", app)) {
    app.innerHTML = `<div class="tm-bar"><input id="teamSearch" type="search" placeholder="Chercher une équipe ou un joueur" aria-label="Chercher une équipe ou un joueur" value="${esc(ui.teamQuery)}"></div><div id="teamList"></div>`;
  }
  $("#teamList").innerHTML = teamsListHtml();
  paintTeams($("#teamList"));
}
