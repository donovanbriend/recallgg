// recall.gg — configuration, état partagé, utilitaires de fichiers et de journal.
import fs from "node:fs";
import path from "node:path";

export const PORT = Number(process.env.PORT || 3005);

export const API = "https://esports-api.lolesports.com/persisted/gw";

// Clé publique embarquée dans le front de lolesports.com (pas un secret), surchargeable par variable d'environnement.
export const API_KEY = process.env.LOLESPORTS_API_KEY || "0TvQnueqKa5mxJntVWt0w4LpLfEkrV1Ta8rQBb9Z";

export const LEAGUES = (process.env.LEAGUES ||
  "worlds,msi,first_stand,ewc_lol,lec,lfl,emea_masters,lck,lpl,lcs,lta_n,lta_s,lta_cross,lcp,cblol-brazil,kespa_cup," +
  // ligues régionales européennes (ERL) et académies : visibles seulement si l'utilisateur les choisit
  "primeleague,les,nlc,rift_legends,lit,hitpoint_masters,roadoflegends,turkiye-sampiyonluk-ligi,lck_challengers_league")
  .split(",").map((s) => s.trim()).filter(Boolean);

export const SCHEDULE_MINUTES = Number(process.env.SCHEDULE_MINUTES || 3);

export const LIVE_SECONDS = Number(process.env.LIVE_SECONDS || 45);

export const HISTORY_DAYS = Number(process.env.HISTORY_DAYS || 10);

export const DATA = path.resolve("data");

export const IMG_DIR = path.join(DATA, "img");

export const LEARNED_FILE = path.join(DATA, "learned-streams.json");

export const LINEUP_FILE = path.join(DATA, "lineups.json");

export const GAMES_FILE = path.join(DATA, "games.json");

export const TIMELINE_DIR = path.join(DATA, "timelines");

export const PRONOS_FILE = path.join(DATA, "pronos.json");

export const PUSH_FILE = path.join(DATA, "push.json");

export const VAPID_FILE = path.join(DATA, "vapid.json");

export const CRAWL_DAYS = Number(process.env.CRAWL_DAYS || 120);

export const ARCHIVE_DIR = path.join(DATA, "archive");

export const IMG_MAX_MB = Number(process.env.IMG_MAX_MB || 300);

fs.mkdirSync(IMG_DIR, { recursive: true });

fs.mkdirSync(TIMELINE_DIR, { recursive: true });

export const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
};

// Écriture atomique : fichier temporaire puis rename. Un arrêt brutal en pleine écriture
// laisse l'ancienne version intacte au lieu d'un JSON tronqué (games.json pèse plusieurs Mo).
export function saveJson(file, data, replacer, space) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, replacer, space));
  fs.renameSync(tmp, file);
}

// Journal : une ligne par événement, « date NIVEAU [tâche] message », compté par tâche pour /status.
export const jobStats = new Map();

export const jobOf = (name) => jobStats.get(name) || jobStats.set(name, { runs: 0, running: false, errors: 0, warnings: 0, streak: 0 }).get(name);

export function log(level, job, msg) {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${job}] ${msg}`;
  if (level === "error" || level === "warn") {
    const j = jobOf(job);
    j[level === "error" ? "errors" : "warnings"]++;
    j.lastError = msg; j.lastErrorAt = Date.now();
    console.error(line);
  } else console.log(line);
}

// Relu à chaque requête : on peut éditer config/*.json sans redémarrer.
export const config = (name) => readJson(path.resolve("config", name), {});

// ---------- API lolesports ----------
export async function api(endpoint, params = {}) {
  const qs = new URLSearchParams({ hl: "fr-FR", ...params });
  const res = await fetch(`${API}/${endpoint}?${qs}`, {
    headers: { "x-api-key": API_KEY },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${endpoint} → HTTP ${res.status}`);
  return (await res.json()).data;
}

// Les premières versions n'enregistraient pas l'id du match : on repart de zéro dans ce cas.
export function loadGames() {
  const g = readJson(GAMES_FILE, { games: {}, done: [] });
  if (Object.values(g.games).some((x) => !x.match)) return { games: {}, done: [] };
  for (const [id, x] of Object.entries(g.games)) x.id = id; // l'id de la game sert de clé ; on le garde aussi dedans
  return g;
}

export const state = {
  leagues: new Map(),      // slug → { id, slug, name, image, region }
  events: new Map(),       // id → event normalisé
  live: new Map(),         // id → { streams, teams } depuis getLive
  learned: readJson(LEARNED_FILE, {}), // slug → { at, streams[] }
  teams: [],              // équipes actives avec effectif (getTeams)
  lastMatch: new Map(),   // "sigle|nom" → { id, league, domestic } : dernier match joué
  lineups: readJson(LINEUP_FILE, {}), // id de match → { sigle: [{ id, name, role }] } (dernière game)
  history: new Map(),     // "sigle|nom" → derniers matchs joués (fiche équipe, forme, face-à-face)
  completed: new Map(),   // id de match → match terminé des ligues suivies (pronos, collecte des games)
  games: loadGames(), // résumé de chaque game : draft, vainqueur, stats joueurs
  pronos: readJson(PRONOS_FILE, { users: {}, picks: {} }),
  push: readJson(PUSH_FILE, { subs: {}, sent: {}, boot: false }),
  champions: { version: null, names: {} }, // Data Dragon : version courante + noms FR
  items: {},             // Data Dragon : id d'objet → { name, full, trinket }
  elo: { ratings: new Map(), played: new Map(), pre: new Map(), acc: null, n: 0 },
  updatedAt: null,
  liveAt: null,
  lastError: null,
};
