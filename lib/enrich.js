// recall.gg — stats avancées (écarts à 15 min, dégâts, vision, builds).
import { isoTen, mean, round } from "./pure.js";
import { allGames, champion, gameWindow, pinpoint, pool, spawnTime } from "./games.js";
import { GAMES_FILE, log, saveJson, state } from "./config.js";
import { computeFirsts, playersCache } from "./live.js";
import { statsCache } from "./stats.js";

// ---------- stats avancées : écarts à 15 min, dégâts, vision, build final ----------
// Deux lectures de plus par game : la fenêtre à 15:00 (golds, CS, niveaux) et le flux « details » final
// (part des dégâts, wards, golds gagnés, objets). Calculé une fois, gardé dans games.json.
export const ENRICH_VERSION = 1;

export async function gameDetails(gameId, startingTime) {
  const r = await fetch(`https://feed.lolesports.com/livestats/v1/details/${gameId}?startingTime=${startingTime}`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

export async function enrichGame(sum) {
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
export const PLAY_BATCH = 150;

export const goldOf = (f) => f.blueTeam.totalGold + f.redTeam.totalGold;

export async function computePlay(g) {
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

export async function playAll() {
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
export const gdur = (g) => g.play || g.dur;

export let enriching = false;

export async function enrichAll() {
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
export const item = (id) => {
  const it = state.items[id];
  return { id, name: it?.name || String(id), image: state.champions.version ? `https://ddragon.leagueoflegends.com/cdn/${state.champions.version}/img/item/${id}.png` : null };
};

export const finished = (id) => state.items[id]?.full;

// Une ligne par game jouée par un joueur : la game, son équipe, lui, et son vis-à-vis (même rôle en face).
export function rowsOf(pred) {
  const rows = [];
  for (const g of allGames()) for (const t of g.teams) {
    const ot = g.teams.find((x) => x !== t);
    for (const p of t.players) if (pred(p, t, g)) rows.push({ g, t, p, ot, o: ot.players.find((x) => x.role === p.role) });
  }
  return rows.sort((a, b) => b.g.start.localeCompare(a.g.start));
}

// Stats agrégées d'un joueur sur un lot de games (mêmes noms que le classement des joueurs).
export function aggPlayer(rows) {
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
