// recall.gg — pages joueur / équipe.
import { slugify, mean } from "./pure.js";
import { allGames, champion } from "./games.js";
import { state } from "./config.js";
import { splitRoster, teamKey } from "./api.js";
import { tournamentMatches } from "./routes.js";
import { aggPlayer, finished, gdur, item, rowsOf } from "./enrich.js";
import { app } from "./http.js";
import { publicEvent } from "./streams.js";
import { eloRank, odds } from "./elo.js";
import { avg, teamProfile } from "./live.js";

// Index des joueurs vus en game : id → { name, team, role, last }. Recalculé quand le nombre de games change.
export let playerIdx = { n: -1, map: new Map() };

export function playerIndex() {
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
export function resolvePlayer(key) {
  const idx = playerIndex();
  if (idx.has(key)) return key;
  const s = slugify(key);
  return [...idx.values()].filter((p) => slugify(p.name) === s || `${slugify(p.name)}-${slugify(p.team)}` === s).sort((a, b) => b.last.localeCompare(a.last))[0]?.id || null;
}

export function teamInfo(code) {
  // Plusieurs équipes peuvent partager un sigle : on garde celle qui a joué le plus récemment.
  const cands = state.teams.filter((t) => t.code === code);
  return cands.sort((a, b) => (state.lastMatch.get(teamKey(b))?.at || "").localeCompare(state.lastMatch.get(teamKey(a))?.at || ""))[0] || null;
}

export function resolveTeam(key) {
  return state.teams.find((t) => t.slug === key) || teamInfo(String(key).toUpperCase()) || state.teams.find((t) => slugify(t.name) === slugify(key)) || null;
}

export const photoOf = () => new Map(state.teams.flatMap((t) => t.players.map((p) => [p.id, { image: p.image, real: p.real, slug: t.slug }])));

// Rang d'un joueur dans son rôle et sa ligue (compétition en cours), pour chaque stat.
export const RANKED = { kda: 1, kp: 1, csm: 1, dmg: 1, gpm: 1, gd15: 1, csd15: 1, wpm: 1 };

export async function roleRanks(id, league, role) {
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
