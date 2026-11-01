// recall.gg — classements, simulateur, système suisse, classement des joueurs.
import { esc, fmtDayShort, imgUrl, isTbd, prefs, save, ui } from "./core.js";
import { render } from "./render.js";
import { codeOf, logo } from "./fragments.js";
import { draftStatsHtml, duosHtml, metaHtml, powerHtml, recordsHtml, scopeHtml, scopeKey, teamStatsHtml } from "./stats.js";
import { go, goldFmt, pctFmt, sgnDec, slugify } from "./pages.js";
import { champImg } from "./livescore.js";

// ======================================================================
// Classements : tournoi en cours d'une ligue (tableau, suisse ou arbre)
// ======================================================================
ui.standingsData = null;

ui.standingsReveal = false;

export async function loadStandings(slug) {
  const want = slug || prefs.standLeague;
  try {
    const r = await fetch(`/api/standings${want ? "?league=" + encodeURIComponent(want) : ""}`);
    const d = await r.json();
    ui.standingsData = { ...d, failed: !r.ok };
    if (!want) {
      // Par défaut : la ligue du prochain match du calendrier (souvent la compétition en cours).
      const next = ui.data.events.find((e) => e.state !== "completed");
      prefs.standLeague = next?.league || d.leagues[0]?.slug || null;
      save();
      if (prefs.standLeague) return loadStandings(prefs.standLeague);
    }
  } catch {
    ui.standingsData = { leagues: ui.standingsData?.leagues || [], failed: true };
  }
  if (prefs.view === "standings") render();
}

export const fav = (code) => (prefs.favs.includes(code) ? " is-fav" : "");

// Simulateur de fin de saison : Monte-Carlo sur les matchs restants (probabilités du modèle),
// avec des « et si » : toucher une équipe force sa victoire dans ce match.
export const simForce = new Map();

export function simulate(sec, runs = 4000) {
  const codes = sec.rows.map((r) => r.code), n = codes.length;
  const count = Object.fromEntries(codes.map((c) => [c, new Array(n).fill(0)]));
  for (let k = 0; k < runs; k++) {
    const w = Object.fromEntries(sec.rows.map((r) => [r.code, r.w + Math.random() * 0.01])); // bruit = départage aléatoire
    for (const m of sec.remaining) {
      const forced = simForce.get(m.id);
      const winA = forced ? forced === m.a : Math.random() * 100 < m.p;
      if (w[winA ? m.a : m.b] != null) w[winA ? m.a : m.b] += 1;
    }
    codes.slice().sort((x, y) => w[y] - w[x]).forEach((c, i) => count[c][i]++);
  }
  return Object.fromEntries(codes.map((c) => [c, count[c].map((x) => x / runs)]));
}

export function simHtml(sec) {
  if (!sec.remaining?.length || prefs.spoil) return "";
  const res = simulate(sec), n = sec.rows.length;
  const order = sec.rows.slice().sort((a, b) => res[b.code].reduce((s, p, i) => s + p * (n - i), 0) - res[a.code].reduce((s, p, i) => s + p * (n - i), 0));
  const cell = (p) => `<td style="--p:${p}" title="${Math.round(p * 100)} %">${p >= 0.005 ? Math.round(p * 100) : ""}</td>`;
  const match = (m) => {
    const f = simForce.get(m.id);
    const d = m.start ? new Date(m.start) : null;
    return `<li><small>${d ? esc(fmtDayShort.format(d)) : ""}</small>
      <button type="button" data-sim="${m.id}" data-sim-w="${esc(m.a)}" aria-pressed="${f === m.a}">${esc(m.a)} <i>${m.p} %</i></button>
      <button type="button" data-sim="${m.id}" data-sim-w="${esc(m.b)}" aria-pressed="${f === m.b}"><i>${100 - m.p} %</i> ${esc(m.b)}</button></li>`;
  };
  return `<section class="sim"><h3 class="st-sec">Et si… simulation de fin de saison</h3>
    <p class="mt-note">${sec.remaining.length} match${sec.remaining.length > 1 ? "s" : ""} restant${sec.remaining.length > 1 ? "s" : ""}, joués 4 000 fois avec les probabilités du modèle. Touche une équipe pour forcer sa victoire${simForce.size ? ` · <button type="button" class="linklike" data-sim-reset>tout remettre au modèle</button>` : ""}.</p>
    <div class="tbl-wrap"><table class="sim-t"><thead><tr><th></th>${Array.from({ length: n }, (_, i) => `<th>${i + 1}<sup>${i ? "e" : "er"}</sup></th>`).join("")}</tr></thead>
    <tbody>${order.map((r) => `<tr class="${fav(r.code)}"><th>${logo(r)}${esc(r.code)}</th>${res[r.code].map(cell).join("")}</tr>`).join("")}</tbody></table></div>
    <ul class="sim-m">${sec.remaining.map(match).join("")}</ul></section>`;
}

