// recall.gg — games : stats livestats, résumés, chronologies, crawl de l'historique.
import fs from "node:fs";
import path from "node:path";
import { isoTen, stripTag, pickWinner } from "./pure.js";
import { ARCHIVE_DIR, CRAWL_DAYS, GAMES_FILE, api, log, readJson, saveJson, state } from "./config.js";
import { champKey } from "./wiki.js";

// ---------- stats de game (flux livestats) ----------
export const LIVESTATS = "https://feed.lolesports.com/livestats/v1/window";

// Le flux renvoie parfois une réponse vide (game sans stats) : on renvoie null.
export async function gameWindow(gameId, startingTime) {
  const qs = startingTime ? `?startingTime=${startingTime}` : "";
  const r = await fetch(`${LIVESTATS}/${gameId}${qs}`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

export async function refreshChampions() {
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

export const champion = (id) => ({
  id,
  name: state.champions.names[id] || id,
  image: state.champions.version ? `https://ddragon.leagueoflegends.com/cdn/${state.champions.version}/img/champion/${id}.png` : null,
});

// Les 5 champions de chaque équipe, indexés par sigle.
export function draftOf(meta, codeById) {
  const out = {};
  for (const side of [meta.blueTeamMetadata, meta.redTeamMetadata]) {
    const code = codeById.get(side.esportsTeamId);
    if (code) out[code] = { side: side === meta.blueTeamMetadata ? "blue" : "red", champs: side.participantMetadata.map((p) => ({ ...champion(p.championId), role: p.role })) };
  }
  return out;
}

// Score en direct : on lit la dernière image du flux (décalé d'environ une minute, comme le flux officiel).
export const liveCache = new Map();

export const gameStart = new Map();

export async function liveStats(matchId, entry) {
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

// Pas de vainqueur par game dans l'API : celui qui a détruit le plus de structures l'emporte (nexus compris).
export async function summarizeGame(game, match, ctx) {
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
export let crawling = false;

export async function crawlGames() {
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

export const allGames = () => Object.values(state.games.games);

// ---------- chronologie d'une game : un point toutes les 30 s, moments clés ----------
export const DRAKE = { ocean: "Océan", infernal: "Infernal", mountain: "Montagne", cloud: "Nuage", hextech: "Hextech", chemtech: "Chimtech", elder: "Ancien" };

export const TIMELINE_VERSION = 4;

// Le flux passe « in_game » dès l'écran de chargement. Le 0:00 de l'horloge du jeu tombe 4 s après l'apparition
// des golds de départ : mesuré sur la VOD officielle T1–MKOI (Worlds 2026), écart constant à 5:47, 22:24 et 39:26.
export const CLOCK_LAG = 4e3;

export async function spawnTime(gameId, start) {
  for (let t = start; t <= start + 60e3; t += 10e3) {
    const w = await gameWindow(gameId, isoTen(t)).catch(() => null);
    const f = w?.frames?.find((x) => Date.parse(x.rfc460Timestamp) >= start && x.blueTeam.totalGold > 0);
    if (f) return Date.parse(f.rfc460Timestamp) + CLOCK_LAG;
  }
  return start + 10e3;
}

// Premier instant (à la seconde près) de ]from, to] où pred(image) devient vrai : le flux sert des fenêtres de 10 s.
export async function pinpoint(gameId, from, to, pred) {
  for (let t = from; t < to; t += 10e3) {
    const w = await gameWindow(gameId, isoTen(t)).catch(() => null);
    const f = w?.frames?.find((x) => { const ts = Date.parse(x.rfc460Timestamp); return ts > from && ts <= to && pred(x); });
    if (f) return { ts: Date.parse(f.rfc460Timestamp), frame: f };
  }
  return { ts: to, frame: null };
}

export async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// Chronologie d'une game : une image toutes les 30 s pour la courbe, puis chaque moment est recalé à la seconde.
// Deux temps par moment : t = horloge du jeu (pauses retirées), at = secondes depuis le début du flux (pour la VOD).
export async function buildTimeline(sum) {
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
