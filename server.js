// recall.gg — calendrier des matchs LoL esports.
// Source : API publique de lolesports.com (clé publique embarquée dans leur front).
// Le serveur garde un cache en mémoire du calendrier + des matchs en direct,
// apprend les chaînes de stream de chaque ligue quand elle passe en live,
// et sert le front statique, un proxy d'images et un flux .ics.

import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import webpush from "web-push";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import compression from "compression";

const PORT = Number(process.env.PORT || 3005);
const API = "https://esports-api.lolesports.com/persisted/gw";
const API_KEY = process.env.LOLESPORTS_API_KEY || "0TvQnueqKa5mxJntVWt0w4LpLfEkrV1Ta8rQBb9Z";
const LEAGUES = (process.env.LEAGUES ||
  "worlds,msi,first_stand,ewc_lol,lec,lfl,emea_masters,lck,lpl,lcs,lta_n,lta_s,lta_cross,lcp,cblol-brazil,kespa_cup," +
  // ligues régionales européennes (ERL) et académies : visibles seulement si l'utilisateur les choisit
  "primeleague,les,nlc,rift_legends,lit,hitpoint_masters,roadoflegends,turkiye-sampiyonluk-ligi,lck_challengers_league")
  .split(",").map((s) => s.trim()).filter(Boolean);
const SCHEDULE_MINUTES = Number(process.env.SCHEDULE_MINUTES || 3);
const LIVE_SECONDS = Number(process.env.LIVE_SECONDS || 45);
const HISTORY_DAYS = Number(process.env.HISTORY_DAYS || 10);

const DATA = path.resolve("data");
const IMG_DIR = path.join(DATA, "img");
const LEARNED_FILE = path.join(DATA, "learned-streams.json");
const LINEUP_FILE = path.join(DATA, "lineups.json");
const GAMES_FILE = path.join(DATA, "games.json");
const TIMELINE_DIR = path.join(DATA, "timelines");
const PRONOS_FILE = path.join(DATA, "pronos.json");
const PUSH_FILE = path.join(DATA, "push.json");
const VAPID_FILE = path.join(DATA, "vapid.json");
const CRAWL_DAYS = Number(process.env.CRAWL_DAYS || 120);
const ARCHIVE_DIR = path.join(DATA, "archive");
const IMG_MAX_MB = Number(process.env.IMG_MAX_MB || 300);
fs.mkdirSync(IMG_DIR, { recursive: true });
fs.mkdirSync(TIMELINE_DIR, { recursive: true });

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
};
// Écriture atomique : fichier temporaire puis rename. Un arrêt brutal en pleine écriture
// laisse l'ancienne version intacte au lieu d'un JSON tronqué (games.json pèse plusieurs Mo).
function saveJson(file, data, replacer, space) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, replacer, space));
  fs.renameSync(tmp, file);
}

// Journal : une ligne par événement, « date NIVEAU [tâche] message », compté par tâche pour /status.
const jobStats = new Map(); // nom → { runs, running, lastStart, lastEnd, ms, errors, lastError, lastErrorAt }
const jobOf = (name) => jobStats.get(name) || jobStats.set(name, { runs: 0, running: false, errors: 0, warnings: 0, streak: 0 }).get(name);
function log(level, job, msg) {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${job}] ${msg}`;
  if (level === "error" || level === "warn") {
    const j = jobOf(job);
    j[level === "error" ? "errors" : "warnings"]++;
    j.lastError = msg; j.lastErrorAt = Date.now();
    console.error(line);
  } else console.log(line);
}

// Relu à chaque requête : on peut éditer config/*.json sans redémarrer.
const config = (name) => readJson(path.resolve("config", name), {});

// ---------- API lolesports ----------

async function api(endpoint, params = {}) {
  const qs = new URLSearchParams({ hl: "fr-FR", ...params });
  const res = await fetch(`${API}/${endpoint}?${qs}`, {
    headers: { "x-api-key": API_KEY },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${endpoint} → HTTP ${res.status}`);
  return (await res.json()).data;
}

// Les premières versions n'enregistraient pas l'id du match : on repart de zéro dans ce cas.
function loadGames() {
  const g = readJson(GAMES_FILE, { games: {}, done: [] });
  if (Object.values(g.games).some((x) => !x.match)) return { games: {}, done: [] };
  for (const [id, x] of Object.entries(g.games)) x.id = id; // l'id de la game sert de clé ; on le garde aussi dedans
  return g;
}

const state = {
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

function normTeam(t) {
  return {
    name: t.name,
    code: t.code,
    image: t.image,
    wins: t.result?.gameWins ?? null,
    outcome: t.result?.outcome ?? null,
    record: t.record ? { w: t.record.wins, l: t.record.losses } : null,
  };
}

function normEvent(e) {
  if (e.type !== "match" || !e.match) return null;
  return {
    id: e.match.id || e.id,
    start: e.startTime,
    state: e.state,
    league: e.league.slug,
    block: e.blockName || null,
    bestOf: e.match.strategy?.count ?? null,
    teams: e.match.teams.map(normTeam),
  };
}

async function refreshLeagues() {
  const d = await api("getLeagues");
  for (const l of d.leagues) {
    state.leagues.set(l.slug, { id: l.id, slug: l.slug, name: l.name, image: l.image, region: l.region });
  }
}

// Toutes les équipes d'un coup (~1,5 Mo) : on ne garde que les actives avec un effectif.
async function refreshTeams() {
  const d = await api("getTeams");
  state.teams = d.teams
    .filter((t) => t.status === "active" && t.players?.length)
    .map((t) => ({
      slug: t.slug, name: t.name, code: t.code, image: t.image,
      league: t.homeLeague?.name || null,
      players: t.players.map((p) => ({
        id: p.id,
        name: p.summonerName,
        real: [p.firstName, p.lastName].filter(Boolean).join(" "),
        image: p.image || null,
        role: p.role,
      })),
    }));
}

// L'effectif de l'API mélange titulaires, remplaçants et académie, et la ligue « maison »
// est parfois fausse (KCB rangée en LEC). On regarde donc le dernier match joué par chaque équipe :
// sa ligue (celle, hors tournois internationaux, où elle a le plus joué : KCB passe aussi par
// les EMEA Masters) et les 5 joueurs alignés dans sa dernière game.
const teamKey = (t) => `${t.code}|${t.name}`.toLowerCase();
async function refreshLineups() {
  if (!state.leagues.size) await refreshLeagues();
  const last = new Map();
  const history = new Map();
  const completed = new Map();
  for (const slug of LEAGUES) {
    const league = state.leagues.get(slug);
    if (!league) continue;
    const domestic = league.region !== "INTERNATIONAL";
    let s = (await api("getSchedule", { leagueId: league.id })).schedule;
    const events = [...s.events];
    // Deux pages de plus : de quoi couvrir un split (forme, face-à-face, méta).
    for (let i = 0; i < 2 && s.pages?.older; i++) {
      s = (await api("getSchedule", { leagueId: league.id, pageToken: s.pages.older })).schedule;
      events.push(...s.events);
    }
    for (const e of events) {
      if (e.type !== "match" || e.state !== "completed" || !e.match) continue;
      completed.set(e.match.id, {
        id: e.match.id, start: e.startTime, league: slug, bestOf: e.match.strategy?.count ?? null,
        teams: e.match.teams.map((t) => ({ code: t.code, name: t.name, image: t.image, wins: t.result?.gameWins ?? 0, outcome: t.result?.outcome || null })),
      });
      e.match.teams.forEach((t, i) => {
        const opp = e.match.teams[1 - i];
        const k = teamKey(t);
        if (!history.has(k)) history.set(k, []);
        history.get(k).push({
          id: e.match.id, start: e.startTime, league: slug, block: e.blockName || null,
          wins: t.result?.gameWins ?? 0, oppWins: opp.result?.gameWins ?? 0, outcome: t.result?.outcome || null,
          opponent: { code: opp.code, name: opp.name, image: opp.image },
        });
      });
      for (const t of e.match.teams) {
        const k = teamKey(t), cur = last.get(k) || {};
        if (!cur.at || e.startTime > cur.at) Object.assign(cur, { at: e.startTime, id: e.match.id, code: t.code });
        if (domestic) {
          cur.counts = cur.counts || {};
          // Les matchs des 4 derniers mois comptent triple : une académie promue bascule vite dans sa nouvelle ligue.
          cur.counts[slug] = (cur.counts[slug] || 0) + (Date.now() - Date.parse(e.startTime) < 120 * 86400e3 ? 3 : 1);
          cur.domestic = Object.keys(cur.counts).reduce((a, b) => (cur.counts[b] > cur.counts[a] ? b : a));
        }
        last.set(k, cur);
      }
    }
  }
  // Corrections manuelles : config/team-leagues.json = { "KCB": "lfl", "slug-equipe": "lec" } (sigle ou slug).
  const fix = Object.fromEntries(Object.entries(config("team-leagues.json")).map(([k, v]) => [k.toLowerCase(), v]));
  if (Object.keys(fix).length) {
    const slugByKey = new Map(state.teams.map((t) => [teamKey(t), t.slug]));
    for (const [k, cur] of last) {
      const forced = fix[slugByKey.get(k)] || fix[cur.code?.toLowerCase()];
      if (forced && LEAGUES.includes(forced)) cur.domestic = forced;
    }
  }
  state.lastMatch = last;
  for (const list of history.values()) list.sort((a, b) => b.start.localeCompare(a.start)).splice(40);
  state.history = history;
  state.completed = completed;
  rateAll();

  const wanted = new Set([...last.values()].filter((m) => Date.now() - Date.parse(m.at) < 365 * 86400e3).map((m) => m.id));
  let fetched = 0;
  for (const id of wanted) {
    if (state.lineups[id]) continue;
    try {
      const match = (await api("getEventDetails", { id })).event?.match;
      const game = (match?.games || []).filter((g) => g.state === "completed").at(-1);
      if (!game) continue;
      const r = await fetch(`https://feed.lolesports.com/livestats/v1/window/${game.id}`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) { state.lineups[id] = {}; continue; } // pas de stats pour cette game : on n'insiste pas
      const meta = JSON.parse((await r.text()) || "{}").gameMetadata;
      if (!meta) { state.lineups[id] = {}; continue; }
      const codeById = new Map(match.teams.map((t) => [t.id, t.code]));
      const lineup = {};
      for (const side of [meta.blueTeamMetadata, meta.redTeamMetadata]) {
        const code = codeById.get(side.esportsTeamId);
        if (code) lineup[code] = side.participantMetadata.map((p) => ({ id: p.esportsPlayerId, name: p.summonerName, role: p.role }));
      }
      state.lineups[id] = lineup;
      if (++fetched % 20 === 0) saveJson(LINEUP_FILE, state.lineups);
    } catch (err) {
      log("warn", "lineup", `${id}: ${err.message || err}`);
    }
  }
  // On ne garde que les matchs encore utiles.
  for (const id of Object.keys(state.lineups)) if (!wanted.has(id)) delete state.lineups[id];
  saveJson(LINEUP_FILE, state.lineups);
}

// Titulaires (dernière game) d'un côté, le reste de l'effectif de l'autre.
function splitRoster(team, match) {
  const byRole = (a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role);
  const lineup = match && state.lineups[match.id]?.[match.code];
  if (!lineup?.length) return { players: [...team.players].sort(byRole), bench: [] };
  const used = new Set();
  const players = lineup.map((l) => {
    // Le nom en jeu est préfixé par le sigle (« KC Caliste ») ; l'id joueur suffit d'habitude.
    const bare = l.name.replace(/^\S+\s+/, "").toLowerCase();
    const p = team.players.find((x) => x.id === l.id) || team.players.find((x) => x.name.toLowerCase() === bare);
    if (p) { used.add(p); return { ...p, role: l.role }; }
    return { id: l.id, name: l.name.replace(/^\S+\s+/, ""), real: "", image: null, role: l.role };
  }).sort(byRole);
  return { players, bench: team.players.filter((p) => !used.has(p)).sort(byRole) };
}

async function refreshSchedule() {
  if (!state.leagues.size) await refreshLeagues();
  const ids = LEAGUES.map((s) => state.leagues.get(s)?.id).filter(Boolean);
  const horizon = Date.now() - HISTORY_DAYS * 86400e3;
  const found = new Map();

  const take = (events) => { for (const e of events) { const n = normEvent(e); if (n) found.set(n.id, n); } };

  const first = (await api("getSchedule", { leagueId: ids.join(",") })).schedule;
  take(first.events);

  // La première page est la plus récente ; on remonte jusqu'à l'horizon d'historique.
  let older = first.pages?.older;
  for (let i = 0; older && i < 8; i++) {
    const oldest = Math.min(...[...found.values()].map((e) => Date.parse(e.start)));
    if (oldest < horizon) break;
    const page = (await api("getSchedule", { leagueId: ids.join(","), pageToken: older })).schedule;
    take(page.events);
    older = page.pages?.older;
  }
  // Par sécurité si l'API renvoie une page « au milieu » : on avance aussi.
  let newer = first.pages?.newer;
  for (let i = 0; newer && i < 8; i++) {
    const page = (await api("getSchedule", { leagueId: ids.join(","), pageToken: newer })).schedule;
    take(page.events);
    newer = page.pages?.newer;
  }

  for (const [id, e] of found) if (Date.parse(e.start) < horizon) found.delete(id);
  state.events = found;
  state.updatedAt = new Date().toISOString();
}

async function refreshLive() {
  const d = await api("getLive");
  const live = new Map();
  let learnedChanged = false;
  for (const e of d.schedule.events || []) {
    if (e.type !== "match" || !e.match) continue;
    const streams = (e.streams || []).map((s) => ({ provider: s.provider, channel: s.parameter, locale: s.locale }));
    live.set(e.match.id || e.id, { streams, teams: e.match.teams.map(normTeam), ids: e.match.teams.map((t) => ({ id: t.id, code: t.code })), games: e.match.games || [] });
    if (streams.length) {
      state.learned[e.league.slug] = { at: new Date().toISOString(), streams };
      learnedChanged = true;
    }
  }
  state.live = live;
  state.liveAt = new Date().toISOString();
  if (learnedChanged) saveJson(LEARNED_FILE, state.learned, null, 2);
}

// ---------- stats de game (flux livestats) ----------

const LIVESTATS = "https://feed.lolesports.com/livestats/v1/window";
// Le flux renvoie parfois une réponse vide (game sans stats) : on renvoie null.
async function gameWindow(gameId, startingTime) {
  const qs = startingTime ? `?startingTime=${startingTime}` : "";
  const r = await fetch(`${LIVESTATS}/${gameId}${qs}`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

async function refreshChampions() {
  const versions = await (await fetch("https://ddragon.leagueoflegends.com/api/versions.json", { signal: AbortSignal.timeout(10000) })).json();
  const version = versions[0];
  if (version === state.champions.version) return;
  const d = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/fr_FR/champion.json`, { signal: AbortSignal.timeout(15000) })).json();
  const it = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/fr_FR/item.json`, { signal: AbortSignal.timeout(15000) })).json();
  state.items = Object.fromEntries(Object.entries(it.data).map(([id, x]) => [id, {
    name: x.name, trinket: (x.tags || []).includes("Trinket"),
    full: !x.into?.length && x.gold?.total >= 900 && !(x.tags || []).includes("Consumable") && !(x.tags || []).includes("Trinket"),
  }]));
  // Noms anglais : le wiki désigne les champions par leur nom anglais compacté (« renataglasc », « wukong »).
  const en = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/champion.json`, { signal: AbortSignal.timeout(15000) })).json();
  const keys = Object.fromEntries(Object.values(en.data).flatMap((c) => [[champKey(c.id), c.id], [champKey(c.name), c.id]]));
  state.champions = { version, keys, names: Object.fromEntries(Object.values(d.data).map((c) => [c.id, c.name])) };
}
const champion = (id) => ({
  id,
  name: state.champions.names[id] || id,
  image: state.champions.version ? `https://ddragon.leagueoflegends.com/cdn/${state.champions.version}/img/champion/${id}.png` : null,
});

// Les 5 champions de chaque équipe, indexés par sigle.
function draftOf(meta, codeById) {
  const out = {};
  for (const side of [meta.blueTeamMetadata, meta.redTeamMetadata]) {
    const code = codeById.get(side.esportsTeamId);
    if (code) out[code] = { side: side === meta.blueTeamMetadata ? "blue" : "red", champs: side.participantMetadata.map((p) => ({ ...champion(p.championId), role: p.role })) };
  }
  return out;
}

// Score en direct : on lit la dernière image du flux (décalé d'environ une minute, comme le flux officiel).
const liveCache = new Map(); // id de game → { at, data }
const gameStart = new Map(); // id de game → horodatage de la première image en jeu
async function liveStats(matchId, entry) {
  const game = entry.games.find((g) => g.state === "inProgress");
  if (!game) return null;
  const hit = liveCache.get(game.id);
  if (hit && Date.now() - hit.at < 8000) return hit.data;
  const t = new Date(Date.now() - 60e3);
  t.setUTCSeconds(Math.floor(t.getUTCSeconds() / 10) * 10, 0);
  const w = await gameWindow(game.id, t.toISOString());
  const frame = w?.frames?.at(-1);
  if (!frame) return null;
  if (!gameStart.has(game.id)) {
    const first = await gameWindow(game.id);
    const f0 = first?.frames?.find((f) => f.gameState === "in_game");
    if (f0) gameStart.set(game.id, await spawnTime(game.id, Date.parse(f0.rfc460Timestamp)));
  }
  const codeById = new Map(entry.ids.map((t) => [t.id, t.code]));
  const draft = draftOf(w.gameMetadata, codeById);
  const sideStats = (t) => ({ kills: t.totalKills, gold: t.totalGold, towers: t.towers, inhibitors: t.inhibitors, barons: t.barons, dragons: t.dragons });
  const bySide = { blue: sideStats(frame.blueTeam), red: sideStats(frame.redTeam) };
  const start = gameStart.get(game.id);
  const data = {
    game: game.number,
    state: frame.gameState,
    clock: start ? Math.max(0, Math.round((Date.parse(frame.rfc460Timestamp) - start) / 1000)) : null,
    teams: entry.ids.map((t) => ({ code: t.code, ...(draft[t.code] || {}), ...(draft[t.code] ? bySide[draft[t.code].side] : {}) })),
  };
  liveCache.set(game.id, { at: Date.now(), data });
  return data;
}

// ---------- games terminées : résumé (2 appels au flux : début + état final) ----------

