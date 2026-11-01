// recall.gg — API lolesports : ligues, calendrier, direct, équipes, compositions.
import { HISTORY_DAYS, LEAGUES, LEARNED_FILE, LINEUP_FILE, api, config, log, saveJson, state } from "./config.js";
import { rateAll } from "./elo.js";
import { ROLE_ORDER } from "./routes.js";
import { page } from "./og.js";

export function normTeam(t) {
  return {
    name: t.name,
    code: t.code,
    image: t.image,
    wins: t.result?.gameWins ?? null,
    outcome: t.result?.outcome ?? null,
    record: t.record ? { w: t.record.wins, l: t.record.losses } : null,
  };
}

export function normEvent(e) {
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

export async function refreshLeagues() {
  const d = await api("getLeagues");
  for (const l of d.leagues) {
    state.leagues.set(l.slug, { id: l.id, slug: l.slug, name: l.name, image: l.image, region: l.region });
  }
}

// Toutes les équipes d'un coup (~1,5 Mo) : on ne garde que les actives avec un effectif.
export async function refreshTeams() {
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
export const teamKey = (t) => `${t.code}|${t.name}`.toLowerCase();

export async function refreshLineups() {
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
export function splitRoster(team, match) {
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

export async function refreshSchedule() {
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

export async function refreshLive() {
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
