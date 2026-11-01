// recall.gg — modèle Elo.
import { winProb, seriesProb } from "./pure.js";
import { state } from "./config.js";
import { teamKey } from "./api.js";

// ---------- modèle Elo : probabilité de victoire ----------
// Un Elo par game (une série 2-1 compte comme deux victoires et une défaite), toutes ligues suivies confondues.
// Point de départ selon la ligue d'origine de l'équipe : les matchs internationaux font ensuite le lien entre régions.
export const ELO_PRIOR = { lck: 1650, lpl: 1650, kespa_cup: 1620, lec: 1560, lcs: 1500, lta_n: 1500, lcp: 1470, "cblol-brazil": 1440, lta_s: 1440, lfl: 1380, emea_masters: 1380,
  lck_challengers_league: 1420, primeleague: 1340, les: 1340, nlc: 1320, rift_legends: 1320, lit: 1300, hitpoint_masters: 1300, roadoflegends: 1280, "turkiye-sampiyonluk-ligi": 1330 };

// Ligues proposées par défaut à la première visite (le reste se coche dans « Choisis tes ligues »).
export const MAJOR = ["worlds", "msi", "first_stand", "ewc_lol", "lec", "lfl", "emea_masters", "lck", "lpl", "lcs", "lta_n", "lta_s", "lta_cross", "lcp", "cblol-brazil", "kespa_cup"];

export const INTL = ["worlds", "msi", "first_stand", "ewc_lol", "lta_cross"];

export function rateAll() {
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
export function odds(ev) {
  if (ev.teams.some((t) => !t.code || t.code === "TBD")) return null;
  const [ka, kb] = ev.teams.map(teamKey);
  if ((state.elo.played.get(ka) || 0) < 4 || (state.elo.played.get(kb) || 0) < 4) return null;
  return Math.round(seriesProb(winProb(state.elo.ratings.get(ka), state.elo.ratings.get(kb)), ev.bestOf) * 100);
}

export function eloRank(key) {
  const list = [...state.elo.ratings].filter(([k]) => (state.elo.played.get(k) || 0) >= 8).sort((a, b) => b[1] - a[1]);
  const i = list.findIndex(([k]) => k === key);
  return i < 0 ? null : { rank: i + 1, of: list.length, rating: Math.round(list[i][1]) };
}