const isoTen = (ms) => { const d = new Date(ms); d.setUTCSeconds(Math.floor(d.getUTCSeconds() / 10) * 10, 0); return d.toISOString(); };
const stripTag = (name) => name.replace(/^\S+\s+/, "");
// Pas de vainqueur par game dans l'API : celui qui a détruit le plus de structures l'emporte (nexus compris).
const sideScore = (t) => [t.inhibitors, t.towers, t.kills, t.gold];
function pickWinner(a, b) {
  const x = sideScore(a), y = sideScore(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 0 : 1;
  return 0;
}

async function summarizeGame(game, match, ctx) {
  const first = await gameWindow(game.id);
  const f0 = first?.frames?.find((f) => f.gameState === "in_game") || first?.frames?.[0];
  if (!f0) return null;
  const start = Date.parse(f0.rfc460Timestamp);
  // Au-delà de la fin, le flux renvoie l'état final ; mais rien pour une heure future.
  const last = await gameWindow(game.id, isoTen(Math.min(start + 3 * 3600e3, Date.now() - 60e3)));
  const fin = last?.frames?.at(-1);
  if (!fin || fin.gameState !== "finished") return null;
  const codeById = new Map(match.teams.map((t) => [t.id, t.code]));
  const meta = first.gameMetadata;
  const sides = [];
  for (const [side, md, fr] of [["blue", meta.blueTeamMetadata, fin.blueTeam], ["red", meta.redTeamMetadata, fin.redTeam]]) {
    const code = codeById.get(md.esportsTeamId);
    if (!code) return null;
    sides.push({
      code, side, kills: fr.totalKills, gold: fr.totalGold, towers: fr.towers, inhibitors: fr.inhibitors, barons: fr.barons, dragons: fr.dragons,
      players: md.participantMetadata.map((p) => {
        const st = fr.participants.find((x) => x.participantId === p.participantId) || {};
        return { id: p.esportsPlayerId, name: stripTag(p.summonerName), role: p.role, champ: p.championId, k: st.kills ?? 0, d: st.deaths ?? 0, a: st.assists ?? 0, cs: st.creepScore ?? 0 };
      }),
    });
  }
  return {
    match: ctx.id, n: game.number, league: ctx.league, start: new Date(start).toISOString(),
    dur: Math.round((Date.parse(fin.rfc460Timestamp) - start) / 1000),
    winner: sides[pickWinner(sides[0], sides[1])].code, teams: sides,
  };
}

// Toutes les 30 min : on résume les games des matchs terminés récents qu'on n'a pas encore vus.
let crawling = false;
async function crawlGames() {
  if (crawling) return;
  crawling = true;
  try {
    const done = new Set(state.games.done);
    const horizon = Date.now() - CRAWL_DAYS * 86400e3;
    const todo = [...state.completed.values()].filter((m) => !done.has(m.id) && Date.parse(m.start) > horizon && Date.now() - Date.parse(m.start) > 2 * 3600e3)
      .sort((a, b) => b.start.localeCompare(a.start));
    let n = 0;
    for (const m of todo) {
      try {
        const match = (await api("getEventDetails", { id: m.id })).event?.match;
        const games = (match?.games || []).filter((g) => g.state === "completed");
        let ok = true;
        for (const g of games) {
          if (state.games.games[g.id]) continue;
          const sum = await summarizeGame(g, match, { id: m.id, league: m.league }).catch(() => null);
          if (sum) state.games.games[g.id] = { id: g.id, ...sum }; else ok = false;
        }
        // Certaines games n'ont jamais de stats (pannes du flux) : on n'insiste pas au-delà de 2 jours.
        if (ok || Date.now() - Date.parse(m.start) > 2 * 86400e3) state.games.done.push(m.id);
      } catch (err) {
        log("warn", "crawl", `${m.id}: ${err.message || err}`);
      }
      if (++n % 15 === 0) saveJson(GAMES_FILE, state.games);
    }
    // Ménage : ce qui sort de la fenêtre part dans data/archive/games-AAAA-MM.json (rien n'est perdu,
    // mais games.json reste léger : il est relu en entier au démarrage et réécrit à chaque passage).
    const old = Object.entries(state.games.games).filter(([, g]) => Date.parse(g.start) < horizon - 30 * 86400e3);
    if (old.length) {
      fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
      const byMonth = new Map();
      for (const [id, g] of old) { const k = g.start.slice(0, 7); (byMonth.get(k) || byMonth.set(k, {}).get(k))[id] = g; }
      for (const [month, games] of byMonth) {
        const file = path.join(ARCHIVE_DIR, `games-${month}.json`);
        saveJson(file, { ...readJson(file, {}), ...games });
      }
      for (const [id] of old) delete state.games.games[id];
      log("info", "crawl", `${old.length} games archivées (${[...byMonth.keys()].join(", ")})`);
    }
    if (state.games.done.length > 6000) state.games.done = state.games.done.slice(-6000);
    saveJson(GAMES_FILE, state.games);
  } finally {
    crawling = false;
  }
}
const allGames = () => Object.values(state.games.games);

// ---------- chronologie d'une game : un point toutes les 30 s, moments clés ----------

const DRAKE = { ocean: "Océan", infernal: "Infernal", mountain: "Montagne", cloud: "Nuage", hextech: "Hextech", chemtech: "Chimtech", elder: "Ancien" };
const TIMELINE_VERSION = 4;

// Le flux passe « in_game » dès l'écran de chargement. Le 0:00 de l'horloge du jeu tombe 4 s après l'apparition
// des golds de départ : mesuré sur la VOD officielle T1–MKOI (Worlds 2026), écart constant à 5:47, 22:24 et 39:26.
const CLOCK_LAG = 4e3;
async function spawnTime(gameId, start) {
  for (let t = start; t <= start + 60e3; t += 10e3) {
    const w = await gameWindow(gameId, isoTen(t)).catch(() => null);
    const f = w?.frames?.find((x) => Date.parse(x.rfc460Timestamp) >= start && x.blueTeam.totalGold > 0);
    if (f) return Date.parse(f.rfc460Timestamp) + CLOCK_LAG;
  }
  return start + 10e3;
}

// Premier instant (à la seconde près) de ]from, to] où pred(image) devient vrai : le flux sert des fenêtres de 10 s.
async function pinpoint(gameId, from, to, pred) {
  for (let t = from; t < to; t += 10e3) {
    const w = await gameWindow(gameId, isoTen(t)).catch(() => null);
    const f = w?.frames?.find((x) => { const ts = Date.parse(x.rfc460Timestamp); return ts > from && ts <= to && pred(x); });
    if (f) return { ts: Date.parse(f.rfc460Timestamp), frame: f };
  }
  return { ts: to, frame: null };
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// Chronologie d'une game : une image toutes les 30 s pour la courbe, puis chaque moment est recalé à la seconde.
// Deux temps par moment : t = horloge du jeu (pauses retirées), at = secondes depuis le début du flux (pour la VOD).
async function buildTimeline(sum) {
  const start = Date.parse(sum.start);
  const end = start + sum.dur * 1000;
  const times = [];
  for (let t = start; t <= end + 10e3; t += 30e3) times.push(t);
  const frames = new Array(times.length);
  await pool(times, 6, async (t, k) => {
    const w = await gameWindow(sum.gameId, isoTen(t)).catch(() => null);
    frames[k] = w?.frames?.[0] || null;
  });
  const spawn = await spawnTime(sum.gameId, start);
  const blue = sum.teams.find((t) => t.side === "blue"), red = sum.teams.find((t) => t.side === "red");
  const S = { blue: "blueTeam", red: "redTeam" };
  const kills = (f) => f.blueTeam.totalKills + f.redTeam.totalKills;
  const towers = (f) => f.blueTeam.towers + f.redTeam.towers;

  // Pauses : entre deux images, les golds ne bougent plus du tout (le revenu passif ne s'arrête jamais en jeu).
  const pauses = [];
  const raw = [];
  let prev = null, prevTs = 0;
  const seen = frames.filter(Boolean).map((f) => ({ f, ts: Date.parse(f.rfc460Timestamp) }));
  for (const { f, ts } of seen) {
    if (prev && ts > spawn) {
      const pb = prev.blueTeam, pr = prev.redTeam, b = f.blueTeam, r = f.redTeam;
      if (pb.totalGold === b.totalGold && pr.totalGold === r.totalGold && prevTs >= spawn) pauses.push([prevTs, ts]);
      const add = (side, label, kind, pred, sideOf) => raw.push({ side, label, kind, from: prevTs, to: ts, pred, sideOf });
      // Le côté se décide sur l'image exacte : à 30 s d'écart, les deux équipes ont parfois déjà marqué.
      if (kills(prev) === 0 && kills(f) > 0) add(b.totalKills ? "blue" : "red", "Premier sang", "kill", (x) => kills(x) > 0, (x) => (x.blueTeam.totalKills ? "blue" : "red"));
      if (towers(prev) === 0 && towers(f) > 0) add(b.towers ? "blue" : "red", "Première tour", "tower", (x) => towers(x) > 0, (x) => (x.blueTeam.towers ? "blue" : "red"));
      for (const [side, cur, old] of [["blue", b, pb], ["red", r, pr]]) {
        cur.dragons.slice(old.dragons.length).forEach((d, j) => {
          const n = old.dragons.length + j + 1;
          add(side, d === "elder" ? "Drake ancestral" : `Drake ${DRAKE[d] || d}`, "dragon", (x) => x[S[side]].dragons.length >= n);
        });
        if (cur.barons > old.barons) add(side, "Nashor", "baron", (x) => x[S[side]].barons > old.barons);
        if (cur.inhibitors > old.inhibitors) add(side, "Inhibiteur", "inhib", (x) => x[S[side]].inhibitors > old.inhibitors);
      }
    }
    prev = f; prevTs = ts;
  }
  // Teamfight : au moins 4 morts en une minute ; on le date à la première mort de l'échange.
  for (let k = 2, skip = 0; k < seen.length; k++) {
    if (skip > 0) { skip--; continue; }
    const back = seen[k - 2], cur = seen[k];
    const kb = cur.f.blueTeam.totalKills - back.f.blueTeam.totalKills, kr = cur.f.redTeam.totalKills - back.f.redTeam.totalKills;
    if (kb + kr < 4) continue;
    const k0 = kills(back.f);
    raw.push({ side: kb >= kr ? "blue" : "red", label: `Teamfight ${Math.max(kb, kr)}–${Math.min(kb, kr)}`, kind: "fight", from: back.ts, to: cur.ts, pred: (x) => kills(x) > k0 });
    skip = 2;
  }
  await pool(raw, 6, async (m) => {
    const { ts, frame } = await pinpoint(sum.gameId, m.from, m.to, m.pred);
    m.ts = ts;
    if (frame && m.sideOf) m.side = m.sideOf(frame);
  });

  const paused = (ts) => pauses.reduce((acc, [a, b]) => acc + Math.max(0, Math.min(ts, b) - a), 0);
  const clock = (ts) => Math.max(0, Math.round((ts - spawn - paused(ts)) / 1000));
  const at = (ts) => Math.max(0, Math.round((ts - start) / 1000));
  const code = (side) => (side === "blue" ? blue.code : red.code);
  const moments = raw.map((m) => ({ t: clock(m.ts), at: at(m.ts), code: code(m.side), side: m.side, label: m.label, kind: m.kind }));
  const winSide = sum.winner === blue.code ? "blue" : "red";
  moments.push({ t: clock(end), at: sum.dur, code: code(winSide), side: winSide, label: "Victoire", kind: "end" });
  moments.sort((a, b) => a.at - b.at);
  const points = seen.filter(({ ts }) => ts >= spawn).map(({ f, ts }) => [clock(ts), f.blueTeam.totalGold, f.redTeam.totalGold, f.blueTeam.totalKills, f.redTeam.totalKills]);
  return { v: TIMELINE_VERSION, gameId: sum.gameId, dur: sum.dur, clockDur: clock(end), paused: Math.round(paused(end) / 1000), blue: blue.code, red: red.code, points, moments };
}

// ---------- notifications (Web Push) ----------

let vapid = readJson(VAPID_FILE, null);
if (!vapid) { vapid = webpush.generateVAPIDKeys(); saveJson(VAPID_FILE, vapid); }
webpush.setVapidDetails("https://recall.miraki.fr", vapid.publicKey, vapid.privateKey);
const savePush = () => saveJson(PUSH_FILE, state.push);

// Pastille de l'icône : nombre de matchs en direct des équipes suivies.
const liveFor = (favs) => [...state.events.values()].filter((e) => state.live.has(e.id) && e.teams.some((t) => favs.includes(t.code))).length;

// Un abonné veut un match si une équipe suivie (non coupée) y joue, ou si sa ligue est suivie en entier.
function wantsMatch(s, ev) {
  const muted = s.muted || [];
  return ev.teams.some((t) => s.favs.includes(t.code) && !muted.includes(t.code)) || (s.leagues || []).includes(ev.league);
}
// Semaine ISO (clé du récap du lundi).
const isoWeek = (d) => { const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const day = x.getUTCDay() || 7; x.setUTCDate(x.getUTCDate() + 4 - day); const y = new Date(Date.UTC(x.getUTCFullYear(), 0, 1)); return `${x.getUTCFullYear()}-W${Math.ceil(((x - y) / 86400e3 + 1) / 7)}`; };
// Récap du lundi : résultats de la semaine passée pour les équipes / ligues de l'abonné.
function digestFor(s) {
  const since = Date.now() - 7 * 86400e3;
  const list = [...state.completed.values(), ...[...state.events.values()].filter((e) => e.state === "completed")]
    .filter((m, i, all) => Date.parse(m.start) > since && all.findIndex((x) => x.id === m.id) === i && wantsMatch(s, m))
    .sort((a, b) => a.start.localeCompare(b.start));
  if (!list.length) return null;
  const line = (m) => `${m.teams[0].code} ${m.teams[0].wins ?? 0}–${m.teams[1].wins ?? 0} ${m.teams[1].code}`;
  const up = [...state.events.values()].filter((e) => e.state === "unstarted" && wantsMatch(s, e) && Date.parse(e.start) - Date.now() < 7 * 86400e3).length;
  return {
    title: `Ta semaine LoL : ${list.length} match${list.length > 1 ? "s" : ""}`,
    body: `${list.slice(-6).map(line).join(" · ")}${up ? ` — ${up} à venir cette semaine` : ""}`,
    safe: `${list.length} match${list.length > 1 ? "s" : ""} joué${list.length > 1 ? "s" : ""} cette semaine, ${up} à venir. Résultats masqués (Sans spoil).`,
  };
}
async function notifyAll() {
  const jobs = [];
  const now = Date.now();
  for (const raw of state.events.values()) {
    const ev = publicEvent(raw);
    if (ev.teams.some((t) => !t.code || t.code === "TBD")) continue;
    const [a, b] = ev.teams;
    const league = state.leagues.get(ev.league)?.name || ev.league;
    const until = Date.parse(ev.start) - now;
    const main = ev.streams.list.find((x) => x.kind === "official");
    const p = odds(raw);
    const close = p != null && Math.abs(p - 50) <= 8 ? " · match serré" : "";
    if (ev.state === "unstarted" && until <= 15 * 60e3 && until > -10 * 60e3) {
      const body = `${league}${ev.bestOf ? " · BO" + ev.bestOf : ""}${main ? " · sur " + main.label : ""}${close}`;
      jobs.push({ key: `before:${ev.id}`, kind: "before", ev, title: `${a.code} – ${b.code} dans ${Math.max(1, Math.round(until / 60e3))} min`, body, safe: body });
    }
    // Rappel de prono, une heure avant, seulement à ceux qui n'ont pas encore choisi.
    if (ev.state === "unstarted" && until <= 65 * 60e3 && until > 40 * 60e3) {
      jobs.push({ key: `prono:${ev.id}`, kind: "prono", ev, title: `Prono : ${a.code} – ${b.code} dans 1 h`, body: `Tu n'as pas encore pronostiqué ce match (${league}).`, safe: `Tu n'as pas encore pronostiqué ce match (${league}).`, url: "/pronos",
        skip: (s) => !s.prono || !!state.pronos.picks[ev.id]?.[s.prono] });
    }
    if (ev.state === "inProgress" && ev.currentGame) {
      jobs.push({ key: `game:${ev.id}:${ev.currentGame}`, kind: "games", ev, title: `Game ${ev.currentGame} : ${a.code} – ${b.code}`,
        body: ev.currentGame > 1 ? `Série ${a.wins ?? 0}–${b.wins ?? 0} · ${league}` : `C'est parti · ${league}`, safe: `C'est parti · ${league}` });
    }
    if (ev.state === "completed" && now - Date.parse(ev.start) < 12 * 3600e3) {
      jobs.push({ key: `end:${ev.id}`, kind: "end", ev, title: `${a.code} ${a.wins ?? 0}–${b.wins ?? 0} ${b.code}`, body: `Terminé · ${league}`,
        safeTitle: `${a.code} – ${b.code} terminé`, safe: `Résultat masqué (Sans spoil) · ${league}` });
    }
  }
  // Récap du lundi, à partir de 10 h (heure de Paris, TZ du conteneur).
  const d = new Date(now);
  if (d.getDay() === 1 && d.getHours() >= 10) jobs.push({ key: `digest:${isoWeek(d)}`, kind: "digest", personal: digestFor, url: "/#resultats" });
  // Premier passage : on considère tout l'existant comme déjà envoyé (pas de rafale au démarrage).
  if (!state.push.boot) { for (const j of jobs) state.push.sent[j.key] = now; state.push.boot = true; savePush(); return; }
  let changed = false;
  for (const j of jobs) {
    if (state.push.sent[j.key]) continue;
    state.push.sent[j.key] = now; changed = true;
    for (const [endpoint, s] of Object.entries(state.push.subs)) {
      if (!s.opts?.[j.kind]) continue;
      if (j.ev && !wantsMatch(s, j.ev)) continue;
      if (j.skip?.(s)) continue;
      const msg = j.personal ? j.personal(s) : j;
      if (!msg) continue;
      const payload = JSON.stringify({ title: s.spoil && msg.safeTitle ? msg.safeTitle : msg.title, body: s.spoil ? msg.safe : msg.body, tag: j.key, url: j.url || (j.ev ? `/m/${j.ev.id}` : "/#a-venir"), badge: liveFor(s.favs) });
      webpush.sendNotification(s.sub, payload, { TTL: 900 }).catch((err) => {
        if (err.statusCode === 404 || err.statusCode === 410) { delete state.push.subs[endpoint]; savePush(); }
        else log("warn", "push", `${err.statusCode || err.message}`);
      });
    }
  }
  for (const [k, at] of Object.entries(state.push.sent)) if (now - at > 8 * 86400e3) { delete state.push.sent[k]; changed = true; }
  if (changed) savePush();
}

// ---------- streams ----------

function streamUrl(provider, channel) {
  switch (provider) {
    case "twitch": return `https://www.twitch.tv/${channel}`;
    case "youtube": return /^[\w-]{11}$/.test(channel)
      ? `https://www.youtube.com/watch?v=${channel}`
      : `https://www.youtube.com/${channel.startsWith("@") ? channel : "@" + channel}/live`;
    case "kick": return `https://kick.com/${channel}`;
    case "afreecatv": return `https://play.sooplive.co.kr/${channel}`;
    default: return null;
  }
}

const KNOWN = { otplol_: "OTP LoL", riotgames: "Riot Games", lec: "LEC", lck: "LCK", lpl: "LPL", lcs: "LCS", kamet0: "Kameto" };
function streamLabel(s) {
  if (s.label) return s.label;
  if (s.provider === "youtube") return /^[\w-]{11}$/.test(s.channel) ? "YouTube" : s.channel.replace(/^@/, "");
  const name = KNOWN[s.channel.toLowerCase()] || s.channel;
  return s.provider === "kick" ? `Kick · ${name}` : s.provider === "afreecatv" ? "SOOP" : name;
}

const LOCALE_RANK = ["fr-FR", "en-US", "en-GB"];
const PROVIDER_RANK = ["twitch", "youtube", "kick", "afreecatv"];
const rank = (list, v) => { const i = list.indexOf(v); return i === -1 ? 99 : i; };

function streamsFor(ev) {
  const live = state.live.get(ev.id);
  const defaults = config("streams.json");
  let official;
  let source;
  // Les chaînes vues pendant le dernier live de la ligue sont la meilleure prédiction ;
  // au-delà de 60 jours (changement de saison), on retombe sur config/streams.json.
  const learned = state.learned[ev.league];
  const learnedFresh = learned && Date.now() - Date.parse(learned.at) < 60 * 86400e3;
  if (live?.streams.length) { official = live.streams; source = "live"; }
  else if (learnedFresh) { official = learned.streams; source = "learned"; }
  else if (defaults[ev.league]) { official = defaults[ev.league]; source = "default"; }
  else { official = defaults._default || []; source = "default"; }

  const seen = new Set();
  const out = [];
  for (const s of official) {
    const url = streamUrl(s.provider, s.channel);
    const key = `${s.provider}:${s.channel}`;
    if (!url || seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: "official", provider: s.provider, channel: s.channel, locale: s.locale, label: streamLabel(s), url });
  }
  out.sort((a, b) => rank(LOCALE_RANK, a.locale) - rank(LOCALE_RANK, b.locale) || rank(PROVIDER_RANK, a.provider) - rank(PROVIDER_RANK, b.provider));

  const codes = ev.teams.map((t) => t.code);
  for (const c of config("costreams.json").costreams || []) {
    const hitTeam = c.teams?.some((t) => codes.includes(t));
    const hitLeague = c.leagues?.includes(ev.league);
    if (!hitTeam && !hitLeague) continue;
    const url = streamUrl(c.provider || "twitch", c.channel);
    if (url) out.unshift({ kind: "costream", provider: c.provider || "twitch", channel: c.channel, locale: c.locale || "fr-FR", label: c.name, url });
  }
  out.push({ kind: "site", provider: "lolesports", channel: "lolesports.com", locale: null, label: "lolesports.com", url: `https://lolesports.com/fr-FR/live/${ev.league}` });
  return { source, list: out };
}

function publicEvent(ev) {
  const live = state.live.get(ev.id);
  const teams = live ? ev.teams.map((t, i) => ({ ...t, wins: live.teams[i]?.wins ?? t.wins })) : ev.teams;
  const state_ = live ? "inProgress" : ev.state;
  const currentGame = live ? (live.games.find((g) => g.state === "inProgress")?.number ?? null) : null;
  return { ...ev, teams, state: state_, currentGame, streams: streamsFor(ev) };
}

// Forme (5 derniers matchs) et face-à-face sur 12 mois, pour les matchs à venir.
function context(ev) {
  if (ev.teams.some((t) => !t.code || t.code === "TBD")) return {};
  const [a, b] = ev.teams;
  const hist = (t) => (state.history.get(teamKey(t)) || []).filter((m) => m.start < ev.start);
  const form = ev.teams.map((t) => hist(t).slice(0, 5).map((m) => (m.outcome === "win" ? "W" : "L")));
  const yearAgo = new Date(Date.parse(ev.start) - 365 * 86400e3).toISOString();
  const meetings = hist(a).filter((m) => m.start > yearAgo && m.opponent.code === b.code && m.opponent.name.toLowerCase() === b.name.toLowerCase());
  const h2h = meetings.length ? { a: meetings.filter((m) => m.outcome === "win").length, b: meetings.filter((m) => m.outcome === "loss").length } : null;
  return { form, h2h };
}

// ---------- serveur ----------

const app = express();
app.disable("x-powered-by");
app.use(compression());
app.use(express.json({ limit: "8kb" }));
// Seul Nginx Proxy Manager (réseau docker proxy-net) peut annoncer l'IP du visiteur.
app.set("trust proxy", "172.18.0.0/16");
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src https://player.twitch.tv https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (req.secure) res.set("Strict-Transport-Security", "max-age=31536000");
  next();
});

// Limites de débit par IP (fenêtre d'une minute), en mémoire. Les routes « lourdes » déclenchent des dizaines
// d'appels au flux lolesports quand la game n'a jamais été analysée.
const hits = new Map(); // "groupe|ip" → { n, at }
function limit(group, perMinute) {
  return (req, res, next) => {
    const k = `${group}|${req.ip}`, now = Date.now();
    const h = hits.get(k);
    if (!h || now - h.at > 60e3) hits.set(k, { n: 1, at: now });
    else if (++h.n > perMinute) return res.status(429).set("Retry-After", "30").json({ error: "Trop de requêtes, réessaie dans une minute" });
    next();
  };
}
setInterval(() => { for (const [k, h] of hits) if (Date.now() - h.at > 60e3) hits.delete(k); }, 5 * 60e3);
app.use(["/api/timeline", "/api/preview", "/go/vod"], limit("heavy", 30));
app.use(["/api/profile", "/api/search", "/api/players", "/api/stats", "/api/champion", "/api/live/", "/og"], limit("mid", 120));
app.use(["/api/pronos", "/api/push"], limit("write", 30));
app.use("/img", limit("img", 600));

// API : le navigateur revalide toujours (ETag → 304 si rien n'a changé) au lieu de deviner une durée de cache.
app.use("/api", (req, res, next) => { res.set("Cache-Control", "no-cache"); next(); });

// Toutes les ligues suivies par le serveur, par groupe, pour l'écran « Choisis tes ligues ».
app.get("/api/leagues", (req, res) => {
  const all = LEAGUES.map((s) => state.leagues.get(s)).filter(Boolean);
  const group = (l) => (INTL.includes(l.slug) ? "international" : MAJOR.includes(l.slug) ? "major" : "regional");
  res.json({ leagues: all.map(({ slug, name, image, region }) => ({ slug, name, image, region, group: group({ slug }), default: MAJOR.includes(slug) })) });
});
app.get("/api/schedule", (req, res) => {
  const events = [...state.events.values()]
    .sort((a, b) => a.start.localeCompare(b.start))
    .map(publicEvent)
    .map((ev) => (ev.state === "completed" ? ev : { ...ev, ...context(ev), odds: odds(ev) }));
  const leagues = LEAGUES.map((s) => state.leagues.get(s)).filter(Boolean)
    .filter((l) => events.some((e) => e.league === l.slug));
  // ?v=2 : les listes de streams (identiques pour tous les matchs d'une ligue, ~4 Ko chacune) sont envoyées
  // une seule fois dans streamSets ; chaque match n'en garde que l'indice. Sans v=2 : ancien format (vieux onglets ouverts).
  if (req.query.v === "2") {
    const sets = [], index = new Map();
    for (const ev of events) {
      const key = JSON.stringify(ev.streams.list);
      if (!index.has(key)) { index.set(key, sets.length); sets.push(ev.streams.list); }
      ev.streams = { ...ev.streams, list: undefined, set: index.get(key) };
    }
    return res.json({ updatedAt: state.updatedAt, liveAt: state.liveAt, error: state.lastError, leagues, events, streamSets: sets });
  }
  res.json({ updatedAt: state.updatedAt, liveAt: state.liveAt, error: state.lastError, leagues, events });
});

