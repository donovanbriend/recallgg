// recall.gg — À venir / Résultats : affiche, frise, récap, week-end, multi-stream.
import { bothTbd, canPreview, closeTag, codeOf, emptyHtml, groupByDay, isClose, isFav, logo, lost, oddsText, previewBtn, score, split, star, stateClass, watchHtml } from "./fragments.js";
import { cap, countdown, dayKey, esc, fmtDay, fmtDayShort, fmtHour, fmtWd, fmtWdShort, imgUrl, isTbd, leagueName, prefs, relDay, startOfDay } from "./core.js";
import { icon } from "./icons.js";
import { liveHtml } from "./livescore.js";
import { mine } from "./render.js";
import { INTERNATIONAL } from "./teams.js";

// ======================================================================
// Rendu : poster (style affiche) pour le match mis en avant, frise pour le reste
// ======================================================================
export function poster(ev) {
  const s = score(ev);
  const d = new Date(ev.start);
  return `<article class="af-poster ${stateClass(ev)}" data-match="${ev.id}">
    <div class="af-bg" aria-hidden="true">${ev.teams.map((t, i) => (isTbd(t) ? "" : `<div class="af-wm ${i ? "b" : "a"}"><img src="${imgUrl(t.image, 512)}" alt=""></div>`)).join("")}</div>
    <header><span>${esc(leagueName(ev.league))}</span><span>${esc(ev.block || "")}</span></header>
    <div class="af-title">
      <h3 class="${lost(ev, 0) ? "lost" : ""}">${esc(codeOf(ev.teams[0]))}${star(ev.teams[0])}</h3>
      <div class="af-vs">${s ? esc(s) : "contre"}</div>
      <h3 class="${lost(ev, 1) ? "lost" : ""}">${esc(codeOf(ev.teams[1]))}${star(ev.teams[1])}</h3>
    </div>
    ${contextHtml(ev)}
    ${ev.odds != null && ev.state === "unstarted" ? `<p class="af-odds">${isClose(ev) ? "Match serré · " : ""}Le modèle voit <b>${esc(oddsText(ev))}</b><i style="--p:${ev.odds}%"></i></p>` : ""}
    ${ev.state === "inProgress" ? `<div class="af-live" data-live="${ev.id}">${liveHtml(ev)}</div>` : ""}
    <footer>
      <div class="af-when">${ev.state === "inProgress" ? `<b><i class="dot"></i>En direct</b><span>${ev.currentGame ? "Game " + ev.currentGame : ""}</span>` : `<b>${esc(cap(fmtWd.format(d)))} ${d.getDate()}</b><span>${fmtHour.format(d)}${ev.bestOf ? " · BO" + ev.bestOf : ""}</span>${Date.parse(ev.start) - Date.now() < 86400e3 ? `<span class="cd af-cd" data-start="${ev.start}">${countdown(Date.parse(ev.start) - Date.now())}</span>` : ""}`}</div>
      <div class="watch">${watchHtml(ev, { label: false })}${previewBtn(ev)}</div>
    </footer>
  </article>`;
}

// Forme (5 derniers matchs, le plus récent à droite) et face-à-face sur 12 mois.
export function contextHtml(ev) {
  if (prefs.spoil || !ev.form || ev.form.every((f) => !f.length)) return "";
  const dots = (f) => [...f].reverse().map((r) => `<i class="${r === "W" ? "w" : "l"}" title="${r === "W" ? "Victoire" : "Défaite"}"></i>`).join("");
  const [a, b] = ev.teams;
  const h2h = ev.h2h ? `<span class="ctx-h2h">Face-à-face sur 12 mois <b>${esc(a.code)} ${ev.h2h.a}–${ev.h2h.b} ${esc(b.code)}</b></span>` : `<span class="ctx-h2h">Première rencontre depuis un an</span>`;
  return `<div class="af-ctx"><span class="ctx-form"><b>${esc(a.code)}</b><span class="fm">${dots(ev.form[0])}</span><em>forme</em><span class="fm">${dots(ev.form[1])}</span><b>${esc(b.code)}</b></span>${h2h}</div>`;
}

