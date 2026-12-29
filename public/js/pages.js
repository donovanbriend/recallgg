// recall.gg — pages joueur / équipe (routage).
import { $$, VIEW_HASH, colorize, esc, fmtDayShort, fmtHour, fmtWdShort, imgUrl, leagueName, prefs, relDay, save, ui } from "./core.js";
import { icon } from "./icons.js";
import { setMenu } from "./interactions.js";
import { render } from "./render.js";
import { ROLE_FR, dec } from "./standings.js";
import { compareHtml } from "./compare.js";
import { championPageHtml } from "./champion.js";
import { champImg } from "./livescore.js";
import { SHARE_ICON, codeOf, logo, star } from "./fragments.js";
import { careerHtml, formHtml, gd15Html, poolHtml, radarHtml, sidesHtml } from "./player-charts.js";
import { ROLE } from "./teams.js";
import { teamChartsHtml } from "./team-charts.js";

// ======================================================================
// Pages joueur / équipe / comparateur : rendues dans #app, chacune avec son URL (/joueur/caps, /equipe/g2, /comparer)
// ======================================================================
export const slugify = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export const playerHref = (name, id) => `/joueur/${encodeURIComponent(slugify(name) || id)}`;

export const teamHref = (slugOrCode) => `/equipe/${encodeURIComponent(slugOrCode)}`;

export function parseRoute() {
  const m = location.pathname.match(/^\/(joueur|equipe|champion)\/([^/]+)/);
  if (m) return { kind: { joueur: "player", equipe: "team", champion: "champion" }[m[1]], key: decodeURIComponent(m[2]) };
  if (location.pathname === "/comparer") {
    const q = new URLSearchParams(location.search);
    return { kind: "compare", type: q.get("type") === "equipe" ? "team" : "player", a: q.get("a") || "", b: q.get("b") || "" };
  }
  return null;
}

ui.route = parseRoute();

export function go(url) {
  $$("dialog[open]").forEach((d) => d.close());
  setMenu(false);
  history.pushState({ app: true }, "", url);
  ui.route = parseRoute();
  render();
  window.scrollTo({ top: 0 });
}

export function leavePage(view = prefs.view) {
  ui.route = null;
  prefs.view = view; save();
  history.pushState({ app: true }, "", "/#" + VIEW_HASH[view]);
  render();
  window.scrollTo({ top: 0 });
}

window.addEventListener("popstate", () => {
  ui.route = parseRoute();
  const v = Object.keys(VIEW_HASH).find((k) => VIEW_HASH[k] === location.hash.slice(1));
  if (!ui.route && v) prefs.view = v;
  render();
});

export const profiles = new Map();

export async function loadProfile(kind, key) {
  const id = `${kind}:${key}`;
  if (profiles.has(id)) return profiles.get(id);
  profiles.set(id, { loading: true });
  try {
    const r = await fetch(`/api/profile/${kind}/${encodeURIComponent(key)}`);
    profiles.set(id, r.ok ? await r.json() : { failed: true });
  } catch { profiles.set(id, { failed: true }); }
  if (ui.route) render();
  return profiles.get(id);
}

export const profileOf = (kind, key) => profiles.get(`${kind}:${key}`) || (loadProfile(kind, key), { loading: true });

