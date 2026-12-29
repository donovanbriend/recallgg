// recall.gg — fragments HTML partagés (logos, streams, cotes).
import { dayKey, esc, imgUrl, isTbd, leagueName, prefs } from "./core.js";
import { icon } from "./icons.js";

// ---------- fragments partagés ----------
export const ICON = {
  twitch: '<svg viewBox="0 0 16 16"><path fill="#9146FF" d="M3 1 1.5 4v9.5H5V15h2l1.5-1.5h2.8L14.5 10V1zm10 8.3-2 2H8.3L6.8 12.8v-1.5H4.5V2.4H13z"/><path fill="#9146FF" d="M10.5 4.5h1.3v3.8h-1.3zM7.4 4.5h1.3v3.8H7.4z"/></svg>',
  youtube: '<svg viewBox="0 0 16 16"><rect x=".5" y="3" width="15" height="10" rx="3" fill="#FF0033"/><path d="m6.5 5.6 4 2.4-4 2.4z" fill="#fff"/></svg>',
  kick: '<svg viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#53FC18"/><path d="M4 3h3v3h1.5V4.5H10V3h3v4h-1.5v2H13v4h-3v-1.5H8.5V10H7v3H4z" fill="#0b0b0b"/></svg>',
  afreecatv: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#1E63FF"/><path d="m6.3 5 4.4 3-4.4 3z" fill="#fff"/></svg>',
  lolesports: '<svg viewBox="0 0 16 16"><path d="M3 2h10L9.2 8 13 14H3l3.8-6z" fill="currentColor"/></svg>',
};

export const LANG = { "fr-FR": "FR", "en-US": "EN", "en-GB": "EN", "de-DE": "DE", "es-ES": "ES", "es-MX": "LATAM", "pt-BR": "BR", "ko-KR": "KR", "ja-JP": "JP", "zh-TW": "TW", "zh-CN": "CN", "pl-PL": "PL", "tr-TR": "TR", "vi-VN": "VN", "th-TH": "TH", "hu-HU": "HU", "sr-SR": "SR", "it-IT": "IT", "cs-CZ": "CZ", "el-GR": "GR", "ru-RU": "RU" };

export function linkHtml(s, cls = "btn") {
  const lang = s.locale ? `<small>${LANG[s.locale] || s.locale.slice(0, 2)}</small>` : "";
  return `<a class="${cls}" href="${esc(s.url)}" target="_blank" rel="noopener">${ICON[s.provider] || ""}<span>${esc(s.label)}</span>${lang}</a>`;
}

// Liens de diffusion : VF officielle en principal, co-streams, puis menu « +N ».
export const SHARE_ICON = icon("share");

export const shareBtn = (ev) => `<button class="btn ghost share" data-share="${ev.id}" aria-label="Partager ce match" title="Partager">${SHARE_ICON}</button>`;

export function watchHtml(ev, opts = {}) { return watchLinks(ev, opts) + shareBtn(ev); }

export function watchLinks(ev, { label = true } = {}) {
  if (ev.state === "completed") {
    return `${label ? '<span class="lbl">Terminé</span>' : ""}<button class="btn" data-vods="${ev.id}">Revoir les games</button>`;
  }
  const list = ev.streams.list;
  const co = list.filter((s) => s.kind === "costream");
  const official = list.filter((s) => s.kind === "official");
  const site = list.find((s) => s.kind === "site");
  const main = official.find((s) => s.locale === "fr-FR") || official[0];
  const rest = official.filter((s) => s !== main);
  const live = ev.state === "inProgress";
  let h = label ? `<span class="lbl">${live ? "En direct sur" : "Diffusion prévue"}</span>` : "";
  if (main) h += linkHtml(main, live ? "btn primary" : "btn");
  for (const c of co) h += linkHtml(c, "btn co");
  const more = [...rest, ...(site ? [site] : [])];
  if (more.length) {
    h += `<details class="more"><summary class="btn ghost"><span>${rest.length ? `+${rest.length} stream${rest.length > 1 ? "s" : ""}` : "Plus"}</span>${icon("down")}</summary><div class="pop">`;
    for (const s of more) h += `<a href="${esc(s.url)}" target="_blank" rel="noopener">${ICON[s.provider] || ""}<span>${esc(s.label)}</span><small>${esc(LANG[s.locale] || "")}</small></a>`;
    h += "</div></details>";
  }
  return h;
}