document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-sim], [data-sim-reset]");
  if (!b) return;
  if (b.dataset.simReset != null) simForce.clear();
  else if (simForce.get(b.dataset.sim) === b.dataset.simW) simForce.delete(b.dataset.sim);
  else simForce.set(b.dataset.sim, b.dataset.simW);
  const y = scrollY; render(); scrollTo(0, y);
});

export function tableHtml(sec) {
  return `<ol class="st-table">${sec.rows.map((r) => `<li class="${fav(r.code)}${r.status ? " " + r.status : ""}">
    <span class="st-rank">${r.rank}</span>${logo(r)}<b>${esc(r.code)}</b><span class="st-name">${esc(r.name)}</span>
    <span class="st-flag">${r.status ? (r.status === "qualified" ? "Qualifiée" : "Éliminée") : ""}</span>
    <span class="st-rec">${r.w}<i>–</i>${r.l}</span></li>`).join("")}</ol>`;
}

export function bracketHtml(sec) {
  const team = (m, t) => {
    const done = m.state === "completed";
    return `<div class="st-t${done && t.outcome === "loss" ? " lost" : ""}${fav(t.code)}">${logo(t)}<b>${esc(codeOf(t))}</b><em>${done || m.state === "inProgress" ? t.wins ?? "" : ""}</em></div>`;
  };
  const multi = sec.rounds.length > 1;
  return `<div class="st-bracket${multi ? "" : " single"}">${sec.rounds.map((ms, i) => `<div class="st-round">${multi ? `<h4>Tour ${i + 1}</h4>` : ""}
    ${ms.map((m) => `<div class="st-match${m.state === "inProgress" ? " is-live" : ""}">${m.teams.map((t) => team(m, t)).join("")}</div>`).join("")}</div>`).join("")}</div>`;
}

// Arbre du système suisse : une colonne par ronde, les matchs rangés par bilan (2-0 en haut, 0-2 en bas),
// puis les équipes qualifiées et éliminées.
export function swissHtml(sec) {
  const side = (t, m) => `<div class="sw-t${m.state === "completed" && t.outcome === "loss" ? " lost" : ""}${fav(t.code)}">${logo(t)}<b>${esc(codeOf(t))}</b><em>${m.state === "completed" ? t.wins ?? "" : ""}</em></div>`;
  const match = (m) => `<div class="sw-m${m.state === "inProgress" ? " is-live" : ""}" data-goto="${m.id}">${m.teams.map((t) => side(t, m)).join("")}</div>`;
  const wait = (t) => `<div class="sw-wait${fav(t.code)}">${logo(t)}<b>${esc(t.code)}</b></div>`;
  const pool = (p) => `<div class="sw-pool${p.w === 2 && p.l === 2 ? " decisive" : p.w === 2 ? " up" : p.l === 2 ? " down" : ""}">
    <h4>${p.w}–${p.l}${p.w === 2 && p.l === 2 ? " · décisif" : p.w === 2 ? " · pour la qualif" : p.l === 2 ? " · pour la survie" : ""}</h4>
    ${p.matches.map(match).join("")}${p.waiting.length ? `<div class="sw-waiting"><small>Adversaires à venir</small>${p.waiting.map(wait).join("")}</div>` : ""}</div>`;
  const end = (title, list, cls) => `<div class="sw-pool ${cls}"><h4>${title}</h4>${list.length ? list.map((t) => `<div class="sw-wait${fav(t.code)}">${logo(t)}<b>${esc(t.code)}</b><em>${t.w}–${t.l}</em></div>`).join("") : `<small class="sw-none">Personne pour l'instant</small>`}</div>`;
  return `<div class="sw-tree" role="group" aria-label="Arbre du système suisse">
    ${sec.tree.map((r) => `<div class="sw-col"><h3>Ronde ${r.n}</h3>${r.pools.map(pool).join("")}</div>`).join("")}
    <div class="sw-col sw-end"><h3>Bilan</h3>${end("Qualifiées", sec.qualified, "qualified")}${end("Éliminées", sec.eliminated, "out")}</div>
  </div>`;
}