// Récap des 7 derniers jours en tête des résultats : tes équipes, surprises, séries au bout du suspense.
export function recapHtml(events) {
  if (prefs.spoil) return "";
  const week = events.filter((e) => e.state === "completed" && Date.now() - Date.parse(e.start) < 7 * 86400e3);
  if (!week.length) return "";
  const line = (e) => `<li data-match="${e.id}">${logo(e.teams[0])}<b class="${lost(e, 0) ? "lost" : ""}">${esc(e.teams[0].code)}</b><em>${e.teams[0].wins ?? 0}–${e.teams[1].wins ?? 0}</em><b class="${lost(e, 1) ? "lost" : ""}">${esc(e.teams[1].code)}</b>${logo(e.teams[1])}<small>${esc(leagueName(e.league))}</small></li>`;
  const rate = (t) => (t.record && t.record.w + t.record.l >= 4 ? t.record.w / (t.record.w + t.record.l) : null);
  const upsets = week.map((e) => {
    const w = e.teams.find((t) => t.outcome === "win"), l = e.teams.find((t) => t.outcome === "loss");
    const gap = w && l && rate(w) != null && rate(l) != null ? rate(l) - rate(w) : 0;
    return { e, gap };
  }).filter((x) => x.gap >= 0.25).sort((a, b) => b.gap - a.gap).slice(0, 3).map((x) => x.e);
  const close = week.filter((e) => e.bestOf >= 3 && (e.teams[0].wins ?? 0) + (e.teams[1].wins ?? 0) === e.bestOf).slice(-3).reverse();
  const mine = week.filter(isFav).slice(-4).reverse();
  const col = (title, list, emptyText) => `<div><h3>${title}</h3>${list.length ? `<ul>${list.map(line).join("")}</ul>` : `<p>${emptyText}</p>`}</div>`;
  return `<section class="recap"><h2>La semaine</h2><div class="rc-cols">
    ${col("Tes équipes", mine, prefs.favs.length ? "Pas de match cette semaine." : "Suis des équipes avec l'étoile pour les retrouver ici.")}
    ${col("Surprises", upsets, "Pas de grosse surprise.")}
    ${col("Jusqu'au bout", close, "Aucune série allée au bout.")}
  </div></section>`;
}

// « Aujourd'hui » : les matchs du jour d'un coup d'œil, en tête de À venir.
export function todayHtml(events) {
  const today = dayKey(new Date());
  const list = events.filter((e) => dayKey(new Date(e.start)) === today);
  const date = cap(`${fmtWd.format(new Date())} ${fmtDay.format(new Date())}`);
  if (!list.length) {
    const next = events.find((e) => e.state === "unstarted");
    const when = next ? `${relDay(new Date(next.start)) || cap(fmtWd.format(new Date(next.start)))} à ${fmtHour.format(new Date(next.start))}` : null;
    return `<section class="today"><header><b>Aujourd'hui</b><span>${esc(date)}</span></header><p class="td-none">Pas de match aujourd'hui${when ? ` · prochain ${esc(when.charAt(0).toLowerCase() + when.slice(1))}` : ""}.</p></section>`;
  }
  const left = list.filter((e) => e.state !== "completed");
  const mine = left.filter(isFav);
  const live = list.filter((e) => e.state === "inProgress").length;
  const summary = live ? `${live} en direct${left.length > live ? ` · ${left.length - live} à venir` : ""}`
    : left.length ? `${left.length} match${left.length > 1 ? "s" : ""} à venir` : "Tous les matchs sont joués";
  const chip = (e) => `<button class="td-m${e.state === "inProgress" ? " live" : ""}${e.state === "completed" ? " done" : ""}${isFav(e) ? " mine" : ""}" data-goto="${e.id}">
    <time>${e.state === "inProgress" ? '<i class="dot"></i>Live' : fmtHour.format(new Date(e.start))}</time>
    <span>${logo(e.teams[0])}<b>${esc(codeOf(e.teams[0]))}</b><i>${e.state === "completed" && !prefs.spoil ? esc(score(e) || "–") : "–"}</i><b>${esc(codeOf(e.teams[1]))}</b>${logo(e.teams[1])}</span></button>`;
  return `<section class="today"><header><b>Aujourd'hui</b><span>${esc(date)}</span><em>${esc(summary)}${mine.length ? ` · dont ${mine.map((e) => esc(e.teams.find((t) => prefs.favs.includes(t.code)).code)).join(", ")}` : ""}</em></header>
    <div class="td-list">${list.map(chip).join("")}</div></section>`;
}

// Week-end : du vendredi 0 h au dimanche soir (ou de maintenant si on y est déjà).
export function weekendRange(now = new Date()) {
  const day = now.getDay(); // 0 = dimanche
  const fri = startOfDay(now);
  fri.setDate(fri.getDate() + (day === 0 ? -2 : day >= 5 ? 5 - day : 5 - day));
  const end = new Date(fri); end.setDate(end.getDate() + 2); end.setHours(23, 59, 59, 999);
  return [fri.getTime(), end.getTime()];
}

export const BIG_STAGE = /final|playoff|demi|semi|quart|quarter|knockout|élimination|bracket/i;

// Intérêt d'un match pour « À ne pas manquer » : tes équipes, l'international, les phases finales, les matchs serrés.
export const interest = (ev) => (isFav(ev) ? 4 : 0) + (INTERNATIONAL.includes(ev.league) ? 2 : 0) + (BIG_STAGE.test(ev.block || "") ? 2 : 0) + (isClose(ev) ? 2 : 0) + (ev.bestOf >= 5 ? 1 : 0);

