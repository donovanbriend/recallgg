// recall.gg — graphiques de la page joueur.
import { LOCALE, cap, esc, fmtDayShort, imgUrl, leagueName, prefs, ui } from "./core.js";
import { render } from "./render.js";
import { goldFmt, pctOf, teamHref } from "./pages.js";
import { ROLE_FR, dec } from "./standings.js";
import { champImg, fmtGold } from "./livescore.js";

// ======================================================================
// Graphiques de la page joueur : carrière (Leaguepedia), profil de jeu, forme, avance à 15 min, champions
// ======================================================================
export const careers = new Map();

export function careerFor(key) {
  if (!careers.has(key)) {
    careers.set(key, { loading: true });
    fetch(`/api/profile/player/${encodeURIComponent(key)}/career`)
      .then((r) => (r.ok ? r.json() : { failed: true })).catch(() => ({ failed: true }))
      .then((d) => { careers.set(key, d); if (ui.route?.kind === "player") render(); });
  }
  return careers.get(key);
}

// Largeur des graphiques pleine largeur : le SVG est dessiné à sa taille réelle (sinon le texte grossit avec l'écran).
export const chartW = () => Math.max(300, Math.min(1100, document.querySelector("#app")?.clientWidth || innerWidth) - 34);

export let resizeTimer;

addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (ui.route || prefs.view === "standings") render(); }, 250); });

export const fmtMonth = new Intl.DateTimeFormat(LOCALE, { month: "short", year: "numeric" });

export const ROLE_EN = { "Top Laner": "Top", Jungler: "Jungle", "Mid Laner": "Mid", "Bot Laner": "ADC", Support: "Support", Coach: "Coach" };

export function duration(ms) {
  const m = Math.round(ms / (30.44 * 86400e3));
  const y = Math.floor(m / 12), r = m % 12;
  return [y ? `${y} an${y > 1 ? "s" : ""}` : "", r ? `${r} mois` : ""].filter(Boolean).join(" ") || "moins d'un mois";
}

// Un titre = une 1re place en playoffs, finale ou compétition à élimination (pas une 1re place de saison régulière).
export const isTitle = (r) => r.place === "1" && !/group|season$|summer$|spring$|winter$|split \d|swiss|play-in|regular/i.test(r.event);

export const INTL_RE = /worlds|world championship|mid-season|msi|first stand|esports world cup|asian games|rift rivals|all-star|intercontinental/i;

export const isIntl = (r) => INTL_RE.test(`${r.event} ${r.league || ""}`);

export const placeOf = (p) => Number(String(p).match(/\d+/)?.[0]) || null;

