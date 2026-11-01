// recall.gg — stats de compétition.
import { slugify, mean, round, pctR } from "./pure.js";
import { allGames, champion, crawling } from "./games.js";
import { tournamentMatches } from "./routes.js";
import { aggPlayer, finished, gdur, item, rowsOf } from "./enrich.js";
import { photoOf, teamInfo } from "./profiles.js";
import { app } from "./http.js";
import { LEAGUES, api, state } from "./config.js";

// ---------- stats : champions, équipes, records et tendances d'une compétition (ou de toutes les ligues sur 4 mois) ----------
export const statsCache = new Map();

export async function gamesOf(scope) {
  if (scope === "all") return { tournament: null, games: allGames() };
  const { tournament, ids } = await tournamentMatches(scope);
  return { tournament, games: allGames().filter((g) => ids.has(g.match)) };
}

export function statsOf(games) {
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
