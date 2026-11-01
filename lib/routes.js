// recall.gg — routes principales (calendrier, classements, recherche…).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import { pubTeam, swissTree, round } from "./pure.js";
import { app } from "./http.js";
import { IMG_DIR, IMG_MAX_MB, LEAGUES, TIMELINE_DIR, api, log, readJson, saveJson, state } from "./config.js";
import { INTL, MAJOR, odds } from "./elo.js";
import { LOCALE_RANK, PROVIDER_RANK, context, publicEvent, rank, streamsFor } from "./streams.js";
import { draftSteps } from "./wiki.js";
import { TIMELINE_VERSION, allGames, buildTimeline, champion, crawling, draftOf, gameWindow, liveStats, pool, summarizeGame } from "./games.js";
import { splitRoster, teamKey } from "./api.js";
import { gdur } from "./enrich.js";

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
export const detailCache = new Map();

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
export const IMG_HOSTS = ["static.lolesports.com", "am-a.akamaihd.net", "lolstatic-a.akamaihd.net", "ddragon.leagueoflegends.com"];

// Le CDN sert la moitié des logos en « binary/octet-stream » : on reconnaît le format aux premiers octets.
export function sniff(buf, declared) {
  if (declared?.startsWith("image/")) return declared;
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (/^\s*<(\?xml|svg)/.test(buf.subarray(0, 100).toString())) return "image/svg+xml";
  return "image/png";
}

export async function fetchImage(raw) {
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
export const IMG_WIDTHS = [64, 160, 320, 512];

export const resizing = new Map();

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
export const touch = (file) => { try { const now = new Date(); fs.utimesSync(file, now, now); } catch {} };

// Ménage du cache disque : on oublie ce qui n'a pas servi depuis 30 jours, et les originaux trop lourds
// (photos de joueurs en 2000 px) sont ramenés à 1024 px : ils ne servent plus qu'aux images de partage.
export async function purgeImages() {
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
export const ROLE_ORDER = ["top", "jungle", "mid", "bottom", "support", "none"];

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
export const standingsCache = new Map();

export const tournamentLabel = (slug, league) => {
  const rest = slug.replace(new RegExp(`^${league.replace(/[-_]/g, "[-_]")}[-_]?`), "").replace(/[-_]+/g, " ").trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : slug;
};

export async function currentTournament(slug) {
  const league = state.leagues.get(slug);
  if (!league) return null;
  const d = await api("getTournamentsForLeague", { leagueId: league.id });
  const today = new Date().toISOString().slice(0, 10);
  const list = (d.leagues?.[0]?.tournaments || []).filter((t) => t.startDate <= today).sort((a, b) => b.startDate.localeCompare(a.startDate));
  const t = list[0];
  return t ? { id: t.id, slug: t.slug, label: tournamentLabel(t.slug, slug), start: t.startDate, end: t.endDate, ongoing: t.endDate >= today } : null;
}

// Arbre du système suisse : les matchs arrivent dans l'ordre chronologique (ids croissants). On rejoue les
// résultats pour savoir dans quel groupe de bilan (1-0, 0-1, 2-1…) se jouait chaque match, ronde par ronde.
export function stageView(stage) {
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
export const timelineJobs = new Map();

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
export const tournamentCache = new Map();

export async function tournamentMatches(slug) {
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
export const metaCache = new Map();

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
