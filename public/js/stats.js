// recall.gg — stats de compétition.
import { esc, fmtDayShort, leagueName, prefs, ui } from "./core.js";
import { render } from "./render.js";
import { logo } from "./fragments.js";
import { goldFmt, mmss, pctFmt, pctOf, playerHref, sgn, slugify, teamHref } from "./pages.js";
import { champImg } from "./livescore.js";
import { chartW, tip } from "./player-charts.js";
import { ROLE_FR, dec } from "./standings.js";

// ======================================================================
// Stats d'une compétition (ou de toutes les ligues sur 4 mois) : champions, équipes, records, ce qui fait gagner
// ======================================================================
export const statsData = new Map();

export const scopeKey = (slug) => (prefs.statScope === "all" ? "all" : slug);

export async function loadStats(key) {
  statsData.set(key, { loading: true });
  try {
    const r = await fetch(`/api/stats?league=${encodeURIComponent(key)}`);
    statsData.set(key, r.ok ? await r.json() : { failed: true });
  } catch { statsData.set(key, { failed: true }); }
  if (prefs.view === "standings" && !ui.route) render();
}

// Classement mondial (Elo du modèle) + fiabilité du modèle.
export let powerData = null;

export function powerHtml() {
  if (!powerData) { powerData = { loading: true }; fetch("/api/power").then((r) => r.json()).then((d) => { powerData = d; render(); }, () => { powerData = { failed: true }; render(); }); }
  if (powerData.loading) return `<p class="tm-loading">Chargement du classement mondial…</p>`;
  if (powerData.failed) return `<p class="ts-empty">Classement indisponible.</p>`;
  const d = powerData;
  const spark = (h) => {
    if (h.length < 3) return "";
    const vs = h.map((x) => x[1]), lo = Math.min(...vs), hi = Math.max(...vs) || lo + 1;
    return `<svg class="pw-spark" viewBox="0 0 80 22" aria-hidden="true"><path d="${vs.map((v, i) => `${i ? "L" : "M"}${(i / (vs.length - 1)) * 80},${20 - ((v - lo) / Math.max(1, hi - lo)) * 18}`).join("")}"/></svg>`;
  };
  const rows = d.teams.map((t) => `<li${prefs.favs.includes(t.code) ? ` class="me"` : ""}>
    <span class="pr-n">${t.rank}</span>${logo(t)}
    <span class="pw-who"><b${t.slug ? ` data-plink="${esc(teamHref(t.slug))}"` : ""}>${esc(t.name)}</b><small>${esc(t.code)}${t.league ? ` · ${esc(leagueName(t.league))}` : ""}</small></span>
    ${spark(t.hist)}<span class="pw-r"><b>${t.rating}</b><small class="${t.d30 > 0 ? "up" : t.d30 < 0 ? "down" : ""}">${prefs.spoil ? "" : t.d30 ? sgn(t.d30) + " / 30 j" : "="}</small></span></li>`).join("");
  const cal = d.calibration.filter((b) => b.n);
  const calib = prefs.spoil ? "" : `<figure class="chart"><figcaption><b>Le modèle est-il fiable ?</b><span>quand il annonce X %, le favori gagne-t-il X % du temps ? (${d.total} matchs, 6 mois)</span></figcaption>
    <ul class="hbars calib">${cal.map((b) => `<li data-tip="${esc(`Confiance ${b.from}–${b.to} % (moyenne ${b.expected} %) : ${b.good}/${b.n} favoris ont gagné`)}"><span class="hb-name">${b.from}–${b.to} %</span><span class="hb-track"><i style="width:${pctOf(b.good, b.n)}%"></i><em style="left:${b.expected}%"></em></span><span class="hb-v">${pctOf(b.good, b.n)} % <small>${b.n}</small></span></li>`).join("")}</ul>
    <p class="mt-note">La barre = réalité, le trait = ce que le modèle annonçait. Proches = modèle bien calibré.</p></figure>
    <figure class="chart"><figcaption><b>Bons favoris, semaine par semaine</b><span>${d.acc ?? "–"} % sur 90 jours</span></figcaption>
    <div class="colbars wk">${d.weeks.map((w) => `<div data-tip="${esc(`Semaine du ${fmtDayShort.format(new Date(w.from))} : ${w.good}/${w.n}`)}"><span>${w.n ? pctOf(w.good, w.n) : ""}</span><i style="height:${w.n ? pctOf(w.good, w.n) : 0}%"></i><small>${esc(fmtDayShort.format(new Date(w.from)).replace(/\.$/, ""))}</small></div>`).join("")}</div></figure>`;
  return `<p class="mt-note">Elo du modèle, toutes ligues confondues : il monte quand on bat plus fort que soi. Équipes ayant joué depuis 4 mois.</p>
    <div class="pg-charts">${calib}</div><ol class="pw-list">${rows}</ol>`;
}