// VODs d'un match terminé, à la demande.
const detailCache = new Map();
app.get("/api/event/:id", async (req, res) => {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return res.status(400).json({ error: "id invalide" });
  const hit = detailCache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60e3) return res.json(hit.data);
  try {
    const d = await api("getEventDetails", { id });
    const codeById = new Map((d.event?.match?.teams || []).map((t) => [t.id, t.code]));
    const games = await Promise.all((d.event?.match?.games || []).map(async (g) => ({
      id: g.id,
      steps: draftSteps(state.games.games[g.id]),
      draft: g.state === "completed" ? await gameWindow(g.id).then((w) => (w ? draftOf(w.gameMetadata, codeById) : null)).catch(() => null) : null,
      number: g.number,
      state: g.state,
      vods: (g.vods || []).map((v) => {
        const t = Math.floor((v.startMillis || 0) / 1000);
        const url = v.provider === "youtube" ? `https://www.youtube.com/watch?v=${v.parameter}${t ? `&t=${t}s` : ""}`
          : v.provider === "twitch" ? `https://www.twitch.tv/videos/${v.parameter}${t ? `?t=${t}s` : ""}`
          : null;
        return { provider: v.provider, locale: v.locale, url, param: v.parameter, start: t, end: v.endMillis ? Math.floor(v.endMillis / 1000) : null };
      }).filter((v) => v.url)
        .sort((a, b) => rank(LOCALE_RANK, a.locale) - rank(LOCALE_RANK, b.locale) || rank(PROVIDER_RANK, a.provider) - rank(PROVIDER_RANK, b.provider)),
    })));
    const data = { id, games };
    detailCache.set(id, { at: Date.now(), data });
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

// Proxy d'images (logos) : même origine → le front peut lire les pixels pour extraire les couleurs d'équipe.
const IMG_HOSTS = ["static.lolesports.com", "am-a.akamaihd.net", "lolstatic-a.akamaihd.net", "ddragon.leagueoflegends.com"];
// Le CDN sert la moitié des logos en « binary/octet-stream » : on reconnaît le format aux premiers octets.
function sniff(buf, declared) {
  if (declared?.startsWith("image/")) return declared;
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (/^\s*<(\?xml|svg)/.test(buf.subarray(0, 100).toString())) return "image/svg+xml";
  return "image/png";
}
async function fetchImage(raw) {
  const u = new URL(String(raw).replace(/^http:/, "https:"));
  if (!IMG_HOSTS.includes(u.hostname)) throw Object.assign(new Error("hôte refusé"), { status: 403 });
  const file = path.join(IMG_DIR, crypto.createHash("sha1").update(u.href).digest("hex"));
  if (fs.existsSync(file)) { const buf = fs.readFileSync(file); touch(file); return { buf, type: sniff(buf, readJson(file + ".json", {}).type) }; }
  const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw Object.assign(new Error("image introuvable"), { status: r.status });
  const buf = Buffer.from(await r.arrayBuffer());
  const type = sniff(buf, r.headers.get("content-type"));
  fs.writeFileSync(file, buf);
  fs.writeFileSync(file + ".json", JSON.stringify({ type }));
  return { buf, type };
}
// Le front reçoit des vignettes WebP à la bonne taille (les photos d'origine pèsent jusqu'à 2 Mo).
// Le SVG est rastérisé au passage : on ne sert jamais de SVG tiers depuis notre domaine.
const IMG_WIDTHS = [64, 160, 320, 512];
const resizing = new Map();
app.get("/img", async (req, res) => {
  try {
    const want = Number(req.query.w) || 160;
    const w = IMG_WIDTHS.find((x) => x >= want) || IMG_WIDTHS.at(-1);
    const u = new URL(String(req.query.u || "").replace(/^http:/, "https:"));
    if (!IMG_HOSTS.includes(u.hostname)) return res.sendStatus(403);
    const file = path.join(IMG_DIR, `${crypto.createHash("sha1").update(u.href).digest("hex")}.w${w}.webp`);
    let out;
    if (fs.existsSync(file)) { out = fs.readFileSync(file); touch(file); }
    else {
      if (!resizing.has(file)) {
        resizing.set(file, (async () => {
          const { buf } = await fetchImage(u.href);
          const webp = await sharp(buf, { density: 200 }).resize({ width: w, height: w, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
          fs.writeFileSync(file, webp);
          return webp;
        })().finally(() => resizing.delete(file)));
      }
      out = await resizing.get(file);
    }
    res.set({ "Cache-Control": "public, max-age=2592000, immutable", "Content-Security-Policy": "default-src 'none'; sandbox" }).type("image/webp").send(out);
  } catch (err) {
    res.sendStatus(err.status || (err instanceof TypeError ? 400 : 502));
  }
});
// Date d'accès = date de modification : la purge garde ce qui sert encore.
const touch = (file) => { try { const now = new Date(); fs.utimesSync(file, now, now); } catch {} };
// Ménage du cache disque : on oublie ce qui n'a pas servi depuis 30 jours, et les originaux trop lourds
// (photos de joueurs en 2000 px) sont ramenés à 1024 px : ils ne servent plus qu'aux images de partage.
async function purgeImages() {
  let freed = 0;
  for (const f of fs.readdirSync(IMG_DIR)) {
    const file = path.join(IMG_DIR, f);
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs > 30 * 86400e3) { fs.rmSync(file, { force: true }); fs.rmSync(file + ".json", { force: true }); freed += st.size; continue; }
    if (f.includes(".") || st.size < 400e3) continue;
    try {
      const png = await sharp(fs.readFileSync(file)).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).png({ compressionLevel: 9, palette: true }).toBuffer();
      if (png.length < st.size) { fs.writeFileSync(file, png); fs.writeFileSync(file + ".json", JSON.stringify({ type: "image/png" })); freed += st.size - png.length; }
    } catch {}
  }
  // Plafond : au-delà de IMG_MAX_MB, on supprime les moins récemment servies jusqu'à 80 % du plafond.
  const files = fs.readdirSync(IMG_DIR).filter((f) => !f.endsWith(".json")).map((f) => { const st = fs.statSync(path.join(IMG_DIR, f)); return { f, size: st.size, at: st.mtimeMs }; });
  let total = files.reduce((n, x) => n + x.size, 0);
  if (total > IMG_MAX_MB * 1e6) {
    for (const x of files.sort((a, b) => a.at - b.at)) {
      if (total <= IMG_MAX_MB * 0.8e6) break;
      fs.rmSync(path.join(IMG_DIR, x.f), { force: true }); fs.rmSync(path.join(IMG_DIR, x.f + ".json"), { force: true });
      total -= x.size; freed += x.size;
    }
  }
  if (freed > 1e6) log("info", "images", `${Math.round(freed / 1e6)} Mo libérés`);
}

// Abonnement agenda : /calendar.ics?leagues=lec,lfl&teams=KC,G2
app.get("/calendar.ics", (req, res) => {
  const leagues = String(req.query.leagues || "").split(",").filter(Boolean);
  const teams = String(req.query.teams || "").toUpperCase().split(",").filter(Boolean);
  const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const esc = (s) => String(s).replace(/[\\;,]/g, (m) => "\\" + m).replace(/\n/g, "\\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//recall.gg//lol-calendar//FR", "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:recall.gg — matchs LoL", "X-PUBLISHED-TTL:PT1H", "REFRESH-INTERVAL;VALUE=DURATION:PT1H"];
  for (const ev of state.events.values()) {
    if (leagues.length && !leagues.includes(ev.league)) continue;
    if (teams.length && !ev.teams.some((t) => teams.includes(t.code))) continue;
    const league = state.leagues.get(ev.league)?.name || ev.league;
    const hours = ev.bestOf >= 5 ? 4 : ev.bestOf >= 3 ? 2.5 : 1;
    const end = Date.parse(ev.start) + hours * 3600e3;
    const s = streamsFor(ev).list.filter((x) => x.kind !== "site").slice(0, 3).map((x) => `${x.label} — ${x.url}`).join("\n");
    lines.push("BEGIN:VEVENT", `UID:${ev.id}@recall.gg`, `DTSTAMP:${stamp(Date.now())}`,
      `DTSTART:${stamp(ev.start)}`, `DTEND:${stamp(end)}`,
      `SUMMARY:${esc(`${ev.teams[0].code} vs ${ev.teams[1].code} · ${league}`)}`,
      `DESCRIPTION:${esc(`${league}${ev.block ? " — " + ev.block : ""}${ev.bestOf ? " · BO" + ev.bestOf : ""}\n\n${s}`)}`,
      `URL:https://lolesports.com/fr-FR/live/${ev.league}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  res.type("text/calendar; charset=utf-8").send(lines.join("\r\n"));
});

// Équipes : celles qui jouent dans la fenêtre du calendrier, puis celles des ligues suivies.
const ROLE_ORDER = ["top", "jungle", "mid", "bottom", "support", "none"];
app.get("/api/teams", (req, res) => {
  const leagueByName = new Map();
  for (const slug of LEAGUES) { const l = state.leagues.get(slug); if (l) leagueByName.set(l.name, l.slug); }
  // Les sigles se répètent (HLE / HLE Challengers…) : on rapproche par sigle + nom exact.
  const byKey = new Map(state.teams.map((t) => [`${t.code}|${t.name}`.toLowerCase(), t]));
  const playing = new Map(); // slug → ligues où l'équipe a un match
  for (const ev of state.events.values()) {
    for (const t of ev.teams) {
      const team = byKey.get(`${t.code}|${t.name}`.toLowerCase());
      if (!team) continue;
      if (!playing.has(team.slug)) playing.set(team.slug, new Set());
      playing.get(team.slug).add(ev.league);
    }
  }
  const teams = state.teams
    // L'API garde « actives » de vieilles équipes avec 1-2 joueurs fantômes : on exige un effectif complet.
    .map((t) => {
      const match = state.lastMatch.get(teamKey(t));
      const home = match?.domestic || leagueByName.get(t.league) || null;
      return { ...t, match, home, league: home ? state.leagues.get(home)?.name || t.league : t.league };
    })
    .filter((t) => playing.has(t.slug) || (t.home && t.players.length >= 5))
    .map(({ match, home, ...t }) => ({
      ...t,
      homeLeague: home,
      playingIn: [...(playing.get(t.slug) || [])],
      ...splitRoster(t, match),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
  const leagues = LEAGUES.map((slug) => state.leagues.get(slug)).filter(Boolean).map(({ slug, name, image }) => ({ slug, name, image }));
  res.json({ leagues, teams });
});

// Stats des games en cours, par match.
app.get("/api/live", async (req, res) => {
  const out = {};
  await Promise.all([...state.live].map(async ([id, entry]) => {
    try { const d = await liveStats(id, entry); if (d) out[id] = d; }
    catch (err) { log("warn", "live", `${id}: ${err.message || err}`); }
  }));
  res.set("Cache-Control", "no-store").json(out);
});

// Classements : tournoi en cours (ou le dernier commencé) d'une ligue.
const standingsCache = new Map();
const tournamentLabel = (slug, league) => {
  const rest = slug.replace(new RegExp(`^${league.replace(/[-_]/g, "[-_]")}[-_]?`), "").replace(/[-_]+/g, " ").trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : slug;
};
async function currentTournament(slug) {
  const league = state.leagues.get(slug);
  if (!league) return null;
  const d = await api("getTournamentsForLeague", { leagueId: league.id });
  const today = new Date().toISOString().slice(0, 10);
  const list = (d.leagues?.[0]?.tournaments || []).filter((t) => t.startDate <= today).sort((a, b) => b.startDate.localeCompare(a.startDate));
  const t = list[0];
  return t ? { id: t.id, slug: t.slug, label: tournamentLabel(t.slug, slug), start: t.startDate, end: t.endDate, ongoing: t.endDate >= today } : null;
}
const pubTeam = (t) => ({ code: t.code, name: t.name, image: t.image });

// Arbre du système suisse : les matchs arrivent dans l'ordre chronologique (ids croissants). On rejoue les
// résultats pour savoir dans quel groupe de bilan (1-0, 0-1, 2-1…) se jouait chaque match, ronde par ronde.
function swissTree(matches) {
  const rec = new Map(), team = new Map(), busy = new Set();
  const get = (code) => rec.get(code) || { w: 0, l: 0 };
  const rounds = [];
  const pool = (r, w, l) => {
    const round = (rounds[r] ||= { n: r + 1, pools: [] });
    let p = round.pools.find((x) => x.w === w && x.l === l);
    if (!p) round.pools.push((p = { w, l, matches: [], waiting: [] }));
    return p;
  };
  const sorted = [...matches].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  for (const m of sorted) {
    if (m.teams.some((t) => !t.code || t.code === "TBD")) continue;
    for (const t of m.teams) team.set(t.code, pubTeam(t));
    const r0 = get(m.teams[0].code);
    pool(r0.w + r0.l, r0.w, r0.l).matches.push({ id: m.id, state: m.state, teams: m.teams.map((t) => ({ code: t.code, image: t.image, wins: t.wins, outcome: t.outcome })) });
    if (m.state === "completed") for (const t of m.teams) { const x = { ...get(t.code) }; if (t.outcome === "win") x.w++; else x.l++; rec.set(t.code, x); }
    else for (const t of m.teams) busy.add(t.code);
  }
  // Équipes encore en lice dont l'adversaire n'est pas connu : elles attendent dans leur groupe.
  for (const [code, x] of rec) if (x.w < 3 && x.l < 3 && !busy.has(code)) pool(x.w + x.l, x.w, x.l).waiting.push(team.get(code));
  for (const r of rounds) r?.pools.sort((a, b) => b.w - a.w);
  const out = (pred) => [...rec].filter(([, x]) => pred(x)).map(([code, x]) => ({ ...team.get(code), w: x.w, l: x.l })).sort((a, b) => b.w - a.w || a.l - b.l);
  return { tree: rounds.filter(Boolean), qualified: out((x) => x.w >= 3), eliminated: out((x) => x.l >= 3).sort((a, b) => b.w - a.w) };
}
function stageView(stage) {
  const sections = stage.sections.map((sec) => {
    const matches = sec.matches.map((m) => ({
      id: m.id, state: m.state, previous: m.previousMatchIds || [],
      teams: m.teams.map((t) => ({ ...pubTeam(t), wins: t.result?.gameWins ?? null, outcome: t.result?.outcome || null })),
    }));
    if (sec.rankings?.length) {
      // Matchs restants avec la probabilité du modèle : le front simule la fin de saison (et les « et si… »).
      const remaining = matches.filter((m) => m.state !== "completed" && m.teams.every((t) => t.code && t.code !== "TBD")).map((m) => {
        const bestOf = state.events.get(m.id)?.bestOf || 1;
        const p = odds({ teams: m.teams, bestOf });
        return { id: m.id, a: m.teams[0].code, b: m.teams[1].code, p: p ?? 50, start: state.events.get(m.id)?.start || null };
      });
      return { name: sec.name, kind: "table", rows: sec.rankings.flatMap((r) => r.teams.map((t) => ({ rank: r.ordinal, ...pubTeam(t), w: t.record?.wins ?? 0, l: t.record?.losses ?? 0 }))), remaining };
    }
    if (/swiss|suisse/i.test(stage.slug + stage.name)) {
      // Pas de classement fourni pour le suisse : on compte victoires et défaites.
      const rec = new Map();
      for (const m of matches) for (const t of m.teams) {
        if (t.code === "TBD") continue;
        const r = rec.get(t.code) || { ...t, w: 0, l: 0 };
        if (t.outcome === "win") r.w++; else if (t.outcome === "loss") r.l++;
        rec.set(t.code, r);
      }
      const rows = [...rec.values()].map(({ wins, outcome, ...t }) => ({ ...t, status: t.w >= 3 ? "qualified" : t.l >= 3 ? "out" : null }))
        .sort((a, b) => b.w - a.w || a.l - b.l || a.code.localeCompare(b.code));
      let rank = 0, prev = "";
      for (const [i, r] of rows.entries()) { const k = `${r.w}-${r.l}`; if (k !== prev) { rank = i + 1; prev = k; } r.rank = rank; }
      return { name: sec.name, kind: "swiss", rows, ...swissTree(matches) };
    }
    // Tableau final : chaque match est placé au tour qui suit ses matchs d'origine.
    const round = new Map();
    const depth = (m) => {
      if (round.has(m.id)) return round.get(m.id);
      round.set(m.id, 0);
      const prev = m.previous.map((id) => matches.find((x) => x.id === id)).filter(Boolean);
      const r = prev.length ? 1 + Math.max(...prev.map(depth)) : 0;
      round.set(m.id, r);
      return r;
    };
    const rounds = [];
    for (const m of matches) { const r = depth(m); (rounds[r] ||= []).push(m); }
    return { name: sec.name, kind: "bracket", rounds: rounds.filter(Boolean).map((ms) => ms.map(({ previous, ...m }) => m)) };
  });
  return { name: stage.name, slug: stage.slug, sections };
}
app.get("/api/standings", async (req, res) => {
  const leagues = LEAGUES.map((slug) => state.leagues.get(slug)).filter(Boolean).map(({ slug, name, image }) => ({ slug, name, image }));
  const slug = LEAGUES.includes(req.query.league) ? req.query.league : null;
  if (!slug) return res.json({ leagues });
  const hit = standingsCache.get(slug);
  if (hit && Date.now() - hit.at < 5 * 60e3) return res.json({ leagues, ...hit.data });
  try {
    const tournament = await currentTournament(slug);
    let stages = [];
    if (tournament) {
      const d = await api("getStandings", { tournamentId: tournament.id });
      stages = (d.standings?.[0]?.stages || []).map(stageView).filter((st) => st.sections.some((s) => s.rows?.length || s.rounds?.length));
    }
    const data = { league: slug, tournament, stages };
    standingsCache.set(slug, { at: Date.now(), data });
    res.json({ leagues, ...data });
  } catch (err) {
    res.status(502).json({ leagues, error: String(err.message || err) });
  }
});

// Fiche équipe : derniers résultats (toutes ligues suivies) ; les prochains matchs viennent du calendrier.
app.get("/api/team/:slug", (req, res) => {
  const team = state.teams.find((t) => t.slug === req.params.slug);
  if (!team) return res.status(404).json({ error: "équipe inconnue" });
  res.json({ slug: team.slug, results: (state.history.get(teamKey(team)) || []).slice(0, 8) });
});

// Chronologie d'une game terminée (golds, moments clés). Mise en cache disque : une game finie ne change plus.
const timelineJobs = new Map();
app.get("/api/timeline", async (req, res) => {
  const { match, game } = req.query;
  if (!/^\d+$/.test(match || "") || !/^\d+$/.test(game || "")) return res.status(400).json({ error: "paramètres invalides" });
  const file = path.join(TIMELINE_DIR, game + ".json");
  const cached = fs.existsSync(file) ? readJson(file, {}) : null;
  if (cached?.v === TIMELINE_VERSION) return res.json(cached);
  try {
    if (!timelineJobs.has(game) && timelineJobs.size >= 3) return res.status(503).json({ error: "Serveur occupé à analyser d'autres games, réessaie dans un instant" });
    if (!timelineJobs.has(game)) {
      timelineJobs.set(game, (async () => {
        let sum = state.games.games[game];
        if (!sum) {
          const m = (await api("getEventDetails", { id: match })).event?.match;
          const g = m?.games?.find((x) => x.id === game && x.state === "completed");
          if (!g) throw new Error("game introuvable");
          sum = await summarizeGame(g, m, { id: match, league: state.completed.get(match)?.league || state.events.get(match)?.league || null });
          if (!sum) throw new Error("pas de stats pour cette game");
          state.games.games[game] = { id: game, ...sum };
        }
        const tl = await buildTimeline({ ...sum, gameId: game });
        saveJson(file, tl);
        return tl;
      })().finally(() => setTimeout(() => timelineJobs.delete(game), 1000)));
    }
    res.json(await timelineJobs.get(game));
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

// Matchs du tournoi en cours d'une ligue (pour la méta et le classement des joueurs).
const tournamentCache = new Map();
async function tournamentMatches(slug) {
  const hit = tournamentCache.get(slug);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.data;
  const tournament = await currentTournament(slug);
  const ids = new Set();
  if (tournament) {
    const d = await api("getStandings", { tournamentId: tournament.id });
    for (const st of d.standings?.[0]?.stages || []) for (const sec of st.sections) for (const m of sec.matches) ids.add(m.id);
  }
  const data = { tournament, ids };
  tournamentCache.set(slug, { at: Date.now(), data });
  return data;
}

// Méta : champions joués dans le tournoi en cours d'une ligue (les bans ne sont pas publiés par le flux).
const metaCache = new Map();
app.get("/api/meta", async (req, res) => {
  const slug = req.query.league;
  if (!LEAGUES.includes(slug)) return res.status(400).json({ error: "ligue inconnue" });
  const hit = metaCache.get(slug);
  if (hit && Date.now() - hit.at < 10 * 60e3) return res.json(hit.data);
  try {
    const { tournament, ids } = await tournamentMatches(slug);
    const games = allGames().filter((g) => ids.has(g.match));
    const champs = new Map();
    for (const g of games) for (const t of g.teams) for (const p of t.players) {
      const c = champs.get(p.champ) || { picks: 0, wins: 0, roles: {}, teams: {} };
      c.picks++; if (t.code === g.winner) c.wins++;
      c.roles[p.role] = (c.roles[p.role] || 0) + 1;
      c.teams[t.code] = (c.teams[t.code] || 0) + 1;
      champs.set(p.champ, c);
    }
    const list = [...champs].map(([id, c]) => ({
      ...champion(id), picks: c.picks, wins: c.wins,
      role: Object.entries(c.roles).sort((a, b) => b[1] - a[1])[0][0],
      teams: Object.entries(c.teams).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code]) => code),
    })).sort((a, b) => b.picks - a.picks || b.wins - a.wins);
    const data = { league: slug, tournament, games: games.length, matches: ids.size, champions: list };
    if (!crawling) metaCache.set(slug, { at: Date.now(), data }); // pendant la collecte, on recalcule à chaque fois
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

// Fiche joueur : champions et dernières games, d'après les games résumées.
app.get("/api/player/:id", (req, res) => {
  const id = req.params.id;
  const rows = [];
  for (const g of allGames()) {
    const t = g.teams.find((x) => x.players.some((p) => p.id === id));
    if (!t) continue;
    const p = t.players.find((x) => x.id === id);
    const opp = g.teams.find((x) => x !== t);
    rows.push({ match: g.match, game: g.n, start: g.start, league: g.league, dur: gdur(g), team: t.code, opp: opp.code, win: g.winner === t.code, role: p.role, k: p.k, d: p.d, a: p.a, cs: p.cs, champ: champion(p.champ) });
  }
  rows.sort((a, b) => b.start.localeCompare(a.start));
  const pool = new Map();
  for (const r of rows) {
    const c = pool.get(r.champ.id) || { ...r.champ, games: 0, wins: 0, k: 0, d: 0, a: 0 };
    c.games++; if (r.win) c.wins++; c.k += r.k; c.d += r.d; c.a += r.a;
    pool.set(r.champ.id, c);
  }
  res.json({ id, games: rows.length, wins: rows.filter((r) => r.win).length, champions: [...pool.values()].sort((a, b) => b.games - a.games), recent: rows.slice(0, 12) });
});

// ---------- pronostics : pseudo + code PIN, verrouillés au début du match ----------

const savePronos = () => saveJson(PRONOS_FILE, state.pronos);
// Ancien format : sha256 (4 chiffres = 10 000 essais hors ligne si le fichier fuit). Nouveau : scrypt salé,
// migré à la première connexion réussie.
const pinHash = (name, pin) => crypto.createHash("sha256").update(`recall|${name.toLowerCase()}|${pin}`).digest("hex");
const scryptHash = (secret, salt = crypto.randomBytes(16).toString("hex")) => `s1$${salt}$${crypto.scryptSync(secret, salt, 32, { N: 16384 }).toString("hex")}`;
function checkSecret(stored, secret, legacy) {
  if (!stored) return false;
  if (!stored.startsWith("s1$")) return stored === legacy;
  const [, salt, hash] = stored.split("$");
  const got = crypto.scryptSync(secret, salt, 32, { N: 16384 });
  return crypto.timingSafeEqual(got, Buffer.from(hash, "hex"));
}
// Anti-force brute : 5 codes faux de suite bloquent le pseudo 15 min, 20 essais ratés bloquent l'IP 15 min.
// Persisté dans data/security.json : un redémarrage ne remet plus les compteurs à zéro.
const SECURITY_FILE = path.join(DATA, "security.json");
const pinFails = new Map(Object.entries(readJson(SECURITY_FILE, {}).pinFails || {})); // "n|pseudo" ou "ip|adresse" → { n, until }
let securityTimer = null;
const saveSecurity = () => {
  clearTimeout(securityTimer);
  securityTimer = setTimeout(() => {
    for (const [k, f] of pinFails) if (f.until && f.until < Date.now() - 3600e3) pinFails.delete(k);
    saveJson(SECURITY_FILE, { pinFails: Object.fromEntries(pinFails), shareSecret: SHARE_SECRET });
  }, 2000);
};
const lockedFor = (k) => { const f = pinFails.get(k); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60e3) : 0; };
function failPin(k, max) {
  const f = pinFails.get(k) || { n: 0, until: 0 };
  if (f.until && f.until <= Date.now()) { f.n = 0; f.until = 0; }
  if (++f.n >= max) f.until = Date.now() + 15 * 60e3;
  pinFails.set(k, f);
  saveSecurity();
}
function authProno(body, ip) {
  const name = String(body?.name || "").trim();
  const pin = String(body?.pin || "");
  const wait = Math.max(lockedFor(`n|${name.toLowerCase()}`), lockedFor(`ip|${ip}`));
  if (wait) return { error: `Trop d'essais : réessaie dans ${wait} min.` };
  if (!/^[\p{L}\p{N} ._-]{2,20}$/u.test(name)) return { error: "Pseudo : 2 à 20 lettres ou chiffres." };
  if (!/^\d{4,8}$/.test(pin)) return { error: "Code : 4 à 8 chiffres." };
  const key = name.toLowerCase();
  const user = state.pronos.users[key];
  if (!user) {
    if (Object.keys(state.pronos.users).length >= 300) return { error: "Trop de joueurs inscrits." };
    state.pronos.users[key] = { name, pin: scryptHash(`${key}|${pin}`), at: new Date().toISOString() };
    savePronos();
    return { key, created: true };
  }
  if (!checkSecret(user.pin, `${key}|${pin}`, pinHash(name, pin))) {
    failPin(`n|${key}`, 5); failPin(`ip|${ip}`, 20);
    return { error: "Ce pseudo existe déjà avec un autre code." };
  }
  if (pinFails.delete(`n|${key}`)) saveSecurity();
  if (!user.pin.startsWith("s1$")) { user.pin = scryptHash(`${key}|${pin}`); savePronos(); }
  return { key };
}
const validScores = (bo) => (bo >= 2 ? Array.from({ length: Math.ceil(bo / 2) }, (_, i) => `${Math.ceil(bo / 2)}-${i}`) : []);
function resultOf(id) {
  const ev = state.events.get(id);
  if (ev?.state === "completed") return ev;
  return state.completed.get(id) || null;
}
// Bonus sur la game 1 : premier sang (sigle) et durée (plus / moins de 30 min de jeu). Un point chacun.
function game1Of(matchId) {
  return allGames().find((g) => g.match === matchId && g.n === 1) || null;
}
function bonusResult(matchId) {
  const g = game1Of(matchId);
  if (!g) return null;
  return { fb: g.firsts?.blood || null, long: g.play || g.dur ? (gdur(g) >= 1800 ? "plus" : "moins") : null };
}
// Points d'un prono, et le détail (pour les badges).
function scorePick(p, m, pre) {
  const win = m.teams.find((t) => t.outcome === "win");
  if (!win) return null;
  const lose = m.teams.find((t) => t !== win);
  const score = `${win.wins ?? 0}-${lose.wins ?? 0}`;
  const good = p.winner === win.code, exact = good && !!p.score && p.score === score;
  const b = p.bonus ? bonusResult(m.id) : null;
  const fb = !!(b?.fb && p.bonus?.fb && p.bonus.fb === b.fb), long = !!(b?.long && p.bonus?.long && p.bonus.long === b.long);
  // « Contre le modèle » : bon prono alors que le modèle donnait l'autre équipe favorite (≥ 60 %).
  const fav = pre && pre.p !== 0.5 ? (pre.p > 0.5 ? pre.a : pre.b) : null;
  const upset = good && fav && fav !== p.winner && Math.max(pre.p, 1 - pre.p) >= 0.6;
  return { good, exact, fb, long, upset, points: (good ? 1 : 0) + (exact ? 1 : 0) + (fb ? 1 : 0) + (long ? 1 : 0) };
}
const BADGES = [
  ["streak5", "En feu", "5 bons pronos d'affilée", (x) => x.best >= 5],
  ["streak10", "Inarrêtable", "10 bons pronos d'affilée", (x) => x.best >= 10],
  ["exact5", "Sniper", "5 scores exacts", (x) => x.exact >= 5],
  ["upset3", "Contre le modèle", "3 bons pronos contre le favori du modèle", (x) => x.upsets >= 3],
  ["bonus5", "Œil de lynx", "5 bonus trouvés", (x) => x.bonus >= 5],
  ["fifty", "Fidèle", "50 matchs pronostiqués", (x) => x.total >= 50],
];
function pronoBoard(members = null) {
  const users = Object.entries(state.pronos.users).filter(([k]) => !members || members.includes(k));
  const board = new Map(users.map(([k, u]) => [k, { key: k, name: u.name, points: 0, good: 0, exact: 0, total: 0, bonus: 0, upsets: 0, streak: 0, best: 0, seq: [] }]));
  const ids = Object.keys(state.pronos.picks).map((id) => [id, resultOf(id)]).filter(([, m]) => m).sort((a, b) => a[1].start.localeCompare(b[1].start));
  for (const [id, m] of ids) {
    for (const [k, p] of Object.entries(state.pronos.picks[id])) {
      const row = board.get(k);
      if (!row) continue;
      const r = scorePick(p, m, state.elo.pre.get(id));
      if (!r) continue;
      row.total++; row.points += r.points;
      if (r.good) { row.good++; row.streak++; row.best = Math.max(row.best, row.streak); } else row.streak = 0;
      if (r.exact) row.exact++;
      row.bonus += (r.fb ? 1 : 0) + (r.long ? 1 : 0);
      if (r.upset) row.upsets++;
    }
  }
  // Le modèle joue aussi : il prend le favori de son Elo d'avant-match sur chaque match pronostiqué (sans score).
  const bot = { name: "Le modèle", bot: true, points: 0, good: 0, exact: 0, total: 0 };
  for (const [id, m] of ids) {
    if (members && !Object.keys(state.pronos.picks[id]).some((k) => members.includes(k))) continue;
    const pre = state.elo.pre.get(id);
    const win = m.teams.find((t) => t.outcome === "win");
    if (!win || !pre || pre.p === 0.5) continue;
    bot.total++;
    if ((pre.p > 0.5 ? pre.a : pre.b) === win.code) { bot.good++; bot.points++; }
  }
  const rows = [...board.values()].filter((r) => r.total).map(({ seq, ...r }) => ({ ...r, badges: BADGES.filter(([, , , ok]) => ok(r)).map(([id, label, desc]) => ({ id, label, desc })) }));
  if (bot.total) rows.push(bot);
  return rows.sort((a, b) => b.points - a.points || b.exact - a.exact || a.total - b.total);
}

// ---- ligues privées : un code d'invitation, un classement à part ----
state.pronos.groups ||= {};
const groupCode = () => { let c; do c = crypto.randomBytes(4).toString("base64url").replace(/[-_]/g, "").slice(0, 6).toUpperCase(); while (c.length < 6 || state.pronos.groups[c]); return c; };
const myGroups = (key) => Object.entries(state.pronos.groups).filter(([, g]) => g.members.includes(key)).map(([code, g]) => ({ code, name: g.name, members: g.members.length, owner: g.owner === key }));
app.post("/api/pronos/group", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const action = req.body.action;
  if (action === "create") {
    const name = String(req.body.groupName || "").trim();
    if (!/^[\p{L}\p{N} ._'!-]{2,30}$/u.test(name)) return res.status(400).json({ error: "Nom : 2 à 30 caractères." });
    if (myGroups(a.key).filter((g) => g.owner).length >= 5) return res.status(400).json({ error: "5 ligues créées au maximum." });
    const code = groupCode();
    state.pronos.groups[code] = { name, owner: a.key, members: [a.key], at: new Date().toISOString() };
    savePronos();
    return res.json({ ok: true, code, groups: myGroups(a.key) });
  }
  const code = String(req.body.code || "").trim().toUpperCase();
  const g = state.pronos.groups[code];
  if (!g) return res.status(404).json({ error: "Code de ligue inconnu." });
  if (action === "join") {
    if (!g.members.includes(a.key)) { if (g.members.length >= 100) return res.status(400).json({ error: "Ligue complète." }); g.members.push(a.key); savePronos(); }
    return res.json({ ok: true, code, groups: myGroups(a.key) });
  }
  if (action === "leave") {
    g.members = g.members.filter((k) => k !== a.key);
    if (!g.members.length) delete state.pronos.groups[code];
    else if (g.owner === a.key) g.owner = g.members[0];
    savePronos();
    return res.json({ ok: true, groups: myGroups(a.key) });
  }
  res.status(400).json({ error: "action inconnue" });
});
app.get("/api/pronos/group/:code", (req, res) => {
  const g = state.pronos.groups[String(req.params.code).toUpperCase()];
  if (!g) return res.status(404).json({ error: "Code de ligue inconnu." });
  res.json({ name: g.name, members: g.members.length });
});

// ---- code de secours : réinitialiser son code PIN sans e-mail ----
app.post("/api/pronos/recovery", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const code = crypto.randomBytes(9).toString("base64url").replace(/[-_]/g, "x").slice(0, 12).toUpperCase();
  state.pronos.users[a.key].recovery = scryptHash(`${a.key}|${code}`);
  savePronos();
  res.json({ ok: true, code: code.replace(/(.{4})(?=.)/g, "$1-") });
});
app.post("/api/pronos/reset", (req, res) => {
  const name = String(req.body?.name || "").trim(), key = name.toLowerCase();
  const code = String(req.body?.code || "").replace(/[^a-z0-9]/gi, "").toUpperCase();
  const pin = String(req.body?.pin || "");
  const wait = Math.max(lockedFor(`n|${key}`), lockedFor(`ip|${req.ip}`));
  if (wait) return res.status(429).json({ error: `Trop d'essais : réessaie dans ${wait} min.` });
  if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: "Nouveau code : 4 à 8 chiffres." });
  const user = state.pronos.users[key];
  if (!user?.recovery || !checkSecret(user.recovery, `${key}|${code}`, null)) {
    failPin(`n|${key}`, 5); failPin(`ip|${req.ip}`, 20);
    return res.status(400).json({ error: "Pseudo ou code de secours incorrect." });
  }
  user.pin = scryptHash(`${key}|${pin}`);
  delete user.recovery; // usage unique
  savePronos();
  res.json({ ok: true, name: user.name });
});

// ---- carte de partage d'un prono : lien signé (personne ne peut lire le prono d'un autre avant le match) ----
const SHARE_SECRET = (() => { const f = readJson(SECURITY_FILE, {}); return f.shareSecret || crypto.randomBytes(24).toString("hex"); })();
const shareToken = (matchId, key) => `${matchId}.${Buffer.from(key).toString("base64url")}.${crypto.createHmac("sha256", SHARE_SECRET).update(`${matchId}|${key}`).digest("base64url").slice(0, 16)}`;
function readShare(token) {
  const [matchId, k64, sig] = String(token).split(".");
  if (!matchId || !k64 || !sig) return null;
  const key = Buffer.from(k64, "base64url").toString();
  const want = crypto.createHmac("sha256", SHARE_SECRET).update(`${matchId}|${key}`).digest("base64url").slice(0, 16);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const pick = state.pronos.picks[matchId]?.[key];
  const ev = state.events.get(matchId) || state.completed.get(matchId);
  return pick && ev ? { key, name: state.pronos.users[key]?.name || key, pick, ev } : null;
}
if (!readJson(SECURITY_FILE, {}).shareSecret) saveSecurity(); // garder le secret d'un redémarrage à l'autre (liens déjà partagés)
app.post("/api/pronos/share", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const id = String(req.body.match || "");
  if (!state.pronos.picks[id]?.[a.key]) return res.status(404).json({ error: "Pas de prono sur ce match." });
  res.json({ url: `/p/${shareToken(id, a.key)}` });
});

app.post("/api/pronos/login", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  res.json({ ok: true, name: state.pronos.users[a.key].name, created: !!a.created });
});
app.post("/api/pronos/pick", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const ev = state.events.get(String(req.body.match || ""));
  if (!ev) return res.status(404).json({ error: "Match introuvable." });
  const live = publicEvent(ev);
  if (live.state !== "unstarted" || Date.parse(ev.start) <= Date.now()) return res.status(409).json({ error: "Le match a commencé : pronos fermés." });
  const codes = ev.teams.map((t) => t.code);
  if (codes.includes("TBD")) return res.status(409).json({ error: "Équipes pas encore connues." });
  const picks = (state.pronos.picks[ev.id] ||= {});
  if (req.body.winner == null) { delete picks[a.key]; savePronos(); return res.json({ ok: true }); }
  if (!codes.includes(req.body.winner)) return res.status(400).json({ error: "Équipe invalide." });
  const score = req.body.score && validScores(ev.bestOf).includes(req.body.score) ? req.body.score : null;
  const b = req.body.bonus || {};
  const bonus = { fb: codes.includes(b.fb) ? b.fb : null, long: ["plus", "moins"].includes(b.long) ? b.long : null };
  picks[a.key] = { winner: req.body.winner, score, ...(bonus.fb || bonus.long ? { bonus } : {}), at: new Date().toISOString() };
  savePronos();
  res.json({ ok: true });
});
// Les pronos des autres ne sont visibles qu'une fois le match commencé.
app.get("/api/pronos", (req, res) => {
  const me = String(req.query.name || "").toLowerCase();
  const group = state.pronos.groups[String(req.query.group || "").toUpperCase()];
  const members = group && group.members.includes(me) ? group.members : null;
  const out = {};
  for (const [id, picks] of Object.entries(state.pronos.picks)) {
    const ev = state.events.get(id);
    const started = !ev || publicEvent(ev).state !== "unstarted";
    const list = Object.entries(picks).filter(([k]) => (started || k === me) && (!members || members.includes(k)))
      .map(([k, p]) => ({ name: state.pronos.users[k]?.name || k, me: k === me, winner: p.winner, score: p.score, bonus: p.bonus || null }));
    if (list.length || !started) out[id] = { count: Object.keys(picks).length, picks: list, result: started ? bonusResult(id) : null };
  }
  res.json({ board: pronoBoard(members), picks: out, model: { acc: state.elo.acc, n: state.elo.n }, groups: state.pronos.users[me] ? myGroups(me) : [], group: members ? { name: group.name } : null });
});