export const sgn = (n, f = (x) => String(x)) => (n == null ? "–" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${f(Math.abs(n))}`);

export const pctOf = (w, n) => (n ? Math.round((w / n) * 100) : null);

export const mmss = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "–");

export const itemImg = (it) => (it.image ? `<img class="it" src="${imgUrl(it.image)}" alt="${esc(it.name)}" title="${esc(it.name)}" loading="lazy">` : "");

export const backBtn = `<button class="pg-back" data-back>${icon("back")}<span>Retour</span></button>`;

// Une ligne de comparaison : la barre penche du côté de l'équipe (ou du joueur) qui fait mieux (lower = plus bas c'est mieux).
export function cmpRow(label, x, y, fmt = (n) => (n == null ? "–" : dec(n)), lower = false) {
  const better = x == null || y == null || x === y ? 0 : (x > y) !== lower ? -1 : 1;
  const ax = Math.abs(x ?? 0), ay = Math.abs(y ?? 0);
  // Pour les écarts (qui peuvent être négatifs), on compare autour de zéro.
  const share = x == null || y == null ? 50 : x < 0 || y < 0 ? (better < 0 ? 65 : better > 0 ? 35 : 50) : ax + ay === 0 ? 50 : Math.round((ax / (ax + ay)) * 100);
  return `<li class="${better < 0 ? "a" : better > 0 ? "b" : ""}"><b>${fmt(x)}</b><span>${label}<i style="--p:${lower ? 100 - share : share}%"></i></span><b>${fmt(y)}</b></li>`;
}

export const pctFmt = (n) => (n == null ? "–" : `${Number.isInteger(n) ? n : dec(n)} %`);

export const goldFmt = (n) => sgn(n, (x) => (x >= 1000 ? dec(x / 1000) + "k" : String(x)));

export const decFmt = (n) => (n == null ? "–" : dec(n));

export const sgnDec = (n) => sgn(n, (x) => dec(x));

export function renderPage(app) {
  if (ui.route.kind === "compare") { app.innerHTML = compareHtml(); return; }
  const d = profileOf(ui.route.kind, ui.route.key);
  if (d.loading) { app.innerHTML = `${backBtn}<p class="tm-loading">Chargement…</p>`; return; }
  if (d.failed) { app.innerHTML = `${backBtn}<div class="empty"><strong>Introuvable</strong><p>Pas de ${{ player: "joueur", team: "équipe", champion: "champion" }[ui.route.kind]} à ce nom dans les ligues suivies.</p></div>`; return; }
  app.innerHTML = { player: playerPageHtml, team: teamPageHtml, champion: championPageHtml }[ui.route.kind](d);
  colorize(app);
}

export function playerPageHtml(d) {
  const st = d.stats, r = d.ranks || {};
  const roleName = ROLE_FR[d.role] || "";
  const tile = (label, value, key) => `<div class="pg-tile"><b>${value}</b><span>${label}</span>${r[key] ? `<small class="${r[key] <= 3 ? "best" : ""}">${r[key]}<sup>${r[key] === 1 ? "er" : "e"}</sup> sur ${r.of}</small>` : ""}</div>`;
  const champs = d.champions.slice(0, 8).map((c) => `<li>${champImg(c)}<span class="pc-who"><b>${esc(c.name)}</b><small>${c.games} game${c.games > 1 ? "s" : ""}${prefs.spoil ? "" : ` · ${pctOf(c.wins, c.games)} %`} · KDA ${dec(c.kda)}${c.gd15 != null ? ` · ${goldFmt(c.gd15)} @15` : ""}</small></span>
    <span class="pc-build">${c.build.map(itemImg).join("")}</span></li>`).join("");
  const games = d.recent.map((g) => `<li>
    <time>${esc(fmtDayShort.format(new Date(g.start)))}</time>
    <span class="pg-mu">${champImg(g.champ)}${g.vs ? `<em>vs</em>${champImg(g.vs.champ)}` : ""}</span>
    <span class="pg-gm"><b>${esc(g.team)} contre <a href="${teamHref(g.opp.toLowerCase())}" data-link>${esc(g.opp)}</a></b><small>${g.k}/${g.d}/${g.a} · ${g.cs} CS${g.gd15 != null ? ` · ${goldFmt(g.gd15)} @15` : ""}${g.dmg != null ? ` · ${g.dmg} % dégâts` : ""}</small>
      <span class="pg-items">${g.items.map(itemImg).join("")}</span></span>
    <span class="pg-res">${prefs.spoil ? "" : `<em class="${g.win ? "win" : "loss"}">${g.win ? "V" : "D"}</em>`}<a class="btn ghost sm" href="/go/vod?match=${g.match}&n=${g.game}" target="_blank" rel="noopener">VOD</a></span></li>`).join("");
  const leagues = d.leagues.length > 1 ? `<h3>Par compétition</h3><table class="pg-table"><thead><tr><th></th><th>Games</th><th>KDA</th><th>CS/min</th><th>Gold @15</th><th>Dégâts</th></tr></thead><tbody>
    ${d.leagues.map((l) => `<tr><td>${esc(l.name)}</td><td>${l.games}</td><td>${dec(l.kda)}</td><td>${dec(l.csm)}</td><td>${goldFmt(l.gd15)}</td><td>${pctFmt(l.dmg)}</td></tr>`).join("")}</tbody></table>` : "";
  return `${backBtn}
    <header class="pg-head">
      ${d.image ? `<img class="pg-ph" src="${imgUrl(d.image, 320)}" alt="">` : `<span class="pg-ph"></span>`}
      <div><h1>${esc(d.name)}</h1><p>${esc(d.real || "")}</p>
        <p class="pg-meta">${d.team.slug ? `<a href="${teamHref(d.team.slug)}" data-link>${logo(d.team)}<b>${esc(d.team.code)}</b></a>` : `<b>${esc(d.team.code)}</b>`}<span>${roleName}</span></p></div>
    </header>
    <div class="pg-actions"><button class="btn" data-link-to="/comparer?a=${encodeURIComponent(slugify(d.name))}">Comparer</button><button class="btn ghost" data-share-page="${esc(d.name)}">${SHARE_ICON}<span>Partager</span></button></div>
    <p class="pg-sum">${st.games} games ces 4 derniers mois${prefs.spoil ? "" : ` · ${pctOf(st.wins, st.games)} % de victoires`} · ${st.pool} champions${r.of ? ` · rangs parmi les ${r.of} ${roleName.toLowerCase()}s de ${esc(leagueName(d.rankLeague))}` : ""}</p>
    <div class="pg-tiles">
      ${tile("KDA", dec(st.kda), "kda")}${tile("Participation", pctFmt(st.kp), "kp")}${tile("CS / min", dec(st.csm), "csm")}${tile("Part des dégâts", pctFmt(st.dmg), "dmg")}
      ${tile("Gold / min", st.gpm ?? "–", "gpm")}${tile("Écart de gold à 15 min", goldFmt(st.gd15), "gd15")}${tile("Écart de CS à 15 min", sgnDec(st.csd15), "csd15")}${tile("Wards / min", st.wpm == null ? "–" : dec(st.wpm, 2), "wpm")}
    </div>
    ${st.gd15 == null ? `<p class="mt-note">Écarts à 15 min, dégâts et vision : calcul en cours sur l'historique, reviens dans quelques minutes.</p>` : ""}
    ${careerHtml(d.id)}
    <h3>Ces 4 derniers mois</h3>
    <div class="pg-charts">${radarHtml(d)}${poolHtml(d)}</div>
    ${formHtml(d)}${gd15Html(d)}${sidesHtml(d)}
    ${leagues}
    <h3>Champions</h3><ul class="pg-champs">${champs}</ul>
    <h3>Dernières games</h3><ul class="pg-games">${games}</ul>`;
}

export function teamPageHtml(d) {
  const p = d.profile;
  const ics = `${location.origin}/calendar.ics?teams=${encodeURIComponent(d.code)}`;
  const tile = (label, value) => `<div class="pg-tile"><b>${value}</b><span>${label}</span></div>`;
  const next = d.upcoming.length ? `<ul class="ts-list pg-next">${d.upcoming.map((e) => {
    const i = e.teams.findIndex((t) => t.code === d.code);
    const opp = e.teams[1 - i] || {};
    const pr = e.odds == null ? "" : `<small class="odds">${i === 0 ? e.odds : 100 - e.odds} %</small>`;
    const when = e.state === "inProgress" ? '<i class="dot"></i>En direct' : `${esc(relDay(new Date(e.start)) || fmtWdShort.format(new Date(e.start)) + " " + fmtDayShort.format(new Date(e.start)))} · ${fmtHour.format(new Date(e.start))}`;
    return `<li data-goto="${e.id}"><time>${when}</time>${logo(opp)}<b>${esc(codeOf(opp))}</b><span>${esc(leagueName(e.league))} ${pr}</span></li>`;
  }).join("")}</ul>` : `<p class="ts-empty">Aucun match programmé pour l'instant.</p>`;
  const roster = d.roster.map((x) => `<li data-plink="${esc(playerHref(x.name, x.id))}">
    <span class="tm-role">${ROLE[x.role] || "—"}</span>${x.image ? `<img class="tm-ph" src="${imgUrl(x.image)}" alt="" loading="lazy">` : `<span class="tm-ph"></span>`}
    <span class="pc-who"><b>${esc(x.name)}</b><small>${esc(x.real || "")}</small></span>
    ${x.stats ? `<span class="pr-ch">${x.stats.champs.map((c) => champImg(c)).join("")}</span><span class="pr-v"><b>${dec(x.stats.kda)}</b><small>KDA · ${dec(x.stats.csm)} CS/min${x.stats.gd15 != null ? ` · ${goldFmt(x.stats.gd15)} @15` : ""}</small></span>` : ""}</li>`).join("");
  const results = !d.results.length ? `<p class="ts-empty">Aucun match joué récemment.</p>` : `<ul class="ts-list">${d.results.map((m) => {
    const res = prefs.spoil ? "? – ?" : `<em class="${m.outcome}">${m.outcome === "win" ? "V" : m.outcome === "loss" ? "D" : ""}</em> ${m.wins} – ${m.oppWins}`;
    return `<li><time>${esc(fmtDayShort.format(new Date(m.start)))}</time>${logo(m.opponent)}<b>${esc(m.opponent.code)}</b><span>${res} <small>${esc(leagueName(m.league))}</small></span></li>`;
  }).join("")}</ul>`;
  return `${backBtn}
    <header class="pg-head team">${logo(d, "pg-logo")}<div><h1>${esc(d.name)}</h1><p class="pg-meta"><b>${esc(d.code)}</b>${d.league ? `<span>${esc(d.league)}</span>` : ""}${star(d)}</p>
      ${d.elo ? `<p class="pg-elo"><b>#${d.elo.rank}</b> au classement du modèle <small>sur ${d.elo.of} équipes · Elo ${d.elo.rating}</small></p>` : ""}</div></header>
    <div class="pg-actions"><button class="btn" data-link-to="/comparer?type=equipe&a=${encodeURIComponent(d.slug)}">Comparer</button><button class="btn ghost" data-share-page="${esc(d.name)}">${SHARE_ICON}<span>Partager</span></button></div>
    <h3>Prochains matchs</h3>${next}
    ${p ? `<h3>Sur les 90 derniers jours · ${p.games} games</h3><div class="pg-tiles">
      ${prefs.spoil ? "" : tile("Victoires", pctFmt(pctOf(p.wins, p.games)))}${tile("Durée moyenne", mmss(p.dur))}${tile("Écart de gold à 15 min", goldFmt(p.gd15))}
      ${p.firstsOf >= 3 ? tile("Premier sang", pctFmt(p.firstBlood)) + tile("Première tour", pctFmt(p.firstTower)) + tile("Premier drake", pctFmt(p.firstDrake)) : ""}
      ${tile("Kills / game", dec(p.kills))}${tile("Morts / game", dec(p.deaths))}${tile("Drakes / game", dec(p.drakes))}${tile("Nashors / game", dec(p.barons))}
    </div>${p.firstsOf >= 3 && p.firstsOf < p.games ? `<p class="mt-note">Premier sang, tour et drake : sur les ${p.firstsOf} games les plus récentes.</p>` : ""}` : ""}
    ${teamChartsHtml(d)}
    <h3>Effectif</h3><ul class="pg-roster">${roster}</ul>
    ${d.bench.length ? `<details class="tm-bench"><summary>Remplaçants et académie · ${d.bench.length}</summary><ul class="tm-roster">${d.bench.map((x) => `<li data-plink="${esc(playerHref(x.name, x.id))}"><span class="tm-role">${ROLE[x.role] || "—"}</span><b>${esc(x.name)}</b><span>${esc(x.real || "")}</span></li>`).join("")}</ul></details>` : ""}
    <h3>Derniers résultats</h3>${results}
    <h3>Agenda</h3><p class="pg-sum">Uniquement les matchs de ${esc(d.code)}, ajoutés à ton agenda et mis à jour tout seuls.</p>
    <div class="copyrow"><input readonly value="${esc(ics)}" aria-label="Lien de l'agenda de l'équipe"><button type="button" data-copy="${esc(ics)}">Copier</button></div>`;
}
