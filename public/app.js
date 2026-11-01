// recall.gg — front. Une seule couche de données (/api/schedule), un seul rendu.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {
  get(k, d) { try { const v = localStorage.getItem("faille:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("faille:" + k, JSON.stringify(v)); } catch {} },
};

const prefs = {
  view: ["upcoming", "results", "standings", "teams"].includes(store.get("view")) ? store.get("view") : "upcoming",
  standLeague: store.get("standLeague", null), // une seule ligue à la fois dans Classements
  leagues: store.get("leagues", []),
  teamLeagues: store.get("teamLeagues", []), // filtre à part pour l'onglet Équipes
  favs: store.get("favs", []),
  favOnly: store.get("favOnly", false),
  spoil: store.get("spoil", false),
  alerts: store.get("alerts", { before: true, games: false, end: true }),
  alertMuted: store.get("alertMuted", []), // équipes suivies dont on ne veut pas d'alerte
  alertLeagues: store.get("alertLeagues", []), // ligues suivies en entier pour les alertes
  standTab: store.get("standTab", "teams"), // Classements : équipes, joueurs ou champions
  playerSort: store.get("playerSort", "kda"),
  playerRole: store.get("playerRole", ""),
  statScope: store.get("statScope", "league"), // stats : compétition en cours ou toutes les ligues sur 4 mois
  metaSort: store.get("metaSort", "presence"),
  metaRole: store.get("metaRole", ""),
  teamSort: store.get("teamSort", "wr"),
  when: store.get("when", "all"), // À venir : tout, ou seulement le week-end
  myLeagues: store.get("myLeagues", null), // ligues choisies à la première visite (null = pas encore choisi)
};
// Ligues cochées dans la vue courante (À venir et Résultats partagent le même filtre).
const sel = () => (prefs.view === "teams" ? prefs.teamLeagues : prefs.leagues);
const setSel = (v) => { if (prefs.view === "teams") prefs.teamLeagues = v; else prefs.leagues = v; };
const save = () => Object.entries(prefs).forEach(([k, v]) => store.set(k, v));
// Un lien direct par onglet : #a-venir, #resultats, #classements, #equipes
const VIEW_HASH = { upcoming: "a-venir", results: "resultats", standings: "classements", teams: "equipes" };
const hashView = Object.keys(VIEW_HASH).find((v) => VIEW_HASH[v] === location.hash.slice(1));
if (hashView) prefs.view = hashView;
// Raccourci de l'icône « Mes équipes » (manifest) : /?mes-equipes
if (location.search === "?mes-equipes") { prefs.view = "upcoming"; prefs.favOnly = true; history.replaceState(null, "", "/#a-venir"); }

let data = { events: [], leagues: [] };
let byId = new Map();

const leagueName = (slug) => [...data.leagues, ...(standingsData?.leagues || []), ...(teamsData?.leagues || [])].find((l) => l.slug === slug)?.name || slug.toUpperCase();
const isTbd = (t) => !t.code || t.code === "TBD";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Vignette WebP redimensionnée par le serveur (w : largeur max affichée, en pixels réels).
const imgUrl = (u, w = 160) => (u ? `/img?u=${encodeURIComponent(u)}&w=${w}` : "");

// ---------- dates ----------
const LOCALE = window.__lang === "en" ? "en-GB" : "fr-FR";
const fmtHour = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const fmtWd = new Intl.DateTimeFormat(LOCALE, { weekday: "long" });
const fmtWdShort = new Intl.DateTimeFormat(LOCALE, { weekday: "short" });
const fmtDay = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long" });
const fmtDayShort = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short" });
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
function relDay(d) {
  const diff = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400e3);
  return diff === 0 ? "Aujourd'hui" : diff === 1 ? "Demain" : diff === -1 ? "Hier" : null;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function countdown(ms) {
  if (ms <= 0) return "imminent";
  const m = Math.floor(ms / 60e3), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d >= 1) return `dans ${d} j ${h} h`;
  if (h >= 1) return `dans ${h} h ${String(mm).padStart(2, "0")}`;
  // Dernière heure : à la seconde (le compteur tourne toutes les secondes).
  const ss = Math.floor((ms % 60e3) / 1000);
  return `dans ${mm}:${String(ss).padStart(2, "0")}`;
}

// ---------- couleurs d'équipe (teinte + saturation extraites du logo) ----------
const colorCache = new Map(Object.entries(store.get("hues2", {})));
let colorSaveTimer;
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > .5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hashHue(str) { let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
const neutral = (team) => ({ h: hashHue(team.code || "x"), s: 10 });
function teamHue(team) {
  if (isTbd(team)) return Promise.resolve({ h: 220, s: 6 });
  if (colorCache.has(team.image)) return Promise.resolve(colorCache.get(team.image));
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let out = neutral(team);
      try {
        const c = document.createElement("canvas"); c.width = c.height = 40;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, 40, 40);
        const px = ctx.getImageData(0, 0, 40, 40).data;
        const bins = Array.from({ length: 24 }, () => ({ w: 0, h: 0, s: 0 }));
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 180) continue;
          const [h, s, l] = rgbToHsl(px[i], px[i + 1], px[i + 2]);
          if (s < .28 || l < .12 || l > .9) continue;
          const b = bins[Math.floor(h / 15) % 24], w = s * (1 - Math.abs(l - .5));
          b.w += w; b.h += h * w; b.s += s * w;
        }
        const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
        if (best.w > 4) out = { h: Math.round(best.h / best.w), s: Math.round(Math.min(best.s / best.w, .8) * 100) };
      } catch {}
      colorCache.set(team.image, out);
      clearTimeout(colorSaveTimer);
      colorSaveTimer = setTimeout(() => store.set("hues2", Object.fromEntries(colorCache)), 800);
      resolve(out);
    };
    img.onerror = () => resolve(neutral(team));
    img.src = imgUrl(team.image);
  });
}
// Chaque style décline --ah/--as/--bh/--bs comme il veut (sombre, pastel, néon éteint…).
function colorize(root) {
  for (const el of $$("[data-match]", root)) {
    const ev = byId.get(el.dataset.match);
    if (!ev) continue;
    ev.teams.forEach((t, i) => teamHue(t).then(({ h, s }) => {
      el.style.setProperty(i ? "--bh" : "--ah", h);
      el.style.setProperty(i ? "--bs" : "--as", s);
    }));
  }
}

// ---------- fragments partagés ----------
const ICON = {
  twitch: '<svg viewBox="0 0 16 16"><path fill="#9146FF" d="M3 1 1.5 4v9.5H5V15h2l1.5-1.5h2.8L14.5 10V1zm10 8.3-2 2H8.3L6.8 12.8v-1.5H4.5V2.4H13z"/><path fill="#9146FF" d="M10.5 4.5h1.3v3.8h-1.3zM7.4 4.5h1.3v3.8H7.4z"/></svg>',
  youtube: '<svg viewBox="0 0 16 16"><rect x=".5" y="3" width="15" height="10" rx="3" fill="#FF0033"/><path d="m6.5 5.6 4 2.4-4 2.4z" fill="#fff"/></svg>',
  kick: '<svg viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#53FC18"/><path d="M4 3h3v3h1.5V4.5H10V3h3v4h-1.5v2H13v4h-3v-1.5H8.5V10H7v3H4z" fill="#0b0b0b"/></svg>',
  afreecatv: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#1E63FF"/><path d="m6.3 5 4.4 3-4.4 3z" fill="#fff"/></svg>',
  lolesports: '<svg viewBox="0 0 16 16"><path d="M3 2h10L9.2 8 13 14H3l3.8-6z" fill="currentColor"/></svg>',
};
const LANG = { "fr-FR": "FR", "en-US": "EN", "en-GB": "EN", "de-DE": "DE", "es-ES": "ES", "es-MX": "LATAM", "pt-BR": "BR", "ko-KR": "KR", "ja-JP": "JP", "zh-TW": "TW", "zh-CN": "CN", "pl-PL": "PL", "tr-TR": "TR", "vi-VN": "VN", "th-TH": "TH", "hu-HU": "HU", "sr-SR": "SR", "it-IT": "IT", "cs-CZ": "CZ", "el-GR": "GR", "ru-RU": "RU" };

function linkHtml(s, cls = "btn") {
  const lang = s.locale ? `<small>${LANG[s.locale] || s.locale.slice(0, 2)}</small>` : "";
  return `<a class="${cls}" href="${esc(s.url)}" target="_blank" rel="noopener">${ICON[s.provider] || ""}<span>${esc(s.label)}</span>${lang}</a>`;
}

// Liens de diffusion : VF officielle en principal, co-streams, puis menu « +N ».
const SHARE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V1.8M5 4.6 8 1.6l3 3M4.5 7H3.5v7h9V7h-1"/></svg>';
const shareBtn = (ev) => `<button class="btn ghost share" data-share="${ev.id}" aria-label="Partager ce match" title="Partager">${SHARE_ICON}</button>`;
function watchHtml(ev, opts = {}) { return watchLinks(ev, opts) + shareBtn(ev); }
function watchLinks(ev, { label = true } = {}) {
  if (ev.state === "completed") {
    return `${label ? '<span class="lbl">Terminé</span>' : ""}<button class="btn ghost" data-vods="${ev.id}">Revoir les games</button>`;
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
    h += `<details class="more"><summary class="btn ghost">${rest.length ? `+${rest.length}` : "Plus"}</summary><div class="pop">`;
    for (const s of more) h += `<a href="${esc(s.url)}" target="_blank" rel="noopener">${ICON[s.provider] || ""}<span>${esc(s.label)}</span><small>${esc(LANG[s.locale] || "")}</small></a>`;
    h += "</div></details>";
  }
  return h;
}

const hideScore = (ev) => prefs.spoil && ev.state !== "unstarted";
function score(ev, sep = "–") {
  if (ev.state === "unstarted") return null;
  if (hideScore(ev)) return "? " + sep + " ?";
  return `${ev.teams[0].wins ?? 0} ${sep} ${ev.teams[1].wins ?? 0}`;
}
const lost = (ev, i) => ev.state === "completed" && !hideScore(ev) && ev.teams[i].outcome === "loss";
const codeOf = (t) => (isTbd(t) ? "À déf." : t.code);
const logo = (t, cls = "logo") => (isTbd(t) || !t.image ? `<span class="${cls} nologo">?</span>` : `<img class="${cls}" src="${imgUrl(t.image, /pg-logo/.test(cls) ? 320 : 160)}" alt="" loading="lazy">`);
function star(t) {
  if (isTbd(t)) return "";
  const on = prefs.favs.includes(t.code);
  return `<button class="star" data-star="${esc(t.code)}" aria-pressed="${on}" aria-label="${on ? "Ne plus suivre" : "Suivre"} ${esc(t.name)}"></button>`;
}
const isFav = (ev) => ev.teams.some((t) => prefs.favs.includes(t.code));
const meta = (ev) => [leagueName(ev.league), ev.bestOf ? `BO${ev.bestOf}` : null, ev.block].filter(Boolean);
const bothTbd = (ev) => ev.teams.every(isTbd);
function stateClass(ev) {
  return [ev.state === "inProgress" && "is-live", ev.state === "completed" && "is-done", isFav(ev) && "is-fav", bothTbd(ev) && "is-tbd"].filter(Boolean).join(" ");
}

function groupByDay(list) {
  const groups = new Map();
  for (const ev of list) {
    const d = new Date(ev.start), k = dayKey(d);
    if (!groups.has(k)) groups.set(k, { date: d, events: [] });
    groups.get(k).events.push(ev);
  }
  return [...groups.values()];
}

// Découpe commune : live, prochain match mis en avant, reste de la liste.
function split(events) {
  if (prefs.view === "results") return { live: [], next: null, list: events.filter((e) => e.state === "completed").reverse() };
  const live = events.filter((e) => e.state === "inProgress");
  const upcoming = events.filter((e) => e.state === "unstarted");
  const favNext = upcoming.find((e) => isFav(e) && Date.parse(e.start) - Date.now() < 7 * 86400e3);
  const next = live.length ? null : favNext || upcoming[0] || null;
  return { live, next, list: upcoming.filter((e) => e !== next), favNext: !!favNext };
}

function emptyHtml() {
  const filtered = prefs.leagues.length || prefs.favOnly;
  const up = prefs.view === "upcoming";
  return `<div class="empty"><strong>${up ? "Aucun match programmé" : "Aucun résultat récent"}</strong>
    <p>${filtered ? "Rien ne correspond aux filtres actifs. Élargis la sélection de ligues ou désactive « Mes équipes »." : up ? "Les ligues n'ont pas encore publié leurs prochaines dates." : "Les résultats des dix derniers jours apparaîtront ici."}</p>
    ${filtered ? '<button class="btn" data-reset>Afficher toutes les ligues</button>' : ""}</div>`;
}

// Probabilité du modèle (Elo) : « G2 58 % ».
const oddsText = (ev) => (ev.odds == null ? "" : ev.odds >= 50 ? `${codeOf(ev.teams[0])} ${ev.odds} %` : `${codeOf(ev.teams[1])} ${100 - ev.odds} %`);
// Match serré : le modèle ne donne pas plus de 58 % au favori.
const isClose = (ev) => ev.state === "unstarted" && ev.odds != null && Math.abs(ev.odds - 50) <= 8;
const closeTag = (ev) => (isClose(ev) ? `<span class="close-tag" title="Le modèle hésite : à regarder">Serré</span>` : "");
const canPreview = (ev) => ev.state !== "completed" && !ev.teams.some(isTbd);
const previewBtn = (ev) => (canPreview(ev) ? `<button class="btn ghost pv-btn" data-preview="${ev.id}">Face-à-face</button>` : "");