// ---------- notifications ----------
// Seuls les vrais services de notification des navigateurs (sinon le serveur posterait vers n'importe quelle URL).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
function validPushEndpoint(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(u.hostname)); } catch { return false; }
}
app.get("/api/push/key", (req, res) => res.json({ key: vapid.publicKey }));
app.post("/api/push", (req, res) => {
  const { sub, favs, muted, leagues, opts, spoil, prono } = req.body || {};
  if (!validPushEndpoint(sub?.endpoint)) return res.status(400).json({ error: "abonnement invalide" });
  if (!state.push.subs[sub.endpoint] && Object.keys(state.push.subs).length >= 2000) return res.status(503).json({ error: "Trop d'abonnements" });
  const list = (x, n) => (Array.isArray(x) ? x : []).map(String).slice(0, n);
  // Rappel de prono : on lie l'abonnement au joueur seulement s'il prouve son code.
  let pronoKey = null;
  if (prono?.name && prono?.pin) { const a = authProno(prono, req.ip); if (!a.error) pronoKey = a.key; }
  state.push.subs[sub.endpoint] = {
    sub, favs: list(favs, 50), muted: list(muted, 50), leagues: list(leagues, 30).filter((l) => LEAGUES.includes(l)),
    opts: Object.fromEntries(["before", "games", "end", "prono", "digest"].map((k) => [k, !!opts?.[k]])),
    spoil: !!spoil, prono: pronoKey, at: new Date().toISOString(),
  };
  savePush();
  res.json({ ok: true });
});
app.post("/api/push/remove", (req, res) => {
  delete state.push.subs[req.body?.endpoint];
  savePush();
  res.json({ ok: true });
});
app.post("/api/push/test", (req, res) => {
  const s = state.push.subs[req.body?.endpoint];
  if (!s) return res.status(404).json({ error: "abonnement inconnu" });
  webpush.sendNotification(s.sub, JSON.stringify({ title: "recall.gg", body: "Les alertes fonctionnent.", tag: "test", url: "/" }))
    .then(() => res.json({ ok: true }), (err) => res.status(502).json({ error: String(err.statusCode || err.message) }));
});

// ---------- stats avancées : écarts à 15 min, dégâts, vision, build final ----------
// Deux lectures de plus par game : la fenêtre à 15:00 (golds, CS, niveaux) et le flux « details » final
// (part des dégâts, wards, golds gagnés, objets). Calculé une fois, gardé dans games.json.
const ENRICH_VERSION = 1;
async function gameDetails(gameId, startingTime) {
  const r = await fetch(`https://feed.lolesports.com/livestats/v1/details/${gameId}?startingTime=${startingTime}`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}
async function enrichGame(sum) {
  const start = Date.parse(sum.start), end = start + sum.dur * 1000;
  const first = await gameWindow(sum.id).catch(() => null);
  const meta = first?.gameMetadata;
  if (!meta) return;
  const playerOf = new Map([...meta.blueTeamMetadata.participantMetadata, ...meta.redTeamMetadata.participantMetadata].map((p) => [p.participantId, p.esportsPlayerId]));
  const zero = await spawnTime(sum.id, start);
  const at15 = zero + 15 * 60e3;
  let f15 = null;
  if (at15 < end - 30e3) {
    const w = await gameWindow(sum.id, isoTen(at15)).catch(() => null);
    f15 = w?.frames?.find((f) => Date.parse(f.rfc460Timestamp) >= at15) || w?.frames?.at(-1) || null;
  }
  const det = (await gameDetails(sum.id, isoTen(end - 10e3)).catch(() => null))?.frames?.at(-1);
  const at15By = new Map(f15 ? [...f15.blueTeam.participants, ...f15.redTeam.participants].map((p) => [playerOf.get(p.participantId), p]) : []);
  const finBy = new Map((det?.participants || []).map((p) => [playerOf.get(p.participantId), p]));
  for (const t of sum.teams) {
    for (const p of t.players) {
      const a = at15By.get(p.id), f = finBy.get(p.id);
      if (!a && !f) continue;
      p.x = {
        ...(a ? { g15: a.totalGold, cs15: a.creepScore, lv15: a.level } : {}),
        ...(f ? { dmg: +f.championDamageShare.toFixed(4), wp: f.wardsPlaced, wk: f.wardsDestroyed, gold: f.totalGoldEarned, items: f.items } : {}),
      };
    }
    if (f15) t.g15 = f15[t.side === "blue" ? "blueTeam" : "redTeam"].totalGold;
  }
}
// Durée de jeu réelle (horloge du jeu) : sans l'écran de chargement ni les pauses (KC–CFO : 72 min au mur).
// Une image par minute ; deux images d'affilée aux golds identiques = pause (le revenu passif ne s'arrête jamais),
// bornes affinées à 10 s près. ~35 appels par game, d'où une reprise progressive (PLAY_BATCH par passage).
const PLAY_BATCH = 150;
const goldOf = (f) => f.blueTeam.totalGold + f.redTeam.totalGold;
async function computePlay(g) {
  const start = Date.parse(g.start), end = start + g.dur * 1000;
  const zero = await spawnTime(g.id, start);
  const samples = [];
  const times = [];
  for (let t = zero + 60e3; t < end - 20e3; t += 60e3) times.push(t);
  await pool(times, 4, async (t, k) => {
    const w = await gameWindow(g.id, isoTen(t)).catch(() => null);
    const f = w?.frames?.[0];
    samples[k] = f ? { ts: Date.parse(f.rfc460Timestamp), gold: goldOf(f), diff: f.blueTeam.totalGold - f.redTeam.totalGold } : null;
  });
  const seen = samples.filter(Boolean);
  if (seen.length < times.length * 0.7) return null; // flux troué : on ne conclut rien
  const pauses = [];
  for (let i = 1; i < seen.length; i++) {
    if (seen[i].gold !== seen[i - 1].gold) continue;
    let j = i; while (j + 1 < seen.length && seen[j + 1].gold === seen[i].gold) j++;
    const frozen = seen[i].gold;
    const a = await pinpoint(g.id, seen[i - 1].ts - 60e3, seen[i - 1].ts, (f) => goldOf(f) === frozen);
    const b = await pinpoint(g.id, seen[j].ts, seen[j].ts + 60e3, (f) => goldOf(f) !== frozen);
    const from = Math.max(zero, a.frame ? a.ts : seen[i - 1].ts), to = b.ts;
    // Moins de 15 s : deux images identiques par hasard (trou du flux), pas une pause.
    if (to - from >= 15e3) {
      const last = pauses.at(-1);
      if (last && from / 1000 - last[1] < 30) last[1] = Math.round(to / 1000); // morceaux d'une même pause
      else pauses.push([Math.round(from / 1000), Math.round(to / 1000)]);
    }
    i = j;
  }
  const pausedS = pauses.reduce((n, [x, y]) => n + Math.max(0, y - x), 0);
  // Courbe d'or : écart bleu − rouge à chaque minute de jeu (pauses sautées), jusqu'à 40 min.
  const gc = [];
  for (const x of samples) if (x && (!gc.length || x.gold !== gc.at(-1).g)) gc.push({ g: x.gold, d: x.diff });
  return { gc: gc.slice(0, 40).map((x) => x.d), play: Math.max(0, Math.round((end - zero) / 1000) - pausedS), pauses: pauses.map(([x, y]) => [x - Math.round(start / 1000), y - x]) };
}
async function playAll() {
  const todo = allGames().filter((g) => g.play === undefined || g.gc === undefined).sort((a, b) => b.start.localeCompare(a.start)).slice(0, PLAY_BATCH);
  let n = 0;
  await pool(todo, 2, async (g) => {
    try {
      const r = await computePlay(g);
      g.play = r ? r.play : null; // null = pas mesurable, on garde dur
      g.gc = r ? r.gc : null;
      if (r?.pauses.length) { g.pauses = r.pauses; log("info", "play", `${g.id} : ${r.pauses.length} pause(s), ${Math.round((g.dur - r.play) / 60)} min retirées`); }
    } catch (err) { log("warn", "play", `${g.id}: ${err.message || err}`); }
    if (++n % 30 === 0) saveJson(GAMES_FILE, state.games);
  });
  if (todo.length) { saveJson(GAMES_FILE, state.games); playersCache.clear(); statsCache.clear(); }
}
// Durée à utiliser pour toute stat « par minute » ou « durée de game ».
const gdur = (g) => g.play || g.dur;

let enriching = false;
async function enrichAll() {
  if (enriching) return;
  enriching = true;
  try {
    const todo = allGames().filter((g) => g.xv !== ENRICH_VERSION).sort((a, b) => b.start.localeCompare(a.start));
    let n = 0;
    await pool(todo, 4, async (g) => {
      try { await enrichGame(g); g.xv = ENRICH_VERSION; } catch (err) { log("warn", "enrich", `${g.id}: ${err.message || err}`); }
      if (++n % 40 === 0) { saveJson(GAMES_FILE, state.games); playersCache.clear(); }
    });
    // Premiers sang / tour / drake des 30 derniers jours (fiches équipe, comparateur) : plus coûteux, on se limite au récent.
    const recent = allGames().filter((g) => g.firsts === undefined && Date.now() - Date.parse(g.start) < 30 * 86400e3);
    await pool(recent, 3, async (g, k) => { await computeFirsts(g.id); if (k % 20 === 19) saveJson(GAMES_FILE, state.games); });
    if (todo.length || recent.length) { saveJson(GAMES_FILE, state.games); playersCache.clear(); }
  } finally {
    enriching = false;
  }
}

// Objets : noms et icônes Data Dragon ; un objet « fini » ne se transforme plus et coûte au moins 900 golds.
const item = (id) => {
  const it = state.items[id];
  return { id, name: it?.name || String(id), image: state.champions.version ? `https://ddragon.leagueoflegends.com/cdn/${state.champions.version}/img/item/${id}.png` : null };
};
const finished = (id) => state.items[id]?.full;

// Une ligne par game jouée par un joueur : la game, son équipe, lui, et son vis-à-vis (même rôle en face).
function rowsOf(pred) {
  const rows = [];
  for (const g of allGames()) for (const t of g.teams) {
    const ot = g.teams.find((x) => x !== t);
    for (const p of t.players) if (pred(p, t, g)) rows.push({ g, t, p, ot, o: ot.players.find((x) => x.role === p.role) });
  }
  return rows.sort((a, b) => b.g.start.localeCompare(a.g.start));
}
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (n, d = 1) => (n == null ? null : +n.toFixed(d));
// Stats agrégées d'un joueur sur un lot de games (mêmes noms que le classement des joueurs).
function aggPlayer(rows) {
  const sum = (f) => rows.reduce((n, r) => n + f(r), 0);
  const k = sum((r) => r.p.k), d = sum((r) => r.p.d), a = sum((r) => r.p.a), min = sum((r) => gdur(r.g)) / 60;
  const adv = rows.filter((r) => r.p.x?.g15 != null && r.o?.x?.g15 != null);
  const fin = rows.filter((r) => r.p.x?.dmg != null);
  const finMin = fin.reduce((n, r) => n + gdur(r.g), 0) / 60;
  const champs = new Map();
  for (const r of rows) champs.set(r.p.champ, (champs.get(r.p.champ) || 0) + 1);
  return {
    games: rows.length, wins: rows.filter((r) => r.g.winner === r.t.code).length, k, d, a,
    kda: +((k + a) / Math.max(d, 1)).toFixed(2),
    kp: Math.round(((k + a) / Math.max(1, sum((r) => r.t.kills))) * 100),
    csm: min ? +(sum((r) => r.p.cs) / min).toFixed(1) : 0,
    gd15: adv.length ? Math.round(mean(adv.map((r) => r.p.x.g15 - r.o.x.g15))) : null,
    csd15: adv.length ? round(mean(adv.map((r) => r.p.x.cs15 - r.o.x.cs15))) : null,
    lvd15: adv.length ? round(mean(adv.map((r) => r.p.x.lv15 - r.o.x.lv15))) : null,
    dmg: fin.length ? round(mean(fin.map((r) => r.p.x.dmg * 100))) : null,
    gpm: finMin ? Math.round(fin.reduce((n, r) => n + r.p.x.gold, 0) / finMin) : null,
    wpm: finMin ? round(fin.reduce((n, r) => n + r.p.x.wp, 0) / finMin, 2) : null,
    wcpm: finMin ? round(fin.reduce((n, r) => n + r.p.x.wk, 0) / finMin, 2) : null,
    advGames: adv.length,
    pool: champs.size,
    champs: [...champs].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([id, n]) => ({ ...champion(id), games: n })),
  };
}

