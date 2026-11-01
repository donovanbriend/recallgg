// recall.gg — comparateur.
import { $, esc, fmtDayShort, imgUrl, prefs, ui } from "./core.js";
import { backBtn, cmpRow, decFmt, goldFmt, itemImg, mmss, parseRoute, pctFmt, pctOf, profileOf, sgnDec, slugify } from "./pages.js";
import { ROLE_FR, dec } from "./standings.js";
import { champImg, fmtClock, fmtGold } from "./livescore.js";
import { render } from "./render.js";
import { logo } from "./fragments.js";
import { goldChart } from "./vods.js";

// ---------- comparateur ----------
ui.cmpSearch = { side: null, q: "", res: null };

// Comparateur de joueurs : radar superposé (centiles de chacun dans sa ligue et son poste).
export function radarDuoHtml(pa, pb) {
  const ra = pa.ranks, rb = pb.ranks;
  if (!ra?.of || !rb?.of || ra.of < 4 || rb.of < 4) return "";
  const axes = [["kda", "KDA"], ["kp", "Particip."], ["csm", "CS/min"], ["dmg", "Dégâts"], ["gpm", "Gold/min"], ["gd15", "Gold @15"], ["csd15", "CS @15"], ["wpm", "Vision"]].filter(([k]) => ra[k] && rb[k]);
  if (axes.length < 5) return "";
  const C = 130, R = 84, n = axes.length;
  const pt = (i, v) => { const a = -Math.PI / 2 + (i / n) * 2 * Math.PI; return [C + Math.cos(a) * R * v, C + Math.sin(a) * R * v]; };
  const pct = (r, k) => Math.max(0.04, 1 - (r[k] - 1) / (r.of - 1));
  const poly = (r, cls, who) => `<polygon points="${axes.map(([k], i) => pt(i, pct(r, k)).map((v) => v.toFixed(1)).join(",")).join(" ")}" class="${cls}"/>` +
    axes.map(([k, label], i) => { const [x, y] = pt(i, pct(r, k)); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" class="pt ${cls}" data-tip="${esc(`${who} · ${label} : ${r[k]}${r[k] === 1 ? "er" : "e"} sur ${r.of}`)}"/>`; }).join("");
  return `<figure class="chart radar duo"><figcaption><b>Profils superposés</b><span><i class="lg-a"></i>${esc(pa.name)} <i class="lg-b"></i>${esc(pb.name)} · centiles dans leur ligue et leur poste</span></figcaption>
    <svg viewBox="0 0 260 260" role="img" aria-label="Radars superposés">
      ${[0.25, 0.5, 0.75, 1].map((v) => `<polygon points="${axes.map((_, i) => pt(i, v).join(",")).join(" ")}" class="ring"/>`).join("")}
      ${axes.map((_, i) => `<line x1="${C}" y1="${C}" x2="${pt(i, 1)[0]}" y2="${pt(i, 1)[1]}" class="ring"/>`).join("")}
      ${poly(ra, "area-a", pa.name)}${poly(rb, "area-b", pb.name)}
      ${axes.map(([, label], i) => { const [lx, ly] = pt(i, 1.2); return `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${Math.abs(lx - C) < 8 ? "middle" : lx > C ? "start" : "end"}" class="lbl">${label}</text>`; }).join("")}
    </svg></figure>`;
}

// Champions joués par les deux : games et taux de victoire de chacun.
export function commonChampsHtml(pa, pb) {
  const mb = new Map((pb.champions || []).map((c) => [c.id, c]));
  const common = (pa.champions || []).filter((c) => mb.has(c.id)).map((c) => [c, mb.get(c.id)]).sort((x, y) => (y[0].games + y[1].games) - (x[0].games + x[1].games)).slice(0, 8);
  if (!common.length) return `<p class="mt-note">Aucun champion joué par les deux.</p>`;
  const wr = (c) => (prefs.spoil ? "" : ` · ${pctOf(c.wins, c.games)} %`);
  return `<h3 class="cmp-h">Champions en commun</h3><ul class="cmp-common">${common.map(([a, b]) => `<li><span>${a.games} g${wr(a)} · KDA ${dec(a.kda)}</span>${champImg(a)}<span>${b.games} g${wr(b)} · KDA ${dec(b.kda)}</span></li>`).join("")}</ul>`;
}

// Affrontements directs (équipes opposées dans la même game).
export const h2hCache = new Map();

export function h2hHtml(pa, pb) {
  const key = `${pa.id}|${pb.id}`;
  const d = h2hCache.get(key);
  if (!d) {
    h2hCache.set(key, { loading: true });
    fetch(`/api/h2h/player?a=${encodeURIComponent(pa.id)}&b=${encodeURIComponent(pb.id)}`).then((r) => r.json()).then((x) => { h2hCache.set(key, x); if (ui.route) render(); }, () => h2hCache.set(key, { games: [], total: 0 }));
    return `<h3 class="cmp-h">Face-à-face</h3><p class="tm-loading">Chargement…</p>`;
  }
  if (d.loading) return `<h3 class="cmp-h">Face-à-face</h3><p class="tm-loading">Chargement…</p>`;
  if (!d.total) return `<h3 class="cmp-h">Face-à-face</h3><p class="mt-note">Jamais affrontés sur les 4 derniers mois.</p>`;
  const kda = (x) => `${x.k}/${x.d}/${x.a}`;
  return `<h3 class="cmp-h">Face-à-face <small>${d.total} game${d.total > 1 ? "s" : ""}${prefs.spoil ? "" : ` · ${esc(pa.name)} ${d.winsA}–${d.total - d.winsA} ${esc(pb.name)}`}</small></h3>
    <ul class="cmp-h2h">${d.games.map((g) => `<li class="${prefs.spoil ? "" : g.winA ? "wa" : "wb"}"><span>${champImg(g.a.champ)}<b>${kda(g.a)}</b></span><small>${esc(fmtDayShort.format(new Date(g.start)))} · ${esc(g.a.team)}–${esc(g.b.team)} · G${g.game}</small><span><b>${kda(g.b)}</b>${champImg(g.b.champ)}</span></li>`).join("")}</ul>`;
}

export function compareHtml() {
  const { type, a, b } = ui.route;
  const kind = type;
  const pa = a ? profileOf(kind, a) : null, pb = b ? profileOf(kind, b) : null;
  const card = (side, p, key) => {
    if (!key || ui.cmpSearch.side === side) return pickerHtml(side);
    if (p.loading) return `<div class="cmp-card"><p class="tm-loading">Chargement…</p></div>`;
    if (p.failed) return `<div class="cmp-card"><p class="ts-empty">Introuvable.</p><button class="btn ghost sm" data-cmp-change="${side}">Changer</button></div>`;
    const img = kind === "player" ? (p.image ? `<img class="pg-ph sm" src="${imgUrl(p.image)}" alt="">` : `<span class="pg-ph sm"></span>`) : logo(p, "pg-logo sm");
    const sub = kind === "player" ? `${esc(p.team.code)} · ${ROLE_FR[p.role] || ""}` : esc(p.league || p.code);
    return `<div class="cmp-card">${img}<b>${esc(p.name)}</b><small>${sub}</small><button class="linklike" data-cmp-change="${side}">changer</button></div>`;
  };
  let rows = "";
  if (pa && pb && !pa.loading && !pb.loading && !pa.failed && !pb.failed) {
    if (kind === "player") {
      const x = pa.stats, y = pb.stats;
      rows = `<ul class="pv-rows">
        ${cmpRow("Games", x.games, y.games, String)}
        ${prefs.spoil ? "" : cmpRow("Victoires", pctOf(x.wins, x.games), pctOf(y.wins, y.games), pctFmt)}
        ${cmpRow("KDA", x.kda, y.kda)}${cmpRow("Kills / game", x.k / x.games, y.k / y.games)}${cmpRow("Morts / game", x.d / x.games, y.d / y.games, decFmt, true)}
        ${cmpRow("Participation", x.kp, y.kp, pctFmt)}${cmpRow("CS / min", x.csm, y.csm)}${cmpRow("Part des dégâts", x.dmg, y.dmg, pctFmt)}
        ${cmpRow("Gold / min", x.gpm, y.gpm, (n) => (n == null ? "–" : String(n)))}${cmpRow("Gold @15 (écart)", x.gd15, y.gd15, goldFmt)}${cmpRow("CS @15 (écart)", x.csd15, y.csd15, sgnDec)}
        ${cmpRow("Wards / min", x.wpm, y.wpm, (n) => (n == null ? "–" : dec(n, 2)))}${cmpRow("Champions joués", x.pool, y.pool, String)}
      </ul><div class="cmp-champs"><span>${x.champs.map((c) => champImg(c)).join("")}</span><small>Champions favoris</small><span>${y.champs.map((c) => champImg(c)).join("")}</span></div>
      ${radarDuoHtml(pa, pb)}${commonChampsHtml(pa, pb)}${h2hHtml(pa, pb)}`;
    } else {
      const x = pa.profile || {}, y = pb.profile || {};
      rows = `<ul class="pv-rows">
        ${cmpRow("Elo du modèle", pa.elo?.rating ?? null, pb.elo?.rating ?? null, (n) => (n == null ? "–" : String(n)))}
        ${prefs.spoil ? "" : cmpRow("Victoires (90 j)", pctOf(x.wins, x.games), pctOf(y.wins, y.games), pctFmt)}
        ${cmpRow("Premier sang", x.firstBlood, y.firstBlood, pctFmt)}${cmpRow("Première tour", x.firstTower, y.firstTower, pctFmt)}${cmpRow("Premier drake", x.firstDrake, y.firstDrake, pctFmt)}
        ${cmpRow("Gold @15 (écart)", x.gd15, y.gd15, goldFmt)}${cmpRow("Kills / game", x.kills, y.kills)}${cmpRow("Morts / game", x.deaths, y.deaths, decFmt, true)}
        ${cmpRow("Drakes / game", x.drakes, y.drakes)}${cmpRow("Nashors / game", x.barons, y.barons)}${cmpRow("Tours / game", x.towers, y.towers)}
        ${cmpRow("Durée moyenne", x.dur, y.dur, mmss, true)}
      </ul>`;
    }
  }
  return `${backBtn}<h1 class="pg-title">Comparateur</h1>
    <div class="seg cmp-type"><button data-cmp-type="player" aria-pressed="${kind === "player"}">Joueurs</button><button data-cmp-type="team" aria-pressed="${kind === "team"}">Équipes</button></div>
    <div class="cmp-pick">${card("a", pa, a)}<em>contre</em>${card("b", pb, b)}</div>
    ${rows || `<p class="mt-note">${a && b ? "" : `Choisis deux ${kind === "player" ? "joueurs" : "équipes"} à comparer.`}</p>`}`;
}

export function pickerHtml(side) {
  const res = ui.cmpSearch.side === side ? ui.cmpSearch.res : null;
  const list = res ? (ui.route.type === "player" ? res.players : res.teams) : [];
  const item_ = (x) => ui.route.type === "player"
    ? `<button data-cmp-pick="${side}" data-key="${esc(slugify(x.name))}">${x.image ? `<img class="tm-ph" src="${imgUrl(x.image)}" alt="">` : `<span class="tm-ph"></span>`}<b>${esc(x.name)}</b><small>${esc(x.team)} · ${ROLE_FR[x.role] || ""}</small></button>`
    : `<button data-cmp-pick="${side}" data-key="${esc(x.slug)}">${logo(x)}<b>${esc(x.code)}</b><small>${esc(x.name)}</small></button>`;
  return `<div class="cmp-card picker"><input type="search" data-cmp-q="${side}" placeholder="${ui.route.type === "player" ? "Chercher un joueur" : "Chercher une équipe"}" value="${ui.cmpSearch.side === side ? esc(ui.cmpSearch.q) : ""}" autocomplete="off">
    <div class="cmp-res">${list.map(item_).join("")}${res && !list.length ? `<small class="sw-none">Aucun résultat</small>` : ""}</div></div>`;
}

export let cmpTimer;

export function cmpQuery(side, q) {
  ui.cmpSearch = { side, q, res: ui.cmpSearch.side === side ? ui.cmpSearch.res : null };
  clearTimeout(cmpTimer);
  cmpTimer = setTimeout(async () => {
    if (q.trim().length < 2) { ui.cmpSearch.res = null; paintPicker(side); return; }
    try { ui.cmpSearch.res = await (await fetch(`/api/search?q=${encodeURIComponent(q)}`)).json(); } catch { ui.cmpSearch.res = { players: [], teams: [] }; }
    if (ui.cmpSearch.q === q) paintPicker(side);
  }, 220);
}

// On ne repeint que la liste de résultats : le champ garde son focus et le clavier reste ouvert.
export function paintPicker(side) {
  const box = $(`[data-cmp-q="${side}"]`)?.nextElementSibling;
  if (!box) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = pickerHtml(side);
  box.replaceWith($(".cmp-res", tmp));
}

export function setCompare(patch) {
  const r = { ...ui.route, ...patch };
  const q = new URLSearchParams();
  if (r.type === "team") q.set("type", "equipe");
  if (r.a) q.set("a", r.a);
  if (r.b) q.set("b", r.b);
  history.replaceState({ app: true }, "", `/comparer${q.toString() ? "?" + q : ""}`);
  ui.route = parseRoute();
  render();
}

// ======================================================================
// Centre du match en direct : stats de chaque joueur, objets, courbe de golds — rafraîchi toutes les 10 s
// ======================================================================
export let centerId = null, centerTimer = null;

export function openCenter(id) {
  centerId = id;
  $("#teamSheet").innerHTML = `<p class="ts-empty">Connexion au flux de la game…</p>`;
  if (!$("#teamDialog").open) $("#teamDialog").showModal();
  paintCenter();
  clearInterval(centerTimer);
  centerTimer = setInterval(paintCenter, 10e3);
}

$("#teamDialog").addEventListener("close", () => { clearInterval(centerTimer); centerId = null; });

export async function paintCenter() {
  const box = $("#teamSheet");
  if (!centerId || !$("#teamDialog").open) { clearInterval(centerTimer); return; }
  if (prefs.spoil) { box.innerHTML = `<h2>Centre du match</h2><p>Stats en direct masquées (Sans spoil).</p>`; return; }
  let d;
  try { const r = await fetch(`/api/live/${centerId}`); d = await r.json(); if (!r.ok) throw new Error(d.error); }
  catch (err) { box.innerHTML = `<h2>Centre du match</h2><p class="ts-empty">${esc(err.message === "pas de game en cours" ? "Pas de game en cours (entre deux games ?)" : "Flux indisponible")}. Nouvel essai dans 10 s.</p>`; return; }
  if (!centerId) return;
  const [a, b] = d.teams;
  // Moments de la courbe : quand le nombre de drakes ou de nashors change entre deux points.
  const moments = [];
  d.points.forEach((p, i) => {
    const q = d.points[i - 1];
    if (!q) return;
    if (p[5] > q[5]) moments.push({ t: p[0], side: "blue", kind: "dragon" });
    if (p[6] > q[6]) moments.push({ t: p[0], side: "red", kind: "dragon" });
    if (p[7] > q[7]) moments.push({ t: p[0], side: "blue", kind: "baron" });
    if (p[8] > q[8]) moments.push({ t: p[0], side: "red", kind: "baron" });
  });
  // Fil du match : premiers sang / tour, drakes, nashors, inhibiteurs, escarmouches (≥ 3 kills d'un échantillon à l'autre).
  const feed = [];
  const side = (i) => (i % 2 ? d.red : d.blue);
  d.points.forEach((p, i) => {
    const q = d.points[i - 1];
    if (!q) return;
    const k = (p[3] - q[3]) + (p[4] - q[4]);
    if (q[3] + q[4] === 0 && k > 0) feed.push({ t: p[0], code: p[3] > 0 ? d.blue : d.red, label: "Premier sang" });
    else if (k >= 3) feed.push({ t: p[0], code: p[3] - q[3] > p[4] - q[4] ? d.blue : p[3] - q[3] < p[4] - q[4] ? d.red : null, label: `Escarmouche (${p[3] - q[3]}–${p[4] - q[4]})` });
    if (p[9] != null && q[9] + q[10] === 0 && p[9] + p[10] > 0) feed.push({ t: p[0], code: p[9] > 0 ? d.blue : d.red, label: "Première tour" });
    for (const [j, label] of [[5, "Drake"], [7, "Nashor"], [11, "Inhibiteur"]]) for (const o of [0, 1]) if (p[j + o] != null && p[j + o] > q[j + o]) feed.push({ t: p[0], code: side(o), label });
  });
  const feedHtml = feed.length ? `<h4 class="lc-fh">Fil du match</h4><ol class="lc-feed">${feed.slice(-12).reverse().map((m) => `<li><time>${fmtClock(m.t)}</time><b class="${m.code === d.blue ? "blue" : m.code === d.red ? "red" : ""}">${esc(m.code || "—")}</b><span>${esc(m.label)}</span></li>`).join("")}</ol>` : "";
  const diff = a.gold - b.gold;
  const obj = (t) => `<span class="lc-obj ${t.side}"><b>${esc(t.code)}</b><span>${t.towers} tours</span><span>${t.dragons.length ? t.dragons.map((x) => `<i class="drk ${x}" title="${esc(DRAKE_FR[x] || x)}"></i>`).join("") : "0 drake"}</span><span>${t.barons} nashor${t.barons > 1 ? "s" : ""}</span><span>${t.inhibitors} inhib${t.inhibitors > 1 ? "s" : ""}</span></span>`;
  const player = (p) => `<li>
    <span class="lc-ch">${champImg(p.champ)}<i>${p.level ?? ""}</i></span>
    <span class="lc-who"><b>${esc(p.name)}</b><i class="hp" style="--hp:${p.hp ?? 100}%"></i></span>
    <span class="lc-kda">${p.k}/${p.d}/${p.a}</span><span class="lc-cs">${p.cs}</span><span class="lc-gold">${fmtGold(p.gold)}</span>
    <span class="lc-items">${p.items.map(itemImg).join("")}</span></li>`;
  const team = (t) => `<section class="lc-team ${t.side}"><h4>${esc(t.code)} <small>${t.side === "blue" ? "côté bleu" : "côté rouge"}</small></h4>
    <div class="lc-hdr"><span></span><span></span><span>KDA</span><span>CS</span><span>Gold</span><span></span></div><ul>${t.players.map(player).join("")}</ul></section>`;
  // Score de la série (victoires en games) : le gros chiffre, lui, ce sont les kills de la game en cours.
  const ev = ui.data.events.find((e) => e.id === centerId);
  const wins = (code) => ev?.teams.find((t) => t.code === code)?.wins ?? 0;
  box.innerHTML = `<header class="lc-head"><span>${esc(a.code)}</span><b>${a.kills}<em>–</em>${b.kills}<small>kills</small></b><span>${esc(b.code)}</span></header>
    <p class="lc-sub"><i class="dot"></i>${ev?.bestOf > 1 ? `Série ${wins(a.code)}–${wins(b.code)} · ` : ""}Game ${d.game} · ${fmtClock(d.clock)}${d.state === "paused" ? " · pause" : ""} · ${diff === 0 ? "golds à égalité" : `${esc(diff > 0 ? a.code : b.code)} +${fmtGold(Math.abs(diff))} golds`}</p>
    ${goldChart({ points: d.points, moments, blue: d.blue, red: d.red, gameId: "live" + d.gameId })}
    <div class="lc-objs">${obj(a)}${obj(b)}</div>
    ${feedHtml}
    ${team(a)}${team(b)}
    <p class="mt-note">Flux officiel, environ une minute de décalage avec le stream. Mise à jour toutes les 10 s.</p>`;
}

export const DRAKE_FR = { ocean: "Océan", infernal: "Infernal", mountain: "Montagne", cloud: "Nuage", hextech: "Hextech", chemtech: "Chimtech", elder: "Ancien" };
