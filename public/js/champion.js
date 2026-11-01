// recall.gg — page champion.
import { esc, fmtDayShort, imgUrl, leagueName, prefs } from "./core.js";
import { backBtn, goldFmt, itemImg, mmss, pctFmt, pctOf, playerHref, sgnDec } from "./pages.js";
import { ROLE_FR, dec } from "./standings.js";
import { duration, fmtMonth, sidesHtml } from "./player-charts.js";
import { champHref } from "./stats.js";
import { champImg } from "./livescore.js";

// ======================================================================
// Page champion
// ======================================================================
export function championPageHtml(d) {
  const sp = prefs.spoil;
  const tile = (label, value) => `<div class="pg-tile"><b>${value}</b><span>${label}</span></div>`;
  const head = `${backBtn}<header class="pg-head">${d.image ? `<img class="pg-ph ch-face" src="${imgUrl(d.image, 160)}" alt="">` : ""}<div><h1>${esc(d.name)}</h1>
    <p class="pg-meta">${d.roles.map((r) => `<span>${ROLE_FR[r.key] || r.key} · ${r.games}</span>`).join("")}</p></div></header>`;
  if (!d.games) return head + `<p class="ts-empty">Pas joué dans les ligues suivies ces 4 derniers mois.</p>`;
  const st = d.stats;
  // Popularité semaine par semaine (part des games où il est joué).
  const wk = d.weeks;
  const wmax = Math.max(5, ...wk.map((w) => (w.picks / w.games) * 100));
  // Une étiquette par début de mois, en sautant celles trop proches de la précédente.
  const monthAt = new Set();
  wk.forEach((w, i) => { const last = Math.max(-9, ...monthAt); if ((i === 0 || w.week.slice(0, 7) !== wk[i - 1].week.slice(0, 7)) && i - last >= 3) monthAt.add(i); });
  if (wk.length > 1 && wk[1].week.slice(0, 7) !== wk[0].week.slice(0, 7)) { monthAt.delete(0); monthAt.add(1); }
  const weeks = wk.length >= 3 ? `<figure class="chart"><figcaption><b>Popularité</b><span>part des games de la semaine où il est joué</span></figcaption>
    <div class="colbars weeks">${wk.map((w, i) => { const p = Math.round((w.picks / w.games) * 100); return `<div data-tip="${esc(`Semaine du ${fmtDayShort.format(new Date(w.week))} : ${w.picks} games sur ${w.games} (${p} %)`)}"><i style="height:${(p / wmax) * 100}%"></i><small>${monthAt.has(i) ? esc(fmtMonth.format(new Date(w.week)).replace(/ \d{4}$/, "")) : ""}</small></div>`; }).join("")}</div></figure>` : "";
  const durMax = Math.max(...d.duration.map((b) => b.games));
  const duration = sp ? "" : `<figure class="chart"><figcaption><b>Victoires selon la durée</b><span>early ou late game ?</span></figcaption>
    <ul class="hbars sides">${d.duration.filter((b) => b.games).map((b) => `<li data-tip="${esc(`${b.games} games · ${b.wins} victoires`)}"><span class="hb-name">${b.to ? `${b.from}–${b.to} min` : `${b.from} min et +`}</span><span class="hb-track mid"><i style="width:${pctOf(b.wins, b.games)}%;opacity:${0.45 + 0.55 * (b.games / durMax)}"></i></span><span class="hb-v">${pctOf(b.wins, b.games)} % <small>${b.games} games</small></span></li>`).join("")}</ul></figure>`;
  const build = d.build.length ? `<figure class="chart"><figcaption><b>Objets les plus construits</b><span>part des games où l'objet est fini</span></figcaption>
    <ul class="hbars wide">${d.build.map((it) => `<li data-tip="${esc(`${it.name} · ${it.n} games${sp ? "" : ` · ${pctOf(it.wins, it.n)} % de victoires`}`)}">${itemImg(it)}<span class="hb-name">${esc(it.name)}</span><span class="hb-track"><i style="width:${it.rate}%"></i></span><span class="hb-v">${it.rate} %</span></li>`).join("")}</ul></figure>` : "";
  const matchups = d.matchups.length ? `<figure class="chart"><figcaption><b>Duels en lane</b><span>contre le champion d'en face au même poste</span></figcaption>
    <ul class="mu-list">${d.matchups.map((m) => `<li data-link-to="${champHref(m)}">${champImg(m)}<span class="hb-name">${esc(m.name)}</span><span>${m.games} games</span>${sp ? "" : `<span class="mt-wr ${pctOf(m.wins, m.games) >= 60 ? "hi" : pctOf(m.wins, m.games) <= 40 ? "lo" : ""}">${pctOf(m.wins, m.games)} %</span>`}<span class="mu-gd">${m.gd15 != null ? `${goldFmt(m.gd15)} @15` : ""}</span></li>`).join("")}</ul></figure>` : "";
  const players = `<h3>Ses joueurs</h3><ol class="pr-rank t4">${d.players.map((p, i) => `<li data-plink="${esc(playerHref(p.name, p.key))}"><span class="pr-n">${i + 1}</span>
    ${p.image ? `<img class="pr-ph" src="${imgUrl(p.image)}" alt="" loading="lazy">` : `<span class="pr-ph"></span>`}
    <span class="pr-who"><b>${esc(p.name)}</b><small>${esc(p.team)} · ${ROLE_FR[p.role] || ""}</small></span>
    <span class="pr-v"><b>${p.games} games</b><small>${sp ? "" : `${pctOf(p.wins, p.games)} % de victoires · `}KDA ${dec(p.kda)}${p.gd15 != null ? ` · ${goldFmt(p.gd15)} @15` : ""}</small></span></li>`).join("")}</ol>`;
  const leagues = d.leagues.length > 1 ? `<h3>Par ligue</h3><table class="pg-table"><thead><tr><th></th><th>Games</th>${sp ? "" : "<th>Vict.</th>"}<th>KDA</th><th>Gold @15</th></tr></thead><tbody>
    ${d.leagues.map((l) => `<tr><td>${esc(l.name)}</td><td>${l.games}</td>${sp ? "" : `<td>${pctOf(l.wins, l.games)} %</td>`}<td>${dec(l.kda)}</td><td>${goldFmt(l.gd15)}</td></tr>`).join("")}</tbody></table>` : "";
  const recent = `<h3>Dernières games</h3><ul class="ts-list ch-games">${d.recent.map((r) => `<li>
      <time>${esc(fmtDayShort.format(new Date(r.start)))}</time><span class="cg-m"><b>${esc(r.player)}</b> <small>${esc(r.team)} contre ${esc(r.opp)}${r.vs ? ` · face à ${esc(r.vs.name)}` : ""} · ${esc(leagueName(r.league))}</small></span>
      <span>${r.k}/${r.d}/${r.a}${sp ? "" : ` <em class="${r.win ? "win" : "loss"}">${r.win ? "V" : "D"}</em>`}</span>
      <a class="btn ghost sm" href="/go/vod?match=${r.match}&n=${r.game}" target="_blank" rel="noopener">VOD</a></li>`).join("")}</ul>`;
  return `${head}
    <p class="pg-sum">${d.games} games ces 4 derniers mois${d.bans ? ` · banni ${d.bans} fois (${d.banRate} %)` : ""} · présent dans ${d.presence} % des games${sp ? "" : ` · ${pctOf(d.wins, d.games)} % de victoires`}</p>
    <div class="pg-tiles">${tile("KDA", dec(st.kda))}${tile("Participation", pctFmt(st.kp))}${tile("CS / min", dec(st.csm))}${tile("Part des dégâts", pctFmt(st.dmg))}
      ${tile("Écart de gold à 15 min", goldFmt(st.gd15))}${tile("Écart de CS à 15 min", sgnDec(st.csd15))}${tile("Gold / min", st.gpm ?? "–")}${tile("Durée moyenne", mmss(st.dur))}</div>
    ${weeks}
    <div class="pg-charts">${duration}${sidesHtml(d)}</div>
    <div class="pg-charts">${build}${matchups}</div>
    ${players}${leagues}${recent}`;
}