// ======================================================================
// Rendu : poster (style affiche) pour le match mis en avant, frise pour le reste
// ======================================================================
function poster(ev) {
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
function contextHtml(ev) {
  if (prefs.spoil || !ev.form || ev.form.every((f) => !f.length)) return "";
  const dots = (f) => [...f].reverse().map((r) => `<i class="${r === "W" ? "w" : "l"}" title="${r === "W" ? "Victoire" : "Défaite"}"></i>`).join("");
  const [a, b] = ev.teams;
  const h2h = ev.h2h ? `<span class="ctx-h2h">Face-à-face sur 12 mois <b>${esc(a.code)} ${ev.h2h.a}–${ev.h2h.b} ${esc(b.code)}</b></span>` : `<span class="ctx-h2h">Première rencontre depuis un an</span>`;
  return `<div class="af-ctx"><span class="ctx-form"><b>${esc(a.code)}</b><span class="fm">${dots(ev.form[0])}</span><em>forme</em><span class="fm">${dots(ev.form[1])}</span><b>${esc(b.code)}</b></span>${h2h}</div>`;
}

// Récap des 7 derniers jours en tête des résultats : tes équipes, surprises, séries au bout du suspense.
function recapHtml(events) {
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
function todayHtml(events) {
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
function weekendRange(now = new Date()) {
  const day = now.getDay(); // 0 = dimanche
  const fri = startOfDay(now);
  fri.setDate(fri.getDate() + (day === 0 ? -2 : day >= 5 ? 5 - day : 5 - day));
  const end = new Date(fri); end.setDate(end.getDate() + 2); end.setHours(23, 59, 59, 999);
  return [fri.getTime(), end.getTime()];
}
const BIG_STAGE = /final|playoff|demi|semi|quart|quarter|knockout|élimination|bracket/i;
// Intérêt d'un match pour « À ne pas manquer » : tes équipes, l'international, les phases finales, les matchs serrés.
const interest = (ev) => (isFav(ev) ? 4 : 0) + (INTERNATIONAL.includes(ev.league) ? 2 : 0) + (BIG_STAGE.test(ev.block || "") ? 2 : 0) + (isClose(ev) ? 2 : 0) + (ev.bestOf >= 5 ? 1 : 0);
function whenHtml() {
  const b = (k, l) => `<button type="button" data-when="${k}" aria-pressed="${prefs.when === k}">${l}</button>`;
  return `<div class="when-seg" role="group" aria-label="Période">${b("all", "Tout")}${b("weekend", "Ce week-end")}</div>`;
}
function weekendHtml(events) {
  const must = events.filter((e) => e.state !== "completed" && !bothTbd(e) && interest(e) >= 2).sort((a, b) => interest(b) - interest(a) || a.start.localeCompare(b.start)).slice(0, 4);
  if (!must.length) return "";
  const why = (e) => [isFav(e) && "ton équipe", INTERNATIONAL.includes(e.league) && "international", BIG_STAGE.test(e.block || "") && (e.block || "").toLowerCase(), isClose(e) && "serré"].filter(Boolean).join(" · ");
  return `<section class="must"><h2>À ne pas manquer</h2><div class="td-list">${must.map((e) => `<button class="td-m${isFav(e) ? " mine" : ""}" data-goto="${e.id}">
    <time>${esc(cap(fmtWdShort.format(new Date(e.start))))} ${fmtHour.format(new Date(e.start))}</time>
    <span>${logo(e.teams[0])}<b>${esc(codeOf(e.teams[0]))}</b><i>–</i><b>${esc(codeOf(e.teams[1]))}</b>${logo(e.teams[1])}</span><small>${esc(why(e))}</small></button>`).join("")}</div></section>`;
}
// Plusieurs matchs en même temps : un lien vers /multi avec le stream principal (VF d'abord) de chacun.
function multiBtn(evs) {
  const pick = (ev) => {
    const off = ev.streams.list.filter((x) => x.kind === "official" && /^(twitch|youtube)$/.test(x.provider));
    const m = off.find((x) => x.locale === "fr-FR") || off[0];
    return m ? `${m.provider}:${m.channel}|${ev.teams[0].code}–${ev.teams[1].code}` : null;
  };
  const s = evs.slice(0, 4).map(pick).filter(Boolean);
  return s.length >= 2 ? `<a class="btn multi-btn" href="/multi?s=${encodeURIComponent(s.join(","))}" target="_blank" rel="noopener">▦ Regarder les ${s.length} matchs côte à côte</a>` : "";
}
function renderNuit(events) {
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
          <span class="nt-sub">${esc([ev.bestOf ? "BO" + ev.bestOf : null, ev.block, ev.state === "unstarted" && ev.odds != null ? `modèle ${oddsText(ev)}` : null].filter(Boolean).join(" · "))}${canPreview(ev) ? ` <button class="linklike nt-pv" data-preview="${ev.id}">Face-à-face ›</button>` : ""}</span>
        </div>
        <div class="watch">${watchHtml(ev, { label: false })}</div>
      </article>`;
    }
  }
  return h + `</section>`;
}


// ======================================================================
// Score en direct (flux de stats, environ une minute de décalage)
// ======================================================================
let liveStats = {};
const fmtGold = (g) => (g >= 1000 ? (g / 1000).toFixed(1).replace(".", ",") + "k" : String(g));
const fmtClock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const champImg = (c, cls = "ch") => (c.image ? `<img class="${cls}" data-champ="${esc(c.id)}" src="${imgUrl(c.image)}" alt="${esc(c.name)}" title="${esc(c.name)}" loading="lazy">` : `<span class="${cls}" data-champ="${esc(c.id)}" title="${esc(c.name)}"></span>`);

function liveHtml(ev) {
  if (prefs.spoil) return `<p class="lv-note">Stats de la game masquées (Sans spoil)</p>`;
  const d = liveStats[ev.id];
  if (!d || d.teams.some((t) => t.kills == null)) return `<p class="lv-note">Stats de la game en attente…</p>`;
  const [a, b] = d.teams;
  const share = Math.round((a.gold / Math.max(a.gold + b.gold, 1)) * 100);
  const diff = a.gold - b.gold;
  const stat = (label, x, y) => `<span><b>${x}</b><i>${label}</i><b>${y}</b></span>`;
  const pause = d.state === "paused" ? " · pause" : d.state === "finished" ? " · terminée" : "";
  return `<div class="lv-head"><span>Game ${d.game}${pause}</span><span>${d.clock != null ? fmtClock(d.clock) : ""}</span></div>
    <div class="lv-score"><b>${a.kills}</b><span>kills</span><b>${b.kills}</b></div>
    <div class="lv-bar" style="--share:${share}%"><i></i></div>
    <div class="lv-diff">${diff === 0 ? "Golds à égalité" : `${esc(diff > 0 ? a.code : b.code)} +${fmtGold(Math.abs(diff))} golds`}</div>
    <div class="lv-stats">${stat("tours", a.towers, b.towers)}${stat("drakes", a.dragons.length, b.dragons.length)}${stat("nashors", a.barons, b.barons)}${stat("inhibs", a.inhibitors, b.inhibitors)}</div>
    <div class="lv-champs"><span>${(a.champs || []).map((c) => champImg(c)).join("")}</span><span>${(b.champs || []).map((c) => champImg(c)).join("")}</span></div>
    <button class="btn lv-center" data-center="${ev.id}">Centre du match ›</button>`;
}
function paintLive() {
  for (const el of $$("[data-live]")) { const ev = byId.get(el.dataset.live); if (ev) el.innerHTML = liveHtml(ev); }
}
async function pollLive() {
  if (document.hidden || !data.events.some((e) => e.state === "inProgress")) return;
  try { liveStats = await (await fetch("/api/live")).json(); paintLive(); } catch {}
}

// Draft d'une game terminée : les 5 champions de chaque équipe.
// Draft complète (Leaguepedia) : 4 phases alignées en colonnes, bans 3+2, picks 3+2, numéro d'ordre sur chaque pick.
const PB_PHASES = [[0, 6, "Bans"], [6, 12, "Picks"], [12, 16, "Bans"], [16, 20, "Picks"]];
function stepsHtml(steps) {
  let n = 0;
  const order = steps.map((s) => (s.ban ? null : ++n));
  const row = (side) => {
    const code = steps.find((s) => s.side === side)?.code || "";
    return `<div class="pb-row ${side}"><b>${esc(code)}</b>${PB_PHASES.map(([a, b]) => `<span class="pb-ph">${steps.slice(a, b).map((s, i) => [s, order[a + i]]).filter(([s]) => s.side === side).map(([s, k]) => {
      if (s.ban) return `<span class="pb-ban" title="Ban · ${esc(s.name)}">${s.id ? champImg(s) : ""}</span>`;
      const tip = `Pick ${k} · ${s.name}${s.player ? ` — ${s.player}` : ""}`;
      return `<span class="pb-pick" title="${esc(tip)}">${champImg(s)}<i>${k}</i></span>`;
    }).join("")}</span>`).join("")}</div>`;
  };
  return `<div class="pb"><div class="pb-row pb-head"><b></b>${PB_PHASES.map(([, , l]) => `<span class="pb-ph">${l}</span>`).join("")}</div>${row("blue")}${row("red")}</div>`;
}
function draftHtml(draft, steps) {
  if (steps?.length === 20) return stepsHtml(steps);
  if (!draft) return "";
  return `<div class="draft">${Object.entries(draft).map(([code, t]) => `<span class="dr-side ${t.side}"><b>${esc(code)}</b>${t.champs.map((c) => champImg(c)).join("")}</span>`).join("")}</div>
    <p class="dr-note">Bans et ordre des picks pas (encore) disponibles pour cette game.</p>`;
}

// ======================================================================
// Classements : tournoi en cours d'une ligue (tableau, suisse ou arbre)
// ======================================================================
let standingsData = null; // { leagues, league, tournament, stages }
let standingsReveal = false;
async function loadStandings(slug) {
  const want = slug || prefs.standLeague;
  try {
    const r = await fetch(`/api/standings${want ? "?league=" + encodeURIComponent(want) : ""}`);
    const d = await r.json();
    standingsData = { ...d, failed: !r.ok };
    if (!want) {
      // Par défaut : la ligue du prochain match du calendrier (souvent la compétition en cours).
      const next = data.events.find((e) => e.state !== "completed");
      prefs.standLeague = next?.league || d.leagues[0]?.slug || null;
      save();
      if (prefs.standLeague) return loadStandings(prefs.standLeague);
    }
  } catch {
    standingsData = { leagues: standingsData?.leagues || [], failed: true };
  }
  if (prefs.view === "standings") render();
}

const fav = (code) => (prefs.favs.includes(code) ? " is-fav" : "");
// Simulateur de fin de saison : Monte-Carlo sur les matchs restants (probabilités du modèle),
// avec des « et si » : toucher une équipe force sa victoire dans ce match.
const simForce = new Map(); // id de match → sigle forcé vainqueur
function simulate(sec, runs = 4000) {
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
function simHtml(sec) {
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
function tableHtml(sec) {
  return `<ol class="st-table">${sec.rows.map((r) => `<li class="${fav(r.code)}${r.status ? " " + r.status : ""}">
    <span class="st-rank">${r.rank}</span>${logo(r)}<b>${esc(r.code)}</b><span class="st-name">${esc(r.name)}</span>
    <span class="st-flag">${r.status ? (r.status === "qualified" ? "Qualifiée" : "Éliminée") : ""}</span>
    <span class="st-rec">${r.w}<i>–</i>${r.l}</span></li>`).join("")}</ol>`;
}
function bracketHtml(sec) {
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
function swissHtml(sec) {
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

function standingsHtml() {
  const d = standingsData;
  if (!d || (!d.stages && !d.failed)) return `<p class="tm-loading">Chargement du classement…</p>`;
  if (d.failed) return `<div class="empty"><strong>Classement indisponible</strong><p>lolesports n'a pas répondu. Réessaie dans quelques minutes.</p></div>`;
  const lname = d.leagues.find((l) => l.slug === d.league)?.name || d.league;
  if (!d.tournament || !d.stages.length) return `<div class="empty"><strong>Pas de classement pour ${esc(lname)}</strong><p>Aucune compétition commencée pour cette ligue.</p></div>`;
  if (prefs.spoil && !standingsReveal) return `<div class="empty"><strong>Classement masqué</strong><p>Le mode Sans spoil est actif : le classement révèle les résultats.</p><button class="btn" data-reveal>Afficher quand même</button></div>`;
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

let metaAll = false;
const ROLE_FR = { top: "Top", jungle: "Jungle", mid: "Mid", bottom: "ADC", support: "Support" };

// Classement des joueurs du tournoi : tri par stat, filtre par poste.
const playersData = new Map();
let playersAll = false;
const PLAYER_SORTS = [["kda", "KDA"], ["kills", "Kills / game"], ["csm", "CS / min"], ["kp", "Participation"], ["gd15", "Gold @15 (écart)"], ["csd15", "CS @15 (écart)"], ["dmg", "Part des dégâts"], ["gpm", "Gold / min"], ["wpm", "Wards / min"], ["games", "Games"]];
const dec = (n, d = 1) => n.toFixed(d).replace(".", ",");
async function loadPlayers(slug) {
  playersData.set(slug, { loading: true });
  try {
    const r = await fetch(`/api/players?v=2&league=${encodeURIComponent(slug)}`);
    const d = r.ok ? await r.json() : { failed: true };
    if (d.champs) for (const p of d.players) p.champs = p.champs?.map(([id, games]) => ({ id, ...d.champs[id], games }));
    playersData.set(slug, d);
  } catch { playersData.set(slug, { failed: true }); }
  if (prefs.view === "standings" && !route) render();
}
function playersHtml(league) {
  const slug = scopeKey(league);
  const d = playersData.get(slug);
  if (!d) { loadPlayers(slug); return `<p class="tm-loading">Chargement des joueurs…</p>`; }
  if (d.loading) return `<p class="tm-loading">Chargement des joueurs…</p>`;
  if (d.failed || !d.players?.length) return `<p class="ts-empty">Pas encore de stats de joueurs pour cette compétition.</p>`;
  // En dessous de 3 games, un KDA ne veut rien dire : ces joueurs (souvent des remplaçants) sont repliés en bas.
  const min = playersAll ? 1 : Math.min(slug === "all" ? 8 : 3, Math.max(...d.players.map((p) => p.games)));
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

const openChampion = (id) => go(`/champion/${encodeURIComponent(slugify(id))}`);

// Avant-match : les deux équipes comparées sur la compétition, puis les duels poste par poste.
let previewReveal = false;
async function openPreview(id, retry = 0) {
  const ev = byId.get(id);
  const box = $("#teamSheet");
  if (!retry) { box.innerHTML = `<p class="ts-empty">Analyse des deux équipes…</p>`; if (!$("#teamDialog").open) $("#teamDialog").showModal(); }
  if (prefs.spoil && !previewReveal) {
    box.innerHTML = `<h2>Face-à-face</h2><p>Les stats d'avant-match révèlent les résultats récents des deux équipes (mode Sans spoil).</p><button type="button" class="btn" data-preview-reveal="${id}">Afficher quand même</button>`;
    return;
  }
  let d;
  try { const r = await fetch(`/api/preview/${id}`); d = await r.json(); if (!r.ok) throw new Error(d.error); }
  catch (err) { box.innerHTML = `<p class="ts-empty">${esc(err.message || "Avant-match indisponible")}.</p>`; return; }
  if (!$("#teamDialog").open) return;
  const [a, b] = d.teams;
  const mmss = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "–");
  const num = (n) => (n == null ? "–" : dec(n));
  const row = cmpRow;
  const pct = (n) => (n == null ? "–" : `${n} %`);
  const scope = (t) => (t.scope === "tournament" ? `${t.games} games · ${esc(leagueName(d.league))}` : `${t.games} dernières games`);
  const duel = (role) => {
    const p = a.players.find((x) => x.role === role), q = b.players.find((x) => x.role === role);
    const side = (x) => (x ? `<div data-plink="${esc(playerHref(x.name, x.id))}"><b>${esc(x.name)}</b><small>KDA ${dec(x.kda)} · ${x.kp} % KP</small><small>${dec(x.csm)} CS/min${x.gd15 != null ? ` · ${goldFmt(x.gd15)} @15` : ""}</small><span>${x.champs.map((c) => champImg(c)).join("")}</span></div>` : `<div><small>–</small></div>`);
    return `<li><h4>${ROLE_FR[role]}</h4>${side(p)}${side(q)}</li>`;
  };
  box.innerHTML = `<header class="pv-head">${logo(a)}<div data-plink="${teamHref(a.code.toLowerCase())}"><b>${esc(a.code)}</b><small>${scope(a)}</small></div><em>contre</em><div data-plink="${teamHref(b.code.toLowerCase())}"><b>${esc(b.code)}</b><small>${scope(b)}</small></div>${logo(b)}</header>
    ${ev?.odds != null ? `<p class="af-odds pv-odds">Le modèle voit <b>${esc(oddsText(ev))}</b><i style="--p:${ev.odds}%"></i></p>` : ""}
    ${d.h2h ? `<p class="pv-h2h">Face-à-face sur 12 mois : <b>${esc(a.code)} ${d.h2h.a}–${d.h2h.b} ${esc(b.code)}</b></p>` : `<p class="pv-h2h">Première rencontre depuis un an</p>`}
    <h3>${a.scope === "tournament" && b.scope === "tournament" ? `Sur ${esc(leagueName(d.league))}${d.tournament ? " " + esc(d.tournament) : ""}` : "Sur leurs dernières games"}</h3>
    <ul class="pv-rows">
      ${row("Victoires", a.games ? Math.round((a.wins / a.games) * 100) : null, b.games ? Math.round((b.wins / b.games) * 100) : null, pct)}
      ${row("Premier sang", a.firstBlood, b.firstBlood, pct)}
      ${row("Première tour", a.firstTower, b.firstTower, pct)}
      ${row("Premier drake", a.firstDrake, b.firstDrake, pct)}
      ${row("Gold @15 (écart)", a.gd15, b.gd15, goldFmt)}
      ${row("Kills par game", a.kills, b.kills)}
      ${row("Morts par game", a.deaths, b.deaths, num, true)}
      ${row("Drakes par game", a.drakes, b.drakes)}
      ${row("Nashors par game", a.barons, b.barons)}
      ${row("Tours par game", a.towers, b.towers)}
      ${row("Durée moyenne", a.dur, b.dur, mmss, true)}
      ${row("Durée des victoires", a.winDur, b.winDur, mmss, true)}
    </ul>
    ${d.pending ? `<p class="mt-note">Premier sang, tour et drake : calcul en cours…</p>` : ""}
    <h3>Duels</h3><ul class="pv-duels">${["top", "jungle", "mid", "bottom", "support"].map(duel).join("")}</ul>`;
  if (d.pending && retry < 6) setTimeout(() => { if ($("#teamDialog").open) openPreview(id, retry + 1); }, 5000);
}

// Partage : feuille de partage du système (iOS, Android), sinon copie du lien.
async function shareLink(url, title) {
  if (navigator.share) {
    try { await navigator.share({ title, url }); return; } catch (err) { if (err.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(url); flash("Lien copié"); } catch { flash(url); }
}

// ======================================================================
// Pronostics entre amis : pseudo + code, verrouillés au coup d'envoi
// ======================================================================
let pronoUser = store.get("prono", null);
let pronoData = null;
let pronoGroup = store.get("pronoGroup", null); // ligue privée affichée (code) ou null = général
let pronoMsg = "";
const postJson = async (url, body) => { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const d = await r.json().catch(() => ({})); return { ok: r.ok, ...d }; };
async function loadPronos() {
  try { pronoData = await (await fetch(`/api/pronos?name=${encodeURIComponent(pronoUser?.name || "")}${pronoGroup ? `&group=${pronoGroup}` : ""}`)).json(); }
  catch { pronoData = { board: [], picks: {}, failed: true }; }
  if (pronoGroup && !pronoData.group && pronoData.groups && !pronoData.groups.some((g) => g.code === pronoGroup)) { pronoGroup = null; store.set("pronoGroup", null); }
}
function openPronos() {
  $("#pronoDialog").showModal();
  renderPronos();
  loadPronos().then(renderPronos);
}
function pronoMatchHtml(ev) {
  const mine = pronoData?.picks[ev.id]?.picks.find((p) => p.me);
  const count = pronoData?.picks[ev.id]?.count || 0;
  const d = new Date(ev.start);
  const scores = ev.bestOf >= 2 ? Array.from({ length: Math.ceil(ev.bestOf / 2) }, (_, i) => `${Math.ceil(ev.bestOf / 2)}-${i}`) : [];
  const teamBtn = (t) => `<button type="button" class="pr-team" data-pick="${ev.id}" data-winner="${esc(t.code)}" aria-pressed="${mine?.winner === t.code}">${logo(t)}<b>${esc(t.code)}</b></button>`;
  const bonusBtn = (kind, val, label) => `<button type="button" class="pr-score" data-bonus="${ev.id}" data-bk="${kind}" data-bv="${esc(val)}" aria-pressed="${mine?.bonus?.[kind] === val}">${esc(label)}</button>`;
  return `<li class="pr-match">
    <div class="pr-when">${esc(relDay(d) || fmtWdShort.format(d) + " " + fmtDayShort.format(d))} · ${fmtHour.format(d)} · ${esc(leagueName(ev.league))}${count ? ` · ${count} prono${count > 1 ? "s" : ""}` : ""}${ev.odds != null ? ` · <span class="pr-model">modèle : ${esc(oddsText(ev))}</span>` : ""}</div>
    <div class="pr-teams">${teamBtn(ev.teams[0])}<span>contre</span>${teamBtn(ev.teams[1])}</div>
    ${mine && scores.length ? `<div class="pr-scores"><span>Score de ${esc(mine.winner)}</span>${scores.map((sc) => `<button type="button" class="pr-score" data-pick="${ev.id}" data-winner="${esc(mine.winner)}" data-score="${sc}" aria-pressed="${mine.score === sc}">${sc.replace("-", "–")}</button>`).join("")}</div>` : ""}
    ${mine ? `<div class="pr-scores pr-bonus"><span>Bonus game 1 · 1er sang</span>${bonusBtn("fb", ev.teams[0].code, ev.teams[0].code)}${bonusBtn("fb", ev.teams[1].code, ev.teams[1].code)}</div>
    <div class="pr-scores pr-bonus"><span>Durée game 1</span>${bonusBtn("long", "moins", "− de 30 min")}${bonusBtn("long", "plus", "+ de 30 min")}<button type="button" class="linklike pr-sharepick" data-share-pick="${ev.id}">${SHARE_ICON} partager mon prono</button></div>` : ""}
  </li>`;
}
function groupBarHtml() {
  const groups = pronoData?.groups || [];
  const chip = (code, label) => `<button type="button" class="al-chip lg" data-pgroup="${code || ""}" aria-pressed="${(pronoGroup || "") === (code || "")}">${esc(label)}</button>`;
  const cur = groups.find((g) => g.code === pronoGroup);
  return `<div class="al-chips pr-groups">${chip(null, "Général")}${groups.map((g) => chip(g.code, g.name)).join("")}</div>
    ${cur ? `<p class="al-hint">Ligue « ${esc(cur.name)} » · ${cur.members} membre${cur.members > 1 ? "s" : ""} · code <b class="mono">${esc(cur.code)}</b> · <button type="button" class="linklike" data-pgroup-invite="${cur.code}">inviter</button> · <button type="button" class="linklike" data-pgroup-leave="${cur.code}">quitter</button></p>` : ""}
    <details class="pr-gform"><summary class="linklike">+ Créer ou rejoindre une ligue privée</summary>
      <div class="pr-login"><input id="pgName" placeholder="Nom de la nouvelle ligue" maxlength="30"><button type="button" class="btn" data-pgroup-create>Créer</button></div>
      <div class="pr-login"><input id="pgCode" placeholder="Code d'invitation" maxlength="6" autocapitalize="characters"><button type="button" class="btn" data-pgroup-join>Rejoindre</button></div>
    </details>`;
}
function renderPronos() {
  const box = $("#pronoBody");
  if (!pronoUser) {
    if (box.dataset.mode === "reset") {
      box.innerHTML = `<h2>Code oublié</h2>
        <p>Entre ton pseudo, ton code de secours (donné quand tu l'as créé) et un nouveau code.</p>
        <div class="pr-login"><input id="rsName" placeholder="Pseudo" maxlength="20"><input id="rsCode" placeholder="Code de secours" maxlength="20" autocapitalize="characters"><input id="rsPin" placeholder="Nouveau code" inputmode="numeric" maxlength="8" type="password">
        <button type="button" class="btn primary" id="rsGo">Changer</button></div><p class="pr-err" id="prErr"></p>
        <p><button type="button" class="linklike" data-prono-mode="">← retour</button></p>`;
      $("#rsGo").onclick = async () => {
        const d = await postJson("/api/pronos/reset", { name: $("#rsName").value.trim(), code: $("#rsCode").value, pin: $("#rsPin").value.trim() });
        if (!d.ok) { $("#prErr").textContent = d.error || "Échec."; return; }
        pronoUser = { name: d.name, pin: $("#rsPin").value.trim() }; store.set("prono", pronoUser); box.dataset.mode = "";
        pronoMsg = "Code changé. Pense à te générer un nouveau code de secours.";
        await loadPronos(); renderPronos();
      };
      return;
    }
    box.innerHTML = `<h2>Pronostics</h2>
      ${pendingGroup ? `<p class="pr-invite">Tu es invité dans une ligue privée : connecte-toi pour la rejoindre.</p>` : ""}
      <p>Choisis un pseudo et un code de 4 chiffres. Les mêmes te reconnectent sur un autre appareil. 1 point pour le bon vainqueur, +1 pour le score exact, +1 par bonus trouvé.</p>
      <div class="pr-login"><input id="prName" placeholder="Pseudo" maxlength="20" autocomplete="nickname"><input id="prPin" placeholder="Code" inputmode="numeric" maxlength="8" type="password" autocomplete="off">
      <button type="button" class="btn primary" id="prGo">Entrer</button></div><p class="pr-err" id="prErr"></p>
      <p><button type="button" class="linklike" data-prono-mode="reset">Code oublié ?</button></p>`;
    $("#prGo").onclick = loginProno;
    return;
  }
  const soon = data.events.filter((e) => e.state === "unstarted" && !e.teams.some(isTbd) && Date.parse(e.start) - Date.now() < 7 * 86400e3).slice(0, 15);
  const done = data.events.filter((e) => e.state !== "unstarted" && pronoData?.picks[e.id]?.picks.length).reverse().slice(0, 10);
  const board = pronoData?.board || [];
  const pastLine = (e) => {
    const { picks, result } = pronoData.picks[e.id];
    const win = e.teams.find((t) => t.outcome === "win");
    const score = win ? `${win.wins}-${e.teams.find((t) => t !== win).wins}` : null;
    const pts = (p) => {
      if (!win) return "";
      let n = p.winner !== win.code ? 0 : p.score && p.score === score ? 2 : 1;
      if (result?.fb && p.bonus?.fb === result.fb) n++;
      if (result?.long && p.bonus?.long === result.long) n++;
      return n ? `+${n}` : "0";
    };
    const bonusTxt = (p) => [p.bonus?.fb ? `1er sang ${p.bonus.fb}` : "", p.bonus?.long ? `${p.bonus.long === "plus" ? "+" : "−"}30′` : ""].filter(Boolean).join(", ");
    return `<li><div class="pr-when">${esc(e.teams[0].code)} ${prefs.spoil || !win ? "–" : `${e.teams[0].wins}–${e.teams[1].wins}`} ${esc(e.teams[1].code)} · ${esc(leagueName(e.league))}${!prefs.spoil && result?.fb ? ` · 1er sang ${esc(result.fb)}` : ""}</div>
      <div class="pr-others">${picks.map((p) => `<span class="${p.me ? "me" : ""}">${esc(p.name)} : ${esc(p.winner)}${p.score ? " " + p.score.replace("-", "–") : ""}${bonusTxt(p) ? ` <small>(${esc(bonusTxt(p))})</small>` : ""}${prefs.spoil ? "" : ` <b>${pts(p)}</b>`}</span>`).join("")}</div></li>`;
  };
  const badges = (r) => (r.badges || []).map((b) => `<i class="pr-badge" title="${esc(b.desc)}">${esc(b.label)}</i>`).join("");
  const streak = (r) => (r.streak >= 3 ? `<i class="pr-badge hot" title="Série en cours">🔥 ${r.streak}</i>` : "");
  const title = pronoData?.group ? `Classement · ${esc(pronoData.group.name)}` : "Classement";
  box.innerHTML = `<h2>Pronostics</h2>
    <button type="button" class="btn ghost pr-share" data-share-pronos>${SHARE_ICON}<span>Inviter</span></button>
    <p class="pr-me">Connecté : <b>${esc(pronoUser.name)}</b> · <button type="button" class="linklike" data-prono-logout>changer</button> · <button type="button" class="linklike" data-prono-recovery>code de secours</button></p>
    ${pronoMsg ? `<p class="pr-invite">${pronoMsg}</p>` : ""}
    ${groupBarHtml()}
    <h3>À pronostiquer</h3>${soon.length ? `<ul class="pr-list">${soon.map(pronoMatchHtml).join("")}</ul>` : `<p class="ts-empty">Aucun match dans les 7 prochains jours.</p>`}
    <h3>${title}</h3>${prefs.spoil ? `<p class="ts-empty">Masqué en mode Sans spoil.</p>` : board.length ? `<ol class="pr-board">${board.map((r, i) => `<li class="${r.bot ? "bot" : r.name.toLowerCase() === pronoUser.name.toLowerCase() ? "me" : ""}"><span>${i + 1}</span><b>${esc(r.name)}${streak(r)}${badges(r)}</b><em>${r.points} pt${r.points > 1 ? "s" : ""}</em><small>${r.good}/${r.total} bons · ${r.exact} exacts${r.bonus ? ` · ${r.bonus} bonus` : ""}${r.best >= 3 ? ` · record ${r.best} d'affilée` : ""}</small></li>`).join("")}</ol>` : `<p class="ts-empty">Le classement apparaîtra après les premiers matchs pronostiqués.</p>`}
    ${pronoData?.model?.acc != null ? `<p class="mt-note">« Le modèle » prend toujours le favori de son classement Elo. Sur les ${pronoData.model.n} derniers matchs (90 jours), il a vu juste ${pronoData.model.acc} % du temps.</p>` : ""}
    ${done.length ? `<h3>Pronos des derniers matchs</h3><ul class="pr-list past">${done.map(pastLine).join("")}</ul>` : ""}`;
  pronoMsg = "";
  if (pendingGroup) joinGroup(pendingGroup);
}
async function joinGroup(code) {
  pendingGroup = null;
  const info = await fetch(`/api/pronos/group/${encodeURIComponent(code)}`).then((r) => r.json()).catch(() => ({}));
  if (!info.name) { flash("Ligue introuvable."); return; }
  if (!confirm(`Rejoindre la ligue privée « ${info.name} » (${info.members} membre${info.members > 1 ? "s" : ""}) ?`)) return;
  const d = await postJson("/api/pronos/group", { ...pronoUser, action: "join", code });
  if (!d.ok) { flash(d.error || "Impossible de rejoindre."); return; }
  pronoGroup = code; store.set("pronoGroup", code);
  await loadPronos(); renderPronos();
}
// Pronos : ligues privées, bonus, partage, code de secours.
document.addEventListener("click", async (e) => {
  const t = e.target.closest?.("[data-pgroup], [data-pgroup-create], [data-pgroup-join], [data-pgroup-leave], [data-pgroup-invite], [data-bonus], [data-share-pick], [data-prono-recovery], [data-prono-mode]");
  if (!t) return;
  e.preventDefault();
  if (t.dataset.pronoMode != null) { $("#pronoBody").dataset.mode = t.dataset.pronoMode; renderPronos(); return; }
  if (t.dataset.pgroup != null) { pronoGroup = t.dataset.pgroup || null; store.set("pronoGroup", pronoGroup); await loadPronos(); renderPronos(); return; }
  if (t.dataset.pgroupCreate != null) {
    const d = await postJson("/api/pronos/group", { ...pronoUser, action: "create", groupName: $("#pgName").value.trim() });
    if (!d.ok) { flash(d.error || "Création impossible."); return; }
    pronoGroup = d.code; store.set("pronoGroup", d.code); pronoMsg = `Ligue créée. Code d'invitation : <b class="mono">${esc(d.code)}</b>`;
    await loadPronos(); renderPronos(); return;
  }
  if (t.dataset.pgroupJoin != null) { const c = $("#pgCode").value.trim().toUpperCase(); if (c) joinGroup(c); return; }
  if (t.dataset.pgroupLeave) {
    if (!confirm("Quitter cette ligue privée ?")) return;
    await postJson("/api/pronos/group", { ...pronoUser, action: "leave", code: t.dataset.pgroupLeave });
    pronoGroup = null; store.set("pronoGroup", null); await loadPronos(); renderPronos(); return;
  }
  if (t.dataset.pgroupInvite) { shareLink(`${location.origin}/pronos?g=${t.dataset.pgroupInvite}`, "Rejoins ma ligue de pronos LoL sur recall.gg"); return; }
  if (t.dataset.bonus) {
    const mine = pronoData?.picks[t.dataset.bonus]?.picks.find((p) => p.me);
    if (!mine) return;
    const bonus = { ...(mine.bonus || {}) };
    bonus[t.dataset.bk] = bonus[t.dataset.bk] === t.dataset.bv ? null : t.dataset.bv;
    const d = await postJson("/api/pronos/pick", { ...pronoUser, match: t.dataset.bonus, winner: mine.winner, score: mine.score, bonus });
    if (!d.ok) flash(d.error || "Bonus refusé.");
    await loadPronos(); renderPronos(); return;
  }
  if (t.dataset.sharePick) {
    const d = await postJson("/api/pronos/share", { ...pronoUser, match: t.dataset.sharePick });
    if (!d.ok) { flash(d.error || "Partage impossible."); return; }
    shareLink(location.origin + d.url, "Mon prono sur recall.gg"); return;
  }
  if (t.dataset.pronoRecovery != null) {
    if (!confirm("Générer un code de secours ? Il remplace l'ancien et ne s'affiche qu'une fois : note-le.")) return;
    const d = await postJson("/api/pronos/recovery", pronoUser);
    pronoMsg = d.ok ? `Ton code de secours : <b class="mono">${esc(d.code)}</b> — note-le, il permet de changer ton code si tu l'oublies.` : esc(d.error || "Échec.");
    renderPronos();
  }
});
async function loginProno() {
  const name = $("#prName").value.trim(), pin = $("#prPin").value.trim();
  const r = await fetch("/api/pronos/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, pin }) });
  const d = await r.json();
  if (!r.ok) { $("#prErr").textContent = d.error; return; }
  pronoUser = { name: d.name, pin };
  store.set("prono", pronoUser);
  syncPush(); // lie les rappels de prono à ce joueur
  if (d.created) pronoMsg = "Bienvenue ! Pense à générer un code de secours (lien ci-dessus) pour ne pas perdre ton compte.";
  await loadPronos();
  renderPronos();
}
async function sendPick(btn) {
  const mine = pronoData?.picks[btn.dataset.pick]?.picks.find((p) => p.me);
  // Retaper l'équipe déjà choisie annule le prono.
  const cancel = !btn.dataset.score && mine?.winner === btn.dataset.winner;
  const body = { ...pronoUser, match: btn.dataset.pick, winner: cancel ? null : btn.dataset.winner, score: btn.dataset.score || (mine?.winner === btn.dataset.winner ? mine.score : null), bonus: mine?.bonus || null };
  const r = await fetch("/api/pronos/pick", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) flash((await r.json()).error || "Prono refusé.");
  await loadPronos();
  renderPronos();
}

// ======================================================================
// Alertes sur le téléphone (Web Push) pour les équipes suivies
// ======================================================================
const b64ToBytes = (b) => Uint8Array.from(atob((b + "=".repeat((4 - (b.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
async function currentSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function syncPush() {
  const sub = await currentSub().catch(() => null);
  if (!sub) return;
  await fetch("/api/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sub, favs: prefs.favs, muted: prefs.alertMuted, leagues: prefs.alertLeagues, opts: prefs.alerts, spoil: prefs.spoil, prono: pronoUser }) }).catch(() => {});
}
async function openAlerts() {
  $("#alertDialog").showModal();
  renderAlerts();
}
async function renderAlerts(msg = "") {
  const box = $("#alertBody");
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  if (!pushSupported()) {
    box.innerHTML = `<h2>Alertes</h2><p>${ios && !standalone ? "Sur iPhone, les alertes ne marchent que depuis l'appli : ajoute recall.gg à l'écran d'accueil (Partager → Sur l'écran d'accueil), puis ouvre-la depuis l'icône." : "Ce navigateur ne gère pas les notifications web."}</p>`;
    return;
  }
  const sub = await currentSub().catch(() => null);
  const opt = (k, label, hint = "") => `<label class="al-opt"><input type="checkbox" data-alert="${k}" ${prefs.alerts[k] ? "checked" : ""}><span>${label}${hint ? `<small>${hint}</small>` : ""}</span></label>`;
  const anything = prefs.favs.length || prefs.alertLeagues.length;
  const teamChip = (c) => `<button type="button" class="al-chip" data-al-team="${esc(c)}" aria-pressed="${!prefs.alertMuted.includes(c)}">${esc(c)}</button>`;
  const leagueChip = (l) => `<button type="button" class="al-chip lg" data-al-league="${esc(l.slug)}" aria-pressed="${prefs.alertLeagues.includes(l.slug)}">${esc(l.name)}</button>`;
  box.innerHTML = `<h2>Alertes</h2>
    ${prefs.spoil ? `<p>Le mode Sans spoil est actif : les alertes ne donneront aucun score.</p>` : ""}
    <h3 class="al-h">Équipes suivies</h3>
    ${prefs.favs.length ? `<div class="al-chips">${prefs.favs.map(teamChip).join("")}</div><p class="al-hint">Touche une équipe pour couper ses alertes sans la retirer de tes favoris.</p>` : `<p class="al-hint">Aucune équipe suivie : ajoute-en avec l'étoile, ou suis une ligue entière ci-dessous.</p>`}
    <h3 class="al-h">Ligues entières</h3>
    <div class="al-chips">${data.leagues.map(leagueChip).join("")}</div>
    <h3 class="al-h">Quand ?</h3>
    <div class="al-opts">${opt("before", "15 min avant le match", "avec « match serré » quand le modèle hésite")}${opt("games", "Début de chaque game")}${opt("end", "Fin du match et score")}
      ${opt("prono", "Rappel de prono 1 h avant", pronoUser ? `si tu n'as pas encore pronostiqué (${esc(pronoUser.name)})` : "connecte-toi d'abord aux pronos")}
      ${opt("digest", "Récap du lundi", "les résultats de la semaine de tes équipes")}</div>
    <div class="al-actions">${sub ? `<button type="button" class="btn" id="alTest">Envoyer un test</button><button type="button" class="btn ghost" id="alOff">Couper les alertes</button>` : `<button type="button" class="btn primary" id="alOn" ${anything ? "" : "disabled"}>Activer les alertes</button>`}</div>
    <p class="al-msg">${esc(msg)}</p>`;
  $$("[data-alert]", box).forEach((c) => c.addEventListener("change", () => { prefs.alerts[c.dataset.alert] = c.checked; save(); syncPush(); }));
  $$("[data-al-team]", box).forEach((b) => b.addEventListener("click", () => {
    const c = b.dataset.alTeam;
    prefs.alertMuted = prefs.alertMuted.includes(c) ? prefs.alertMuted.filter((x) => x !== c) : [...prefs.alertMuted, c];
    save(); syncPush(); b.setAttribute("aria-pressed", String(!prefs.alertMuted.includes(c)));
  }));
  $$("[data-al-league]", box).forEach((b) => b.addEventListener("click", () => {
    const l = b.dataset.alLeague;
    prefs.alertLeagues = prefs.alertLeagues.includes(l) ? prefs.alertLeagues.filter((x) => x !== l) : [...prefs.alertLeagues, l];
    save(); syncPush(); renderAlerts();
  }));
  $("#alOn")?.addEventListener("click", async () => {
    try {
      if ((await Notification.requestPermission()) !== "granted") return renderAlerts("Notifications refusées : autorise-les dans les réglages du téléphone.");
      const { key } = await (await fetch("/api/push/key")).json();
      const reg = await navigator.serviceWorker.ready;
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
      await syncPush();
      renderAlerts("Alertes activées.");
    } catch (err) { renderAlerts("Activation impossible : " + (err.message || err)); }
  });
  $("#alTest")?.addEventListener("click", async () => {
    const r = await fetch("/api/push/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    renderAlerts(r.ok ? "Test envoyé : la notification devrait arriver dans quelques secondes." : "Échec de l'envoi du test.");
  });
  $("#alOff")?.addEventListener("click", async () => {
    await fetch("/api/push/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    await sub.unsubscribe();
    renderAlerts("Alertes coupées.");
  });
}

// ======================================================================
// Équipes : effectifs groupés par ligue, recherche équipe / joueur
// ======================================================================
let teamsData = null;
let teamQuery = "";
const ROLE = { top: "TOP", jungle: "JGL", mid: "MID", bottom: "ADC", support: "SUP", none: "—" };
const INTERNATIONAL = ["worlds", "msi", "first_stand", "ewc_lol"];

async function loadTeams() {
  try {
    const r = await fetch("/api/teams");
    if (!r.ok) throw new Error();
    teamsData = await r.json();
  } catch {
    teamsData = teamsData || { leagues: [], teams: [], error: true };
  }
  if (prefs.view === "teams") render();
}

// Même équipe dans le calendrier = même sigle et même nom (les sigles se répètent entre équipes).
const sameTeam = (a, b) => a.code === b.code && a.name.toLowerCase() === b.name.toLowerCase();
function nextMatchHtml(team) {
  const ev = data.events.find((e) => e.state !== "completed" && e.teams.some((t) => sameTeam(t, team)));
  if (!ev) return "";
  const opp = ev.teams.find((t) => !sameTeam(t, team));
  const vs = opp ? `contre ${esc(codeOf(opp))}` : "";
  if (ev.state === "inProgress") return `<footer class="tm-next live"><i class="dot"></i>En direct ${vs}</footer>`;
  const d = new Date(ev.start);
  return `<footer class="tm-next">Prochain match · ${esc(relDay(d) || fmtWdShort.format(d) + " " + d.getDate())} ${fmtHour.format(d)} ${vs}</footer>`;
}

function teamMatches(team) {
  if (prefs.favOnly && !prefs.favs.includes(team.code)) return false;
  const q = teamQuery.trim().toLowerCase();
  if (!q) return true;
  return [team.name, team.code, ...[...team.players, ...team.bench].flatMap((p) => [p.name, p.real])].some((x) => x && x.toLowerCase().includes(q));
}

function teamCard(team) {
  const q = teamQuery.trim().toLowerCase();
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

function teamsListHtml() {
  if (teamsData.error && !teamsData.teams.length) return `<div class="empty"><strong>Effectifs indisponibles</strong><p>Le serveur n'a pas pu récupérer les équipes. Réessaie dans quelques minutes.</p></div>`;
  let h = "";
  for (const l of teamsData.leagues) {
    if (prefs.teamLeagues.length && !prefs.teamLeagues.includes(l.slug)) continue;
    const members = teamsData.teams.filter((t) => (t.playingIn.includes(l.slug) || t.homeLeague === l.slug) && teamMatches(t));
    if (!members.length) continue;
    const label = INTERNATIONAL.includes(l.slug) ? `${l.name} — équipes en lice` : l.name;
    h += `<h2 class="nt-day"><span>${esc(label)} · ${members.length}</span></h2><section class="tm-grid">${members.map(teamCard).join("")}</section>`;
  }
  if (h) return h;
  const filtered = prefs.teamLeagues.length || prefs.favOnly || teamQuery.trim();
  return `<div class="empty"><strong>Aucune équipe trouvée</strong><p>${filtered ? "Rien ne correspond à la recherche ou aux filtres actifs." : "Aucune équipe pour les ligues suivies."}</p>
    ${filtered ? '<button class="btn" data-reset>Tout afficher</button>' : ""}</div>`;
}

function paintTeams(root) {
  for (const card of $$(".tm-card", root)) {
    const team = teamsData.teams.find((t) => t.slug === card.dataset.team);
    if (team) teamHue(team).then(({ h, s }) => { card.style.setProperty("--ah", h); card.style.setProperty("--as", s); });
  }
}

function renderTeamsView(app) {
  if (!teamsData) { app.innerHTML = `<p class="tm-loading">Chargement des effectifs…</p>`; loadTeams(); return; }
  // On garde le champ de recherche (et son focus) d'un rendu à l'autre.
  if (!$("#teamSearch", app)) {
    app.innerHTML = `<div class="tm-bar"><input id="teamSearch" type="search" placeholder="Chercher une équipe ou un joueur" aria-label="Chercher une équipe ou un joueur" value="${esc(teamQuery)}"></div><div id="teamList"></div>`;
  }
  $("#teamList").innerHTML = teamsListHtml();
  paintTeams($("#teamList"));
}

// ======================================================================
// Pages joueur / équipe / comparateur : rendues dans #app, chacune avec son URL (/joueur/caps, /equipe/g2, /comparer)
// ======================================================================
const slugify = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const playerHref = (name, id) => `/joueur/${encodeURIComponent(slugify(name) || id)}`;
const teamHref = (slugOrCode) => `/equipe/${encodeURIComponent(slugOrCode)}`;
function parseRoute() {
  const m = location.pathname.match(/^\/(joueur|equipe|champion)\/([^/]+)/);
  if (m) return { kind: { joueur: "player", equipe: "team", champion: "champion" }[m[1]], key: decodeURIComponent(m[2]) };
  if (location.pathname === "/comparer") {
    const q = new URLSearchParams(location.search);
    return { kind: "compare", type: q.get("type") === "equipe" ? "team" : "player", a: q.get("a") || "", b: q.get("b") || "" };
  }
  return null;
}
let route = parseRoute();
function go(url) {
  $$("dialog[open]").forEach((d) => d.close());
  setMenu(false);
  history.pushState({ app: true }, "", url);
  route = parseRoute();
  render();
  window.scrollTo({ top: 0 });
}
function leavePage(view = prefs.view) {
  route = null;
  prefs.view = view; save();
  history.pushState({ app: true }, "", "/#" + VIEW_HASH[view]);
  render();
  window.scrollTo({ top: 0 });
}
window.addEventListener("popstate", () => {
  route = parseRoute();
  const v = Object.keys(VIEW_HASH).find((k) => VIEW_HASH[k] === location.hash.slice(1));
  if (!route && v) prefs.view = v;
  render();
});

const profiles = new Map(); // "player:caps" → données, { loading } ou { failed }
async function loadProfile(kind, key) {
  const id = `${kind}:${key}`;
  if (profiles.has(id)) return profiles.get(id);
  profiles.set(id, { loading: true });
  try {
    const r = await fetch(`/api/profile/${kind}/${encodeURIComponent(key)}`);
    profiles.set(id, r.ok ? await r.json() : { failed: true });
  } catch { profiles.set(id, { failed: true }); }
  if (route) render();
  return profiles.get(id);
}
const profileOf = (kind, key) => profiles.get(`${kind}:${key}`) || (loadProfile(kind, key), { loading: true });

const sgn = (n, f = (x) => String(x)) => (n == null ? "–" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${f(Math.abs(n))}`);
const pctOf = (w, n) => (n ? Math.round((w / n) * 100) : null);
const mmss = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "–");
const itemImg = (it) => (it.image ? `<img class="it" src="${imgUrl(it.image)}" alt="${esc(it.name)}" title="${esc(it.name)}" loading="lazy">` : "");
const backBtn = `<button class="pg-back" data-back>‹ Retour</button>`;

// Une ligne de comparaison : la barre penche du côté de l'équipe (ou du joueur) qui fait mieux (lower = plus bas c'est mieux).
function cmpRow(label, x, y, fmt = (n) => (n == null ? "–" : dec(n)), lower = false) {
  const better = x == null || y == null || x === y ? 0 : (x > y) !== lower ? -1 : 1;
  const ax = Math.abs(x ?? 0), ay = Math.abs(y ?? 0);
  // Pour les écarts (qui peuvent être négatifs), on compare autour de zéro.
  const share = x == null || y == null ? 50 : x < 0 || y < 0 ? (better < 0 ? 65 : better > 0 ? 35 : 50) : ax + ay === 0 ? 50 : Math.round((ax / (ax + ay)) * 100);
  return `<li class="${better < 0 ? "a" : better > 0 ? "b" : ""}"><b>${fmt(x)}</b><span>${label}<i style="--p:${lower ? 100 - share : share}%"></i></span><b>${fmt(y)}</b></li>`;
}
const pctFmt = (n) => (n == null ? "–" : `${Number.isInteger(n) ? n : dec(n)} %`);
const goldFmt = (n) => sgn(n, (x) => (x >= 1000 ? dec(x / 1000) + "k" : String(x)));
const decFmt = (n) => (n == null ? "–" : dec(n));
const sgnDec = (n) => sgn(n, (x) => dec(x));

function renderPage(app) {
  if (route.kind === "compare") { app.innerHTML = compareHtml(); return; }
  const d = profileOf(route.kind, route.key);
  if (d.loading) { app.innerHTML = `${backBtn}<p class="tm-loading">Chargement…</p>`; return; }
  if (d.failed) { app.innerHTML = `${backBtn}<div class="empty"><strong>Introuvable</strong><p>Pas de ${{ player: "joueur", team: "équipe", champion: "champion" }[route.kind]} à ce nom dans les ligues suivies.</p></div>`; return; }
  app.innerHTML = { player: playerPageHtml, team: teamPageHtml, champion: championPageHtml }[route.kind](d);
  colorize(app);
}

function playerPageHtml(d) {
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

function teamPageHtml(d) {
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

// ======================================================================
// Graphiques de la page joueur : carrière (Leaguepedia), profil de jeu, forme, avance à 15 min, champions
// ======================================================================
const careers = new Map(); // id du joueur → données, { loading } ou { failed }
function careerFor(key) {
  if (!careers.has(key)) {
    careers.set(key, { loading: true });
    fetch(`/api/profile/player/${encodeURIComponent(key)}/career`)
      .then((r) => (r.ok ? r.json() : { failed: true })).catch(() => ({ failed: true }))
      .then((d) => { careers.set(key, d); if (route?.kind === "player") render(); });
  }
  return careers.get(key);
}
// Largeur des graphiques pleine largeur : le SVG est dessiné à sa taille réelle (sinon le texte grossit avec l'écran).
const chartW = () => Math.max(300, Math.min(1100, document.querySelector("#app")?.clientWidth || innerWidth) - 34);
let resizeTimer;
addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (route || prefs.view === "standings") render(); }, 250); });
const fmtMonth = new Intl.DateTimeFormat(LOCALE, { month: "short", year: "numeric" });
const ROLE_EN = { "Top Laner": "Top", Jungler: "Jungle", "Mid Laner": "Mid", "Bot Laner": "ADC", Support: "Support", Coach: "Coach" };
function duration(ms) {
  const m = Math.round(ms / (30.44 * 86400e3));
  const y = Math.floor(m / 12), r = m % 12;
  return [y ? `${y} an${y > 1 ? "s" : ""}` : "", r ? `${r} mois` : ""].filter(Boolean).join(" ") || "moins d'un mois";
}
// Un titre = une 1re place en playoffs, finale ou compétition à élimination (pas une 1re place de saison régulière).
const isTitle = (r) => r.place === "1" && !/group|season$|summer$|spring$|winter$|split \d|swiss|play-in|regular/i.test(r.event);
const INTL_RE = /worlds|world championship|mid-season|msi|first stand|esports world cup|asian games|rift rivals|all-star|intercontinental/i;
const isIntl = (r) => INTL_RE.test(`${r.event} ${r.league || ""}`);
const placeOf = (p) => Number(String(p).match(/\d+/)?.[0]) || null;

function careerHtml(key) {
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
function radarHtml(d) {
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
function formHtml(d) {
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
function gd15Html(d) {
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
function poolHtml(d) {
  const list = d.champions.slice(0, 8);
  if (list.length < 2) return "";
  const max = list[0].games;
  return `<figure class="chart"><figcaption><b>Champions les plus joués</b><span>${d.stats.pool} champions différents</span></figcaption>
    <ul class="hbars">${list.map((c) => `<li data-tip="${esc(`${c.name} · ${c.games} games${prefs.spoil ? "" : ` · ${pctOf(c.wins, c.games)} % de victoires`} · KDA ${dec(c.kda)}`)}">${champImg(c)}<span class="hb-name">${esc(c.name)}</span>
      <span class="hb-track"><i style="width:${(c.games / max) * 100}%"></i></span><span class="hb-v">${c.games}${prefs.spoil ? "" : ` <small>${pctOf(c.wins, c.games)} %</small>`}</span></li>`).join("")}</ul></figure>`;
}

// --- côté de la map ---
function sidesHtml(d) {
  if (prefs.spoil || !d.sides?.every((x) => x.games >= 3)) return "";
  return `<figure class="chart"><figcaption><b>Victoires par côté</b></figcaption><ul class="hbars sides">${d.sides.map((x) => `<li><span class="hb-name">${x.side === "blue" ? "Côté bleu" : "Côté rouge"}</span>
    <span class="hb-track"><i class="${x.side}" style="width:${pctOf(x.wins, x.games)}%"></i></span><span class="hb-v">${pctOf(x.wins, x.games)} % <small>${x.games} games</small></span></li>`).join("")}</ul></figure>`;
}

// Infobulle des graphiques : survol à la souris, toucher sur mobile.
const tip = document.createElement("div");
tip.className = "chart-tip";
tip.hidden = true;
document.body.append(tip);
function showTip(el, x, y) {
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

// ======================================================================
// Stats d'une compétition (ou de toutes les ligues sur 4 mois) : champions, équipes, records, ce qui fait gagner
// ======================================================================
const statsData = new Map();
const scopeKey = (slug) => (prefs.statScope === "all" ? "all" : slug);
async function loadStats(key) {
  statsData.set(key, { loading: true });
  try {
    const r = await fetch(`/api/stats?league=${encodeURIComponent(key)}`);
    statsData.set(key, r.ok ? await r.json() : { failed: true });
  } catch { statsData.set(key, { failed: true }); }
  if (prefs.view === "standings" && !route) render();
}
// Classement mondial (Elo du modèle) + fiabilité du modèle.
let powerData = null;
function powerHtml() {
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
function duosHtml(slug) {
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
function draftStatsHtml(slug) {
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
function statsFor(slug) {
  const key = scopeKey(slug);
  const d = statsData.get(key);
  if (!d) { loadStats(key); return null; }
  return d.loading || d.failed ? null : d;
}
const champHref = (c) => `/champion/${encodeURIComponent(slugify(c.name || c.id))}`;
const scopeHtml = (lname, label) => `<div class="pl-roles st-scope">${[["league", `${lname} ${label}`], ["all", "Toutes ligues · 4 mois"]].map(([k, l]) => `<button class="chip" data-scope="${k}" aria-pressed="${(prefs.statScope || "league") === k}">${esc(l)}</button>`).join("")}</div>`;
const sortSel = (id, opts, cur) => `<label class="pl-sort"><span>Trier par</span><select id="${id}">${opts.map(([k, l]) => `<option value="${k}"${cur === k ? " selected" : ""}>${l}</option>`).join("")}</select></label>`;
const pctTxt = (x) => (x?.of ? `${pctOf(x.n, x.of)} %` : "–");

// Nuage de points générique : x et y numériques, une ligne de référence possible, étiquettes directes sur quelques points.
function scatterSvg({ points, x, y, refY, refX, xTicks, yTicks, xFmt, yFmt, xLabel, yLabel, label }) {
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
function placeLabels(items, right) {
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
const niceTicks = (a, b, n = 4) => { const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((s) => (b - a) / s <= n) || 10000; const out = []; for (let v = Math.ceil(a / step) * step; v <= b; v += step) out.push(v); return out; };

// --- onglet Champions ---
const META_SORTS = [["presence", "Présence (picks + bans)"], ["picks", "Games jouées"], ["bans", "Bans"], ["wr", "Taux de victoire"], ["kda", "KDA"], ["gd15", "Gold @15 (écart)"], ["dmg", "Part des dégâts"]];
function metaHtml(slug) {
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
  const list = metaAll ? sorted : sorted.slice(0, 20);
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
    ${!metaAll && sorted.length > 20 ? `<button class="btn ghost" data-meta-all>Tous les champions (${sorted.length})</button>` : ""}`;
}

// --- onglet Équipes (stats) ---
const TEAM_SORTS = [["wr", "Victoires"], ["gd15", "Gold @15 (écart)"], ["kpm", "Kills / min"], ["dur", "Durée des games"], ["fb", "Premier sang"], ["ft", "Première tour"], ["fd", "Premier drake"], ["drakes", "Drakes / game"], ["barons", "Nashors / game"], ["comeback", "Comebacks"], ["blueWr", "Victoires côté bleu"], ["redWr", "Victoires côté rouge"]];
function teamStatsHtml(slug) {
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
const DRAKES = { infernal: ["Infernal", "#e34948"], ocean: ["Océan", "#2a78d6"], mountain: ["Montagne", "#a0743c"], cloud: ["Nuage", "#8fb3c9"], hextech: ["Hextech", "#3fb8af"], chemtech: ["Chimtech", "#8bb33a"], elder: ["Ancien", "#c98500"] };
function recordsHtml(slug) {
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

// ======================================================================
// Page champion
// ======================================================================
function championPageHtml(d) {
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

// ======================================================================
// Graphiques de la page équipe : Elo, avance à 15 min, côtés, champions par poste
// ======================================================================
function eloHtml(d) {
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
function teamPoolHtml(d) {
  if (!d.pool?.some((r) => r.champs.length)) return "";
  return `<figure class="chart"><figcaption><b>Champions par poste</b><span>90 derniers jours</span></figcaption>
    <div class="tpool">${d.pool.map((r) => `<div><h4>${ROLE_FR[r.role]}</h4>${r.champs.map((c) => `<span data-tip="${esc(`${c.name} · ${c.games} games${prefs.spoil ? "" : ` · ${pctOf(c.wins, c.games)} % de victoires`}`)}">${champImg(c)}<small>${c.games}</small></span>`).join("")}</div>`).join("")}</div></figure>`;
}
function teamBansHtml(d) {
  const b = d.bans;
  if (!b?.games) return "";
  const col = (title, list, verb) => `<div><h4>${title}</h4><div class="tbans">${list.map((c) => `<span data-tip="${esc(`${c.name} · ${verb} ${c.n} fois (${pctOf(c.n, b.games)} % des games)`)}">${champImg(c)}<small>${c.n}</small></span>`).join("") || `<em class="note">—</em>`}</div></div>`;
  return `<div class="pg-charts"><figure class="chart"><figcaption><b>Bans</b><span>${b.games} games · 90 derniers jours</span></figcaption>
    <div class="tban-cols">${col(`Bannis par ${esc(d.code)}`, b.by, "banni")}${col(`Bannis contre ${esc(d.code)}`, b.against, "banni par l'adversaire")}</div></figure></div>`;
}
function teamChartsHtml(d) {
  const s = d.series || [];
  const sides = ["blue", "red"].map((side) => { const xs = s.filter((g) => g.side === side); return { side, games: xs.length, wins: xs.filter((g) => g.win).length }; });
  const form = s.length >= 4 ? gd15Html({ series: s }) : "";
  return `${eloHtml(d)}${goldCurveHtml(d)}${form}<div class="pg-charts">${sidesHtml({ sides })}${teamPoolHtml(d)}</div>${teamBansHtml(d)}`;
}
// Courbe d'or moyenne : écart minute par minute, toutes games, victoires et défaites.
function goldCurveHtml(d) {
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

// ---------- comparateur ----------
let cmpSearch = { side: null, q: "", res: null };
// Comparateur de joueurs : radar superposé (centiles de chacun dans sa ligue et son poste).
function radarDuoHtml(pa, pb) {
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
function commonChampsHtml(pa, pb) {
  const mb = new Map((pb.champions || []).map((c) => [c.id, c]));
  const common = (pa.champions || []).filter((c) => mb.has(c.id)).map((c) => [c, mb.get(c.id)]).sort((x, y) => (y[0].games + y[1].games) - (x[0].games + x[1].games)).slice(0, 8);
  if (!common.length) return `<p class="mt-note">Aucun champion joué par les deux.</p>`;
  const wr = (c) => (prefs.spoil ? "" : ` · ${pctOf(c.wins, c.games)} %`);
  return `<h3 class="cmp-h">Champions en commun</h3><ul class="cmp-common">${common.map(([a, b]) => `<li><span>${a.games} g${wr(a)} · KDA ${dec(a.kda)}</span>${champImg(a)}<span>${b.games} g${wr(b)} · KDA ${dec(b.kda)}</span></li>`).join("")}</ul>`;
}
// Affrontements directs (équipes opposées dans la même game).
const h2hCache = new Map();
function h2hHtml(pa, pb) {
  const key = `${pa.id}|${pb.id}`;
  const d = h2hCache.get(key);
  if (!d) {
    h2hCache.set(key, { loading: true });
    fetch(`/api/h2h/player?a=${encodeURIComponent(pa.id)}&b=${encodeURIComponent(pb.id)}`).then((r) => r.json()).then((x) => { h2hCache.set(key, x); if (route) render(); }, () => h2hCache.set(key, { games: [], total: 0 }));
    return `<h3 class="cmp-h">Face-à-face</h3><p class="tm-loading">Chargement…</p>`;
  }
  if (d.loading) return `<h3 class="cmp-h">Face-à-face</h3><p class="tm-loading">Chargement…</p>`;
  if (!d.total) return `<h3 class="cmp-h">Face-à-face</h3><p class="mt-note">Jamais affrontés sur les 4 derniers mois.</p>`;
  const kda = (x) => `${x.k}/${x.d}/${x.a}`;
  return `<h3 class="cmp-h">Face-à-face <small>${d.total} game${d.total > 1 ? "s" : ""}${prefs.spoil ? "" : ` · ${esc(pa.name)} ${d.winsA}–${d.total - d.winsA} ${esc(pb.name)}`}</small></h3>
    <ul class="cmp-h2h">${d.games.map((g) => `<li class="${prefs.spoil ? "" : g.winA ? "wa" : "wb"}"><span>${champImg(g.a.champ)}<b>${kda(g.a)}</b></span><small>${esc(fmtDayShort.format(new Date(g.start)))} · ${esc(g.a.team)}–${esc(g.b.team)} · G${g.game}</small><span><b>${kda(g.b)}</b>${champImg(g.b.champ)}</span></li>`).join("")}</ul>`;
}
function compareHtml() {
  const { type, a, b } = route;
  const kind = type;
  const pa = a ? profileOf(kind, a) : null, pb = b ? profileOf(kind, b) : null;
  const card = (side, p, key) => {
    if (!key || cmpSearch.side === side) return pickerHtml(side);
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
function pickerHtml(side) {
  const res = cmpSearch.side === side ? cmpSearch.res : null;
  const list = res ? (route.type === "player" ? res.players : res.teams) : [];
  const item_ = (x) => route.type === "player"
    ? `<button data-cmp-pick="${side}" data-key="${esc(slugify(x.name))}">${x.image ? `<img class="tm-ph" src="${imgUrl(x.image)}" alt="">` : `<span class="tm-ph"></span>`}<b>${esc(x.name)}</b><small>${esc(x.team)} · ${ROLE_FR[x.role] || ""}</small></button>`
    : `<button data-cmp-pick="${side}" data-key="${esc(x.slug)}">${logo(x)}<b>${esc(x.code)}</b><small>${esc(x.name)}</small></button>`;
  return `<div class="cmp-card picker"><input type="search" data-cmp-q="${side}" placeholder="${route.type === "player" ? "Chercher un joueur" : "Chercher une équipe"}" value="${cmpSearch.side === side ? esc(cmpSearch.q) : ""}" autocomplete="off">
    <div class="cmp-res">${list.map(item_).join("")}${res && !list.length ? `<small class="sw-none">Aucun résultat</small>` : ""}</div></div>`;
}
let cmpTimer;
function cmpQuery(side, q) {
  cmpSearch = { side, q, res: cmpSearch.side === side ? cmpSearch.res : null };
  clearTimeout(cmpTimer);
  cmpTimer = setTimeout(async () => {
    if (q.trim().length < 2) { cmpSearch.res = null; paintPicker(side); return; }
    try { cmpSearch.res = await (await fetch(`/api/search?q=${encodeURIComponent(q)}`)).json(); } catch { cmpSearch.res = { players: [], teams: [] }; }
    if (cmpSearch.q === q) paintPicker(side);
  }, 220);
}
// On ne repeint que la liste de résultats : le champ garde son focus et le clavier reste ouvert.
function paintPicker(side) {
  const box = $(`[data-cmp-q="${side}"]`)?.nextElementSibling;
  if (!box) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = pickerHtml(side);
  box.replaceWith($(".cmp-res", tmp));
}
function setCompare(patch) {
  const r = { ...route, ...patch };
  const q = new URLSearchParams();
  if (r.type === "team") q.set("type", "equipe");
  if (r.a) q.set("a", r.a);
  if (r.b) q.set("b", r.b);
  history.replaceState({ app: true }, "", `/comparer${q.toString() ? "?" + q : ""}`);
  route = parseRoute();
  render();
}

// ======================================================================
// Centre du match en direct : stats de chaque joueur, objets, courbe de golds — rafraîchi toutes les 10 s
// ======================================================================
let centerId = null, centerTimer = null;
function openCenter(id) {
  centerId = id;
  $("#teamSheet").innerHTML = `<p class="ts-empty">Connexion au flux de la game…</p>`;
  if (!$("#teamDialog").open) $("#teamDialog").showModal();
  paintCenter();
  clearInterval(centerTimer);
  centerTimer = setInterval(paintCenter, 10e3);
}
$("#teamDialog").addEventListener("close", () => { clearInterval(centerTimer); centerId = null; });
async function paintCenter() {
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
  const ev = data.events.find((e) => e.id === centerId);
  const wins = (code) => ev?.teams.find((t) => t.code === code)?.wins ?? 0;
  box.innerHTML = `<header class="lc-head"><span>${esc(a.code)}</span><b>${a.kills}<em>–</em>${b.kills}<small>kills</small></b><span>${esc(b.code)}</span></header>
    <p class="lc-sub"><i class="dot"></i>${ev?.bestOf > 1 ? `Série ${wins(a.code)}–${wins(b.code)} · ` : ""}Game ${d.game} · ${fmtClock(d.clock)}${d.state === "paused" ? " · pause" : ""} · ${diff === 0 ? "golds à égalité" : `${esc(diff > 0 ? a.code : b.code)} +${fmtGold(Math.abs(diff))} golds`}</p>
    ${goldChart({ points: d.points, moments, blue: d.blue, red: d.red, gameId: "live" + d.gameId })}
    <div class="lc-objs">${obj(a)}${obj(b)}</div>
    ${feedHtml}
    ${team(a)}${team(b)}
    <p class="mt-note">Flux officiel, environ une minute de décalage avec le stream. Mise à jour toutes les 10 s.</p>`;
}
const DRAKE_FR = { ocean: "Océan", infernal: "Infernal", mountain: "Montagne", cloud: "Nuage", hextech: "Hextech", chemtech: "Chimtech", elder: "Ancien" };

// ---------- rendu global ----------
const mine = (slug) => !prefs.myLeagues?.length || prefs.myLeagues.includes(slug);
function visible(ev) {
  if (!mine(ev.league) && !isFav(ev)) return false; // un match d'une équipe suivie reste visible
  if (prefs.leagues.length && !prefs.leagues.includes(ev.league)) return false;
  if (prefs.favOnly && !isFav(ev)) return false;
  return true;
}

// Puces de ligues : celles qui ont du contenu dans la vue courante.
function chipLeagues() {
  if (prefs.view === "standings") return standingsData?.leagues || [];
  if (prefs.view !== "teams") return data.leagues.filter((l) => mine(l.slug));
  return (teamsData?.leagues || []).filter((l) => teamsData.teams.some((t) => t.homeLeague === l.slug || t.playingIn.includes(l.slug)));
}

function renderChrome() {
  $$(".tabs button").forEach((b, i) => {
    b.setAttribute("aria-selected", b.dataset.view === prefs.view);
    if (b.dataset.view === prefs.view) $(".tabs").style.setProperty("--i", i);
  });
  $("#favOnly").setAttribute("aria-pressed", prefs.favOnly);
  $("#spoil").setAttribute("aria-pressed", prefs.spoil);
  const standings = prefs.view === "standings";
  $("#leagues").classList.toggle("scroll", standings);
  $("#leagues").innerHTML = [standings ? "" : `<button class="chip all" aria-pressed="${!sel().length}" data-league="">Toutes</button>`,
    ...chipLeagues().map((l) => `<button class="chip" aria-pressed="${standings ? prefs.standLeague === l.slug : sel().includes(l.slug)}" data-league="${esc(l.slug)}"><i style="background-image:url('${imgUrl(l.image)}')"></i>${esc(l.name)}</button>`)].join("");
}

function render() {
  renderChrome();
  const app = $("#app");
  document.body.classList.toggle("paged", !!route);
  if (route) { renderPage(app); return; }
  if (prefs.view === "teams") { renderTeamsView(app); return; }
  if (prefs.view === "standings") {
    if (!standingsData) loadStandings();
    app.innerHTML = standingsHtml();
    return;
  }
  let evs = data.events.filter(visible);
  if (prefs.view === "upcoming" && prefs.when === "weekend") {
    const [a, b] = weekendRange();
    evs = evs.filter((e) => e.state === "inProgress" || (Date.parse(e.start) >= a && Date.parse(e.start) <= b));
  }
  app.innerHTML = renderNuit(evs);
  colorize(app);
}

// ---------- VODs ----------
// En mode Sans spoil, les games se dévoilent une par une (sinon le nombre de games trahit le score).
function vodBoxHtml(box) {
  const { games, mid, revealed } = box._vods;
  if (!games.length) return `<span class="note">Aucune VOD publiée pour ce match.</span>`;
  let h = games.slice(0, revealed).map((g) => {
    const fr = g.vods.filter((v) => v.locale === "fr-FR");
    const shown = (fr.length ? fr : g.vods).slice(0, 3);
    const links = shown.length ? shown.map((v) => linkHtml({ ...v, label: v.provider === "youtube" ? "YouTube" : "Twitch" })).join("") : `<span class="note">VOD pas encore disponible</span>`;
    return `<div class="g" data-game="${g.id}"><b>Game ${g.number}</b>${links}<button class="btn ghost sm" data-moments="${g.id}" data-mid="${mid}">Moments clés</button>${draftHtml(g.draft, g.steps)}</div>`;
  }).join("");
  if (prefs.spoil) {
    h += box._vods.over ? `<span class="note">Pas d'autre game : le match s'est joué en ${games.length}.</span>` : `<button class="btn ghost" data-next-game>Game suivante</button>`;
  }
  return h;
}
async function showVods(btn) {
  const host = btn.closest("[data-match]") || btn.parentElement;
  const existing = $(".vods", host);
  if (existing) { existing.remove(); btn.textContent = "Revoir les games"; return; }
  btn.textContent = "Chargement…";
  const box = document.createElement("div");
  box.className = "vods";
  try {
    const d = await getJson(`/api/event/${btn.dataset.vods}`);
    const games = d.games.filter((g) => g.state === "completed");
    box._vods = { games, mid: btn.dataset.vods, revealed: prefs.spoil ? 1 : games.length, over: false };
    box.innerHTML = vodBoxHtml(box);
  } catch {
    box.innerHTML = `<span class="note">Impossible de récupérer les VODs pour l'instant. Réessaie dans une minute.</span>`;
  }
  host.append(box);
  btn.textContent = "Masquer les VODs";
}
function nextGame(btn) {
  const box = btn.closest(".vods");
  const v = box._vods;
  if (v.revealed < v.games.length) v.revealed++; else v.over = true;
  box.innerHTML = vodBoxHtml(box);
}

// Moments clés : courbe d'écart de golds + liste d'actions avec lien vers la VOD au bon moment.
// Le début d'une VOD (startMillis) pointe sur la draft, sa fin (endMillis) sur la chute du nexus : on s'ancre sur la fin.
// Une VOD sans fin connue reprend le décalage draft → partie mesuré sur une autre VOD de la même game.
function vodGameStart(vods, dur) {
  const ref = vods.find((x) => x.end);
  const draft = ref ? ref.end - dur - ref.start : 0;
  return (v) => (v.end ? v.end - dur : (v.start || 0) + draft);
}
const vodAt = (v, base, at) => {
  const t = Math.max(0, Math.round(base + at - 15));
  if (v.provider === "youtube") return `https://www.youtube.com/watch?v=${v.param}&t=${t}s`;
  if (v.provider === "twitch") return `https://www.twitch.tv/videos/${v.param}?t=${t}s`;
  return v.url;
};
function goldChart(tl) {
  const pts = tl.points;
  if (pts.length < 2) return "";
  const W = 300, H = 84, mid = H / 2, dur = pts.at(-1)[0] || 1;
  const max = Math.max(1000, ...pts.map((p) => Math.abs(p[1] - p[2])));
  const xy = pts.map((p) => [(p[0] / dur) * W, mid - ((p[1] - p[2]) / max) * (mid - 6)]);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const area = `${line}L${W},${mid}L0,${mid}Z`;
  const peak = (sign) => { const v = Math.max(0, ...pts.map((p) => sign * (p[1] - p[2]))); return v ? "+" + fmtGold(v) : "—"; };
  const ticks = tl.moments.filter((m) => ["dragon", "baron", "fight"].includes(m.kind))
    .map((m) => `<circle cx="${((m.t / dur) * W).toFixed(1)}" cy="${m.side === "blue" ? 4 : H - 4}" r="2.4" class="${m.side}"/>`).join("");
  const uid = "g" + tl.gameId;
  return `<figure class="gold"><figcaption><span class="blue">${esc(tl.blue)} ${peak(1)}</span><span>Écart de golds</span><span class="red">${esc(tl.red)} ${peak(-1)}</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Écart de golds entre ${esc(tl.blue)} et ${esc(tl.red)} au fil de la game">
      <defs><clipPath id="${uid}t"><rect width="${W}" height="${mid}"/></clipPath><clipPath id="${uid}b"><rect y="${mid}" width="${W}" height="${mid}"/></clipPath></defs>
      <path d="${area}" class="fill blue" clip-path="url(#${uid}t)"/><path d="${area}" class="fill red" clip-path="url(#${uid}b)"/>
      <line x1="0" x2="${W}" y1="${mid}" y2="${mid}" class="axis"/><path d="${line}" class="ln"/>${ticks}
    </svg><div class="gold-x"><span>0:00</span><span>${fmtClock(dur)}</span></div></figure>`;
}
// GET JSON tolérant : si le serveur redémarre (le proxy renvoie alors une page d'erreur), on réessaie deux fois.
async function getJson(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      const d = r.headers.get("content-type")?.includes("json") ? await r.json() : null;
      if (d && r.ok) return d;
      if (d?.error && r.status < 500) throw Object.assign(new Error(d.error), { final: true });
      throw new Error(d?.error || "Serveur indisponible");
    } catch (err) {
      if (err.final || i >= tries - 1) throw err;
      await new Promise((ok) => setTimeout(ok, 2500));
    }
  }
}
async function showMoments(btn) {
  const gameEl = btn.closest(".g");
  if (btn.dataset.busy) return; // double tap pendant le chargement
  const open = $(".moments", gameEl);
  const failed = open?.classList.contains("failed");
  open?.remove();
  if (open && !failed) { btn.textContent = "Moments clés"; return; }
  btn.textContent = "Analyse de la game…";
  btn.dataset.busy = "1";
  const box = document.createElement("div");
  box.className = "moments";
  try {
    const tl = await getJson(`/api/timeline?match=${btn.dataset.mid}&game=${btn.dataset.moments}`);
    const v = btn.closest(".vods")._vods.games.find((g) => g.id === btn.dataset.moments);
    const vod = v?.vods.find((x) => x.locale === "fr-FR" && x.param) || v?.vods.find((x) => x.param);
    const base = vod ? vodGameStart(v.vods, tl.dur)(vod) : 0;
    box.innerHTML = goldChart(tl) + `<ol class="mo-list">${tl.moments.map((m) => `<li class="${m.kind}">
      <time>${fmtClock(m.t)}</time><i class="side ${m.side || ""}"></i><b>${esc(m.code || "")}</b><span>${esc(m.label)}</span>
      ${vod ? `<a href="${esc(vodAt(vod, base, m.at ?? m.t))}" target="_blank" rel="noopener">Voir</a>` : ""}</li>`).join("")}</ol>`;
  } catch (err) {
    box.classList.add("failed");
    box.innerHTML = `<span class="note">${esc(err.message || "Stats indisponibles")}.</span>`;
  }
  delete btn.dataset.busy;
  gameEl.append(box);
  btn.textContent = box.classList.contains("failed") ? "Réessayer" : "Masquer les moments";
}

// ---------- interactions ----------
// Retour haptique. Android : vibrate(). iOS n'a pas vibrate() et ignore les clics simulés, mais un vrai tap sur un
// <input type="checkbox" switch> (iOS 18+) déclenche le tic du système, même transparent. Donc au toucher d'un élément
// cliquable, on glisse un interrupteur invisible sous le doigt ; il reçoit le tap (→ tic), puis on renvoie le clic
// à l'élément qui était dessous.
const TAPPABLE = "button, summary, a.btn, .pop a, .tm-card, [data-player], [data-champ], [data-pid], [data-goto]";
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function haptic() {
  if (!IOS) navigator.vibrate?.(8);
}
if (IOS) {
  const ghost = document.createElement("input");
  ghost.type = "checkbox";
  ghost.setAttribute("switch", "");
  ghost.tabIndex = -1;
  ghost.ariaHidden = "true";
  ghost.style.cssText = "position:fixed;width:48px;height:48px;margin:0;opacity:0;z-index:2147483647;display:none;touch-action:manipulation";
  let start = null, hideTimer;
  const hide = () => { ghost.style.display = "none"; start = null; };
  document.addEventListener("touchstart", (e) => {
    if (e.touches.length > 1 || e.target === ghost || !e.target.closest?.(TAPPABLE)) return;
    const { clientX: x, clientY: y } = e.touches[0];
    start = { x, y };
    // Dans une feuille ouverte (modale), le reste de la page est inerte : l'interrupteur doit vivre dans la feuille.
    const host = document.querySelector("dialog[open]") || document.body;
    if (ghost.parentNode !== host) host.append(ghost);
    // Le flou (backdrop-filter) de la feuille en fait le repère du position: fixed — on compense.
    let dx = 0, dy = 0;
    if (host !== document.body) { const r = host.getBoundingClientRect(); dx = r.left + host.clientLeft - host.scrollLeft; dy = r.top + host.clientTop - host.scrollTop; }
    Object.assign(ghost.style, { display: "block", left: `${x - dx - 24}px`, top: `${y - dy - 24}px` });
    clearTimeout(hideTimer);
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (start && Math.hypot(e.touches[0].clientX - start.x, e.touches[0].clientY - start.y) > 10) hide(); // c'est un défilement
  }, { passive: true });
  document.addEventListener("touchend", () => { hideTimer = setTimeout(hide, 600); }, { passive: true });
  ghost.addEventListener("click", (e) => {
    e.stopPropagation();
    hide();
    const under = document.elementFromPoint(e.clientX, e.clientY);
    under?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, view: window }));
  });
}

// Changer d'onglet (barre du bas, ou balayage horizontal sur mobile : dir = sens de l'animation).
const VIEWS = ["upcoming", "results", "standings", "teams"];
function switchView(view, dir = 0) {
  if (route) { leavePage(view); return; }
  if (view === prefs.view) return;
  setMenu(false);
  prefs.view = view; save();
  history.replaceState(null, "", "#" + VIEW_HASH[view]);
  render();
  window.scrollTo({ top: 0 });
  if (dir) $("#app").animate([{ transform: `translateX(${dir * 48}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 260, easing: "cubic-bezier(.2,.9,.3,1)" });
}

// Gestes tactiles : balayer à gauche/droite change d'onglet ; tirer depuis le haut recharge (appli installée,
// où il n'y a pas de « tirer pour actualiser » natif).
const STANDALONE = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
if (STANDALONE) document.documentElement.classList.add("standalone");
const NO_SWIPE = ".cmp-pick, .pg-table, .leagues, .st-bracket, .sw-tree, .td-list, .gold, .seg, .pl-roles, .pop, .draft, .pb, input, select, textarea";
let gesture = null;
document.addEventListener("touchstart", (e) => {
  gesture = null;
  if (e.touches.length !== 1 || document.querySelector("dialog[open]") || $(".top").classList.contains("open")) return;
  if (e.target.closest?.(NO_SWIPE)) return;
  const { clientX: x, clientY: y } = e.touches[0];
  gesture = { x, y, dir: null, top: window.scrollY <= 0, dx: 0, dy: 0 };
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  if (!gesture) return;
  const g = gesture, dx = e.touches[0].clientX - g.x, dy = e.touches[0].clientY - g.y;
  g.dx = dx; g.dy = dy;
  if (!g.dir && Math.hypot(dx, dy) > 12) g.dir = Math.abs(dx) > Math.abs(dy) * 1.4 ? "h" : dy > 0 && g.top && STANDALONE ? "pull" : "v";
  if (g.dir === "h") {
    const i = VIEWS.indexOf(prefs.view), edge = (dx > 0 && i === 0) || (dx < 0 && i === VIEWS.length - 1);
    $("#app").style.transform = `translateX(${dx * (edge ? .12 : .35)}px)`;
  } else if (g.dir === "pull") {
    const d = Math.min(dy * .5, 110);
    const ptr = $("#ptr");
    ptr.style.transform = `translate(-50%, ${d}px) rotate(${d * 3}deg)`;
    ptr.style.opacity = Math.min(1, d / 60);
    ptr.classList.toggle("ready", d >= 70);
  }
}, { passive: true });
document.addEventListener("touchend", () => {
  const g = gesture; gesture = null;
  if (!g) return;
  if (g.dir === "h") {
    $("#app").style.transform = "";
    const i = VIEWS.indexOf(prefs.view) + (g.dx < -70 ? 1 : g.dx > 70 ? -1 : 0);
    if (VIEWS[i] && VIEWS[i] !== prefs.view) { haptic(); switchView(VIEWS[i], g.dx < 0 ? 1 : -1); }
  } else if (g.dir === "pull") {
    const ptr = $("#ptr");
    if (ptr.classList.contains("ready")) { haptic(); refreshAll(); }
    else { ptr.style.transform = ""; ptr.style.opacity = 0; }
  }
});
async function refreshAll() {
  const ptr = $("#ptr");
  ptr.classList.remove("ready"); ptr.classList.add("spin");
  ptr.style.transform = "translate(-50%, 64px)";
  const jobs = [load()];
  if (prefs.view === "standings" && prefs.standLeague) {
    statsData.clear(); playersData.clear();
    jobs.push(loadStandings(prefs.standLeague));
  }
  if (prefs.view === "teams") jobs.push(loadTeams());
  if (route) profiles.clear();
  await Promise.all(jobs.map((j) => Promise.resolve(j).catch(() => {})));
  lastSig = ""; render();
  ptr.classList.remove("spin"); ptr.style.transform = ""; ptr.style.opacity = 0;
}

// Pastille de l'icône (appli installée) : matchs en direct des équipes suivies.
function updateBadge() {
  if (!("setAppBadge" in navigator)) return;
  const n = prefs.favs.length ? data.events.filter((e) => e.state === "inProgress" && isFav(e)).length : 0;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

// Liens partagés : /m/<id> ouvre l'appli sur ce match, /pronos sur les pronostics.
let deepLink = location.pathname.match(/^\/m\/(\d+)/)?.[1] || (location.pathname === "/pronos" || location.pathname.startsWith("/p/") ? "pronos" : null);
// Invitation à une ligue privée : /pronos?g=CODE
let pendingGroup = new URLSearchParams(location.search).get("g")?.toUpperCase() || null;
function openDeepLink() {
  const target = deepLink; deepLink = null;
  if (target === "pronos") { history.replaceState(null, "", "/#" + VIEW_HASH[prefs.view]); openPronos(); return; }
  focusMatch(target, true);
  history.replaceState(null, "", "/#" + VIEW_HASH[prefs.view]);
}
// Amène un match à l'écran (bon onglet, filtres levés au besoin) et le fait briller un instant.
function focusMatch(id, resetFilters = false) {
  const ev = byId.get(id);
  if (!ev) { flash("Ce match n'est plus dans le calendrier."); return; }
  const view = ev.state === "completed" ? "results" : "upcoming";
  if (resetFilters || !visible(ev)) { prefs.leagues = []; prefs.favOnly = false; save(); }
  if (view !== prefs.view) switchView(view); else render();
  const el = $(`#app [data-match="${CSS.escape(ev.id)}"]`);
  if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.classList.add("hl"); setTimeout(() => el.classList.remove("hl"), 2400); }
}

// Menu burger (mobile) : les réglages et les feuilles Pronos / Alertes / Agenda.
function setMenu(open) {
  $(".top").classList.toggle("open", open);
  $("#menuBtn").setAttribute("aria-expanded", open);
  $("#scrim").hidden = !open;
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") setMenu(false); });

document.addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("button, summary, a.btn, .tm-card")) haptic();
  if (t.closest("#menuBtn")) { setMenu(!$(".top").classList.contains("open")); return; }
  if (t.closest("#scrim")) { setMenu(false); return; }
  if (t.closest("#pronoBtn, #alertBtn, #icsBtn")) setMenu(false);
  const tab = t.closest(".tabs button");
  if (tab) { switchView(tab.dataset.view); return; }
  const stab = t.closest("[data-stab]");
  if (stab) { prefs.standTab = stab.dataset.stab; save(); render(); return; }
  const prole = t.closest("[data-prole]");
  if (prole) { prefs.playerRole = prole.dataset.prole; save(); render(); return; }
  const mrole = t.closest("[data-mrole]");
  if (mrole) { prefs.metaRole = mrole.dataset.mrole; save(); render(); return; }
  const scope = t.closest("[data-scope]");
  if (scope) { prefs.statScope = scope.dataset.scope; playersAll = false; metaAll = false; save(); render(); return; }
  const champ = t.closest("[data-champ]");
  if (champ) { e.preventDefault(); openChampion(champ.dataset.champ); return; }
  const pid = t.closest("[data-pid]");
  if (pid) { go(playerHref(JSON.parse(pid.dataset.pfb || "{}").name, pid.dataset.pid)); return; }
  const plink = t.closest("[data-plink]");
  if (plink) { go(plink.dataset.plink); return; }
  const link = t.closest("a[data-link]");
  if (link) { e.preventDefault(); go(link.getAttribute("href")); return; }
  const linkTo = t.closest("[data-link-to]");
  if (linkTo) { go(linkTo.dataset.linkTo); return; }
  if (t.closest("[data-back]")) { if (history.state?.app) history.back(); else leavePage(); return; }
  const sp = t.closest("[data-share-page]");
  if (sp) { shareLink(location.href, `${sp.dataset.sharePage} — recall.gg`); return; }
  const ct = t.closest("[data-cmp-type]");
  if (ct) { cmpSearch = { side: null, q: "", res: null }; setCompare({ type: ct.dataset.cmpType, a: "", b: "" }); return; }
  const cc = t.closest("[data-cmp-change]");
  if (cc) { cmpSearch = { side: cc.dataset.cmpChange, q: "", res: null }; render(); $(`[data-cmp-q="${cc.dataset.cmpChange}"]`)?.focus(); return; }
  const cp = t.closest("[data-cmp-pick]");
  if (cp) { cmpSearch = { side: null, q: "", res: null }; setCompare({ [cp.dataset.cmpPick]: cp.dataset.key }); return; }
  const center = t.closest("[data-center]");
  if (center) { openCenter(center.dataset.center); return; }
  if (t.closest("#cmpBtn")) { go("/comparer"); return; }
  const pv = t.closest("[data-preview]");
  if (pv) { openPreview(pv.dataset.preview); return; }
  const pvr = t.closest("[data-preview-reveal]");
  if (pvr) { previewReveal = true; openPreview(pvr.dataset.previewReveal); return; }
  const gotoEl = t.closest("[data-goto]");
  if (gotoEl) { focusMatch(gotoEl.dataset.goto); return; }
  const sh = t.closest("[data-share]");
  if (sh) {
    const ev = byId.get(sh.dataset.share);
    if (ev) shareLink(`${location.origin}/m/${ev.id}`, `${codeOf(ev.teams[0])} contre ${codeOf(ev.teams[1])} — recall.gg`);
    return;
  }
  if (t.closest("[data-share-pronos]")) { shareLink(`${location.origin}/pronos`, "Pronos LoL entre amis — recall.gg"); return; }
  const chip = t.closest(".chip");
  if (chip && prefs.view === "standings" && chip.dataset.league !== undefined) {
    if (chip.dataset.league === prefs.standLeague) return;
    prefs.standLeague = chip.dataset.league; metaAll = false; save();
    standingsData = { leagues: standingsData?.leagues || [] }; render();
    loadStandings(prefs.standLeague); return;
  }
  if (chip && chip.dataset.league !== undefined) {
    const slug = chip.dataset.league;
    setSel(!slug ? [] : sel().includes(slug) ? sel().filter((s) => s !== slug) : [...sel(), slug]);
    save(); render(); return;
  }
  if (t.closest("[data-reset]")) {
    setSel([]); prefs.favOnly = false; teamQuery = "";
    const input = $("#teamSearch"); if (input) input.value = "";
    save(); render(); return;
  }
  if (t.closest("#favOnly")) {
    if (!prefs.favs.length && !prefs.favOnly) { flash("Clique l'étoile à côté d'une équipe pour la suivre."); return; }
    prefs.favOnly = !prefs.favOnly; save(); render(); return;
  }
  if (t.closest("#spoil")) { prefs.spoil = !prefs.spoil; save(); render(); syncPush(); return; }
  if (t.closest("#icsBtn")) { openIcs(); return; }
  const st = t.closest(".star");
  if (st) {
    e.stopPropagation();
    const code = st.dataset.star;
    prefs.favs = prefs.favs.includes(code) ? prefs.favs.filter((c) => c !== code) : [...prefs.favs, code];
    save(); render(); syncPush(); updateBadge();
    $$(`#teamSheet [data-star="${CSS.escape(code)}"]`).forEach((b) => b.setAttribute("aria-pressed", prefs.favs.includes(code)));
    return;
  }
  if (t.closest("[data-reveal]")) { standingsReveal = true; render(); return; }
  if (t.closest("[data-next-game]")) { nextGame(t.closest("[data-next-game]")); return; }
  const mo = t.closest("[data-moments]");
  if (mo) { showMoments(mo); return; }
  if (t.closest("[data-meta-all]")) { metaAll = true; render(); return; }
  if (t.closest("[data-players-all]")) { playersAll = true; render(); return; }
  if (t.closest("#pronoBtn")) { openPronos(); return; }
  if (t.closest("#alertBtn")) { openAlerts(); return; }
  if (t.closest("#langBtn")) { window.__setLang?.(window.__lang === "en" ? "fr" : "en"); return; }
  if (t.closest("#themeBtn")) {
    const order = ["auto", "light", "dark"], cur = window.__themePref?.() || "auto";
    const next = order[(order.indexOf(cur) + 1) % 3];
    window.__setTheme?.(next);
    flash(`Thème : ${{ auto: "automatique (suit le téléphone)", light: "clair", dark: "sombre" }[next]}`);
    return;
  }
  const pick = t.closest("[data-pick]");
  if (pick) { sendPick(pick); return; }
  if (t.closest("[data-prono-logout]")) { pronoUser = null; store.set("prono", null); renderPronos(); return; }
  const player = t.closest("[data-player]");
  if (player && player.closest(".tm-card")) { go(playerHref(player.dataset.pname, player.dataset.player)); return; }
  const copy = t.closest("[data-copy]");
  if (copy) {
    navigator.clipboard?.writeText(copy.dataset.copy).then(() => { copy.textContent = "Copié"; }, () => copy.previousElementSibling?.select());
    return;
  }
  const card = t.closest(".tm-card");
  if (card && !t.closest("summary, a, button")) { go(teamHref(card.dataset.team)); return; }
  const vod = t.closest("[data-vods]");
  if (vod) { showVods(vod); return; }
  $$("details.more[open]").forEach((d) => { if (!d.contains(t)) d.open = false; });
});

function openIcs() {
  const p = new URLSearchParams();
  if (prefs.leagues.length) p.set("leagues", prefs.leagues.join(","));
  if (prefs.favOnly && prefs.favs.length) p.set("teams", prefs.favs.join(","));
  $("#icsUrl").value = `${location.origin}/calendar.ics${p.toString() ? "?" + p : ""}`;
  $("#icsDialog").showModal();
}
$("#icsCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#icsUrl").value); $("#icsCopy").textContent = "Copié"; }
  catch { $("#icsUrl").select(); }
  setTimeout(() => ($("#icsCopy").textContent = "Copier"), 1600);
});

let flashTimer;
function flash(msg) {
  $("#status").textContent = msg;
  const toast = $("#toast");
  toast.textContent = msg;
  toast.classList.add("on");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { toast.classList.remove("on"); status(); }, 4000);
}
function status() {
  if (!data.updatedAt) return;
  const t = new Date(data.liveAt || data.updatedAt);
  $("#status").textContent = data.error ? `Dernière synchro ratée (${data.error}) — données de ${fmtHour.format(t)}` : `À jour · ${fmtHour.format(t)}`;
}

// ---------- chargement ----------
let lastSig = "";
async function load() {
  try {
    const r = await fetch("/api/schedule?v=2");
    const d = await r.json();
    for (const e of d.events) if (e.streams.set != null) e.streams.list = d.streamSets[e.streams.set];
    const sig = JSON.stringify(d.events.map((e) => [e.id, e.state, e.teams.map((t) => t.wins), e.currentGame, e.streams.source]));
    data = d;
    byId = new Map(d.events.map((e) => [e.id, e]));
    // Un filtre sur une ligue sans match ici n'aurait pas de puce pour le décocher : on l'oublie.
    const kept = prefs.leagues.filter((slug) => d.leagues.some((l) => l.slug === slug));
    if (kept.length !== prefs.leagues.length) { prefs.leagues = kept; save(); lastSig = ""; }
    if (sig !== lastSig) { lastSig = sig; render(); }
    updateBadge();
    if (deepLink) openDeepLink();
    if (!Object.keys(liveStats).length) pollLive();
    status();
  } catch {
    $("#status").textContent = "Serveur injoignable — nouvel essai dans 30 s.";
  }
}
document.addEventListener("change", (e) => {
  if (e.target.id === "playerSort") { prefs.playerSort = e.target.value; save(); render(); }
  if (e.target.id === "metaSort") { prefs.metaSort = e.target.value; save(); render(); }
  if (e.target.id === "teamSort") { prefs.teamSort = e.target.value; save(); render(); }
});
document.addEventListener("input", (e) => {
  if (e.target.dataset.cmpQ) { cmpQuery(e.target.dataset.cmpQ, e.target.value); return; }
  if (e.target.id !== "teamSearch") return;
  teamQuery = e.target.value;
  $("#teamList").innerHTML = teamsListHtml();
  paintTeams($("#teamList"));
});

document.addEventListener("click", (e) => {
  const w = e.target.closest?.("[data-when]");
  if (!w) return;
  prefs.when = w.dataset.when; save(); render();
});

// ---------- « Choisis tes ligues » (première visite, puis depuis le menu) ----------
const LG_GROUPS = [["international", "Internationales"], ["major", "Ligues majeures"], ["regional", "Ligues régionales et académies"]];
async function openLeagues() {
  const d = $("#leagueDialog");
  const box = $("#leagueBody");
  if (!d.open) d.showModal();
  box.innerHTML = `<p class="tm-loading">Chargement…</p>`;
  const cat = await fetch("/api/leagues").then((r) => r.json()).catch(() => null);
  if (!cat) { box.innerHTML = `<p class="ts-empty">Liste indisponible.</p>`; return; }
  const chosen = new Set(prefs.myLeagues?.length ? prefs.myLeagues : cat.leagues.filter((l) => l.default).map((l) => l.slug));
  // Fermer sans enregistrer à la première visite = garder la sélection par défaut (sinon la fenêtre reviendrait à chaque visite).
  d.addEventListener("close", () => { if (prefs.myLeagues == null) { prefs.myLeagues = cat.leagues.filter((l) => l.default).map((l) => l.slug); save(); render(); } }, { once: true });
  const paint = () => {
    box.innerHTML = `<h2>Choisis tes ligues</h2><p class="al-hint">Le calendrier, les résultats et les alertes ne montreront que celles-ci (plus les matchs de tes équipes suivies). Modifiable à tout moment depuis le menu.</p>
      ${LG_GROUPS.map(([g, label]) => `<h3 class="al-h">${label}</h3><div class="lg-grid">${cat.leagues.filter((l) => l.group === g).map((l) => `<button type="button" class="lg-pick" data-lgpick="${esc(l.slug)}" aria-pressed="${chosen.has(l.slug)}"><i style="background-image:url('${imgUrl(l.image)}')"></i><span>${esc(l.name)}<small>${esc(l.region)}</small></span></button>`).join("")}</div>`).join("")}
      <div class="al-actions"><button type="button" class="btn primary" id="lgSave">Enregistrer (${chosen.size})</button><button type="button" class="btn ghost" id="lgAll">Tout cocher</button></div>`;
    $$("[data-lgpick]", box).forEach((b) => b.addEventListener("click", () => { const k = b.dataset.lgpick; chosen.has(k) ? chosen.delete(k) : chosen.add(k); paint(); }));
    $("#lgAll").onclick = () => { cat.leagues.forEach((l) => chosen.add(l.slug)); paint(); };
    $("#lgSave").onclick = () => {
      prefs.myLeagues = chosen.size === cat.leagues.length ? [] : [...chosen];
      prefs.leagues = prefs.leagues.filter(mine);
      save(); d.close(); render();
    };
  };
  paint();
}
document.addEventListener("click", (e) => { if (e.target.closest?.("#leaguesBtn")) { setMenu(false); openLeagues(); } });

// ---------- accessibilité : liens « div » atteignables au clavier, onglets aux flèches ----------
const a11yObserver = new MutationObserver(() => {
  for (const el of document.querySelectorAll("[data-plink]:not([tabindex]), [data-goto]:not(button):not([tabindex])")) { el.tabIndex = 0; el.setAttribute("role", "link"); }
});
a11yObserver.observe(document.body, { childList: true, subtree: true });
document.addEventListener("keydown", (e) => {
  const el = e.target;
  if ((e.key === "Enter" || e.key === " ") && el.matches?.("[data-plink][role=link], [data-goto][role=link]")) { e.preventDefault(); el.click(); return; }
  // Onglets : flèches gauche / droite entre les onglets d'un même groupe.
  if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && el.getAttribute?.("role") === "tab") {
    const tabs = [...el.closest("[role=tablist]").querySelectorAll("[role=tab]")];
    const next = tabs[(tabs.indexOf(el) + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next.focus(); next.click(); e.preventDefault();
  }
});

// ---------- recherche globale (Ctrl K / « / ») ----------
let srResults = [], srIndex = 0, srTimer = null, srSeq = 0;
function openSearch() {
  const d = $("#searchDialog");
  if (!d.open) d.showModal();
  $("#srInput").value = ""; srResults = []; paintSearch();
  setTimeout(() => $("#srInput").focus(), 30);
}
function paintSearch(loading = false) {
  const q = $("#srInput").value.trim();
  const list = $("#srList");
  if (q.length < 2) { list.innerHTML = `<li class="sr-empty">Tape au moins 2 lettres.</li>`; return; }
  if (loading && !srResults.length) { list.innerHTML = `<li class="sr-empty">Recherche…</li>`; return; }
  if (!srResults.length) { list.innerHTML = `<li class="sr-empty">Aucun résultat pour « ${esc(q)} ».</li>`; return; }
  list.innerHTML = srResults.map((r, i) => `<li role="option" id="sr${i}" aria-selected="${i === srIndex}" data-sr="${i}">${r.img}<span><b>${esc(r.label)}</b><small>${esc(r.sub)}</small></span><em>${r.kind}</em></li>`).join("");
  $("#srInput").setAttribute("aria-activedescendant", `sr${srIndex}`);
  $(`#sr${srIndex}`)?.scrollIntoView({ block: "nearest" });
}
async function runSearch() {
  const q = $("#srInput").value.trim(), seq = ++srSeq;
  if (q.length < 2) { srResults = []; paintSearch(); return; }
  paintSearch(true);
  const d = await fetch(`/api/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => ({}));
  if (seq !== srSeq) return; // une frappe plus récente a déjà relancé
  srResults = [
    ...(d.teams || []).map((t) => ({ kind: "Équipe", label: t.name, sub: t.code, img: logo(t, "sr-img"), href: teamHref(t.slug) })),
    ...(d.players || []).map((p) => ({ kind: "Joueur", label: p.name, sub: `${p.team} · ${ROLE_FR[p.role] || ""}`, img: p.image ? `<img class="sr-img round" src="${imgUrl(p.image)}" alt="">` : `<span class="sr-img round"></span>`, href: playerHref(p.name, p.id) })),
    ...(d.champions || []).map((c) => ({ kind: "Champion", label: c.name, sub: "Stats en compétition", img: champImg(c, "sr-img"), href: champHref(c) })),
  ];
  srIndex = 0; paintSearch();
}
function pickSearch(i) {
  const r = srResults[i];
  if (!r) return;
  $("#searchDialog").close();
  go(r.href);
}
document.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) { e.preventDefault(); openSearch(); return; }
  if (!$("#searchDialog").open || e.target.id !== "srInput") return;
  if (e.key === "ArrowDown") { e.preventDefault(); srIndex = Math.min(srResults.length - 1, srIndex + 1); paintSearch(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); srIndex = Math.max(0, srIndex - 1); paintSearch(); }
  else if (e.key === "Enter") { e.preventDefault(); pickSearch(srIndex); }
});
document.addEventListener("input", (e) => { if (e.target.id === "srInput") { clearTimeout(srTimer); srTimer = setTimeout(runSearch, 160); } });
document.addEventListener("click", (e) => {
  if (e.target.closest?.("#searchBtn")) { setMenu?.(false); openSearch(); return; }
  const li = e.target.closest?.("[data-sr]");
  if (li) { e.preventDefault(); pickSearch(+li.dataset.sr); }
});

// Photo de joueur introuvable : on la masque (pas d'onerror en ligne, la CSP l'interdit).
document.addEventListener("error", (e) => { if (e.target.matches?.(".tm-ph, .pr-ph")) e.target.style.visibility = "hidden"; }, true);

renderChrome();
load().then(() => { if (prefs.myLeagues == null && !deepLink) openLeagues(); });
setInterval(() => { if (teamsData) loadTeams(); }, 30 * 60e3);
setInterval(load, 30e3);
setInterval(pollLive, 15e3);
// Installable sur l'écran d'accueil + ouverture hors ligne.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
// Compteurs à la seconde ; à l'heure du match, on recharge toutes les 10 s jusqu'à ce qu'il passe en direct.
let lastLoad = 0;
setInterval(() => {
  let due = false;
  $$(".cd").forEach((c) => { const ms = Date.parse(c.dataset.start) - Date.now(); c.textContent = countdown(ms); if (ms <= 0 && ms > -30 * 60e3) due = true; });
  if (due && Date.now() - lastLoad > 10e3) { lastLoad = Date.now(); load(); }
}, 1000);
