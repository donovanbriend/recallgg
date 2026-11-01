// recall.gg — streams et VOD.
import { config, state } from "./config.js";
import { teamKey } from "./api.js";

// ---------- streams ----------
export function streamUrl(provider, channel) {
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

export const KNOWN = { otplol_: "OTP LoL", riotgames: "Riot Games", lec: "LEC", lck: "LCK", lpl: "LPL", lcs: "LCS", kamet0: "Kameto" };

export function streamLabel(s) {
  if (s.label) return s.label;
  if (s.provider === "youtube") return /^[\w-]{11}$/.test(s.channel) ? "YouTube" : s.channel.replace(/^@/, "");
  const name = KNOWN[s.channel.toLowerCase()] || s.channel;
  return s.provider === "kick" ? `Kick · ${name}` : s.provider === "afreecatv" ? "SOOP" : name;
}

export const LOCALE_RANK = ["fr-FR", "en-US", "en-GB"];

export const PROVIDER_RANK = ["twitch", "youtube", "kick", "afreecatv"];

export const rank = (list, v) => { const i = list.indexOf(v); return i === -1 ? 99 : i; };

export function streamsFor(ev) {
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

export function publicEvent(ev) {
  const live = state.live.get(ev.id);
  const teams = live ? ev.teams.map((t, i) => ({ ...t, wins: live.teams[i]?.wins ?? t.wins })) : ev.teams;
  const state_ = live ? "inProgress" : ev.state;
  const currentGame = live ? (live.games.find((g) => g.state === "inProgress")?.number ?? null) : null;
  return { ...ev, teams, state: state_, currentGame, streams: streamsFor(ev) };
}

// Forme (5 derniers matchs) et face-à-face sur 12 mois, pour les matchs à venir.
export function context(ev) {
  if (ev.teams.some((t) => !t.code || t.code === "TBD")) return {};
  const [a, b] = ev.teams;
  const hist = (t) => (state.history.get(teamKey(t)) || []).filter((m) => m.start < ev.start);
  const form = ev.teams.map((t) => hist(t).slice(0, 5).map((m) => (m.outcome === "win" ? "W" : "L")));
  const yearAgo = new Date(Date.parse(ev.start) - 365 * 86400e3).toISOString();
  const meetings = hist(a).filter((m) => m.start > yearAgo && m.opponent.code === b.code && m.opponent.name.toLowerCase() === b.name.toLowerCase());
  const h2h = meetings.length ? { a: meetings.filter((m) => m.outcome === "win").length, b: meetings.filter((m) => m.outcome === "loss").length } : null;
  return { form, h2h };
}