export function careerHtml(key) {
  const c = careerFor(key);
  if (c.loading) return `<section class="pg-career"><h3>Carrière</h3><p class="tm-loading">Lecture du parcours sur Leaguepedia…</p></section>`;
  if (c.failed || !c.teams?.length) return "";
  const now = Date.now();
  // En mode Sans spoil, les résultats des 30 derniers jours restent cachés.
  const results = c.results.filter((r) => !prefs.spoil || now - Date.parse(r.date) > 30 * 86400e3);
  const titles = results.filter(isTitle);
  const finals = results.filter((r) => r.place === "2" && !/group|season$|split \d|swiss|regular/i.test(r.event));
  const worlds = results.filter((r) => /worlds|world championship/i.test(r.event) && !/qualifier/i.test(r.event));
  const bestWorlds = worlds.map((r) => placeOf(r.place)).filter(Boolean).sort((a, b) => a - b)[0];
  const age = c.info.birthday?.match(/age (\d+)/)?.[1];
  const bio = [c.info.country, age ? `${age} ans` : null, c.info.contract ? `contrat jusqu'en ${c.info.contract.slice(0, 4)}` : null].filter(Boolean).join(" · ");

  // --- frise des équipes (une ligne par équipe, un segment par passage) ---
  const stints = c.teams.filter((t) => t.start);
  const t0 = Math.min(...stints.map((t) => Date.parse(t.start)));
  const span = now - t0;
  const x = (d) => `${(((Date.parse(d) || now) - t0) / span) * 100}%`;
  const rows = [];
  for (const t of stints) {
    let row = rows.find((r) => r.team === t.team);
    if (!row) rows.push((row = { team: t.team, logo: t.logo, slug: t.slug, segs: [] }));
    row.segs.push(t);
  }
  const y0 = new Date(t0).getFullYear(), y1 = new Date().getFullYear();
  const step = y1 - y0 > 7 ? 2 : 1;
  const ticks = [];
  for (let y = y0 + 1; y <= y1; y += step) ticks.push(`<span style="left:${x(`${y}-01-01`)}">${y}</span>`);
  const trophyAt = (team) => titles.filter((r) => r.team === team).map((r) => `<i class="cr-trophy${isIntl(r) ? " intl" : ""}" style="left:${x(r.date)}" data-tip="${esc(`${r.event} · ${fmtDayShort.format(new Date(r.date))} ${r.date.slice(0, 4)}`)}"></i>`).join("");
  const gantt = `<div class="cr-gantt" role="img" aria-label="Équipes de ${esc(c.title)} au fil des années">
    <div class="cr-axis"><span></span><div>${ticks.join("")}</div></div>
    ${rows.map((r) => `<div class="cr-row"><span class="cr-team"${r.slug ? ` data-plink="${teamHref(r.slug)}"` : ""}>${r.logo ? `<img src="${imgUrl(r.logo, 64)}" alt="">` : `<i class="cr-ini">${esc(r.team.replace(/[^A-Za-z0-9 ]/g, "").split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase())}</i>`}<b>${esc(r.team)}</b></span>
      <div class="cr-track">${r.segs.map((s) => `<i class="cr-seg${s.end ? "" : " now"}${s.sub || s.trainee ? " sub" : ""}" style="left:${x(s.start)};width:max(4px, calc(${x(s.end)} - ${x(s.start)}))"
        data-tip="${esc(`${r.team} · ${cap(fmtMonth.format(new Date(s.start)))} → ${s.end ? fmtMonth.format(new Date(s.end)) : "aujourd'hui"} · ${duration((Date.parse(s.end) || now) - Date.parse(s.start))}${s.role ? " · " + (ROLE_EN[s.role] || s.role) : ""}${s.sub ? " (remplaçant)" : s.trainee ? " (stagiaire)" : ""}`)}"></i>`).join("")}${trophyAt(r.team)}</div></div>`).join("")}
  </div>`;

  // --- classements en tournoi au fil du temps (nuage de points : date × place) ---
  const ranked = results.filter((r) => placeOf(r.place) && r.date);
  const bands = [["1er", (p) => p === 1], ["2e", (p) => p === 2], ["3–4e", (p) => p <= 4], ["5–8e", (p) => p <= 8], ["9e et +", () => true]];
  const band = (p) => bands.findIndex(([, f]) => f(p));
  const r0 = ranked.length ? Math.min(...ranked.map((r) => Date.parse(r.date))) : now;
  const W = chartW(), H = 170, L = 52, T = 10, rowH = (H - T - 22) / bands.length;
  const px = (d) => L + ((Date.parse(d) - r0) / Math.max(1, now - r0)) * (W - L - 10);
  const scatter = ranked.length < 3 ? "" : `<figure class="chart"><figcaption><b>Classements en tournoi</b><span class="lg"><i class="dot-dom"></i>Ligue <i class="dot-intl"></i>International</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Place obtenue à chaque tournoi depuis ${new Date(r0).getFullYear()}">
      ${bands.map(([label], i) => `<line x1="${L}" x2="${W - 10}" y1="${T + rowH * (i + 0.5)}" y2="${T + rowH * (i + 0.5)}" class="grid"/><text x="${L - 8}" y="${T + rowH * (i + 0.5) + 4}" class="lbl" text-anchor="end">${label}</text>`).join("")}
      ${Array.from({ length: y1 - new Date(r0).getFullYear() }, (_, i) => new Date(r0).getFullYear() + 1 + i).filter((y, i, a) => a.length <= 8 || y % 2 === 0)
        .map((y) => `<text x="${px(`${y}-01-01`)}" y="${H - 4}" class="lbl" text-anchor="middle">${y}</text>`).join("")}
      ${ranked.map((r, i) => { const b = band(placeOf(r.place)); const jitter = ((i * 7) % 5 - 2) * 2.2;
        return `<circle cx="${px(r.date).toFixed(1)}" cy="${(T + rowH * (b + 0.5) + jitter).toFixed(1)}" r="${isTitle(r) ? 6 : 4.5}" class="pt ${isIntl(r) ? "intl" : "dom"}${isTitle(r) ? " title" : ""}"
          data-tip="${esc(`${r.event} · ${r.place === "1" ? "1er" : r.place + "e"} avec ${r.team || "?"} · ${r.date}`)}"/>`; }).join("")}
    </svg></figure>`;

  const trophyList = titles.length ? `<details class="cr-titles"><summary>Les ${titles.length} titres</summary><ul>${titles.map((r) => `<li><time>${r.date.slice(0, 4)}</time><b>${esc(r.event)}</b><span>${esc(r.team || "")}</span></li>`).join("")}</ul></details>` : "";
  return `<section class="pg-career"><h3>Carrière</h3>
    ${bio ? `<p class="pg-sum">${esc(bio)}</p>` : ""}
    <div class="pg-tiles cr-tiles">
      <div class="pg-tile"><b>${titles.length}</b><span>Titres</span><small>dont ${titles.filter(isIntl).length} internationaux</small></div>
      <div class="pg-tile"><b>${finals.length}</b><span>Finales perdues</span></div>
      <div class="pg-tile"><b>${worlds.length}</b><span>Mondiaux joués</span>${bestWorlds ? `<small>meilleur : ${bestWorlds === 1 ? "champion" : bestWorlds === 2 ? "finale" : bestWorlds + "e"}</small>` : ""}</div>
      <div class="pg-tile"><b>${rows.length}</b><span>Équipes</span><small>depuis ${y0}</small></div>
    </div>
    <figure class="chart"><figcaption><b>Parcours</b><span class="lg"><i class="cr-trophy"></i>titre <i class="cr-trophy intl"></i>titre international</span></figcaption>${gantt}</figure>
    ${scatter}${trophyList}
    <p class="mt-note">Parcours et palmarès : <a href="${esc(c.source)}" target="_blank" rel="noopener">Leaguepedia</a>.</p>
  </section>`;
}