export function standingsHtml() {
  const d = ui.standingsData;
  if (!d || (!d.stages && !d.failed)) return `<p class="tm-loading">Chargement du classement…</p>`;
  if (d.failed) return `<div class="empty"><strong>Classement indisponible</strong><p>lolesports n'a pas répondu. Réessaie dans quelques minutes.</p></div>`;
  const lname = d.leagues.find((l) => l.slug === d.league)?.name || d.league;
  if (!d.tournament || !d.stages.length) return `<div class="empty"><strong>Pas de classement pour ${esc(lname)}</strong><p>Aucune compétition commencée pour cette ligue.</p></div>`;
  if (prefs.spoil && !ui.standingsReveal) return `<div class="empty"><strong>Classement masqué</strong><p>Le mode Sans spoil est actif : le classement révèle les résultats.</p><button class="btn" data-reveal>Afficher quand même</button></div>`;
  let h = `<h2 class="st-title">${esc(lname)} <span>${esc(d.tournament.label)}${d.tournament.ongoing ? "" : " · terminé"}</span></h2>`;
  const tabs = [["teams", "Classement"], ["players", "Joueurs"], ["meta", "Champions"], ["duos", "Synergies"], ["draft", "Draft"], ["tstats", "Équipes"], ["records", "Records"], ["power", "Mondial"]];
  h += `<div class="seg st-tabs" role="tablist" aria-label="Classement">${tabs.map(([k, l]) => `<button role="tab" data-stab="${k}" aria-selected="${prefs.standTab === k}">${l}</button>`).join("")}</div>`;
  const statTab = { players: playersHtml, meta: metaHtml, duos: duosHtml, draft: draftStatsHtml, power: powerHtml, tstats: teamStatsHtml, records: recordsHtml }[prefs.standTab];
  if (statTab) return h + (prefs.standTab === "power" ? "" : scopeHtml(lname, d.tournament.label)) + statTab(d.league);
  for (const st of d.stages) {
    h += `<h2 class="nt-day"><span>${esc(st.name)}</span></h2>`;
    for (const sec of st.sections) {
      if (sec.kind === "bracket" && sec.rounds.flat().every((m) => m.teams.every(isTbd))) { h += `<p class="ts-empty">Affiches pas encore connues.</p>`; continue; }
      if (st.sections.length > 1) h += `<h3 class="st-sec">${esc(sec.name)}</h3>`;
      h += sec.kind === "bracket" ? bracketHtml(sec) : sec.kind === "swiss" && sec.tree?.length ? swissHtml(sec) + tableHtml(sec) : tableHtml(sec) + simHtml(sec);
    }
  }
  return h;
}

ui.metaAll = false;

export const ROLE_FR = { top: "Top", jungle: "Jungle", mid: "Mid", bottom: "ADC", support: "Support" };

// Classement des joueurs du tournoi : tri par stat, filtre par poste.
export const playersData = new Map();

ui.playersAll = false;

export const PLAYER_SORTS = [["kda", "KDA"], ["kills", "Kills / game"], ["csm", "CS / min"], ["kp", "Participation"], ["gd15", "Gold @15 (écart)"], ["csd15", "CS @15 (écart)"], ["dmg", "Part des dégâts"], ["gpm", "Gold / min"], ["wpm", "Wards / min"], ["games", "Games"]];

export const dec = (n, d = 1) => n.toFixed(d).replace(".", ",");

export async function loadPlayers(slug) {
  playersData.set(slug, { loading: true });
  try {
    const r = await fetch(`/api/players?v=2&league=${encodeURIComponent(slug)}`);
    const d = r.ok ? await r.json() : { failed: true };
    if (d.champs) for (const p of d.players) p.champs = p.champs?.map(([id, games]) => ({ id, ...d.champs[id], games }));
    playersData.set(slug, d);
  } catch { playersData.set(slug, { failed: true }); }
  if (prefs.view === "standings" && !ui.route) render();
}

