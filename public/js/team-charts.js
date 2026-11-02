// recall.gg — graphiques de la page équipe.
import { chartW, fmtMonth, gd15Html, sidesHtml } from "./player-charts.js";
import { niceTicks } from "./stats.js";
import { esc, fmtDayShort, prefs } from "./core.js";
import { pctOf, sgn } from "./pages.js";
import { ROLE_FR } from "./standings.js";
import { ROLE } from "./teams.js";
import { champImg, fmtGold } from "./livescore.js";

// ======================================================================
// Graphiques de la page équipe : Elo, avance à 15 min, côtés, champions par poste
// ======================================================================
export function eloHtml(d) {
  const h = d.eloHist || [];
  if (h.length < 5) return "";
  const W = chartW(), H = 180, L = 44, T = 12, B = 22;
  const vs = h.map((x) => x[1]);
  const lo = Math.floor((Math.min(...vs) - 20) / 50) * 50, hi = Math.ceil((Math.max(...vs) + 20) / 50) * 50;
  const t0 = Date.parse(h[0][0]), t1 = Date.parse(h.at(-1)[0]) || t0 + 1;
  const x = (s) => L + ((Date.parse(s) - t0) / Math.max(1, t1 - t0)) * (W - L - 12);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = h.map(([s, v], i) => `${i ? "L" : "M"}${x(s).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const nTicks = Math.max(2, Math.floor((W - L) / 90));
  const ticks = Array.from({ length: nTicks }, (_, i) => new Date(t0 + ((t1 - t0) * i) / (nTicks - 1)));
  const long = t1 - t0 > 300 * 86400e3;
  return `<figure class="chart"><figcaption><b>Elo du modèle</b><span>après chaque match · ${h.at(-1)[1]} aujourd'hui</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Évolution de l'Elo">
      ${niceTicks(lo, hi, 3).map((v) => `<line x1="${L}" x2="${W - 12}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="lbl" text-anchor="end">${v}</text>`).join("")}
      ${ticks.map((d, i) => `<text x="${x(d.toISOString())}" y="${H - 4}" class="lbl" text-anchor="${i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}">${esc(long ? fmtMonth.format(d).replace(/(\d{2})(\d{2})$/, "$2") : fmtMonth.format(d).replace(/ \d{4}$/, ""))}</text>`).join("")}
      <path d="${line}" class="avg elo"/>
      <circle cx="${x(h.at(-1)[0]).toFixed(1)}" cy="${y(h.at(-1)[1]).toFixed(1)}" r="4.5" class="pt dom"/>
      ${h.map(([s, v], i) => `<circle cx="${x(s).toFixed(1)}" cy="${y(v).toFixed(1)}" r="7" class="hit" data-tip="${esc(`${fmtDayShort.format(new Date(s))} : ${v}${i ? ` (${sgn(v - h[i - 1][1])})` : ""}`)}"/>`).join("")}
    </svg></figure>`;
}

export function teamPoolHtml(d) {
  if (!d.pool?.some((r) => r.champs.length)) return "";
  return `<figure class="chart"><figcaption><b>Champions par poste</b><span>90 derniers jours</span></figcaption>
    <div class="tpool">${d.pool.map((r) => `<div><h4><span class="r-long">${ROLE_FR[r.role]}</span><span class="r-short">${ROLE[r.role]}</span></h4>${r.champs.map((c) => `<span data-tip="${esc(`${c.name} · ${c.games} games${prefs.spoil ? "" : ` · ${pctOf(c.wins, c.games)} % de victoires`}`)}">${champImg(c)}<small>${c.games}</small></span>`).join("")}</div>`).join("")}</div></figure>`;
}

export function teamBansHtml(d) {
  const b = d.bans;
  if (!b?.games) return "";
  const col = (title, list, verb) => `<div><h4>${title}</h4><div class="tbans">${list.map((c) => `<span data-tip="${esc(`${c.name} · ${verb} ${c.n} fois (${pctOf(c.n, b.games)} % des games)`)}">${champImg(c)}<small>${c.n}</small></span>`).join("") || `<em class="note">—</em>`}</div></div>`;
  return `<div class="pg-charts"><figure class="chart"><figcaption><b>Bans</b><span>${b.games} games · 90 derniers jours</span></figcaption>
    <div class="tban-cols">${col(`Bannis par ${esc(d.code)}`, b.by, "banni")}${col(`Bannis contre ${esc(d.code)}`, b.against, "banni par l'adversaire")}</div></figure></div>`;
}

export function teamChartsHtml(d) {
  const s = d.series || [];
  const sides = ["blue", "red"].map((side) => { const xs = s.filter((g) => g.side === side); return { side, games: xs.length, wins: xs.filter((g) => g.win).length }; });
  const form = s.length >= 4 ? gd15Html({ series: s }) : "";
  return `${eloHtml(d)}${goldCurveHtml(d)}${form}<div class="pg-charts">${sidesHtml({ sides })}${teamPoolHtml(d)}</div>${teamBansHtml(d)}`;
}

// Courbe d'or moyenne : écart minute par minute, toutes games, victoires et défaites.
export function goldCurveHtml(d) {
  const c = d.goldCurve || [];
  if (c.length < 10) return "";
  const W = chartW(), H = 200, L = 48, T = 12, B = 22;
  const vals = c.flatMap((p) => [p.avg, prefs.spoil ? null : p.win, prefs.spoil ? null : p.loss]).filter((v) => v != null);
  const m = Math.max(1000, ...vals.map(Math.abs));
  const lim = Math.ceil(m / 1000) * 1000;
  const x = (min) => L + ((min - 1) / Math.max(1, c.at(-1).m - 1)) * (W - L - 12);
  const y = (v) => T + (1 - (v + lim) / (2 * lim)) * (H - T - B);
  const path = (k) => c.filter((p) => p[k] != null).map((p, i) => `${i ? "L" : "M"}${x(p.m).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
  const at15 = c.find((p) => p.m === 15);
  return `<figure class="chart"><figcaption><b>Courbe d'or moyenne</b><span>écart avec l'adversaire, minute par minute${at15 ? ` · ${sgn(at15.avg, fmtGold)} à 15 min` : ""}</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Écart d'or moyen par minute">
      ${[-lim, -lim / 2, 0, lim / 2, lim].map((v) => `<line x1="${L}" x2="${W - 12}" y1="${y(v)}" y2="${y(v)}" class="grid${v === 0 ? " zero" : ""}"/><text x="${L - 6}" y="${y(v) + 4}" class="lbl" text-anchor="end">${v === 0 ? "0" : sgn(v, fmtGold)}</text>`).join("")}
      ${[5, 10, 15, 20, 25, 30].filter((mm) => mm <= c.at(-1).m).map((mm) => `<text x="${x(mm)}" y="${H - 4}" class="lbl" text-anchor="middle">${mm}′</text>`).join("")}
      ${prefs.spoil ? "" : `<path d="${path("win")}" class="gc-win"/><path d="${path("loss")}" class="gc-loss"/>`}
      <path d="${path("avg")}" class="avg"/>
      ${c.map((p) => `<circle cx="${x(p.m).toFixed(1)}" cy="${y(p.avg).toFixed(1)}" r="6" class="hit" data-tip="${esc(`${p.m} min : ${sgn(p.avg, fmtGold)} en moyenne${prefs.spoil ? "" : ` · victoires ${sgn(p.win, fmtGold)} · défaites ${sgn(p.loss, fmtGold)}`} (${p.n} games)`)}"/>`).join("")}
    </svg>${prefs.spoil ? "" : `<p class="mt-note"><i class="gc-k win"></i>victoires <i class="gc-k loss"></i>défaites <i class="gc-k avg"></i>moyenne</p>`}</figure>`;
}