// --- profil de jeu : radar des centiles dans son rôle (1 = meilleur du rôle) ---
export function radarHtml(d) {
  const r = d.ranks;
  if (!r?.of || r.of < 4) return "";
  const axes = [["kda", "KDA"], ["kp", "Particip."], ["csm", "CS/min"], ["dmg", "Dégâts"], ["gpm", "Gold/min"], ["gd15", "Gold @15"], ["csd15", "CS @15"], ["wpm", "Vision"]].filter(([k]) => r[k]);
  if (axes.length < 5) return "";
  const pct = (k) => 1 - (r[k] - 1) / (r.of - 1);
  const C = 130, R = 84, n = axes.length;
  const pt = (i, v) => { const a = -Math.PI / 2 + (i / n) * 2 * Math.PI; return [C + Math.cos(a) * R * v, C + Math.sin(a) * R * v]; };
  const poly = axes.map(([k], i) => pt(i, Math.max(0.04, pct(k))).map((v) => v.toFixed(1)).join(",")).join(" ");
  return `<figure class="chart radar"><figcaption><b>Profil de jeu</b><span>centile parmi les ${r.of} ${(ROLE_FR[d.role] || "").toLowerCase()}s de ${esc(leagueName(d.rankLeague))}</span></figcaption>
    <svg viewBox="0 0 260 260" role="img" aria-label="Radar des centiles">
      ${[0.25, 0.5, 0.75, 1].map((v) => `<polygon points="${axes.map((_, i) => pt(i, v).join(",")).join(" ")}" class="ring"/>`).join("")}
      ${axes.map((_, i) => `<line x1="${C}" y1="${C}" x2="${pt(i, 1)[0]}" y2="${pt(i, 1)[1]}" class="ring"/>`).join("")}
      <polygon points="${poly}" class="area"/>
      ${axes.map(([k, label], i) => { const [x, y] = pt(i, Math.max(0.04, pct(k))); const [lx, ly] = pt(i, 1.2);
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" class="pt" data-tip="${esc(`${label} : ${r[k]}${r[k] === 1 ? "er" : "e"} sur ${r.of}`)}"/>
        <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${Math.abs(lx - C) < 8 ? "middle" : lx > C ? "start" : "end"}" class="lbl">${label}</text>`; }).join("")}
    </svg></figure>`;
}

// --- forme : KDA game par game + moyenne glissante sur 5 games ---
export function formHtml(d) {
  const s = d.series;
  if (s.length < 4) return "";
  const W = chartW(), H = 170, L = 30, T = 12, B = 22;
  const max = Math.min(20, Math.max(6, ...s.map((g) => g.kda)));
  const x = (i) => L + (i / (s.length - 1)) * (W - L - 10);
  const y = (v) => T + (1 - Math.min(v, max) / max) * (H - T - B);
  const avg = s.map((_, i) => { const w = s.slice(Math.max(0, i - 4), i + 1); return w.reduce((a, g) => a + g.kda, 0) / w.length; });
  const line = avg.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const grid = [0, max / 2, max].map((v) => `<line x1="${L}" x2="${W - 10}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="lbl" text-anchor="end">${Math.round(v)}</text>`).join("");
  const months = s.map((g, i) => [i, g.start.slice(0, 7)]).filter(([i, m], k, a) => k === 0 || a[k - 1][1] !== m);
  return `<figure class="chart"><figcaption><b>Forme</b><span class="lg">${prefs.spoil ? "" : `<i class="dot-w"></i>victoire <i class="dot-l"></i>défaite`} <i class="ln"></i>moyenne sur 5 games</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="KDA des ${s.length} dernières games">
      ${grid}
      ${months.map(([i, m]) => `<text x="${x(i)}" y="${H - 4}" class="lbl">${esc(fmtMonth.format(new Date(m + "-15")).replace(/ \d{4}$/, ""))}</text>`).join("")}
      <path d="${line}" class="avg"/>
      ${s.map((g, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(g.kda).toFixed(1)}" r="4" class="pt ${prefs.spoil ? "" : g.win ? "w" : "l"}"
        data-tip="${esc(`${fmtDayShort.format(new Date(g.start))} contre ${g.opp} · ${g.k}/${g.d}/${g.a} (KDA ${dec(g.kda)})${prefs.spoil ? "" : g.win ? " · victoire" : " · défaite"}`)}"/>`).join("")}
    </svg></figure>`;
}

// --- avance à 15 min : barres divergentes autour de zéro ---
export function gd15Html(d) {
  const s = d.series.filter((g) => g.gd15 != null);
  if (s.length < 4) return "";
  const W = chartW(), H = 150, L = 40, mid = H / 2;
  const max = Math.max(1000, ...s.map((g) => Math.abs(g.gd15)));
  const bw = (W - L - 10) / s.length;
  const ahead = s.filter((g) => g.gd15 > 0).length;
  return `<figure class="chart"><figcaption><b>Écart de gold à 15 min</b><span>en avance dans ${ahead} games sur ${s.length}</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Écart de gold à 15 minutes, game par game">
      <line x1="${L}" x2="${W - 10}" y1="${mid}" y2="${mid}" class="axis"/>
      <text x="${L - 6}" y="16" class="lbl" text-anchor="end">+${fmtGold(max)}</text><text x="${L - 6}" y="${H - 6}" class="lbl" text-anchor="end">−${fmtGold(max)}</text>
      ${s.map((g, i) => { const h = Math.max(2, (Math.abs(g.gd15) / max) * (mid - 10)); const up = g.gd15 >= 0;
        return `<rect x="${(L + i * bw + 1).toFixed(1)}" y="${(up ? mid - h : mid).toFixed(1)}" width="${Math.max(2, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" class="${up ? "up" : "down"}"
          data-tip="${esc(`${fmtDayShort.format(new Date(g.start))} contre ${g.opp} · ${goldFmt(g.gd15)} golds à 15:00`)}"/>`; }).join("")}
    </svg></figure>`;
}

// --- pool de champions : barres horizontales (games), taux de victoire en texte ---
export function poolHtml(d) {
  const list = d.champions.slice(0, 8);
  if (list.length < 2) return "";
  const max = list[0].games;
  return `<figure class="chart"><figcaption><b>Champions les plus joués</b><span>${d.stats.pool} champions différents</span></figcaption>
    <ul class="hbars">${list.map((c) => `<li data-tip="${esc(`${c.name} · ${c.games} games${prefs.spoil ? "" : ` · ${pctOf(c.wins, c.games)} % de victoires`} · KDA ${dec(c.kda)}`)}">${champImg(c)}<span class="hb-name">${esc(c.name)}</span>
      <span class="hb-track"><i style="width:${(c.games / max) * 100}%"></i></span><span class="hb-v">${c.games}${prefs.spoil ? "" : ` <small>${pctOf(c.wins, c.games)} %</small>`}</span></li>`).join("")}</ul></figure>`;
}

// --- côté de la map ---
export function sidesHtml(d) {
  if (prefs.spoil || !d.sides?.every((x) => x.games >= 3)) return "";
  return `<figure class="chart"><figcaption><b>Victoires par côté</b></figcaption><ul class="hbars sides">${d.sides.map((x) => `<li><span class="hb-name">${x.side === "blue" ? "Côté bleu" : "Côté rouge"}</span>
    <span class="hb-track"><i class="${x.side}" style="width:${pctOf(x.wins, x.games)}%"></i></span><span class="hb-v">${pctOf(x.wins, x.games)} % <small>${x.games} games</small></span></li>`).join("")}</ul></figure>`;
}

// Infobulle des graphiques : survol à la souris, toucher sur mobile.
export const tip = document.createElement("div");

tip.className = "chart-tip";

tip.hidden = true;

document.body.append(tip);

export function showTip(el, x, y) {
  tip.textContent = el.dataset.tip;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(innerWidth - r.width - 8, Math.max(8, x - r.width / 2))}px`;
  tip.style.top = `${Math.max(8, y - r.height - 14)}px`;
}

document.addEventListener("pointerover", (e) => { const el = e.target.closest?.("[data-tip]"); if (el && e.pointerType === "mouse") showTip(el, e.clientX, e.clientY); });

document.addEventListener("pointermove", (e) => { const el = e.target.closest?.("[data-tip]"); if (el && e.pointerType === "mouse") showTip(el, e.clientX, e.clientY); else if (e.pointerType === "mouse") tip.hidden = true; });

document.addEventListener("pointerdown", (e) => { const el = e.target.closest?.("[data-tip]"); if (el && e.pointerType !== "mouse") showTip(el, e.clientX, e.clientY); else if (!el) tip.hidden = true; });

addEventListener("scroll", () => { tip.hidden = true; }, { passive: true });
