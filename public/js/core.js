// recall.gg — préférences, utilitaires, dates, couleurs d'équipe.

// État d'interface partagé entre les modules du front (un import ne peut pas être réaffecté, une propriété si).
export const ui = {};

export const $ = (s, el = document) => el.querySelector(s);

export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export const store = {
  get(k, d) { try { const v = localStorage.getItem("faille:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("faille:" + k, JSON.stringify(v)); } catch {} },
};

export const prefs = {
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
export const sel = () => (prefs.view === "teams" ? prefs.teamLeagues : prefs.leagues);

export const setSel = (v) => { if (prefs.view === "teams") prefs.teamLeagues = v; else prefs.leagues = v; };

export const save = () => Object.entries(prefs).forEach(([k, v]) => store.set(k, v));

// Un lien direct par onglet : #a-venir, #resultats, #classements, #equipes
export const VIEW_HASH = { upcoming: "a-venir", results: "resultats", standings: "classements", teams: "equipes" };

export const hashView = Object.keys(VIEW_HASH).find((v) => VIEW_HASH[v] === location.hash.slice(1));

if (hashView) prefs.view = hashView;

// Raccourci de l'icône « Mes équipes » (manifest) : /?mes-equipes
if (location.search === "?mes-equipes") { prefs.view = "upcoming"; prefs.favOnly = true; history.replaceState(null, "", "/#a-venir"); }

ui.data = { events: [], leagues: [] };

ui.byId = new Map();

export const leagueName = (slug) => [...ui.data.leagues, ...(ui.leagueCatalog || []), ...(ui.standingsData?.leagues || []), ...(ui.teamsData?.leagues || [])].find((l) => l.slug === slug)?.name || slug.toUpperCase();

export const isTbd = (t) => !t.code || t.code === "TBD";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Vignette WebP redimensionnée par le serveur (w : largeur max affichée, en pixels réels).
export const imgUrl = (u, w = 160) => (u ? `/img?u=${encodeURIComponent(u)}&w=${w}` : "");

// ---------- dates ----------
export const LOCALE = window.__lang === "en" ? "en-GB" : "fr-FR";

export const fmtHour = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });

export const fmtWd = new Intl.DateTimeFormat(LOCALE, { weekday: "long" });

export const fmtWdShort = new Intl.DateTimeFormat(LOCALE, { weekday: "short" });

export const fmtDay = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long" });

export const fmtDayShort = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short" });

export const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

export const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

export function relDay(d) {
  const diff = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400e3);
  return diff === 0 ? "Aujourd'hui" : diff === 1 ? "Demain" : diff === -1 ? "Hier" : null;
}

export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function countdown(ms) {
  if (ms <= 0) return "imminent";
  const m = Math.floor(ms / 60e3), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d >= 1) return `dans ${d} j ${h} h`;
  if (h >= 1) return `dans ${h} h ${String(mm).padStart(2, "0")}`;
  // Dernière heure : à la seconde (le compteur tourne toutes les secondes).
  const ss = Math.floor((ms % 60e3) / 1000);
  return `dans ${mm}:${String(ss).padStart(2, "0")}`;
}

// ---------- couleurs d'équipe (teinte + saturation extraites du logo) ----------
export const colorCache = new Map(Object.entries(store.get("hues2", {})));

export let colorSaveTimer;

export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > .5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

export function hashHue(str) { let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }

export const neutral = (team) => ({ h: hashHue(team.code || "x"), s: 10 });

export function teamHue(team) {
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

// Logo entièrement blanc (G2, GIANTX, SK…) : invisible sur le thème clair, où le CSS le noircit (.logo-blanc).
// px = pixels RGBA ; on ne compte que ceux qui sont franchement opaques.
export function isWhiteLogo(px) {
  let seen = 0, white = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 120) continue;
    seen++;
    if (Math.min(px[i], px[i + 1], px[i + 2]) > 215) white++;
  }
  return seen > 0 && white / seen > .8;
}

const whiteCache = new Map(); // src → booléen
export function markWhiteLogo(img) {
  let white = whiteCache.get(img.src);
  if (white === undefined) {
    white = false;
    try {
      const c = document.createElement("canvas"); c.width = c.height = 24;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 24, 24);
      white = isWhiteLogo(ctx.getImageData(0, 0, 24, 24).data);
    } catch {}
    whiteCache.set(img.src, white);
  }
  img.classList.toggle("logo-blanc", white);
}

// Chaque style décline --ah/--as/--bh/--bs comme il veut (sombre, pastel, néon éteint…).
export function colorize(root) {
  for (const el of $$("[data-match]", root)) {
    const ev = ui.byId.get(el.dataset.match);
    if (!ev) continue;
    ev.teams.forEach((t, i) => teamHue(t).then(({ h, s }) => {
      el.style.setProperty(i ? "--bh" : "--ah", h);
      el.style.setProperty(i ? "--bs" : "--as", s);
    }));
  }
}