// ---------- modèle Elo : probabilité de victoire ----------
// Un Elo par game (une série 2-1 compte comme deux victoires et une défaite), toutes ligues suivies confondues.
// Point de départ selon la ligue d'origine de l'équipe : les matchs internationaux font ensuite le lien entre régions.
const ELO_PRIOR = { lck: 1650, lpl: 1650, kespa_cup: 1620, lec: 1560, lcs: 1500, lta_n: 1500, lcp: 1470, "cblol-brazil": 1440, lta_s: 1440, lfl: 1380, emea_masters: 1380,
  lck_challengers_league: 1420, primeleague: 1340, les: 1340, nlc: 1320, rift_legends: 1320, lit: 1300, hitpoint_masters: 1300, roadoflegends: 1280, "turkiye-sampiyonluk-ligi": 1330 };
// Ligues proposées par défaut à la première visite (le reste se coche dans « Choisis tes ligues »).
const MAJOR = ["worlds", "msi", "first_stand", "ewc_lol", "lec", "lfl", "emea_masters", "lck", "lpl", "lcs", "lta_n", "lta_s", "lta_cross", "lcp", "cblol-brazil", "kespa_cup"];
const INTL = ["worlds", "msi", "first_stand", "ewc_lol", "lta_cross"];
const winProb = (ra, rb) => 1 / (1 + 10 ** ((rb - ra) / 400));
function seriesProb(p, bo) {
  if (bo === 3) return p * p * (3 - 2 * p);
  if (bo === 5) return p ** 3 * (10 - 15 * p + 6 * p * p);
  return p;
}
function rateAll() {
  const ratings = new Map(), played = new Map(), pre = new Map(), hist = new Map();
  const list = [...state.completed.values()].sort((a, b) => a.start.localeCompare(b.start));
  for (const m of list) {
    const [a, b] = m.teams;
    if (!a?.code || !b?.code || a.code === "TBD" || b.code === "TBD") continue;
    const ka = teamKey(a), kb = teamKey(b);
    for (const k of [ka, kb]) if (!ratings.has(k)) ratings.set(k, ELO_PRIOR[state.lastMatch.get(k)?.domestic || m.league] ?? 1450);
    const ra = ratings.get(ka), rb = ratings.get(kb);
    const p = winProb(ra, rb);
    let wa = a.wins || 0, wb = b.wins || 0;
    if (!wa && !wb) { if (a.outcome === "win") wa = 1; else if (b.outcome === "win") wb = 1; else continue; }
    pre.set(m.id, { a: a.code, b: b.code, p: seriesProb(p, m.bestOf), at: m.start, winner: wa > wb ? a.code : b.code });
    const K = INTL.includes(m.league) ? 36 : 28;
    const delta = K * (wa - (wa + wb) * p);
    ratings.set(ka, ra + delta); ratings.set(kb, rb - delta);
    for (const [k, r] of [[ka, ra + delta], [kb, rb - delta]]) { if (!hist.has(k)) hist.set(k, []); hist.get(k).push([m.start.slice(0, 10), Math.round(r)]); }
    for (const k of [ka, kb]) played.set(k, (played.get(k) || 0) + wa + wb);
  }
  // Fiabilité sur les 90 derniers jours : le favori du modèle a-t-il gagné ?
  const recent = [...pre.values()].filter((x) => Date.now() - Date.parse(x.at) < 90 * 86400e3 && x.p !== 0.5);
  const good = recent.filter((x) => (x.p > 0.5 ? x.a : x.b) === x.winner).length;
  state.elo = { ratings, played, pre, hist, acc: recent.length ? Math.round((good / recent.length) * 100) : null, n: recent.length };
}
// Probabilité (série) que la 1re équipe gagne, ou null si l'une des deux n'a pas assez joué.
function odds(ev) {
  if (ev.teams.some((t) => !t.code || t.code === "TBD")) return null;
  const [ka, kb] = ev.teams.map(teamKey);
  if ((state.elo.played.get(ka) || 0) < 4 || (state.elo.played.get(kb) || 0) < 4) return null;
  return Math.round(seriesProb(winProb(state.elo.ratings.get(ka), state.elo.ratings.get(kb)), ev.bestOf) * 100);
}
function eloRank(key) {
  const list = [...state.elo.ratings].filter(([k]) => (state.elo.played.get(k) || 0) >= 8).sort((a, b) => b[1] - a[1]);
  const i = list.findIndex(([k]) => k === key);
  return i < 0 ? null : { rank: i + 1, of: list.length, rating: Math.round(list[i][1]) };
}

// ---------- pages joueur / équipe ----------

const slugify = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// Index des joueurs vus en game : id → { name, team, role, last }. Recalculé quand le nombre de games change.
let playerIdx = { n: -1, map: new Map() };
function playerIndex() {
  const games = allGames();
  if (playerIdx.n === games.length) return playerIdx.map;
  const map = new Map();
  for (const g of [...games].sort((a, b) => a.start.localeCompare(b.start))) for (const t of g.teams) for (const p of t.players) {
    const cur = map.get(p.id) || { id: p.id, games: 0 };
    Object.assign(cur, { name: p.name, team: t.code, role: p.role, last: g.start, league: g.league }); cur.games++;
    map.set(p.id, cur);
  }
  playerIdx = { n: games.length, map };
  return map;
}
// « caps », « 1234567 » ou « caps-g2 » → id du joueur (le plus récent si deux joueurs portent le même nom).
function resolvePlayer(key) {
  const idx = playerIndex();
  if (idx.has(key)) return key;
  const s = slugify(key);
  return [...idx.values()].filter((p) => slugify(p.name) === s || `${slugify(p.name)}-${slugify(p.team)}` === s).sort((a, b) => b.last.localeCompare(a.last))[0]?.id || null;
}
function teamInfo(code) {
  // Plusieurs équipes peuvent partager un sigle : on garde celle qui a joué le plus récemment.
  const cands = state.teams.filter((t) => t.code === code);
  return cands.sort((a, b) => (state.lastMatch.get(teamKey(b))?.at || "").localeCompare(state.lastMatch.get(teamKey(a))?.at || ""))[0] || null;
}
function resolveTeam(key) {
  return state.teams.find((t) => t.slug === key) || teamInfo(String(key).toUpperCase()) || state.teams.find((t) => slugify(t.name) === slugify(key)) || null;
}
const photoOf = () => new Map(state.teams.flatMap((t) => t.players.map((p) => [p.id, { image: p.image, real: p.real, slug: t.slug }])));

// Rang d'un joueur dans son rôle et sa ligue (compétition en cours), pour chaque stat.
const RANKED = { kda: 1, kp: 1, csm: 1, dmg: 1, gpm: 1, gd15: 1, csd15: 1, wpm: 1 };
async function roleRanks(id, league, role) {
  const { ids } = await tournamentMatches(league).catch(() => ({ ids: new Set() }));
  if (!ids.size) return null;
  const byPlayer = new Map();
  for (const r of rowsOf((p, t, g) => ids.has(g.match) && p.role === role)) {
    if (!byPlayer.has(r.p.id)) byPlayer.set(r.p.id, []);
    byPlayer.get(r.p.id).push(r);
  }
  const pool_ = [...byPlayer].filter(([, rows]) => rows.length >= 3).map(([pid, rows]) => [pid, aggPlayer(rows)]);
  if (!pool_.some(([pid]) => pid === id)) return null;
  const out = { of: pool_.length };
  for (const key of Object.keys(RANKED)) {
    const sorted = pool_.filter(([, s]) => s[key] != null).sort((a, b) => b[1][key] - a[1][key]);
    const i = sorted.findIndex(([pid]) => pid === id);
    if (i >= 0) out[key] = i + 1;
  }
  return out;
}

// Affrontements directs de deux joueurs : les games où ils étaient dans des équipes opposées.
app.get("/api/h2h/player", (req, res) => {
  const a = resolvePlayer(String(req.query.a || "")), b = resolvePlayer(String(req.query.b || ""));
  if (!a || !b || a === b) return res.status(400).json({ error: "joueurs invalides" });
  const games = [];
  for (const g of allGames()) {
    let pa = null, pb = null, ta = null, tb = null;
    for (const t of g.teams) for (const p of t.players) { if (p.id === a) { pa = p; ta = t; } if (p.id === b) { pb = p; tb = t; } }
    if (!pa || !pb || ta === tb) continue;
    games.push({ match: g.match, game: g.n, start: g.start, league: g.league, winA: g.winner === ta.code, a: { team: ta.code, champ: champion(pa.champ), k: pa.k, d: pa.d, a: pa.a, cs: pa.cs }, b: { team: tb.code, champ: champion(pb.champ), k: pb.k, d: pb.d, a: pb.a, cs: pb.cs } });
  }
  games.sort((x, y) => y.start.localeCompare(x.start));
  res.json({ games: games.slice(0, 20), total: games.length, winsA: games.filter((g) => g.winA).length });
});
app.get("/api/profile/player/:key", async (req, res) => {
  const id = resolvePlayer(req.params.key);
  if (!id) return res.status(404).json({ error: "joueur inconnu" });
  const rows = rowsOf((p) => p.id === id);
  const info = playerIndex().get(id);
  const ph = photoOf().get(id) || {};
  const team = teamInfo(info.team);
  const byLeague = new Map();
  for (const r of rows) { if (!byLeague.has(r.g.league)) byLeague.set(r.g.league, []); byLeague.get(r.g.league).push(r); }
  const champs = new Map();
  for (const r of rows) { if (!champs.has(r.p.champ)) champs.set(r.p.champ, []); champs.get(r.p.champ).push(r); }
  // Build type d'un champion : les objets finis les plus fréquents à la fin des games.
  const build = (list) => {
    const n = new Map();
    for (const r of list) for (const it of new Set((r.p.x?.items || []).filter(finished))) n.set(it, (n.get(it) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([it]) => item(it));
  };
  res.json({
    id, name: info.name, real: ph.real || "", image: ph.image || null, role: info.role,
    team: team ? { code: team.code, name: team.name, slug: team.slug, image: team.image } : { code: info.team },
    stats: aggPlayer(rows),
    ranks: await roleRanks(id, rows[0].g.league, info.role),
    rankLeague: rows[0].g.league,
    leagues: [...byLeague].map(([league, list]) => ({ league, name: state.leagues.get(league)?.name || league, ...aggPlayer(list) })),
    champions: [...champs].map(([cid, list]) => ({ ...champion(cid), ...aggPlayer(list), build: build(list) })).sort((a, b) => b.games - a.games),
    // Toutes les games, de la plus ancienne à la plus récente, pour les graphiques de forme.
    series: rows.slice(0, 80).reverse().map((r) => ({
      start: r.g.start, league: r.g.league, win: r.g.winner === r.t.code, champ: r.p.champ, opp: r.ot.code,
      kda: +((r.p.k + r.p.a) / Math.max(r.p.d, 1)).toFixed(2), k: r.p.k, d: r.p.d, a: r.p.a,
      gd15: r.p.x?.g15 != null && r.o?.x?.g15 != null ? r.p.x.g15 - r.o.x.g15 : null, dmg: r.p.x?.dmg != null ? Math.round(r.p.x.dmg * 100) : null,
    })),
    sides: ["blue", "red"].map((side) => { const l = rows.filter((r) => r.t.side === side); return { side, games: l.length, wins: l.filter((r) => r.g.winner === r.t.code).length }; }),
    recent: rows.slice(0, 15).map((r) => ({
      match: r.g.match, game: r.g.n, start: r.g.start, league: r.g.league, dur: gdur(r.g), team: r.t.code, opp: r.ot.code, win: r.g.winner === r.t.code,
      k: r.p.k, d: r.p.d, a: r.p.a, cs: r.p.cs, champ: champion(r.p.champ), vs: r.o ? { name: r.o.name, champ: champion(r.o.champ) } : null,
      gd15: r.p.x?.g15 != null && r.o?.x?.g15 != null ? r.p.x.g15 - r.o.x.g15 : null, dmg: r.p.x?.dmg != null ? Math.round(r.p.x.dmg * 100) : null,
      items: (r.p.x?.items || []).filter(finished).map(item),
    })),
  });
});

// Classement mondial Elo (équipes actives : un match dans les 120 derniers jours) + courbes, et calibration du modèle.
app.get("/api/power", (req, res) => {
  const recentKeys = new Set([...state.lastMatch].filter(([, m]) => Date.now() - Date.parse(m.at) < 120 * 86400e3).map(([k]) => k));
  const byKey = new Map(state.teams.map((t) => [teamKey(t), t]));
  const rows = [...state.elo.ratings].filter(([k]) => recentKeys.has(k) && (state.elo.played.get(k) || 0) >= 8)
    .sort((a, b) => b[1] - a[1]).slice(0, 60).map(([k, r], i) => {
      const t = byKey.get(k), m = state.lastMatch.get(k), hist = state.elo.hist?.get(k) || [];
      const ago = hist.filter(([d]) => Date.now() - Date.parse(d) > 30 * 86400e3).at(-1)?.[1] ?? hist[0]?.[1] ?? Math.round(r);
      return { rank: i + 1, code: m?.code || k.split("|")[0].toUpperCase(), name: t?.name || k.split("|")[1], slug: t?.slug || null, image: t?.image || null,
        league: m?.domestic || null, rating: Math.round(r), d30: Math.round(r) - ago, hist: hist.slice(-60) };
    });
  // Calibration : on range les pronostics du modèle par tranche de confiance, et on regarde ce qui s'est passé.
  const bins = [[50, 60], [60, 70], [70, 80], [80, 90], [90, 101]].map(([a, b]) => ({ from: a, to: Math.min(b, 100), n: 0, good: 0, sum: 0 }));
  const recent = [...state.elo.pre.values()].filter((x) => Date.now() - Date.parse(x.at) < 180 * 86400e3 && x.p !== 0.5);
  for (const x of recent) {
    const conf = Math.max(x.p, 1 - x.p) * 100;
    const bin = bins.find((b) => conf >= b.from && conf < (b.to === 100 ? 101 : b.to));
    bin.n++; bin.sum += conf; if ((x.p > 0.5 ? x.a : x.b) === x.winner) bin.good++;
  }
  // Fiabilité semaine par semaine (12 dernières semaines).
  const weeks = [];
  for (let w = 11; w >= 0; w--) {
    const to = Date.now() - w * 7 * 86400e3, from = to - 7 * 86400e3;
    const xs = recent.filter((x) => Date.parse(x.at) >= from && Date.parse(x.at) < to);
    weeks.push({ from: new Date(from).toISOString().slice(0, 10), n: xs.length, good: xs.filter((x) => (x.p > 0.5 ? x.a : x.b) === x.winner).length });
  }
  res.json({ teams: rows, calibration: bins.map((b) => ({ from: b.from, to: b.to, n: b.n, good: b.good, expected: b.n ? Math.round(b.sum / b.n) : null })), weeks, acc: state.elo.acc, total: recent.length });
});
app.get("/api/profile/team/:key", (req, res) => {
  const team = resolveTeam(req.params.key);
  if (!team) return res.status(404).json({ error: "équipe inconnue" });
  const key = teamKey(team);
  const games = allGames().filter((g) => g.teams.some((t) => t.code === team.code) && Date.now() - Date.parse(g.start) < 90 * 86400e3)
    .sort((a, b) => b.start.localeCompare(a.start));
  const match = state.lastMatch.get(key);
  const { players: lineup, bench } = splitRoster(team, match);
  const inWindow = new Set(games);
  const ph = photoOf();
  const upcoming = [...state.events.values()].filter((e) => e.state !== "completed" && e.teams.some((t) => teamKey(t) === key))
    .sort((a, b) => a.start.localeCompare(b.start)).slice(0, 5).map((e) => ({ ...publicEvent(e), odds: odds(e) }));
  res.json({
    slug: team.slug, code: team.code, name: team.name, image: team.image,
    league: match?.domestic ? state.leagues.get(match.domestic)?.name : team.league, homeLeague: match?.domestic || null,
    elo: eloRank(key),
    eloHist: (state.elo.hist?.get(key) || []).slice(-80),
    // Écart d'or moyen minute par minute (du point de vue de l'équipe), victoires et défaites séparées.
    goldCurve: (() => {
      const acc = Array.from({ length: 35 }, () => ({ all: [], win: [], loss: [] }));
      for (const g of games) {
        if (!g.gc) continue;
        const t = g.teams.find((x) => x.code === team.code), sign = t.side === "blue" ? 1 : -1, win = g.winner === team.code;
        g.gc.slice(0, 35).forEach((d, i) => { acc[i].all.push(d * sign); acc[i][win ? "win" : "loss"].push(d * sign); });
      }
      const avg = (xs) => (xs.length >= 3 ? Math.round(mean(xs)) : null);
      return acc.map((x, i) => ({ m: i + 1, n: x.all.length, avg: avg(x.all), win: avg(x.win), loss: avg(x.loss) })).filter((x) => x.avg != null);
    })(),
    // Games des 90 derniers jours, de la plus ancienne à la plus récente (graphiques).
    series: [...games].reverse().map((g) => {
      const t = g.teams.find((x) => x.code === team.code), o = g.teams.find((x) => x !== t);
      return { start: g.start, opp: o.code, side: t.side, win: g.winner === t.code, dur: gdur(g), gd15: t.g15 != null && o.g15 != null ? t.g15 - o.g15 : null, k: t.kills, d: o.kills };
    }),
    // Champions joués par poste.
    pool: ["top", "jungle", "mid", "bottom", "support"].map((role) => {
      const m = new Map();
      for (const g of games) { const t = g.teams.find((x) => x.code === team.code); const p = t.players.find((x) => x.role === role); if (!p) continue;
        const x = m.get(p.champ) || { games: 0, wins: 0 }; x.games++; if (g.winner === team.code) x.wins++; m.set(p.champ, x); }
      return { role, champs: [...m].sort((a, b) => b[1].games - a[1].games).slice(0, 5).map(([c, x]) => ({ ...champion(c), ...x })) };
    }),
    // Bans (games dont la draft vient de Leaguepedia) : ceux de l'équipe, et ceux que ses adversaires lui réservent.
    bans: (() => {
      const drafted = games.filter((g) => g.pb);
      const count = (mine) => {
        const m = new Map();
        for (const g of drafted) {
          const side = g.teams.find((x) => x.code === team.code).side;
          for (const st of g.pb) if (st.ban && st.c && (st.side === side) === mine) m.set(st.c, (m.get(st.c) || 0) + 1);
        }
        return [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, n]) => ({ ...champion(c), n }));
      };
      return { games: drafted.length, by: count(true), against: count(false) };
    })(),
    profile: games.length ? teamProfile(team.code, games) : null,
    roster: lineup.map((p) => {
      const rows = rowsOf((x, t, g) => x.id === p.id && inWindow.has(g));
      return { ...p, ...(ph.get(p.id) || {}), stats: rows.length ? aggPlayer(rows) : null };
    }),
    bench: bench.map((p) => ({ id: p.id, name: p.name, real: p.real, role: p.role, image: p.image })),
    upcoming,
    results: (state.history.get(key) || []).slice(0, 12),
  });
});