export const hideScore = (ev) => prefs.spoil && ev.state !== "unstarted";

export function score(ev, sep = "–") {
  if (ev.state === "unstarted") return null;
  if (hideScore(ev)) return "? " + sep + " ?";
  return `${ev.teams[0].wins ?? 0} ${sep} ${ev.teams[1].wins ?? 0}`;
}

export const lost = (ev, i) => ev.state === "completed" && !hideScore(ev) && ev.teams[i].outcome === "loss";

export const codeOf = (t) => (isTbd(t) ? "À déf." : t.code);

export const logo = (t, cls = "logo") => (isTbd(t) || !t.image ? `<span class="${cls} nologo">?</span>` : `<img class="${cls}" src="${imgUrl(t.image, /pg-logo/.test(cls) ? 320 : 160)}" alt="" loading="lazy">`);

export function star(t) {
  if (isTbd(t)) return "";
  const on = prefs.favs.includes(t.code);
  return `<button class="star" data-star="${esc(t.code)}" aria-pressed="${on}" aria-label="${on ? "Ne plus suivre" : "Suivre"} ${esc(t.name)}"></button>`;
}

export const isFav = (ev) => ev.teams.some((t) => prefs.favs.includes(t.code));

export const meta = (ev) => [leagueName(ev.league), ev.bestOf ? `BO${ev.bestOf}` : null, ev.block].filter(Boolean);

export const bothTbd = (ev) => ev.teams.every(isTbd);

export function stateClass(ev) {
  return [ev.state === "inProgress" && "is-live", ev.state === "completed" && "is-done", isFav(ev) && "is-fav", bothTbd(ev) && "is-tbd"].filter(Boolean).join(" ");
}

export function groupByDay(list) {
  const groups = new Map();
  for (const ev of list) {
    const d = new Date(ev.start), k = dayKey(d);
    if (!groups.has(k)) groups.set(k, { date: d, events: [] });
    groups.get(k).events.push(ev);
  }
  return [...groups.values()];
}

// Découpe commune : live, prochain match mis en avant, reste de la liste.
export function split(events) {
  if (prefs.view === "results") return { live: [], next: null, list: events.filter((e) => e.state === "completed").reverse() };
  const live = events.filter((e) => e.state === "inProgress");
  const upcoming = events.filter((e) => e.state === "unstarted");
  const favNext = upcoming.find((e) => isFav(e) && Date.parse(e.start) - Date.now() < 7 * 86400e3);
  const next = live.length ? null : favNext || upcoming[0] || null;
  return { live, next, list: upcoming.filter((e) => e !== next), favNext: !!favNext };
}

export function emptyHtml() {
  const filtered = prefs.leagues.length || prefs.favOnly;
  const up = prefs.view === "upcoming";
  if (up && prefs.when === "weekend") return `<div class="empty"><strong>Aucun match ce week-end</strong><p>Les prochains matchs sont dans le calendrier complet.</p><button class="btn" data-when="all">Voir toutes les dates</button></div>`;
  return `<div class="empty"><strong>${up ? "Aucun match programmé" : "Aucun résultat récent"}</strong>
    <p>${filtered ? "Rien ne correspond aux filtres actifs. Élargis la sélection de ligues ou désactive « Mes équipes »." : up ? "Les ligues n'ont pas encore publié leurs prochaines dates." : "Les résultats des dix derniers jours apparaîtront ici."}</p>
    ${filtered ? '<button class="btn" data-reset>Afficher toutes les ligues</button>' : ""}</div>`;
}

// Match serré : le modèle ne donne pas plus de 58 % au favori.
export const isClose = (ev) => ev.state === "unstarted" && ev.odds != null && Math.abs(ev.odds - 50) <= 8;

// Le pronostic du modèle en toutes lettres : « KC favori à 77 % », « Match serré : 50-50 ».
export function forecast(ev) {
  if (ev.odds == null) return "";
  const p = Math.max(ev.odds, 100 - ev.odds);
  if (p === 50) return "Match serré : 50-50";
  return `${isClose(ev) ? "Match serré · " : ""}${codeOf(ev.teams[ev.odds > 50 ? 0 : 1])} favori à ${p} %`;
}

export const canPreview = (ev) => ev.state !== "completed" && !ev.teams.some(isTbd);

export const previewBtn = (ev) => (canPreview(ev) ? `<button class="btn pv-btn" data-preview="${ev.id}">Face-à-face</button>` : "");