// Synergies : duos de champions d'une même équipe, les plus joués, avec leur taux de victoire.
export function duosHtml(slug) {
  const d = statsFor(slug);
  if (!d) return `<p class="tm-loading">Chargement des synergies…</p>`;
  if (!d.duos) return `<p class="ts-empty">Pas encore de données.</p>`;
  const col = (p) => `<section class="rec duo"><h4>${esc(p.label)}</h4>${p.list.length ? `<ol>${p.list.map((x, i) => `<li>
    <span class="pr-n">${i + 1}</span><span class="duo-ch">${champImg(x.a)}${champImg(x.b)}</span>
    <span class="rec-who"><b>${esc(x.a.name)} + ${esc(x.b.name)}</b><small>${x.games} games</small></span>
    <span class="rec-v">${prefs.spoil ? "" : `<b class="${x.wins / x.games >= 0.55 ? "good" : x.wins / x.games <= 0.45 ? "bad" : ""}">${pctOf(x.wins, x.games)} %</b>`}</span></li>`).join("")}</ol>` : `<p class="ts-empty">Aucun duo joué 3 fois.</p>`}</section>`;
  return `<p class="mt-note">Les duos joués au moins 3 fois sur ${d.games} games, triés par nombre de games.</p><div class="recs">${d.duos.map(col).join("")}</div>`;
}

// Draft : valeur du premier pick, choisir à l'aveugle ou en contre (après son vis-à-vis).
export function draftStatsHtml(slug) {
  const d = statsFor(slug);
  if (!d) return `<p class="tm-loading">Chargement de l'analyse de draft…</p>`;
  const x = d.draft;
  if (!x?.games) return `<p class="ts-empty">Aucune draft complète disponible pour cette sélection.</p>`;
  const bar = (l, v, tip) => `<li data-tip="${esc(tip)}"><span class="hb-name">${l}</span><span class="hb-track mid"><i style="width:${pctOf(v.n, v.of)}%"></i></span><span class="hb-v">${pctOf(v.n, v.of)} % <small>${v.of}</small></span></li>`;
  const top = prefs.spoil ? "" : `<figure class="chart"><figcaption><b>Ordre de draft</b><span>taux de victoire</span></figcaption><ul class="hbars sides conv">
    ${bar("Équipe au 1er pick", x.firstPick, `${x.firstPick.n} victoires sur ${x.firstPick.of} games`)}
    ${bar("Pick à l'aveugle", x.blind, "champion choisi avant son vis-à-vis de lane")}
    ${bar("Pick en contre", x.counter, "champion choisi après son vis-à-vis de lane")}</ul></figure>`;
  const fp = `<figure class="chart"><figcaption><b>Premiers picks</b><span>champions pris en tout premier</span></figcaption><ul class="fp-list">${x.firstPickChamps.map((c) => `<li>${champImg(c)}<b>${esc(c.name)}</b><span>${c.n}×${prefs.spoil ? "" : ` · ${pctOf(c.wins, c.n)} %`}</span></li>`).join("")}</ul></figure>`;
  const wr = (v) => (v.of ? `${pctOf(v.n, v.of)} % <small>${v.of}</small>` : "–");
  const champs = `<h3>Aveugle ou en contre, champion par champion</h3><div class="tbl-wrap"><table class="st-table bc"><thead><tr><th>Champion</th><th>Poste</th><th>À l'aveugle</th><th>En contre</th></tr></thead><tbody>
    ${x.champs.map((c) => `<tr><td class="bc-ch">${champImg(c)}<b>${esc(c.name)}</b></td><td>${esc(ROLE_FR[c.role] || "")}</td><td>${prefs.spoil ? `${c.blind.of}` : wr(c.blind)}</td><td>${prefs.spoil ? `${c.counter.of}` : wr(c.counter)}</td></tr>`).join("")}</tbody></table></div>`;
  return `<p class="mt-note">${x.games} drafts complètes (Leaguepedia). « En contre » : le champion est choisi après celui de son vis-à-vis de lane.</p>
    <div class="pg-charts">${top}${fp}</div>${champs}`;
}