export function whenHtml() {
  const b = (k, l) => `<button type="button" data-when="${k}" aria-pressed="${prefs.when === k}">${l}</button>`;
  return `<div class="when-seg" role="group" aria-label="Période">${b("all", "Tout")}${b("weekend", "Ce week-end")}</div>`;
}

export function weekendHtml(events) {
  const must = events.filter((e) => e.state !== "completed" && !bothTbd(e) && interest(e) >= 2).sort((a, b) => interest(b) - interest(a) || a.start.localeCompare(b.start)).slice(0, 4);
  if (!must.length) return "";
  const why = (e) => [isFav(e) && "ton équipe", INTERNATIONAL.includes(e.league) && "international", BIG_STAGE.test(e.block || "") && (e.block || "").toLowerCase(), isClose(e) && "serré"].filter(Boolean).join(" · ");
  return `<section class="must"><h2>À ne pas manquer</h2><div class="td-list">${must.map((e) => `<button class="td-m${isFav(e) ? " mine" : ""}" data-goto="${e.id}">
    <time>${esc(cap(fmtWdShort.format(new Date(e.start))))} ${fmtHour.format(new Date(e.start))}</time>
    <span>${logo(e.teams[0])}<b>${esc(codeOf(e.teams[0]))}</b><i>–</i><b>${esc(codeOf(e.teams[1]))}</b>${logo(e.teams[1])}</span><small>${esc(why(e))}</small></button>`).join("")}</div></section>`;
}

// Plusieurs matchs en même temps : un lien vers /multi avec le stream principal (VF d'abord) de chacun.
export function multiBtn(evs) {
  const pick = (ev) => {
    const off = ev.streams.list.filter((x) => x.kind === "official" && /^(twitch|youtube)$/.test(x.provider));
    const m = off.find((x) => x.locale === "fr-FR") || off[0];
    return m ? `${m.provider}:${m.channel}|${ev.teams[0].code}–${ev.teams[1].code}` : null;
  };
  const s = evs.slice(0, 4).map(pick).filter(Boolean);
  return s.length >= 2 ? `<a class="btn multi-btn" href="/multi?s=${encodeURIComponent(s.join(","))}" target="_blank" rel="noopener">${icon("grid")}<span>Regarder les ${s.length} matchs côte à côte</span></a>` : "";
}

export function renderNuit(events) {
  const { live, next, list, favNext } = split(events);
  let h = prefs.view === "results" ? recapHtml(events) : prefs.when === "weekend" ? whenHtml() + weekendHtml(events) : todayHtml(events) + whenHtml();
  const heroes = [...live, ...(next ? [next] : [])];
  if (heroes.length) {
    h += `<section class="nt-hero">`;
    if (live.length >= 2) h += multiBtn(live);
    for (const ev of heroes) {
      const kicker = ev.state === "inProgress" ? '<i class="dot"></i>En direct'
        : `${favNext ? "Ton équipe joue" : "Prochain match"} — <span class="cd" data-start="${ev.start}">${countdown(Date.parse(ev.start) - Date.now())}</span>`;
      h += `<p class="nt-kicker">${kicker}</p>${poster(ev)}`;
    }
    h += `</section>`;
  }
  if (!list.length && !h.includes("nt-hero")) return h + emptyHtml();
  h += `<section class="nt-line">`;
  for (const g of groupByDay(list)) {
    const rel = relDay(g.date);
    h += `<h2 class="nt-day"><span>${esc((rel ? rel + " — " : "") + fmtWdShort.format(g.date) + " " + fmtDayShort.format(g.date))}</span></h2>`;
    for (const ev of g.events) {
      const s = score(ev);
      h += `<article class="nt-row ${stateClass(ev)}" data-match="${ev.id}">
        <time>${fmtHour.format(new Date(ev.start))}</time>
        <i class="nt-node" aria-hidden="true"></i>
        <div class="nt-main">
          <span class="nt-tag">${esc(leagueName(ev.league))}${closeTag(ev)}</span>
          <span class="nt-m">
            <span class="${lost(ev, 0) ? "lost" : ""}">${logo(ev.teams[0])}<b>${esc(codeOf(ev.teams[0]))}</b></span>
            <em>${s ? esc(s) : "vs"}</em>
            <span class="${lost(ev, 1) ? "lost" : ""}"><b>${esc(codeOf(ev.teams[1]))}</b>${logo(ev.teams[1])}</span>
          </span>
          <span class="nt-sub">${esc([ev.bestOf ? "BO" + ev.bestOf : null, ev.block, ev.state === "unstarted" && ev.odds != null ? `modèle ${oddsText(ev)}` : null].filter(Boolean).join(" · "))}${canPreview(ev) ? ` <button class="linklike nt-pv" data-preview="${ev.id}">Face-à-face</button>` : ""}</span>
        </div>
        <div class="watch">${watchHtml(ev, { label: false })}</div>
      </article>`;
    }
  }
  return h + `</section>`;
}