export function playersHtml(league) {
  const slug = scopeKey(league);
  const d = playersData.get(slug);
  if (!d) { loadPlayers(slug); return `<p class="tm-loading">Chargement des joueurs…</p>`; }
  if (d.loading) return `<p class="tm-loading">Chargement des joueurs…</p>`;
  if (d.failed || !d.players?.length) return `<p class="ts-empty">Pas encore de stats de joueurs pour cette compétition.</p>`;
  // En dessous de 3 games, un KDA ne veut rien dire : ces joueurs (souvent des remplaçants) sont repliés en bas.
  const min = ui.playersAll ? 1 : Math.min(slug === "all" ? 8 : 3, Math.max(...d.players.map((p) => p.games)));
  const nn = (v) => v ?? -Infinity; // sans donnée : en bas du classement
  const val = { kda: (p) => p.kda, kills: (p) => p.k / p.games, csm: (p) => p.csm, kp: (p) => p.kp, games: (p) => p.games,
    gd15: (p) => nn(p.gd15), csd15: (p) => nn(p.csd15), dmg: (p) => nn(p.dmg), gpm: (p) => nn(p.gpm), wpm: (p) => nn(p.wpm) }[prefs.playerSort] || ((p) => p.kda);
  const show = { kda: (p) => dec(p.kda), kills: (p) => dec(p.k / p.games), csm: (p) => dec(p.csm), kp: (p) => `${p.kp} %`, games: (p) => p.games,
    gd15: (p) => goldFmt(p.gd15), csd15: (p) => sgnDec(p.csd15), dmg: (p) => pctFmt(p.dmg), gpm: (p) => p.gpm ?? "–", wpm: (p) => (p.wpm == null ? "–" : dec(p.wpm, 2)) }[prefs.playerSort] || ((p) => dec(p.kda));
  const inRole = d.players.filter((p) => !prefs.playerRole || p.role === prefs.playerRole);
  const list = inRole.filter((p) => p.games >= min).sort((a, b) => val(b) - val(a) || b.games - a.games);
  const hidden = inRole.length - list.length;
  const roles = [["", "Tous"], ...Object.entries(ROLE_FR)];
  return `<div class="pl-ctrl">
      <div class="pl-roles">${roles.map(([k, l]) => `<button class="chip" data-prole="${k}" aria-pressed="${prefs.playerRole === k}">${l}</button>`).join("")}</div>
      <label class="pl-sort"><span>Trier par</span><select id="playerSort">${PLAYER_SORTS.map(([k, l]) => `<option value="${k}"${prefs.playerSort === k ? " selected" : ""}>${l}</option>`).join("")}</select></label>
    </div>
    <p class="mt-note">${d.games} games analysées${min > 1 ? ` · joueurs avec au moins ${min} games` : ""}.</p>
    <ol class="pr-rank">${list.map((p, i) => `<li data-pid="${esc(p.id)}" data-pfb="${esc(JSON.stringify({ name: p.name, real: p.real, role: p.role, image: p.image, team: p.team }))}">
      <span class="pr-n">${i + 1}</span>
      ${p.image ? `<img class="pr-ph" src="${imgUrl(p.image)}" alt="" loading="lazy">` : `<span class="pr-ph"></span>`}
      <span class="pr-who"><b>${esc(p.name)}</b><small>${esc(p.team)} · ${ROLE_FR[p.role] || ""} · ${p.games} games</small></span>
      <span class="pr-ch">${p.champs.map((c) => champImg(c)).join("")}</span>
      <span class="pr-v"><b>${show(p)}</b><small>KDA ${dec(p.kda)} · ${dec(p.csm)} CS/min · ${p.kp} % KP${p.gd15 != null ? ` · ${goldFmt(p.gd15)} @15` : ""}${p.dmg != null ? ` · ${pctFmt(p.dmg)} dégâts` : ""}</small></span></li>`).join("")}</ol>
    ${hidden ? `<button class="btn ghost" data-players-all>+ ${hidden} joueur${hidden > 1 ? "s" : ""} avec moins de ${min} games</button>` : ""}`;
}

export const openChampion = (id) => go(`/champion/${encodeURIComponent(slugify(id))}`);