export function statsFor(slug) {
  const key = scopeKey(slug);
  const d = statsData.get(key);
  if (!d) { loadStats(key); return null; }
  return d.loading || d.failed ? null : d;
}

export const champHref = (c) => `/champion/${encodeURIComponent(slugify(c.name || c.id))}`;

export const scopeHtml = (lname, label) => `<div class="pl-roles st-scope">${[["league", `${lname} ${label}`], ["all", "Toutes ligues · 4 mois"]].map(([k, l]) => `<button class="chip" data-scope="${k}" aria-pressed="${(prefs.statScope || "league") === k}">${esc(l)}</button>`).join("")}</div>`;

export const sortSel = (id, opts, cur) => `<label class="pl-sort"><span>Trier par</span><select id="${id}">${opts.map(([k, l]) => `<option value="${k}"${cur === k ? " selected" : ""}>${l}</option>`).join("")}</select></label>`;

export const pctTxt = (x) => (x?.of ? `${pctOf(x.n, x.of)} %` : "–");

// Nuage de points générique : x et y numériques, une ligne de référence possible, étiquettes directes sur quelques points.
export function scatterSvg({ points, x, y, refY, refX, xTicks, yTicks, xFmt, yFmt, xLabel, yLabel, label }) {
  const W = chartW(), H = 260, L = 44, R = 14, T = 12, B = 34;
  const [x0, x1] = x, [y0, y1] = y;
  const px = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const py = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${yLabel} selon ${xLabel}`)}">
    ${yTicks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${py(v)}" y2="${py(v)}" class="grid"/><text x="${L - 6}" y="${py(v) + 4}" class="lbl" text-anchor="end">${yFmt(v)}</text>`).join("")}
    ${xTicks.map((v) => `<text x="${px(v)}" y="${H - 16}" class="lbl" text-anchor="middle">${xFmt(v)}</text>`).join("")}
    <text x="${W - R}" y="${H - 2}" class="lbl" text-anchor="end">${esc(xLabel)} →</text>
    ${refY != null ? `<line x1="${L}" x2="${W - R}" y1="${py(refY)}" y2="${py(refY)}" class="axis" stroke-dasharray="4 4"/>` : ""}
    ${refX != null ? `<line x1="${px(refX)}" x2="${px(refX)}" y1="${T}" y2="${H - B}" class="axis" stroke-dasharray="4 4"/>` : ""}
    ${points.map((p) => `<circle cx="${px(Math.min(x1, Math.max(x0, p.x))).toFixed(1)}" cy="${py(Math.min(y1, Math.max(y0, p.y))).toFixed(1)}" r="${p.r || 5}" class="pt dom" data-tip="${esc(p.tip)}"${p.href ? ` data-link-to="${esc(p.href)}"` : ""}/>`).join("")}
    ${placeLabels(points.filter(label).map((p) => ({ x: px(Math.min(x1, Math.max(x0, p.x))), y: py(Math.min(y1, Math.max(y0, p.y))), name: p.name })), W - R)
      .map((l) => `<text x="${l.tx.toFixed(1)}" y="${l.ty.toFixed(1)}" class="lbl pt-lbl" text-anchor="${l.anchor}">${esc(l.name)}</text>`).join("")}
  </svg>`;
}

// Étiquettes directes : à droite du point, sinon à gauche, au-dessus ou en dessous ; abandonnée si tout chevauche.
export function placeLabels(items, right) {
  const boxes = [], out = [];
  for (const it of items) {
    const w = it.name.length * 6.7 + 2, h = 12;
    const tries = [[it.x + 8, it.y + 4, "start"], [it.x - 8, it.y + 4, "end"], [it.x, it.y - 9, "middle"], [it.x, it.y + 17, "middle"]];
    for (const [tx, ty, anchor] of tries) {
      const left = anchor === "start" ? tx : anchor === "end" ? tx - w : tx - w / 2;
      const box = [left, ty - 10, left + w, ty - 10 + h];
      if (box[0] < 40 || box[2] > right + 4) continue;
      if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      boxes.push(box); out.push({ ...it, tx, ty, anchor }); break;
    }
  }
  return out;
}

export const niceTicks = (a, b, n = 4) => { const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((s) => (b - a) / s <= n) || 10000; const out = []; for (let v = Math.ceil(a / step) * step; v <= b; v += step) out.push(v); return out; };

// --- onglet Champions ---
export const META_SORTS = [["presence", "Présence (picks + bans)"], ["picks", "Games jouées"], ["bans", "Bans"], ["wr", "Taux de victoire"], ["kda", "KDA"], ["gd15", "Gold @15 (écart)"], ["dmg", "Part des dégâts"]];

export function metaHtml(slug) {
  const d = statsFor(slug);
  if (!d) return `<p class="tm-loading">Chargement des champions…</p>`;
  if (!d.champions.length) return `<p class="ts-empty">Aucune game analysée pour l'instant.</p>`;
  const role = prefs.metaRole || "";
  // Par poste, les bans n'ont pas de rôle : on ne garde que les picks.
  const inRole = d.champions.map((c) => (role ? { ...c, picks: c.roles[role] || 0, bans: 0, presence: pctOf(c.roles[role] || 0, d.games) } : c)).filter((c) => c.picks || c.bans);
  const min = Math.max(1, Math.round(d.games / 40)); // en dessous, un taux de victoire n'a pas de sens
  const nn = (v) => v ?? -Infinity;
  const val = { presence: (c) => c.picks + c.bans, picks: (c) => c.picks, bans: (c) => c.bans, wr: (c) => (c.picks >= min ? c.wins / c.picks : -1), kda: (c) => (c.picks >= min ? c.kda : -1), gd15: (c) => (c.picks >= min ? nn(c.gd15) : -Infinity), dmg: (c) => (c.picks >= min ? nn(c.dmg) : -Infinity) }[prefs.metaSort || "presence"];
  const sorted = [...inRole].sort((a, b) => val(b) - val(a) || b.picks - a.picks);
  const list = ui.metaAll ? sorted : sorted.slice(0, 20);
  const top = Math.max(...inRole.map((c) => c.picks + c.bans));
  // Nuage : popularité × victoires, pour les champions assez joués (le roi de la méta est en haut à droite).
  const pts = inRole.filter((c) => c.picks >= Math.max(min, 3)).map((c) => ({ x: c.presence, y: pctOf(c.wins, c.picks), name: c.name, picks: c.picks, href: champHref(c), tip: `${c.name} · présent dans ${c.presence} % des games (${c.picks} picks${c.bans ? `, ${c.bans} bans` : ""}) · ${pctOf(c.wins, c.picks)} % de victoires · KDA ${dec(c.kda)}` }));
  const topNames = new Set([...pts].sort((a, b) => b.picks - a.picks).slice(0, 6).concat([...pts].sort((a, b) => b.y - a.y).slice(0, 2)).map((p) => p.name));
  const xMax = Math.max(10, ...pts.map((p) => p.x));
  const scatter = prefs.spoil || pts.length < 5 ? "" : `<figure class="chart"><figcaption><b>Popularité et victoires</b><span>champions joués au moins ${Math.max(min, 3)} fois · ligne : 50 %</span></figcaption>
    ${scatterSvg({ points: pts, x: [0, xMax * 1.08], y: [0, 100], refY: 50, xTicks: niceTicks(0, xMax), yTicks: [0, 25, 50, 75, 100], xFmt: (v) => `${v} %`, yFmt: (v) => `${v} %`, xLabel: "présence", yLabel: "victoires", label: (p) => topNames.has(p.name) })}</figure>`;
  const roles = [["", "Tous"], ...Object.entries(ROLE_FR)];
  return `<div class="pl-ctrl"><div class="pl-roles">${roles.map(([k, l]) => `<button class="chip" data-mrole="${k}" aria-pressed="${role === k}">${l}</button>`).join("")}</div>${sortSel("metaSort", META_SORTS, prefs.metaSort || "presence")}</div>
    <p class="mt-note">${d.games} games · ${inRole.length} champions${role ? " joués à ce poste" : " pickés ou bannis"} · présence = picks + bans${d.withBans < d.games ? ` (bans connus pour ${d.withBans} games, via Leaguepedia)` : ""}.</p>
    ${scatter}
    <ol class="mt-list">${list.map((c) => {
      const wr = pctOf(c.wins, c.picks);
      return `<li data-link-to="${champHref(c)}">${champImg(c)}<b>${esc(c.name)}</b><span class="mt-role">${role ? `${c.presence} %` : ROLE_FR[c.role] || ""}</span>
        <span class="mt-bar" title="${c.picks} picks · ${c.bans} bans"><i style="width:${(c.picks / top) * 100}%"></i><i class="ban" style="width:${(c.bans / top) * 100}%"></i></span>
        <span class="mt-n">${c.picks}<small> games</small></span>${prefs.spoil ? "" : c.picks ? `<span class="mt-wr ${c.picks >= min && wr >= 55 ? "hi" : c.picks >= min && wr <= 45 ? "lo" : ""}">${wr}%<small> vict.</small></span>` : `<span class="mt-wr">–</span>`}
        <small class="mt-more">${role ? "" : `présence ${c.presence} % · `}${c.bans ? `${c.bans} bans (${c.banRate} %) · ` : ""}${c.picks ? `KDA ${dec(c.kda)}` : "jamais joué"}${c.gd15 != null ? ` · ${goldFmt(c.gd15)} @15` : ""}${c.dmg != null ? ` · ${pctFmt(c.dmg)} dégâts` : ""}</small></li>`;
    }).join("")}</ol>
    ${!ui.metaAll && sorted.length > 20 ? `<button class="btn ghost" data-meta-all>Tous les champions (${sorted.length})</button>` : ""}`;
}

