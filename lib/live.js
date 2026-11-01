// recall.gg — centre du match en direct et avant-match.
import { isoTen, stripTag, pubTeam } from "./pure.js";
import { GAMES_FILE, LEAGUES, saveJson, state } from "./config.js";
import { allGames, champion, crawling, gameStart, gameWindow, pool, spawnTime } from "./games.js";
import { aggPlayer, gameDetails, gdur, item, rowsOf } from "./enrich.js";
import { app } from "./http.js";
import { context, publicEvent } from "./streams.js";
import { tournamentMatches } from "./routes.js";
import { gamesOf } from "./stats.js";
import { photoOf } from "./profiles.js";

// ---------- centre du match en direct ----------
// Une image toutes les 60 s depuis le début de la game (courbe de golds), complétée à chaque appel ;
// le flux « details » donne objets, dégâts et wards de chaque joueur.
export const liveSeries = new Map();

export const point = (zero, f) => [Math.max(0, Math.round((Date.parse(f.rfc460Timestamp) - zero) / 1000)), f.blueTeam.totalGold, f.redTeam.totalGold, f.blueTeam.totalKills, f.redTeam.totalKills, f.blueTeam.dragons.length, f.redTeam.dragons.length, f.blueTeam.barons, f.redTeam.barons, f.blueTeam.towers, f.redTeam.towers, f.blueTeam.inhibitors, f.redTeam.inhibitors];

export const centerCache = new Map();

export async function liveCenter(matchId) {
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

// Qui a fait le premier sang / la première tour / le premier drake : recherche dichotomique dans le flux
// (une image tous les 10 s), une dizaine d'appels par stat. Calculé une fois par game, gardé dans games.json.
export async function firstFrame(gameId, start, end, pred) {
  let lo = start, hi = end;
  while (hi - lo > 10e3) {
    const mid = lo + Math.floor((hi - lo) / 20e3) * 10e3;
    const f = (await gameWindow(gameId, isoTen(mid)).catch(() => null))?.frames?.[0];
    if (f && pred(f)) hi = mid; else lo = mid;
  }
  const w = await gameWindow(gameId, isoTen(lo)).catch(() => null);
  return w?.frames?.find(pred) || (await gameWindow(gameId, isoTen(hi)).catch(() => null))?.frames?.find(pred) || null;
}

export const firstJobs = new Map();

export function computeFirsts(gameId) {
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
export function teamGames(code, ids) {
  const all = allGames().filter((g) => g.teams.some((t) => t.code === code)).sort((a, b) => b.start.localeCompare(a.start));
  const inT = all.filter((g) => ids.has(g.match));
  return inT.length >= 3 ? { games: inT, scope: "tournament" } : { games: all.slice(0, 10), scope: "recent" };
}

export const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function teamProfile(code, games) {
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
export async function warmPreviews() {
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
export const playersCache = new Map();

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