// ---------- carrière (Leaguepedia) : anciennes équipes et palmarès ----------
// L'API lolesports ne connaît que l'équipe actuelle : le parcours vient de la page Leaguepedia du joueur,
// lue une requête à la fois (le wiki limite fort) et gardée 3 jours sur disque.
const WIKI_DIR = path.join(DATA, "wiki");
fs.mkdirSync(WIKI_DIR, { recursive: true });
const WIKI_API = "https://lol.fandom.com/api.php";
const WIKI_UA = "recall.gg/1.0 (+https://recall.miraki.fr; calendrier esports perso)";
let wikiQueue = Promise.resolve();
// File d'attente : une requête au wiki à la fois, espacées d'1,5 s.
function wikiFetch(params) {
  const run = wikiQueue.then(async () => {
    const r = await fetch(`${WIKI_API}?${new URLSearchParams({ format: "json", ...params })}`, { headers: { "user-agent": WIKI_UA }, signal: AbortSignal.timeout(20000) });
    const d = await r.json();
    await new Promise((ok) => setTimeout(ok, 1500));
    if (d.error) throw new Error(`wiki: ${d.error.code}`);
    return d;
  });
  wikiQueue = run.catch(() => {});
  return run;
}
const unhtml = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/&#160;|&nbsp;/g, " ").replace(/&#8288;/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
const cells = (row) => [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)].map((m) => ({ attrs: m[1], html: m[2] }));
const tableAt = (html, i) => { const end = html.indexOf("</table>", i); return html.slice(i, end < 0 ? undefined : end); };
// « ≈2015-01-?? » → 2015-01-01 ; « Present » → null.
const wikiDate = (s) => {
  const m = unhtml(s).match(/(\d{4})-(\d{2}|\?\?)-(\d{2}|\?\?)/);
  return m ? `${m[1]}-${m[2] === "??" ? "01" : m[2]}-${m[3] === "??" ? "01" : m[3]}` : null;
};
function parseCareer(html) {
  const out = { teams: [], results: [], info: {} };
  const th = html.indexOf('class="player-team-history');
  if (th < 0) return null;
  const hist = tableAt(html, th);
  for (const row of hist.split(/<tr[^>]*>/).slice(1)) {
    const c = cells(row);
    if (c.length < 5) continue;
    const role = c[2].html.match(/title="([^"]+)"[^>]*class="([^"]*)"/);
    const exact = (cell) => cell.html.match(/toggle-section-hidden">([^<]+)</)?.[1] || cell.html;
    out.teams.push({
      region: unhtml(c[0].html), team: unhtml(c[1].attrs.match(/data-sort-value="([^"]+)"/)?.[1] || c[1].html),
      role: role?.[1] || null, sub: /\bsub\b/.test(role?.[2] || ""), trainee: /trainee/.test(role?.[2] || ""),
      start: wikiDate(exact(c[3])), end: /Present/.test(c[4].html) ? null : wikiDate(exact(c[4])), approx: /≈/.test(c[3].html),
    });
  }
  out.results = parseResults(html, html.indexOf("Tournament Results"));
  const ib = html.indexOf("InfoboxPlayer");
  if (ib > 0) {
    const box = unhtml(tableAt(html, ib).replace(/<\/t[dh]>/g, "|").replace(/<tr[^>]*>/g, "\n"));
    const field = (label) => box.match(new RegExp(`^\\s*${label}\\s*\\|\\s*([^|\\n]+)`, "m"))?.[1]?.trim() || null;
    out.info = { name: field("Name"), country: field("Country of Birth"), birthday: field("Birthday"), contract: field("Contract Expires") };
  }
  return out;
}
// Tableau des résultats en tournoi : le premier tableau triable après `from` (titre de section ou début de page).
function parseResults(html, from) {
  const out = [];
  const tStart = from < 0 ? -1 : html.indexOf('<table class="wikitable sortable', from);
  if (tStart < 0) return out;
  for (const row of tableAt(html, tStart).split(/<tr[^>]*>/).slice(1)) {
    const c = cells(row);
    if (c.length < 5 || !/achievements-date/.test(c[0].attrs)) continue;
    const team = [...c[4].html.matchAll(/title="([^"]+)"/g)].map((m) => m[1]).find((t) => !/\.png|Tooltip/.test(t));
    out.push({
      date: unhtml(c[0].html), place: unhtml(c[1].html), event: unhtml(c[2].html), league: c[2].html.match(/<span title="([^"]+)"/)?.[1] || null,
      last: unhtml(c[3].html.match(/achievements-lastresult-inner">([\s\S]*?)<\/span>/)?.[1] || ""), team: team ? unhtml(team) : null,
    });
  }
  return out;
}
const tokens = (s) => new Set(slugify(s).split("-").filter((x) => x.length > 1));
async function wikiPage(title) {
  const d = await wikiFetch({ action: "parse", page: title, prop: "text|links", redirects: "1", disablelimitreport: "1" });
  return { title: d.parse.title, html: d.parse.text["*"], links: (d.parse.links || []).map((l) => l["*"]) };
}
// Page du joueur : son pseudo, sinon (homonymes) la page « Pseudo (Prénom Nom) » dont le nom colle le mieux.
// La page joueur ne montre que les 10 derniers résultats : la sous-page « /Tournament Results » a tout.
async function withAllResults(title, career) {
  try {
    const all = parseResults((await wikiPage(`${title}/Tournament Results`)).html, 0);
    if (all.length > career.results.length) career.results = all;
  } catch (err) { log("info", "wiki", `${title}/Tournament Results indisponible : ${err.message}`); }
  return { title, ...career };
}
async function findCareer(name, real) {
  const first = await wikiPage(name);
  let career = parseCareer(first.html);
  if (career) return withAllResults(first.title, career);
  const want = tokens(real);
  const cands = first.links.filter((l) => l.toLowerCase().startsWith(`${name.toLowerCase()} (`));
  cands.sort((a, b) => [...tokens(b)].filter((t) => want.has(t)).length - [...tokens(a)].filter((t) => want.has(t)).length);
  for (const title of cands.slice(0, 2)) {
    const p = await wikiPage(title);
    career = parseCareer(p.html);
    if (career) return withAllResults(p.title, career);
  }
  return null;
}
const careerJobs = new Map();
function careerOf(id) {
  const info = playerIndex().get(id);
  if (!info) return Promise.resolve(null);
  const file = path.join(WIKI_DIR, `${id}.json`);
  const cached = readJson(file, null);
  if (cached && Date.now() - cached.at < (cached.data ? 3 : 1) * 86400e3) return Promise.resolve(cached.data);
  if (!careerJobs.has(id)) {
    const real = photoOf().get(id)?.real || "";
    careerJobs.set(id, findCareer(info.name, real)
      .then((data) => { saveJson(file, { at: Date.now(), data }); return data; })
      .catch((err) => { log("warn", "wiki", `${info.name}: ${err.message}`); return cached?.data || null; })
      .finally(() => careerJobs.delete(id)));
  }
  return careerJobs.get(id);
}
app.get("/api/profile/player/:key/career", async (req, res) => {
  const id = resolvePlayer(req.params.key);
  if (!id) return res.status(404).json({ error: "joueur inconnu" });
  const data = await careerOf(id);
  if (!data) return res.status(404).json({ error: "pas de page Leaguepedia pour ce joueur" });
  // Logos : ceux de lolesports quand l'équipe y existe encore (le CDN du wiki refuse le hotlink).
  const byName = new Map(state.teams.map((t) => [slugify(t.name), t]));
  const teams = data.teams.map((t) => { const m = byName.get(slugify(t.team)); return { ...t, logo: m?.image || null, slug: m?.slug || null }; });
  res.set("Cache-Control", "public, max-age=3600").json({ ...data, teams, source: `https://lol.fandom.com/wiki/${encodeURIComponent(data.title.replace(/ /g, "_"))}` });
});

// ---------- drafts complètes (Leaguepedia) : bans et ordre des picks ----------
// Le flux lolesports ne donne que les 5 champions de chaque équipe. Les pages « Picks and Bans » du wiki ont
// toute la draft : on ne les relit que quand leur révision change, et chaque game y est retrouvée par ses 10 picks.
const PB_PREFIXES = {
  worlds: ["{y} Season World Championship/"], msi: ["{y} Mid-Season Invitational/"], first_stand: ["{y} First Stand/"],
  ewc_lol: ["Esports World Cup {y}/"], lec: ["LEC/{y} Season/"], lfl: ["LFL/{y} Season/"], emea_masters: ["EMEA Masters/{y} Season/"],
  lck: ["LCK/{y} Season/"], lpl: ["LPL/{y} Season/"], lcs: ["LCS/{y} Season/"], lta_n: ["LTA North/{y} Season/"],
  lta_s: ["LTA South/{y} Season/"], lta_cross: ["LTA/{y} Season/"], lcp: ["LCP/{y} Season/"], "cblol-brazil": ["CBLOL/{y} Season/"],
  kespa_cup: ["KeSPA Cup {y}/"],
};
const PB_FILE = path.join(WIKI_DIR, "picksbans.json");
const pbStore = readJson(PB_FILE, { listed: {}, pages: {} }); // listed : préfixe → { at, titles } ; pages : titre → { rev, rows }
const champKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const pickKey = (blue, red) => `${[...blue].sort().join(",")}|${[...red].sort().join(",")}`;
// Colonnes d'une ligne : Phase, Équipe 1, Équipe 2, Score, Vainqueur, Patch, puis les 17 cases de draft dans l'ordre
// (6 bans, picks B1 R1-2 B2-3 R3, 4 bans, picks R4 B4-5 R5) ; la couleur de chaque case dit le côté.
function parsePicksBans(html) {
  const rows = [];
  for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const c = cells(m[1]);
    if (c.length < 23 || !/Patch/.test(c[5].html)) continue;
    const steps = [];
    for (const cell of c.slice(6, 23)) {
      const side = /pbh-blue/.test(cell.attrs) ? "blue" : /pbh-red/.test(cell.attrs) ? "red" : null;
      const ban = /pbh-ban/.test(cell.attrs);
      const champs = [...cell.html.matchAll(/data-champion="([^"]*)"/g)].map((x) => x[1]);
      if (!side) continue;
      if (ban) steps.push({ side, ban, c: champs[0] || null }); // ban passé : case vide
      else for (const ch of champs) steps.push({ side, ban, c: ch });
    }
    if (steps.filter((s) => !s.ban).length === 10) rows.push({ patch: unhtml(c[5].html), steps });
  }
  return rows;
}
// Les titres de toutes les pages de draft d'une ligue pour une année (relistés toutes les 12 h).
async function pbTitles(league, year) {
  const out = [];
  for (const tpl of PB_PREFIXES[league] || []) {
    const prefix = tpl.replace("{y}", year);
    const hit = pbStore.listed[prefix];
    if (hit && Date.now() - hit.at < 12 * 3600e3) { out.push(...hit.titles); continue; }
    const d = await wikiFetch({ action: "query", list: "allpages", apprefix: prefix, aplimit: "500" });
    const titles = d.query.allpages.map((p) => p.title).filter((t) => /\/Picks and Bans(\/|$)/.test(t));
    pbStore.listed[prefix] = { at: Date.now(), titles };
    out.push(...titles);
  }
  return out;
}
let pbRunning = false;
async function crawlDrafts() {
  if (pbRunning || !state.champions.keys) return;
  pbRunning = true;
  try {
    const todo = allGames().filter((g) => !g.pb && g.teams.every((t) => t.players?.length === 5));
    if (!todo.length) return;
    const titles = new Set();
    for (const k of new Set(todo.map((g) => `${g.league}|${g.start.slice(0, 4)}`))) {
      const [league, year] = k.split("|");
      for (const t of await pbTitles(league, year)) titles.add(t);
    }
    // Révisions courantes, 50 pages par requête : seules les pages modifiées sont relues.
    const list = [...titles];
    for (let i = 0; i < list.length; i += 50) {
      const d = await wikiFetch({ action: "query", prop: "revisions", rvprop: "ids", titles: list.slice(i, i + 50).join("|") });
      for (const p of Object.values(d.query.pages)) {
        const rev = p.revisions?.[0]?.revid;
        if (!rev || pbStore.pages[p.title]?.rev === rev) continue;
        try {
          const page = await wikiFetch({ action: "parse", page: p.title, prop: "text", disablelimitreport: "1" });
          pbStore.pages[p.title] = { rev, rows: parsePicksBans(page.parse.text["*"]) };
        } catch (err) { log("warn", "draft", `${p.title}: ${err.message}`); }
      }
    }
    saveJson(PB_FILE, pbStore);
    // Clé wiki (« jarvaniv », « renataglasc ») → id Data Dragon, puis index par jeu de picks.
    const idOf = (k) => state.champions.keys[k] || null;
    const index = new Map();
    for (const page of Object.values(pbStore.pages)) {
      for (const row of page.rows) {
        const steps = row.steps.map((s) => ({ ...s, c: s.c && idOf(s.c) }));
        if (steps.some((s) => !s.ban && !s.c)) continue;
        const picks = (side) => steps.filter((s) => !s.ban && s.side === side).map((s) => s.c);
        index.set(pickKey(picks("blue"), picks("red")), steps);
      }
    }
    let found = 0;
    for (const g of todo) {
      const side = (s) => g.teams.find((t) => t.side === s)?.players.map((p) => p.champ) || [];
      const steps = index.get(pickKey(side("blue"), side("red")));
      if (steps) { g.pb = steps; found++; }
    }
    if (found) saveJson(GAMES_FILE, state.games);
    log("info", "drafts", `${found}/${todo.length} games complétées (${list.length} pages wiki)`);
  } finally {
    pbRunning = false;
  }
}
// Draft prête pour le client : étapes dans l'ordre, avec le joueur pour chaque pick.
function draftSteps(g) {
  if (!g?.pb) return null;
  const who = new Map(g.teams.flatMap((t) => t.players.map((p) => [p.champ, { name: p.name, role: p.role, code: t.code }])));
  const code = Object.fromEntries(g.teams.map((t) => [t.side, t.code]));
  return g.pb.map((s) => ({ side: s.side, code: code[s.side], ban: s.ban, ...(s.c ? champion(s.c) : { id: null, name: "Pas de ban" }), ...(s.ban ? {} : who.get(s.c) && { player: who.get(s.c).name, role: who.get(s.c).role }) }));
}

// Recherche (comparateur) : joueurs vus en game et équipes actives.
app.get("/api/search", (req, res) => {
  const q = slugify(req.query.q || "");
  if (q.length < 2) return res.json({ players: [], teams: [] });
  const ph = photoOf();
  const players = [...playerIndex().values()].filter((p) => slugify(p.name).includes(q) || slugify(ph.get(p.id)?.real).includes(q))
    .sort((a, b) => (slugify(b.name) === q) - (slugify(a.name) === q) || b.last.localeCompare(a.last)).slice(0, 8)
    .map((p) => ({ id: p.id, name: p.name, team: p.team, role: p.role, image: ph.get(p.id)?.image || null }));
  const teams = state.teams.filter((t) => slugify(t.name).includes(q) || slugify(t.code).includes(q) || slugify(t.slug).includes(q))
    .filter((t) => state.lastMatch.has(teamKey(t)))
    .sort((a, b) => (slugify(b.code) === q) - (slugify(a.code) === q) || (state.lastMatch.get(teamKey(b))?.at || "").localeCompare(state.lastMatch.get(teamKey(a))?.at || "")).slice(0, 8)
    .map((t) => ({ slug: t.slug, code: t.code, name: t.name, image: t.image }));
  const champions = Object.entries(state.champions.names).filter(([id, name]) => slugify(name).includes(q) || slugify(id).includes(q))
    .sort((a, b) => slugify(a[1]).indexOf(q) - slugify(b[1]).indexOf(q)).slice(0, 6).map(([id]) => champion(id));
  res.json({ players, teams, champions });
});

// ---------- centre du match en direct ----------
// Une image toutes les 60 s depuis le début de la game (courbe de golds), complétée à chaque appel ;
// le flux « details » donne objets, dégâts et wards de chaque joueur.
const liveSeries = new Map(); // id de game → { zero, points: [[horloge, golds bleus, golds rouges, kills b, kills r, drakes b, drakes r, nashors b, nashors r]] }
const point = (zero, f) => [Math.max(0, Math.round((Date.parse(f.rfc460Timestamp) - zero) / 1000)), f.blueTeam.totalGold, f.redTeam.totalGold, f.blueTeam.totalKills, f.redTeam.totalKills, f.blueTeam.dragons.length, f.redTeam.dragons.length, f.blueTeam.barons, f.redTeam.barons, f.blueTeam.towers, f.redTeam.towers, f.blueTeam.inhibitors, f.redTeam.inhibitors];
const centerCache = new Map();
async function liveCenter(matchId) {
  const entry = state.live.get(matchId);
  const game = entry?.games.find((g) => g.state === "inProgress");
  if (!game) return null;
  const hit = centerCache.get(game.id);
  if (hit && Date.now() - hit.at < 8000) return hit.data;
  const t = isoTen(Date.now() - 60e3);
  const [w, det] = await Promise.all([gameWindow(game.id, t), gameDetails(game.id, t).catch(() => null)]);
  const frame = w?.frames?.at(-1);
  if (!frame) return null;
  let series = liveSeries.get(game.id);
  if (!series) {
    const first = await gameWindow(game.id);
    const f0 = first?.frames?.find((f) => f.gameState === "in_game");
    const zero = gameStart.get(game.id) || (f0 ? await spawnTime(game.id, Date.parse(f0.rfc460Timestamp)) : Date.parse(frame.rfc460Timestamp));
    gameStart.set(game.id, zero);
    const times = [];
    for (let x = zero + 60e3; x < Date.parse(frame.rfc460Timestamp) - 30e3; x += 60e3) times.push(x);
    const frames = new Array(times.length);
    await pool(times, 6, async (x, k) => { frames[k] = (await gameWindow(game.id, isoTen(x)).catch(() => null))?.frames?.[0] || null; });
    series = { zero, points: frames.filter(Boolean).map((f) => point(zero, f)) };
    liveSeries.set(game.id, series);
  }
  for (const id of liveSeries.keys()) if (![...state.live.values()].some((e) => e.games.some((g) => g.id === id && g.state === "inProgress"))) liveSeries.delete(id);
  const last = series.points.at(-1);
  const p = point(series.zero, frame);
  if (!last || p[0] - last[0] >= 20) series.points.push(p);
  const codeById = new Map(entry.ids.map((x) => [x.id, x.code]));
  const meta = w.gameMetadata;
  const detBy = new Map((det?.frames?.at(-1)?.participants || []).map((x) => [x.participantId, x]));
  const side = (md, fr, s) => ({
    code: codeById.get(md.esportsTeamId), side: s,
    kills: fr.totalKills, gold: fr.totalGold, towers: fr.towers, inhibitors: fr.inhibitors, barons: fr.barons, dragons: fr.dragons,
    players: md.participantMetadata.map((pm) => {
      const st = fr.participants.find((x) => x.participantId === pm.participantId) || {};
      const d = detBy.get(pm.participantId);
      return {
        id: pm.esportsPlayerId, name: stripTag(pm.summonerName), role: pm.role, champ: champion(pm.championId),
        level: st.level, k: st.kills, d: st.deaths, a: st.assists, cs: st.creepScore, gold: st.totalGold, hp: st.maxHealth ? Math.round((st.currentHealth / st.maxHealth) * 100) : null,
        dmg: d ? Math.round(d.championDamageShare * 100) : null, wards: d?.wardsPlaced ?? null, items: (d?.items || []).filter((i) => state.items[i] && !state.items[i].trinket).map(item),
      };
    }),
  });
  const blue = side(meta.blueTeamMetadata, frame.blueTeam, "blue"), red = side(meta.redTeamMetadata, frame.redTeam, "red");
  const order = entry.ids.map((x) => x.code);
  const data = {
    match: matchId, game: game.number, gameId: game.id, state: frame.gameState,
    clock: Math.max(0, Math.round((Date.parse(frame.rfc460Timestamp) - series.zero) / 1000)),
    teams: [blue, red].sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code)),
    blue: blue.code, red: red.code, points: series.points,
  };
  centerCache.set(game.id, { at: Date.now(), data });
  return data;
}
app.get("/api/live/:id", async (req, res) => {
  try {
    const d = await liveCenter(req.params.id);
    if (!d) return res.status(404).json({ error: "pas de game en cours" });
    res.set("Cache-Control", "no-store").json(d);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

// ---------- avant-match : stats comparées des deux équipes ----------

// Qui a fait le premier sang / la première tour / le premier drake : recherche dichotomique dans le flux
// (une image tous les 10 s), une dizaine d'appels par stat. Calculé une fois par game, gardé dans games.json.
async function firstFrame(gameId, start, end, pred) {
  let lo = start, hi = end;
  while (hi - lo > 10e3) {
    const mid = lo + Math.floor((hi - lo) / 20e3) * 10e3;
    const f = (await gameWindow(gameId, isoTen(mid)).catch(() => null))?.frames?.[0];
    if (f && pred(f)) hi = mid; else lo = mid;
  }
  const w = await gameWindow(gameId, isoTen(lo)).catch(() => null);
  return w?.frames?.find(pred) || (await gameWindow(gameId, isoTen(hi)).catch(() => null))?.frames?.find(pred) || null;
}
const firstJobs = new Map();
function computeFirsts(gameId) {
  const sum = state.games.games[gameId];
  if (!sum || sum.firsts !== undefined) return Promise.resolve();
  if (firstJobs.has(gameId)) return firstJobs.get(gameId);
  const job = (async () => {
    const start = Date.parse(sum.start), end = start + sum.dur * 1000;
    const code = { blue: sum.teams.find((t) => t.side === "blue")?.code, red: sum.teams.find((t) => t.side === "red")?.code };
    const total = (k) => sum.teams.reduce((n, t) => n + (Array.isArray(t[k]) ? t[k].length : t[k] || 0), 0);
    const side = (f, get) => (get(f.blueTeam) > 0 && !(get(f.redTeam) > 0) ? code.blue : get(f.redTeam) > 0 && !(get(f.blueTeam) > 0) ? code.red : null);
    const one = async (k, get) => {
      if (!total(k)) return null;
      const f = await firstFrame(gameId, start, end, (x) => get(x.blueTeam) + get(x.redTeam) > 0);
      return f ? side(f, get) : null;
    };
    const [blood, tower, drake] = [await one("kills", (t) => t.totalKills), await one("towers", (t) => t.towers), await one("dragons", (t) => t.dragons.length)];
    sum.firsts = { blood, tower, drake };
  })().catch(() => {}).finally(() => firstJobs.delete(gameId));
  firstJobs.set(gameId, job);
  return job;
}

// Games d'une équipe pour l'avant-match : celles du tournoi en cours, sinon ses 10 dernières toutes ligues.
function teamGames(code, ids) {
  const all = allGames().filter((g) => g.teams.some((t) => t.code === code)).sort((a, b) => b.start.localeCompare(a.start));
  const inT = all.filter((g) => ids.has(g.match));
  return inT.length >= 3 ? { games: inT, scope: "tournament" } : { games: all.slice(0, 10), scope: "recent" };
}
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function teamProfile(code, games) {
  const mine = (g) => g.teams.find((t) => t.code === code), theirs = (g) => g.teams.find((t) => t.code !== code);
  const wins = games.filter((g) => g.winner === code);
  const withFirsts = games.filter((g) => g.firsts);
  const rate = (k) => (withFirsts.length ? Math.round((withFirsts.filter((g) => g.firsts[k] === code).length / withFirsts.length) * 100) : null);
  // Lineup : les 5 joueurs de la game la plus récente ; leurs stats sur toutes les games retenues.
  const lineup = games[0] ? mine(games[0]).players : [];
  const set = new Set(games);
  const players = lineup.map((p) => ({ id: p.id, name: p.name, role: p.role, ...aggPlayer(rowsOf((x, t, g) => x.id === p.id && t.code === code && set.has(g))) }));
  const adv = games.filter((g) => mine(g).g15 != null && theirs(g).g15 != null);
  return {
    code, games: games.length, wins: wins.length,
    dur: Math.round(avg(games.map((g) => gdur(g))) || 0), winDur: Math.round(avg(wins.map((g) => gdur(g))) || 0),
    kills: +(avg(games.map((g) => mine(g).kills)) || 0).toFixed(1), deaths: +(avg(games.map((g) => theirs(g).kills)) || 0).toFixed(1),
    drakes: +(avg(games.map((g) => mine(g).dragons.length)) || 0).toFixed(1), barons: +(avg(games.map((g) => mine(g).barons)) || 0).toFixed(1),
    towers: +(avg(games.map((g) => mine(g).towers)) || 0).toFixed(1),
    gd15: adv.length ? Math.round(avg(adv.map((g) => mine(g).g15 - theirs(g).g15))) : null,
    firstBlood: rate("blood"), firstTower: rate("tower"), firstDrake: rate("drake"), firstsOf: withFirsts.length,
    players,
  };
}
app.get("/api/preview/:id", async (req, res) => {
  const raw = state.events.get(req.params.id);
  if (!raw) return res.status(404).json({ error: "match inconnu" });
  const ev = publicEvent(raw);
  if (ev.teams.some((t) => !t.code || t.code === "TBD")) return res.status(400).json({ error: "affiche pas encore connue" });
  try {
    const { tournament, ids } = await tournamentMatches(ev.league).catch(() => ({ tournament: null, ids: new Set() }));
    const picked = ev.teams.map((t) => teamGames(t.code, ids));
    const missing = picked.flatMap((x) => x.games).filter((g) => g.firsts === undefined);
    // Les « premiers » manquants se calculent en tâche de fond (quelques secondes par game).
    let pending = false;
    if (missing.length) {
      const jobs = Promise.all(missing.map((g) => computeFirsts(g.id))).then(() => saveJson(GAMES_FILE, state.games));
      pending = await Promise.race([jobs.then(() => false), new Promise((r) => setTimeout(() => r(true), 4000))]);
    }
    res.json({
      id: ev.id, league: ev.league, start: ev.start, bestOf: ev.bestOf, block: ev.block,
      teams: ev.teams.map((t, i) => ({ ...pubTeam(t), ...teamProfile(t.code, picked[i].games), scope: picked[i].scope })),
      tournament: tournament?.label || null, h2h: context(raw).h2h, pending,
    });
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

// En tâche de fond : les « premiers » des équipes qui jouent dans les 3 prochains jours sont prêts d'avance.
async function warmPreviews() {
  const soon = [...state.events.values()].filter((e) => e.state === "unstarted" && Date.parse(e.start) - Date.now() < 3 * 86400e3 && e.teams.every((t) => t.code && t.code !== "TBD"));
  const todo = new Set();
  for (const ev of soon) {
    const { ids } = await tournamentMatches(ev.league).catch(() => ({ ids: new Set() }));
    for (const t of ev.teams) for (const g of teamGames(t.code, ids).games) if (g.firsts === undefined) todo.add(g.id);
  }
  await pool([...todo], 3, (id) => computeFirsts(id));
  if (todo.size) saveJson(GAMES_FILE, state.games);
}

// Classement des joueurs du tournoi en cours d'une ligue.
const playersCache = new Map();
app.get("/api/players", async (req, res) => {
  const slug = req.query.league;
  if (slug !== "all" && !LEAGUES.includes(slug)) return res.status(400).json({ error: "ligue inconnue" });
  // ?v=2 : les champions (nom + URL d'image répétés ~1 500 fois) passent dans un dictionnaire commun.
  const send = (data) => {
    if (req.query.v !== "2") return res.json(data);
    const champs = {};
    const players = data.players.map((p) => ({ ...p, champs: p.champs?.map((c) => { champs[c.id] ||= { name: c.name, image: c.image }; return [c.id, c.games]; }) }));
    res.json({ ...data, players, champs });
  };
  const hit = playersCache.get(slug);
  if (hit && Date.now() - hit.at < 10 * 60e3) return send(hit.data);
  try {
    const { tournament, games: picked } = await gamesOf(slug);
    const games = picked.sort((a, b) => a.start.localeCompare(b.start));
    const ids = new Set(games.map((g) => g.match));
    const photo = photoOf();
    const set = new Set(games);
    const byPlayer = new Map();
    for (const r of rowsOf((p, t, g) => set.has(g))) { if (!byPlayer.has(r.p.id)) byPlayer.set(r.p.id, []); byPlayer.get(r.p.id).push(r); }
    // rowsOf trie du plus récent au plus ancien : la 1re ligne donne le nom, l'équipe et le rôle actuels.
    const players = [...byPlayer].map(([id, rows]) => ({ id, name: rows[0].p.name, team: rows[0].t.code, role: rows[0].p.role, ...(photo.get(id) || {}), ...aggPlayer(rows) }));
    const data = { league: slug, tournament, games: games.length, matches: ids.size, players };
    if (!crawling) playersCache.set(slug, { at: Date.now(), data });
    send(data);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

// ---------- stats : champions, équipes, records et tendances d'une compétition (ou de toutes les ligues sur 4 mois) ----------
const statsCache = new Map();
async function gamesOf(scope) {
  if (scope === "all") return { tournament: null, games: allGames() };
  const { tournament, ids } = await tournamentMatches(scope);
  return { tournament, games: allGames().filter((g) => ids.has(g.match)) };
}
const pctR = (n, d) => (d ? Math.round((n / d) * 100) : null);
function statsOf(games) {
  const rows = rowsOf((p, t, g) => games.has(g));
  const n = games.size;
  // --- champions ---
  const champs = new Map();
  for (const r of rows) {
    const c = champs.get(r.p.champ) || { picks: 0, wins: 0, k: 0, d: 0, a: 0, roles: {}, blue: 0, blueW: 0, gd: [], dmg: [] };
    const win = r.g.winner === r.t.code;
    c.picks++; if (win) c.wins++; c.k += r.p.k; c.d += r.p.d; c.a += r.p.a;
    c.roles[r.p.role] = (c.roles[r.p.role] || 0) + 1;
    if (r.t.side === "blue") { c.blue++; if (win) c.blueW++; }
    if (r.p.x?.g15 != null && r.o?.x?.g15 != null) c.gd.push(r.p.x.g15 - r.o.x.g15);
    if (r.p.x?.dmg != null) c.dmg.push(r.p.x.dmg * 100);
    champs.set(r.p.champ, c);
  }
  // Bans : seulement pour les games dont la draft complète vient de Leaguepedia (`pb`).
  const bans = new Map();
  let withBans = 0;
  for (const g of games) {
    if (!g.pb) continue;
    withBans++;
    for (const st of g.pb) if (st.ban && st.c) bans.set(st.c, (bans.get(st.c) || 0) + 1);
  }
  for (const id of bans.keys()) if (!champs.has(id)) champs.set(id, { picks: 0, wins: 0, k: 0, d: 0, a: 0, roles: {}, gd: [], dmg: [] });
  const champions = [...champs].map(([id, c]) => ({
    ...champion(id), picks: c.picks, wins: c.wins, bans: bans.get(id) || 0, banRate: pctR(bans.get(id) || 0, withBans),
    presence: pctR(c.picks + (bans.get(id) || 0), n), kda: +((c.k + c.a) / Math.max(1, c.d)).toFixed(2),
    role: Object.entries(c.roles).sort((a, b) => b[1] - a[1])[0]?.[0] || null, roles: c.roles,
    gd15: c.gd.length ? Math.round(mean(c.gd)) : null, dmg: c.dmg.length ? round(mean(c.dmg)) : null,
  })).sort((a, b) => b.picks + b.bans - a.picks - a.bans);
  // --- équipes ---
  const teams = new Map();
  for (const g of games) for (const t of g.teams) {
    const o = g.teams.find((x) => x !== t), win = g.winner === t.code;
    const x = teams.get(t.code) || { code: t.code, games: 0, wins: 0, dur: 0, kills: 0, deaths: 0, drakes: 0, barons: 0, towers: 0, blue: 0, blueW: 0, gd: [], behind: 0, comeback: 0, ahead: 0, thrown: 0, firsts: 0, fb: 0, ft: 0, fd: 0, souls: 0 };
    x.games++; if (win) x.wins++; x.dur += gdur(g); x.kills += t.kills; x.deaths += o.kills;
    x.drakes += t.dragons.length; x.barons += t.barons; x.towers += t.towers;
    if (t.dragons.length >= 4) x.souls++;
    if (t.side === "blue") { x.blue++; if (win) x.blueW++; }
    if (t.g15 != null && o.g15 != null) {
      const d = t.g15 - o.g15; x.gd.push(d);
      if (d < -1000) { x.behind++; if (win) x.comeback++; }
      if (d > 1000) { x.ahead++; if (!win) x.thrown++; }
    }
    if (g.firsts) { x.firsts++; if (g.firsts.blood === t.code) x.fb++; if (g.firsts.tower === t.code) x.ft++; if (g.firsts.drake === t.code) x.fd++; }
    teams.set(t.code, x);
  }
  const teamList = [...teams.values()].map((x) => {
    const info = teamInfo(x.code);
    return {
      code: x.code, name: info?.name || x.code, image: info?.image || null, slug: info?.slug || null, games: x.games, wins: x.wins,
      dur: Math.round(x.dur / x.games), kpm: round(x.kills / (x.dur / 60), 2), kills: round(x.kills / x.games), deaths: round(x.deaths / x.games),
      drakes: round(x.drakes / x.games), barons: round(x.barons / x.games), towers: round(x.towers / x.games), souls: pctR(x.souls, x.games),
      blueWr: pctR(x.blueW, x.blue), redWr: pctR(x.wins - x.blueW, x.games - x.blue), blue: x.blue,
      gd15: x.gd.length ? Math.round(mean(x.gd)) : null,
      comeback: x.behind ? { n: x.comeback, of: x.behind } : null, thrown: x.ahead ? { n: x.thrown, of: x.ahead } : null,
      fb: x.firsts >= 3 ? pctR(x.fb, x.firsts) : null, ft: x.firsts >= 3 ? pctR(x.ft, x.firsts) : null, fd: x.firsts >= 3 ? pctR(x.fd, x.firsts) : null,
    };
  }).sort((a, b) => b.wins / b.games - a.wins / a.games);
  // --- tendances de la compétition : ce qui fait gagner ---
  const list = [...games];
  const blueWins = list.filter((g) => g.teams.find((t) => t.side === "blue")?.code === g.winner).length;
  const conv = (pick) => { const xs = list.map(pick).filter(Boolean); return { n: xs.filter((c) => c === "win").length, of: xs.length }; };
  const firstConv = (k) => conv((g) => (g.firsts?.[k] ? (g.firsts[k] === g.winner ? "win" : "loss") : null));
  const leadConv = conv((g) => { const [a, b] = g.teams; if (a.g15 == null || b.g15 == null || a.g15 === b.g15) return null; return (a.g15 > b.g15 ? a : b).code === g.winner ? "win" : "loss"; });
  const big = conv((g) => { const [a, b] = g.teams; if (a.g15 == null || b.g15 == null || Math.abs(a.g15 - b.g15) < 3000) return null; return (a.g15 > b.g15 ? a : b).code === g.winner ? "win" : "loss"; });
  const baronConv = conv((g) => { const [a, b] = g.teams; if (a.barons === b.barons) return null; return (a.barons > b.barons ? a : b).code === g.winner ? "win" : "loss"; });
  const soulConv = conv((g) => { const s = g.teams.find((t) => t.dragons.length >= 4); return s ? (s.code === g.winner ? "win" : "loss") : null; });
  const drakeTypes = {};
  for (const g of list) for (const t of g.teams) for (const d of t.dragons) drakeTypes[d] = (drakeTypes[d] || 0) + 1;
  const durations = list.map((g) => gdur(g));
  const trends = {
    games: n, dur: Math.round(mean(durations) || 0), kpm: round(list.reduce((s, g) => s + g.teams[0].kills + g.teams[1].kills, 0) / Math.max(1, durations.reduce((a, b) => a + b, 0) / 60), 2),
    blue: { n: blueWins, of: n }, firstBlood: firstConv("blood"), firstTower: firstConv("tower"), firstDrake: firstConv("drake"),
    lead15: leadConv, bigLead15: big, baron: baronConv, soul: soulConv, drakeTypes,
    durHist: [20, 25, 30, 35, 40].map((m, i, a) => ({ from: i ? a[i - 1] : 0, to: m, n: durations.filter((d) => d >= (i ? a[i - 1] : 0) * 60 && d < m * 60).length })).concat([{ from: 40, to: null, n: durations.filter((d) => d >= 2400).length }]),
  };
  // --- records (une game) ---
  const gameRef = (g) => ({ match: g.match, game: g.n, start: g.start, league: g.league, teams: g.teams.map((t) => t.code), winner: g.winner, dur: gdur(g) });
  const best = (items, score, n_ = 5) => items.map((x) => [score(x), x]).filter(([s]) => s != null && Number.isFinite(s)).sort((a, b) => b[0] - a[0]).slice(0, n_);
  const pRec = (score, fmt) => best(rows, score).map(([v, r]) => ({ v, label: fmt(r), player: r.p.name, id: r.p.id, team: r.t.code, champ: champion(r.p.champ), ...gameRef(r.g) }));
  const gRec = (score, fmt) => best(list, score).map(([v, g]) => ({ v, label: fmt(g), ...gameRef(g) }));
  const records = [
    { key: "kills", title: "Le plus de kills", unit: "kills", list: pRec((r) => r.p.k, (r) => `${r.p.k}/${r.p.d}/${r.p.a}`) },
    { key: "kda", title: "Meilleure ligne sans mourir", unit: "kills + assists", list: pRec((r) => (r.p.d === 0 ? r.p.k + r.p.a : null), (r) => `${r.p.k}/0/${r.p.a}`) },
    { key: "csm", title: "Le plus de CS par minute", unit: "CS/min", list: pRec((r) => (r.p.role === "support" ? null : +(r.p.cs / (gdur(r.g) / 60)).toFixed(1)), (r) => `${r.p.cs} CS en ${Math.round(gdur(r.g) / 60)} min`) },
    { key: "dmg", title: "Plus grosse part des dégâts", unit: "% de l'équipe", list: pRec((r) => (r.p.x?.dmg != null ? round(r.p.x.dmg * 100) : null), (r) => `${r.p.k}/${r.p.d}/${r.p.a}`) },
    { key: "gd15", title: "Plus grosse avance en lane à 15 min", unit: "golds d'avance", list: pRec((r) => (r.p.x?.g15 != null && r.o?.x?.g15 != null ? r.p.x.g15 - r.o.x.g15 : null), (r) => `contre ${r.o?.name || "?"} (${champion(r.o?.champ).name})`) },
    { key: "comeback", title: "Plus gros comebacks", unit: "golds de retard à 15 min", list: gRec((g) => { const w = g.teams.find((t) => t.code === g.winner), l = g.teams.find((t) => t !== w); return w?.g15 != null && l?.g15 != null && l.g15 > w.g15 ? l.g15 - w.g15 : null; }, (g) => `${g.winner} l'emporte quand même`) },
    { key: "bloody", title: "Games les plus sanglantes", unit: "kills au total", list: gRec((g) => g.teams[0].kills + g.teams[1].kills, (g) => `${g.teams[0].code} ${g.teams[0].kills} – ${g.teams[1].kills} ${g.teams[1].code}`) },
    { key: "long", title: "Games les plus longues", unit: "minutes", list: gRec((g) => gdur(g), (g) => `${Math.floor(gdur(g) / 60)}:${String(gdur(g) % 60).padStart(2, "0")}`) },
    { key: "short", title: "Games les plus courtes", unit: "minutes", list: gRec((g) => -gdur(g), (g) => `${Math.floor(gdur(g) / 60)}:${String(gdur(g) % 60).padStart(2, "0")}`) },
  ];
  // --- synergies : duos de champions d'une même équipe (bot/support, jungle/mid, top/jungle) ---
  const PAIRS = [["bottom", "support", "Bot + support"], ["jungle", "mid", "Jungle + mid"], ["top", "jungle", "Top + jungle"]];
  const duoMap = new Map();
  for (const g of list) for (const t of g.teams) {
    const by = Object.fromEntries(t.players.map((p) => [p.role, p.champ]));
    for (const [r1, r2] of PAIRS) {
      if (!by[r1] || !by[r2]) continue;
      const k = `${r1}|${by[r1]}|${by[r2]}`;
      const d = duoMap.get(k) || { pair: `${r1}+${r2}`, a: by[r1], b: by[r2], games: 0, wins: 0 };
      d.games++; if (g.winner === t.code) d.wins++;
      duoMap.set(k, d);
    }
  }
  const duos = PAIRS.map(([r1, r2, label]) => ({
    pair: `${r1}+${r2}`, label,
    list: [...duoMap.values()].filter((d) => d.pair === `${r1}+${r2}` && d.games >= 3)
      .sort((x, y) => y.games - x.games || y.wins / y.games - x.wins / x.games).slice(0, 12)
      .map((d) => ({ a: champion(d.a), b: champion(d.b), games: d.games, wins: d.wins })),
  }));
  // --- draft : premier pick, picks à l'aveugle / en contre (Leaguepedia, games avec `pb`) ---
  const fp = { n: 0, of: 0 }, fpChamps = new Map(), blindCounter = new Map(), slot = new Map();
  for (const g of list) {
    if (!g.pb) continue;
    const picks = g.pb.filter((st) => !st.ban && st.c);
    if (picks.length !== 10) continue;
    const sideCode = Object.fromEntries(g.teams.map((t) => [t.side, t.code]));
    const roleOf = new Map(g.teams.flatMap((t) => t.players.map((p) => [`${t.side}|${p.champ}`, p.role])));
    const first = picks[0];
    fp.of++; if (sideCode[first.side] === g.winner) fp.n++;
    const f = fpChamps.get(first.c) || { n: 0, w: 0 }; f.n++; if (sideCode[first.side] === g.winner) f.w++; fpChamps.set(first.c, f);
    picks.forEach((st, i) => {
      const role = roleOf.get(`${st.side}|${st.c}`);
      const win = sideCode[st.side] === g.winner;
      const sl = slot.get(i) || { n: 0, w: 0 }; sl.n++; if (win) sl.w++; slot.set(i, sl);
      if (!role) return;
      const oppSide = st.side === "blue" ? "red" : "blue";
      const j = picks.findIndex((x) => x.side === oppSide && roleOf.get(`${oppSide}|${x.c}`) === role);
      if (j < 0) return;
      const key = j < i ? "counter" : "blind"; // choisi après le vis-à-vis = en contre
      const c = blindCounter.get(st.c) || { blind: { n: 0, w: 0 }, counter: { n: 0, w: 0 }, role };
      c[key].n++; if (win) c[key].w++;
      blindCounter.set(st.c, c);
    });
  }
  const tot = [...blindCounter.values()].reduce((a, c) => ({ bn: a.bn + c.blind.n, bw: a.bw + c.blind.w, cn: a.cn + c.counter.n, cw: a.cw + c.counter.w }), { bn: 0, bw: 0, cn: 0, cw: 0 });
  const draft = {
    games: fp.of, firstPick: fp,
    blind: { n: tot.bw, of: tot.bn }, counter: { n: tot.cw, of: tot.cn },
    firstPickChamps: [...fpChamps].sort((a, b) => b[1].n - a[1].n).slice(0, 8).map(([id, x]) => ({ ...champion(id), n: x.n, wins: x.w })),
    champs: [...blindCounter].filter(([, c]) => c.blind.n + c.counter.n >= 5).sort((a, b) => (b[1].blind.n + b[1].counter.n) - (a[1].blind.n + a[1].counter.n)).slice(0, 20)
      .map(([id, c]) => ({ ...champion(id), role: c.role, blind: { n: c.blind.w, of: c.blind.n }, counter: { n: c.counter.w, of: c.counter.n } })),
  };
  return { games: n, withBans, champions, teams: teamList, trends, records, duos, draft };
}
app.get("/api/stats", async (req, res) => {
  const scope = req.query.league === "all" ? "all" : req.query.league;
  if (scope !== "all" && !LEAGUES.includes(scope)) return res.status(400).json({ error: "ligue inconnue" });
  const hit = statsCache.get(scope);
  if (hit && Date.now() - hit.at < 10 * 60e3) return res.json(hit.data);
  try {
    const { tournament, games } = await gamesOf(scope);
    const data = { league: scope, tournament: tournament?.label || null, ...statsOf(new Set(games)) };
    if (!crawling) statsCache.set(scope, { at: Date.now(), data });
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
});

// Page champion : rôles, joueurs, builds, duels en lane, victoires selon la durée, popularité semaine par semaine.
app.get("/api/profile/champion/:id", (req, res) => {
  const key = slugify(req.params.id);
  const id = Object.keys(state.champions.names).find((c) => slugify(c) === key || slugify(state.champions.names[c]) === key);
  if (!id) return res.status(404).json({ error: "champion inconnu" });
  const rows = rowsOf((p) => p.champ === id);
  const total = allGames().length;
  const drafted = allGames().filter((g) => g.pb);
  const bans = drafted.filter((g) => g.pb.some((st) => st.ban && st.c === id)).length;
  const win = (r) => r.g.winner === r.t.code;
  const group = (keyOf, extra = () => ({})) => {
    const m = new Map();
    for (const r of rows) {
      const k = keyOf(r); if (k == null) continue;
      const x = m.get(k) || { key: k, games: 0, wins: 0, k: 0, d: 0, a: 0, gd: [], ...extra(r) };
      x.games++; if (win(r)) x.wins++; x.k += r.p.k; x.d += r.p.d; x.a += r.p.a;
      if (r.p.x?.g15 != null && r.o?.x?.g15 != null) x.gd.push(r.p.x.g15 - r.o.x.g15);
      m.set(k, x);
    }
    return [...m.values()].map(({ gd, ...x }) => ({ ...x, kda: +((x.k + x.a) / Math.max(1, x.d)).toFixed(2), gd15: gd.length ? Math.round(mean(gd)) : null })).sort((a, b) => b.games - a.games);
  };
  // Builds : objets finis, comptés une fois par game.
  const items = new Map();
  for (const r of rows) for (const it of new Set((r.p.x?.items || []).filter(finished))) {
    const x = items.get(it) || { n: 0, wins: 0 }; x.n++; if (win(r)) x.wins++; items.set(it, x);
  }
  const withItems = rows.filter((r) => r.p.x?.items).length;
  // Popularité : part des games de la semaine où il est joué (au moins 10 games dans la semaine).
  const week = (s) => { const d = new Date(s); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
  const perWeek = new Map();
  for (const g of allGames()) { const w = week(g.start); const x = perWeek.get(w) || { games: 0, picks: 0 }; x.games++; perWeek.set(w, x); }
  for (const r of rows) perWeek.get(week(r.g.start)).picks++;
  const all = aggPlayer(rows);
  res.json({
    ...champion(id), games: rows.length, wins: rows.filter(win).length, presence: pctR(new Set(rows.map((r) => r.g)).size + bans, total), total,
    bans, banRate: pctR(bans, drafted.length),
    stats: { kda: all.kda, kp: all.kp, csm: all.csm, gd15: all.gd15, csd15: all.csd15, dmg: all.dmg, gpm: all.gpm, dur: Math.round(mean(rows.map((r) => gdur(r.g))) || 0) },
    sides: ["blue", "red"].map((s) => { const xs = rows.filter((r) => r.t.side === s); return { side: s, games: xs.length, wins: xs.filter(win).length }; }),
    roles: group((r) => r.p.role),
    leagues: group((r) => r.g.league).map((x) => ({ ...x, name: state.leagues.get(x.key)?.name || x.key })),
    players: group((r) => r.p.id, (r) => ({ name: r.p.name, team: r.t.code, role: r.p.role })).slice(0, 15).map((x) => ({ ...x, ...(photoOf().get(x.key) || {}) })),
    matchups: group((r) => r.o?.champ ?? null).filter((x) => x.games >= 2).slice(0, 12).map((x) => ({ ...x, ...champion(x.key) })),
    duration: [[0, 25], [25, 30], [30, 35], [35, 99]].map(([a, b]) => { const xs = rows.filter((r) => gdur(r.g) >= a * 60 && gdur(r.g) < b * 60); return { from: a, to: b === 99 ? null : b, games: xs.length, wins: xs.filter(win).length }; }),
    build: [...items].sort((a, b) => b[1].n - a[1].n).slice(0, 10).map(([it, x]) => ({ ...item(it), n: x.n, wins: x.wins, rate: pctR(x.n, withItems) })),
    weeks: [...perWeek].sort((a, b) => a[0].localeCompare(b[0])).filter(([, x]) => x.games >= 10).map(([w, x]) => ({ week: w, games: x.games, picks: x.picks })),
    recent: rows.slice(0, 15).map((r) => ({ match: r.g.match, game: r.g.n, start: r.g.start, league: r.g.league, team: r.t.code, opp: r.ot.code, win: win(r),
      player: r.p.name, playerId: r.p.id, role: r.p.role, k: r.p.k, d: r.p.d, a: r.p.a, vs: r.o ? champion(r.o.champ) : null })),
  });
});

// Fiche champion : qui le joue, avec quel succès, et ses dernières games (toutes ligues suivies, 4 mois).
app.get("/api/champion/:id", (req, res) => {
  const id = req.params.id;
  const rows = [];
  for (const g of allGames()) for (const t of g.teams) for (const p of t.players) {
    if (p.champ !== id) continue;
    const opp = g.teams.find((x) => x !== t);
    rows.push({ match: g.match, game: g.n, start: g.start, league: g.league, team: t.code, opp: opp.code, win: g.winner === t.code,
      player: p.name, playerId: p.id, role: p.role, k: p.k, d: p.d, a: p.a });
  }
  rows.sort((a, b) => b.start.localeCompare(a.start));
  const by = (key) => {
    const m = new Map();
    for (const r of rows) {
      const x = m.get(r[key]) || { games: 0, wins: 0, k: 0, d: 0, a: 0, name: r.player, team: r.team, role: r.role, id: r.playerId };
      x.games++; if (r.win) x.wins++; x.k += r.k; x.d += r.d; x.a += r.a;
      m.set(r[key], x);
    }
    return [...m.entries()].sort((a, b) => b[1].games - a[1].games);
  };
  res.json({
    ...champion(id), games: rows.length, wins: rows.filter((r) => r.win).length,
    roles: by("role").map(([role, x]) => ({ role, games: x.games, wins: x.wins })),
    players: by("playerId").slice(0, 12).map(([, x]) => x),
    recent: rows.slice(0, 15),
  });
});

// Ouvre la VOD d'une game au coup d'envoi (ou à `at` secondes de partie) : le début publié est celui de la draft,
// on s'ancre donc sur la fin (chute du nexus) moins la durée de la game.
app.get("/go/vod", async (req, res) => {
  const { match, n } = req.query;
  if (!/^\d+$/.test(match || "") || !/^\d+$/.test(n || "")) return res.sendStatus(400);
  try {
    const m = (await api("getEventDetails", { id: match })).event?.match;
    const g = m?.games?.find((x) => String(x.number) === n);
    const vods = (g?.vods || []).filter((v) => ["youtube", "twitch"].includes(v.provider));
    const v = vods.find((x) => x.locale === "fr-FR") || vods.find((x) => x.locale?.startsWith("en")) || vods[0];
    if (!v) return res.redirect(`/#resultats`);
    const sum = state.games.games[g.id];
    const ref = vods.find((x) => x.endMillis);
    const draft = sum && ref ? ref.endMillis / 1000 - sum.dur - ref.startMillis / 1000 : 0;
    const start = sum && v.endMillis ? v.endMillis / 1000 - sum.dur : v.startMillis / 1000 + draft;
    const t = Math.max(0, Math.round(start + Number(req.query.at || 0) - 5));
    res.redirect(v.provider === "youtube" ? `https://www.youtube.com/watch?v=${v.parameter}&t=${t}s` : `https://www.twitch.tv/videos/${v.parameter}?t=${t}s`);
  } catch {
    res.redirect(`/#resultats`);
  }
});

// ---------- images de partage (aperçus Discord, iMessage…) ----------

const OG_FONTS = ["og-fonts/Anton.ttf", "og-fonts/Inter.ttf"];
const xmlEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
const svgPng = (svg, width) => new Resvg(svg, { fitTo: width ? { mode: "width", value: width } : undefined, font: { fontFiles: OG_FONTS, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render();
const dataUri = async (url) => { try { const { buf, type } = await fetchImage(url); return `data:${type};base64,${buf.toString("base64")}`; } catch { return null; } };

// Même extraction de couleur que le front (teinte dominante saturée du logo), rendue ici par resvg.
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > .5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
const hueCache = new Map();
async function teamColor(team) {
  const fallback = { h: [...(team.code || "x")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % 360, s: 10 };
  if (!team.image || team.code === "TBD") return { h: 220, s: 6 };
  if (hueCache.has(team.image)) return hueCache.get(team.image);
  let out = fallback;
  const uri = await dataUri(team.image);
  if (uri) try {
    const px = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="40"><image width="40" height="40" xlink:href="${uri}"/></svg>`).pixels;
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
  hueCache.set(team.image, out);
  return out;
}

const ogDay = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", timeZone: "Europe/Paris" });
const ogHour = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
const W = 1200, H = 630;
// Diagonale de l'affiche (dégradé à 160°) : de (0, 533) à (1200, 97).
const DIAG_A = "0,0 1200,0 1200,97 0,533", DIAG_B = "0,533 1200,97 1200,630 0,630";

// Affiche du match, sans jamais le score (un lien partagé ne doit spoiler personne).
async function ogMatchSvg(ev) {
  const [a, b] = ev.teams;
  const [ca, cb] = await Promise.all([teamColor(a), teamColor(b)]);
  const [la, lb] = await Promise.all([a.image ? dataUri(a.image) : null, b.image ? dataUri(b.image) : null]);
  const league = state.leagues.get(ev.league)?.name || ev.league;
  const codeA = a.code && a.code !== "TBD" ? a.code : "À déf.", codeB = b.code && b.code !== "TBD" ? b.code : "À déf.";
  const size = Math.min(200, Math.floor(480 / (Math.max(codeA.length, codeB.length) * .5)));
  const d = new Date(ev.start);
  const when = ev.state === "inProgress" ? "● EN DIRECT" : ev.state === "completed" ? "TERMINÉ" : `${ogDay.format(d)} · ${ogHour.format(d)}`.toUpperCase();
  const right = ev.state === "completed" ? "Revoir les games sur recall.gg" : `${ev.bestOf ? "BO" + ev.bestOf + " · " : ""}recall.gg`;
  const mark = (uri, x, y, clip) => (uri ? `<g clip-path="url(#${clip})" opacity=".16" filter="url(#mono)"><image xlink:href="${uri}" x="${x}" y="${y}" width="560" height="560" preserveAspectRatio="xMidYMid meet"/></g>` : "");
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <clipPath id="ca"><polygon points="${DIAG_A}"/></clipPath><clipPath id="cb"><polygon points="${DIAG_B}"/></clipPath>
    <filter id="mono"><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="2.2"/><feFuncG type="linear" slope="2.2"/><feFuncB type="linear" slope="2.2"/></feComponentTransfer></filter>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset=".4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".5"/></linearGradient>
  </defs>
  <polygon points="${DIAG_A}" fill="hsl(${ca.h}, ${ca.s}%, 36%)"/><polygon points="${DIAG_B}" fill="hsl(${cb.h}, ${cb.s}%, 30%)"/>
  ${mark(la, -70, -90, "ca")}${mark(lb, 710, 160, "cb")}
  <rect width="${W}" height="${H}" fill="url(#shade)"/>
  <g fill="#fff" font-family="Inter" font-size="24" letter-spacing="5" stroke="#fff" stroke-width=".9">
    <text x="64" y="84">${xmlEsc(league.toUpperCase())}</text>
    <text x="1136" y="84" text-anchor="end">${xmlEsc((ev.block || "").toUpperCase())}</text>
  </g>
  <g fill="#fff" font-family="Anton" font-size="${size}">
    <text x="60" y="${190 + size * .82}">${xmlEsc(codeA.toUpperCase())}</text>
    <text x="1140" y="${190 + size * .82}" text-anchor="end">${xmlEsc(codeB.toUpperCase())}</text>
  </g>
  <text x="600" y="${190 + size * .78}" text-anchor="middle" fill="#fff" fill-opacity=".85" font-family="Inter" font-style="italic" font-size="34">contre</text>
  <rect x="64" y="500" width="1072" height="3" fill="#fff" fill-opacity=".85"/>
  <text x="64" y="576" fill="#fff" font-family="Anton" font-size="52">${xmlEsc(when)}</text>
  <text x="1136" y="570" text-anchor="end" fill="#fff" font-family="Inter" font-size="28" stroke="#fff" stroke-width=".6">${xmlEsc(right)}</text>
</svg>`;
}

function ogBrandSvg(title, lines) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs><radialGradient id="glow" cx=".5" cy="-.2" r=".9"><stop offset="0" stop-color="#7882ff" stop-opacity=".28"/><stop offset="1" stop-color="#7882ff" stop-opacity="0"/></radialGradient></defs>
  <rect width="${W}" height="${H}" fill="#08090B"/><rect width="${W}" height="${H}" fill="url(#glow)"/>
  <path d="M64 56h36l-15 24 15 24H64l15-24z" fill="#F1F2F4"/>
  <text x="116" y="96" fill="#F1F2F4" font-family="Inter" font-size="36" stroke="#F1F2F4" stroke-width="1.2">recall<tspan fill="#6B6F78" stroke="#6B6F78">.gg</tspan></text>
  <text x="64" y="250" fill="#F1F2F4" font-family="Anton" font-size="120">${xmlEsc(title)}</text>
  ${lines}
</svg>`;
}

// Carte « je mets 3–1 KC » : logos, sigles, score annoncé.
async function ogPickSvg(sh) {
  const ev = sh.ev, [a, b] = ev.teams, p = sh.pick;
  const [la, lb] = await Promise.all([a.image ? dataUri(a.image) : null, b.image ? dataUri(b.image) : null]);
  const league = state.leagues.get(ev.league)?.name || ev.league;
  const d = new Date(ev.start);
  const winner = p.winner === a.code ? a : b;
  const sc = p.score ? p.score.replace("-", "–") : "";
  const logoAt = (uri, x, on) => (uri ? `<image xlink:href="${uri}" x="${x}" y="300" width="150" height="150" opacity="${on ? 1 : .35}" preserveAspectRatio="xMidYMid meet"/>` : "");
  const extra = [p.bonus?.fb ? `1er sang ${p.bonus.fb}` : null, p.bonus?.long ? `game 1 ${p.bonus.long === "plus" ? "+" : "−"} de 30 min` : null].filter(Boolean).join(" · ");
  return ogBrandSvg(`${sh.name.toUpperCase()} MET`, `
    ${logoAt(la, 64, winner === a)}${logoAt(lb, 986, winner === b)}
    <text x="600" y="390" text-anchor="middle" fill="#F1F2F4" font-family="Anton" font-size="110">${xmlEsc(winner.code)}${sc ? " " + sc : ""}</text>
    <text x="600" y="450" text-anchor="middle" fill="#A4A7AE" font-family="Inter" font-size="30">${xmlEsc(`${a.code} contre ${b.code} · ${league} · ${ogDay.format(d)}`)}</text>
    ${extra ? `<text x="600" y="500" text-anchor="middle" fill="#6B6F78" font-family="Inter" font-size="26">${xmlEsc(extra)}</text>` : ""}
    <text x="64" y="586" fill="#6B6F78" font-family="Inter" font-size="26">Et toi ? Pronostique sur recall.gg</text>`).replace("<svg ", '<svg xmlns:xlink="http://www.w3.org/1999/xlink" ');
}
app.get("/og/p/:token.png", async (req, res) => {
  const sh = readShare(req.params.token);
  if (!sh) return res.sendStatus(404);
  try { sendPng(res, await ogPng(`p:${req.params.token}:${sh.pick.at}`, 3600e3, () => ogPickSvg(sh))); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});
async function ogPronosSvg() {
  const board = pronoBoard().slice(0, 5);
  const rows = board.map((r, i) => `<g transform="translate(64 ${330 + i * 58})">
      <text y="0" fill="#6B6F78" font-family="Anton" font-size="40">${i + 1}</text>
      <text x="64" y="0" fill="#F1F2F4" font-family="Inter" font-size="40" stroke="#F1F2F4" stroke-width=".8">${xmlEsc(r.name)}</text>
      <text x="1072" y="0" text-anchor="end" fill="#F1F2F4" font-family="Anton" font-size="44">${r.points} PT${r.points > 1 ? "S" : ""}</text></g>`).join("");
  return ogBrandSvg("PRONOS", rows || `<text x="64" y="340" fill="#A4A7AE" font-family="Inter" font-size="38">Pronostique les prochains matchs entre amis.</text>`);
}

const ogCache = new Map();
async function ogPng(key, ttl, make) {
  const hit = ogCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.png;
  const png = svgPng(await make()).asPng();
  ogCache.set(key, { at: Date.now(), png });
  for (const [k, v] of ogCache) if (Date.now() - v.at > 3600e3) ogCache.delete(k);
  return png;
}
const sendPng = (res, png) => res.set("Cache-Control", "public, max-age=300").type("png").send(png);
app.get("/og/match/:id.png", async (req, res) => {
  const raw = state.events.get(req.params.id);
  if (!raw) return res.sendStatus(404);
  const ev = publicEvent(raw);
  try { sendPng(res, await ogPng(`m:${ev.id}:${ev.state}`, 10 * 60e3, () => ogMatchSvg(ev))); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});
// Carte du site : la marque, ce qu'on y trouve, et les ligues suivies (logos en blanc).
async function ogHomeSvg() {
  const slugs = LEAGUES.filter((s) => state.leagues.get(s)?.image).slice(0, 9);
  const logos = (await Promise.all(slugs.map((s) => dataUri(state.leagues.get(s).image)))).filter(Boolean);
  const row = logos.map((uri, i) => `<g transform="translate(${64 + i * 92} 474)"><rect width="72" height="72" rx="20" fill="#fff" fill-opacity=".06" stroke="#fff" stroke-opacity=".12"/>
    <image xlink:href="${uri}" x="14" y="14" width="44" height="44" filter="url(#white)" preserveAspectRatio="xMidYMid meet"/></g>`).join("");
  const feats = ["Tous les matchs, à ton heure", "Streams FR et co-streams", "VODs et moments forts", "Résultats sans spoil"];
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <radialGradient id="g1" cx=".15" cy="-.1" r=".8"><stop offset="0" stop-color="#7882ff" stop-opacity=".32"/><stop offset="1" stop-color="#7882ff" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="1" cy="1.1" r=".7"><stop offset="0" stop-color="#ff5f57" stop-opacity=".18"/><stop offset="1" stop-color="#ff5f57" stop-opacity="0"/></radialGradient>
    <filter id="white"><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="#08090B"/><rect width="${W}" height="${H}" fill="url(#g1)"/><rect width="${W}" height="${H}" fill="url(#g2)"/>
  <path d="M790 60h340l-142 228 142 228H790l142-228z" fill="#fff" fill-opacity=".045"/>
  <path d="M64 92h64l-26 42 26 42H64l26-42z" fill="#F1F2F4"/>
  <text x="150" y="168" fill="#F1F2F4" font-family="Anton" font-size="100">RECALL<tspan fill="#6B6F78">.GG</tspan></text>
  <text x="64" y="252" fill="#F1F2F4" font-family="Inter" font-size="40" stroke="#F1F2F4" stroke-width=".8">Le calendrier des matchs LoL esports</text>
  ${feats.map((f, i) => { const x = 64 + (i % 2) * 520, y = 330 + Math.floor(i / 2) * 54;
    return `<circle cx="${x + 6}" cy="${y - 10}" r="5" fill="#8EA4FF"/><text x="${x + 26}" y="${y}" fill="#A4A7AE" font-family="Inter" font-size="30">${xmlEsc(f)}</text>`; }).join("")}
  ${row}
</svg>`;
}
app.get("/og/home.png", async (req, res) => {
  try { sendPng(res, await ogPng("home", 6 * 3600e3, ogHomeSvg)); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});
const ogStat = (x, label, value) => `<text x="${x}" y="470" fill="#F1F2F4" font-family="Anton" font-size="72">${xmlEsc(value)}</text><text x="${x}" y="512" fill="#8A8E97" font-family="Inter" font-size="26">${xmlEsc(label)}</text>`;
app.get("/og/joueur/:id.png", async (req, res) => {
  const id = resolvePlayer(req.params.id);
  if (!id) return res.sendStatus(404);
  try {
    sendPng(res, await ogPng(`p:${id}`, 3600e3, () => {
      const info = playerIndex().get(id), st = aggPlayer(rowsOf((p) => p.id === id));
      const dec = (n) => String(n).replace(".", ",");
      const sub = `<text x="64" y="320" fill="#A4A7AE" font-family="Inter" font-size="36">${xmlEsc(`${info.team} · ${{ top: "Top", jungle: "Jungle", mid: "Mid", bottom: "ADC", support: "Support" }[info.role] || ""} · ${st.games} games`)}</text>`;
      const tiles = [["KDA", dec(st.kda)], ["CS / min", dec(st.csm)], ["Participation", `${st.kp} %`], ["Gold @15", st.gd15 == null ? "–" : (st.gd15 > 0 ? "+" : "") + st.gd15]];
      return ogBrandSvg(info.name.toUpperCase(), sub + tiles.map(([l, v], i) => ogStat(64 + i * 270, l, v)).join(""));
    }));
  } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});
app.get("/og/equipe/:slug.png", async (req, res) => {
  const t = resolveTeam(req.params.slug);
  if (!t) return res.sendStatus(404);
  try {
    sendPng(res, await ogPng(`t:${t.slug}`, 3600e3, async () => {
      const uri = t.image ? await dataUri(t.image) : null;
      const r = eloRank(teamKey(t));
      const hist = (state.history.get(teamKey(t)) || []).slice(0, 10);
      const sub = `<text x="64" y="320" fill="#A4A7AE" font-family="Inter" font-size="36">${xmlEsc(t.name)}</text>`;
      const tiles = [["Matchs récents", `${hist.filter((m) => m.outcome === "win").length}–${hist.filter((m) => m.outcome === "loss").length}`], ["Rang du modèle", r ? `#${r.rank}` : "–"], ["Elo", r ? String(r.rating) : "–"]];
      const img = uri ? `<image xlink:href="${uri}" x="860" y="150" width="280" height="280" preserveAspectRatio="xMidYMid meet"/>` : "";
      return ogBrandSvg(t.code, sub + tiles.map(([l, v], i) => ogStat(64 + i * 270, l, v)).join("") + img).replace('<svg xmlns="http://www.w3.org/2000/svg"', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"');
    }));
  } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});
app.get("/og/pronos.png", async (req, res) => {
  try { sendPng(res, await ogPng("pronos", 5 * 60e3, ogPronosSvg)); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});

// Pages partageables : la même appli, avec des balises d'aperçu propres à chaque lien.
// app.js et app.css sont servis avec un ?v=<empreinte> : cache long côté navigateur, renouvelé à chaque déploiement.
const assetHash = (f) => crypto.createHash("sha1").update(fs.readFileSync(path.resolve("public", f))).digest("hex").slice(0, 10);
const ASSET_V = assetHash("app.js");
const INDEX = fs.readFileSync(path.resolve("public/index.html"), "utf8")
  .replace('href="/app.css"', `href="/app.css?v=${assetHash("app.css")}"`)
  .replace('src="/app.js"', `src="/app.js?v=${assetHash("app.js")}"`);
function page(req, res, { title, desc, image }) {
  const origin = `${req.protocol}://${req.get("host")}`;
  const v = Math.floor(Date.now() / 600e3); // les aperçus se rafraîchissent toutes les 10 min
  const tags = `<meta property="og:type" content="website"><meta property="og:site_name" content="recall.gg">
  <meta property="og:title" content="${xmlEsc(title)}"><meta property="og:description" content="${xmlEsc(desc)}">
  <meta property="og:image" content="${origin}${image}?v=${v}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
  <meta property="og:url" content="${origin}${req.originalUrl}"><meta name="twitter:card" content="summary_large_image"><meta name="description" content="${xmlEsc(desc)}">\n`;
  res.set("Cache-Control", "no-cache").type("html").send(INDEX.replace("</head>", tags + "</head>"));
}
const matchDesc = (ev) => {
  const league = state.leagues.get(ev.league)?.name || ev.league;
  const d = new Date(ev.start);
  const when = ev.state === "inProgress" ? "En direct" : ev.state === "completed" ? "Terminé — revoir les games sans spoil" : `${ogDay.format(d)} à ${ogHour.format(d)}`;
  return `${league}${ev.block ? " · " + ev.block : ""} · ${when}`;
};
app.get("/", (req, res) => {
  page(req, res, { title: "recall.gg — matchs LoL esports", desc: "Calendrier des matchs à ton heure, streams FR, VODs et moments forts, résultats sans spoil.", image: "/og/home.png" });
});
app.get("/m/:id", (req, res) => {
  const raw = state.events.get(req.params.id);
  if (!raw) return res.redirect("/");
  const ev = publicEvent(raw);
  page(req, res, { title: `${ev.teams[0].code} contre ${ev.teams[1].code}`, desc: matchDesc(ev), image: `/og/match/${ev.id}.png` });
});
app.get("/pronos", (req, res) => {
  const top = pronoBoard()[0];
  page(req, res, { title: "Pronos entre amis — recall.gg", desc: top ? `En tête : ${top.name} avec ${top.points} pt${top.points > 1 ? "s" : ""}` : "Pronostique les prochains matchs LoL esports.", image: "/og/pronos.png" });
});

app.get("/p/:token", (req, res) => {
  const sh = readShare(req.params.token);
  if (!sh) return res.redirect("/pronos");
  const [a, b] = sh.ev.teams;
  page(req, res, { title: `${sh.name} met ${sh.pick.winner}${sh.pick.score ? " " + sh.pick.score.replace("-", "–") : ""} — ${a.code} contre ${b.code}`, desc: "Et toi, qui gagne ? Pronostique entre amis sur recall.gg.", image: `/og/p/${req.params.token}.png` });
});
app.get("/joueur/:key", (req, res) => {
  const id = resolvePlayer(req.params.key);
  const p = id && playerIndex().get(id);
  if (!p) return res.redirect("/");
  page(req, res, { title: `${p.name} — ${p.team}`, desc: `Stats de ${p.name} (${p.team}) : KDA, écarts à 15 min, champions, builds et dernières games.`, image: `/og/joueur/${encodeURIComponent(id)}.png` });
});
app.get("/champion/:key", (req, res) => {
  const key = slugify(req.params.key);
  const id = Object.keys(state.champions.names).find((c) => slugify(c) === key || slugify(state.champions.names[c]) === key);
  if (!id) return res.redirect("/");
  const name = state.champions.names[id];
  page(req, res, { title: `${name} en compétition`, desc: `${name} en esport : taux de victoire, joueurs, builds, duels en lane et popularité dans les ligues suivies.`, image: "/og/home.png" });
});
app.get("/equipe/:key", (req, res) => {
  const t = resolveTeam(req.params.key);
  if (!t) return res.redirect("/");
  page(req, res, { title: `${t.name} (${t.code})`, desc: `Effectif, stats, prochains matchs et résultats de ${t.name}.`, image: `/og/equipe/${encodeURIComponent(t.slug)}.png` });
});
app.get("/comparer", (req, res) => {
  page(req, res, { title: "Comparateur — recall.gg", desc: "Compare deux joueurs ou deux équipes LoL esports, stat par stat.", image: "/og/home.png" });
});

// Sain = le calendrier s'est actualisé récemment (sinon l'API lolesports ou le serveur est bloqué).
app.get("/healthz", (req, res) => {
  const age = state.updatedAt ? Date.now() - new Date(state.updatedAt).getTime() : Infinity;
  const ok = age < Math.max(15, SCHEDULE_MINUTES * 5) * 60e3;
  res.status(ok ? 200 : 503).json({ ok, events: state.events.size, updatedAt: state.updatedAt, lastError: state.lastError });
});
const BOOT = Date.now();
app.get("/api/status", (req, res) => {
  const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
  const dirSize = (d) => { try { return fs.readdirSync(d).reduce((n, f) => n + size(path.join(d, f)), 0); } catch { return 0; } };
  res.set("Cache-Control", "no-store").json({
    now: Date.now(), boot: BOOT, version: ASSET_V, mem: process.memoryUsage().rss,
    counts: { events: state.events.size, live: state.live.size, teams: state.teams.length, games: Object.keys(state.games.games).length, pronoUsers: Object.keys(state.pronos.users).length, pushSubs: Object.keys(state.push.subs).length },
    disk: { games: size(GAMES_FILE), lineups: size(LINEUP_FILE), img: dirSize(IMG_DIR), timelines: dirSize(TIMELINE_DIR), wiki: dirSize(path.join(DATA, "wiki")) },
    updatedAt: state.updatedAt, liveAt: state.liveAt, lastError: state.lastError,
    jobs: Object.fromEntries([...jobStats].sort()),
  });
});
app.get("/index.html", (req, res) => res.redirect("/"));
app.use(express.static("public", {
  extensions: ["html"],
  setHeaders(res, file) {
    if (res.req.query.v || file.includes(`${path.sep}fonts${path.sep}`)) res.set("Cache-Control", "public, max-age=31536000, immutable");
    else if (file.endsWith("sw.js")) res.set("Cache-Control", "no-cache");
  },
}));

// ---------- boucles ----------

// Alertes Discord (facultatif : ALERT_WEBHOOK=https://discord.com/api/webhooks/…) :
// une tâche qui échoue 3 fois de suite, puis son rétablissement.
const ALERT_WEBHOOK = process.env.ALERT_WEBHOOK || "";
async function alert(text) {
  log("warn", "alert", text);
  if (!ALERT_WEBHOOK) return;
  try {
    await fetch(ALERT_WEBHOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "recall.gg", content: text.slice(0, 1900) }), signal: AbortSignal.timeout(10000) });
  } catch (err) { console.error("alerte non envoyée :", err.message); }
}
// Une tâche ne se relance pas tant que l'exécution précédente tourne (le crawl peut dépasser 30 min).
async function guard(name, fn) {
  const j = jobOf(name);
  if (j.running) { j.skipped = (j.skipped || 0) + 1; return; }
  j.running = true; j.lastStart = Date.now();
  try {
    await fn(); state.lastError = null; j.ok = true;
    if (j.alerted) { j.alerted = false; alert(`✅ recall.gg : la tâche « ${name} » refonctionne.`); }
    j.streak = 0;
  } catch (err) {
    state.lastError = `${name}: ${err.message || err}`; j.ok = false; log("error", name, err.message || String(err));
    if (++j.streak >= 3 && !j.alerted) { j.alerted = true; alert(`⚠️ recall.gg : la tâche « ${name} » échoue depuis ${j.streak} passages — ${err.message || err}`); }
  }
  finally { j.running = false; j.runs++; j.lastEnd = Date.now(); j.ms = j.lastEnd - j.lastStart; }
}

await guard("leagues", refreshLeagues);
await guard("live", refreshLive);
await guard("schedule", refreshSchedule);
await guard("teams", refreshTeams);
guard("lineups", refreshLineups).then(() => guard("crawl", crawlGames)).then(() => guard("previews", warmPreviews)).then(() => guard("enrich", enrichAll)).then(() => guard("drafts", crawlDrafts)).then(() => guard("play", playAll)); // long au premier lancement : on n'attend pas
guard("champions", refreshChampions);
guard("images", purgeImages);
setInterval(() => guard("images", purgeImages), 24 * 3600e3);
setInterval(() => guard("schedule", refreshSchedule), SCHEDULE_MINUTES * 60e3);
setInterval(() => guard("live", refreshLive), LIVE_SECONDS * 1000);
setInterval(() => guard("leagues", refreshLeagues), 6 * 3600e3);
setInterval(() => guard("teams", refreshTeams), 12 * 3600e3);
setInterval(() => guard("lineups", refreshLineups).then(() => guard("crawl", crawlGames)).then(() => guard("previews", warmPreviews)).then(() => guard("enrich", enrichAll)).then(() => guard("drafts", crawlDrafts)).then(() => guard("play", playAll)), 30 * 60e3); // compositions en cache : seul l'historique est relu
setInterval(() => guard("notify", notifyAll), 30e3);
setInterval(() => guard("champions", refreshChampions), 12 * 3600e3);

app.listen(PORT, () => console.log(`recall.gg écoute sur :${PORT} — ${state.events.size} matchs, ${state.live.size} en direct, ${state.teams.length} équipes`));