// --- onglet Équipes (stats) ---
export const TEAM_SORTS = [["wr", "Victoires"], ["gd15", "Gold @15 (écart)"], ["kpm", "Kills / min"], ["dur", "Durée des games"], ["fb", "Premier sang"], ["ft", "Première tour"], ["fd", "Premier drake"], ["drakes", "Drakes / game"], ["barons", "Nashors / game"], ["comeback", "Comebacks"], ["blueWr", "Victoires côté bleu"], ["redWr", "Victoires côté rouge"]];

export function teamStatsHtml(slug) {
  const d = statsFor(slug);
  if (!d) return `<p class="tm-loading">Chargement des équipes…</p>`;
  const sort = prefs.teamSort || "wr";
  const min = prefs.statScope === "all" ? 6 : 1;
  const nn = (v) => v ?? -Infinity;
  const val = { wr: (t) => t.wins / t.games, gd15: (t) => nn(t.gd15), kpm: (t) => t.kpm, dur: (t) => -t.dur, fb: (t) => nn(t.fb), ft: (t) => nn(t.ft), fd: (t) => nn(t.fd), drakes: (t) => t.drakes, barons: (t) => t.barons,
    comeback: (t) => (t.comeback ? t.comeback.n / t.comeback.of + t.comeback.of / 1000 : -1), blueWr: (t) => nn(t.blueWr), redWr: (t) => nn(t.redWr) }[sort];
  const show = { wr: (t) => `${pctOf(t.wins, t.games)} %`, gd15: (t) => goldFmt(t.gd15), kpm: (t) => dec(t.kpm, 2), dur: (t) => mmss(t.dur), fb: (t) => pctFmt(t.fb), ft: (t) => pctFmt(t.ft), fd: (t) => pctFmt(t.fd),
    drakes: (t) => dec(t.drakes), barons: (t) => dec(t.barons), comeback: (t) => (t.comeback ? `${t.comeback.n}/${t.comeback.of}` : "–"), blueWr: (t) => pctFmt(t.blueWr), redWr: (t) => pctFmt(t.redWr) }[sort];
  const list = d.teams.filter((t) => t.games >= min).sort((a, b) => val(b) - val(a) || b.games - a.games);
  const pts = list.filter((t) => t.gd15 != null && t.games >= 3).map((t) => ({ x: t.gd15, y: pctOf(t.wins, t.games), name: t.code, href: t.slug ? teamHref(t.slug) : null, tip: `${t.name} · ${goldFmt(t.gd15)} golds à 15 min en moyenne · ${pctOf(t.wins, t.games)} % de victoires (${t.games} games)` }));
  const gx = Math.max(500, ...pts.map((p) => Math.abs(p.x)));
  const labelled = new Set(pts.length <= 14 ? pts.map((p) => p.name) : [...pts].sort((a, b) => Math.abs(b.x) + Math.abs(b.y - 50) * 20 - Math.abs(a.x) - Math.abs(a.y - 50) * 20).slice(0, 8).map((p) => p.name));
  const scatter = prefs.spoil || pts.length < 4 ? "" : `<figure class="chart"><figcaption><b>Début de game et victoires</b><span>écart de gold moyen à 15 min</span></figcaption>
    ${scatterSvg({ points: pts, x: [-gx * 1.1, gx * 1.1], y: [0, 100], refY: 50, refX: 0, xTicks: niceTicks(-gx, gx), yTicks: [0, 25, 50, 75, 100], xFmt: (v) => goldFmt(v), yFmt: (v) => `${v} %`, xLabel: "gold @15", yLabel: "victoires", label: (p) => labelled.has(p.name) })}</figure>`;
  return `<div class="pl-ctrl"><span></span>${sortSel("teamSort", TEAM_SORTS, sort)}</div>
    <p class="mt-note">${d.games} games${min > 1 ? ` · équipes avec au moins ${min} games` : ""} · premiers objectifs : sur les 30 derniers jours.</p>
    ${scatter}
    <ol class="pr-rank t4">${list.map((t, i) => `<li${t.slug ? ` data-link-to="${teamHref(t.slug)}"` : ""}>
      <span class="pr-n">${i + 1}</span>${logo(t, "pr-ph logo")}
      <span class="pr-who"><b>${esc(t.name)}</b><small>${t.games} games${prefs.spoil ? "" : ` · ${t.wins}V ${t.games - t.wins}D`} · ${mmss(t.dur)} en moyenne</small></span>
      <span class="pr-v"><b>${show(t)}</b><small>${goldFmt(t.gd15)} @15 · ${dec(t.kpm, 2)} kills/min · ${dec(t.drakes)} drakes${t.fb != null ? ` · FB ${t.fb} %` : ""}${t.ft != null ? ` · 1re tour ${t.ft} %` : ""}</small></span></li>`).join("")}</ol>`;
}

// --- onglet Records : ce qui fait gagner, durée des games, drakes, records d'une game ---
export const DRAKES = { infernal: ["Infernal", "#e34948"], ocean: ["Océan", "#2a78d6"], mountain: ["Montagne", "#a0743c"], cloud: ["Nuage", "#8fb3c9"], hextech: ["Hextech", "#3fb8af"], chemtech: ["Chimtech", "#8bb33a"], elder: ["Ancien", "#c98500"] };

export function recordsHtml(slug) {
  const d = statsFor(slug);
  if (!d) return `<p class="tm-loading">Chargement des records…</p>`;
  const tr = d.trends;
  const conv = [["Côté bleu", tr.blue], ["Premier sang", tr.firstBlood], ["Première tour", tr.firstTower], ["Premier drake", tr.firstDrake], ["En avance à 15 min", tr.lead15], ["Plus de 3k d'avance à 15 min", tr.bigLead15], ["Plus de Nashors", tr.baron], ["Âme du drake", tr.soul]].filter(([, x]) => x?.of >= 5);
  const win = prefs.spoil ? "" : `<figure class="chart"><figcaption><b>Ce qui fait gagner</b><span>part des games gagnées par l'équipe qui…</span></figcaption>
    <ul class="hbars sides conv">${conv.map(([l, x]) => `<li data-tip="${esc(`${l} : ${x.n} victoires sur ${x.of} games`)}"><span class="hb-name">${l}</span><span class="hb-track mid"><i style="width:${pctOf(x.n, x.of)}%"></i></span><span class="hb-v">${pctOf(x.n, x.of)} % <small>${x.of} games</small></span></li>`).join("")}</ul></figure>`;
  const hmax = Math.max(...tr.durHist.map((b) => b.n));
  const hist = `<figure class="chart"><figcaption><b>Durée des games</b><span>${mmss(tr.dur)} en moyenne · ${dec(tr.kpm, 2)} kills par minute</span></figcaption>
    <div class="colbars">${tr.durHist.map((b) => `<div data-tip="${esc(`${b.to ? `${b.from} à ${b.to} min` : `${b.from} min et plus`} : ${b.n} games (${pctOf(b.n, tr.games)} %)`)}"><span>${b.n}</span><i style="height:${hmax ? (b.n / hmax) * 100 : 0}%"></i><small>${b.to ? `${b.from}–${b.to}` : `${b.from}+`}</small></div>`).join("")}</div>
    <p class="mt-note">minutes</p></figure>`;
  const dt = Object.entries(tr.drakeTypes).sort((a, b) => b[1] - a[1]);
  const dTot = dt.reduce((s, [, n]) => s + n, 0);
  const drakes = dTot ? `<figure class="chart"><figcaption><b>Drakes tués</b><span>${dTot} au total</span></figcaption>
    <div class="stack">${dt.map(([k, n]) => `<i style="flex:${n};background:${DRAKES[k]?.[1] || "var(--ink-2)"}" data-tip="${esc(`${DRAKES[k]?.[0] || k} : ${n} (${pctOf(n, dTot)} %)`)}"></i>`).join("")}</div>
    <ul class="stack-lg">${dt.map(([k, n]) => `<li><i style="background:${DRAKES[k]?.[1] || "var(--ink-2)"}"></i>${DRAKES[k]?.[0] || esc(k)} <b>${pctOf(n, dTot)} %</b></li>`).join("")}</ul></figure>` : "";
  const fmt = { kills: (v) => v, kda: (v) => v, csm: (v) => dec(v), dmg: (v) => `${dec(v)} %`, gd15: (v) => goldFmt(v), comeback: (v) => goldFmt(-v), bloody: (v) => v, long: (v) => mmss(v), short: (v) => mmss(-v) };
  const recs = d.records.filter((r) => r.list.length && !(prefs.spoil && r.key === "comeback")).map((r) => `<section class="rec"><h4>${r.title}</h4><ol>${r.list.map((x, i) => `<li>
      <span class="pr-n">${i + 1}</span>${x.champ ? champImg(x.champ) : `<span class="ch"></span>`}
      <span class="rec-who">${x.player ? `<b data-plink="${esc(playerHref(x.player, x.id))}">${esc(x.player)}</b> <em>${esc(x.team)}</em>` : `<b>${esc(x.teams.join(" – "))}</b>`}<small>${esc(x.label)} · ${esc(fmtDayShort.format(new Date(x.start)))} · ${esc(leagueName(x.league))}</small></span>
      <span class="rec-v"><b>${fmt[r.key](x.v)}</b><a class="btn ghost sm" href="/go/vod?match=${x.match}&n=${x.game}" target="_blank" rel="noopener">VOD</a></span></li>`).join("")}</ol><p class="rec-unit">${r.unit}</p></section>`).join("");
  return `<p class="mt-note">${d.games} games analysées.</p>
    <div class="pg-charts">${win}${hist}</div>${drakes}
    <h3>Records d'une game</h3><div class="recs">${recs}</div>`;
}
