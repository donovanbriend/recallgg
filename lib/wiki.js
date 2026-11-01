// recall.gg — Leaguepedia : carrières et drafts.
import fs from "node:fs";
import path from "node:path";
import { slugify } from "./pure.js";
import { DATA, GAMES_FILE, log, readJson, saveJson, state } from "./config.js";
import { photoOf, playerIndex, resolvePlayer } from "./profiles.js";
import { app } from "./http.js";
import { allGames, champion } from "./games.js";
import { page } from "./og.js";
import { teamKey } from "./api.js";

// ---------- carrière (Leaguepedia) : anciennes équipes et palmarès ----------
// L'API lolesports ne connaît que l'équipe actuelle : le parcours vient de la page Leaguepedia du joueur,
// lue une requête à la fois (le wiki limite fort) et gardée 3 jours sur disque.
export const WIKI_DIR = path.join(DATA, "wiki");

fs.mkdirSync(WIKI_DIR, { recursive: true });

export const WIKI_API = "https://lol.fandom.com/api.php";

export const WIKI_UA = "recall.gg/1.0 (+https://recall.miraki.fr; calendrier esports perso)";

export let wikiQueue = Promise.resolve();

// File d'attente : une requête au wiki à la fois, espacées d'1,5 s.
export function wikiFetch(params) {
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

export const unhtml = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/&#160;|&nbsp;/g, " ").replace(/&#8288;/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();

export const cells = (row) => [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)].map((m) => ({ attrs: m[1], html: m[2] }));

export const tableAt = (html, i) => { const end = html.indexOf("</table>", i); return html.slice(i, end < 0 ? undefined : end); };

// « ≈2015-01-?? » → 2015-01-01 ; « Present » → null.
export const wikiDate = (s) => {
  const m = unhtml(s).match(/(\d{4})-(\d{2}|\?\?)-(\d{2}|\?\?)/);
  return m ? `${m[1]}-${m[2] === "??" ? "01" : m[2]}-${m[3] === "??" ? "01" : m[3]}` : null;
};

export function parseCareer(html) {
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
export function parseResults(html, from) {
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

export const tokens = (s) => new Set(slugify(s).split("-").filter((x) => x.length > 1));

export async function wikiPage(title) {
  const d = await wikiFetch({ action: "parse", page: title, prop: "text|links", redirects: "1", disablelimitreport: "1" });
  return { title: d.parse.title, html: d.parse.text["*"], links: (d.parse.links || []).map((l) => l["*"]) };
}

// Page du joueur : son pseudo, sinon (homonymes) la page « Pseudo (Prénom Nom) » dont le nom colle le mieux.
// La page joueur ne montre que les 10 derniers résultats : la sous-page « /Tournament Results » a tout.
export async function withAllResults(title, career) {
  try {
    const all = parseResults((await wikiPage(`${title}/Tournament Results`)).html, 0);
    if (all.length > career.results.length) career.results = all;
  } catch (err) { log("info", "wiki", `${title}/Tournament Results indisponible : ${err.message}`); }
  return { title, ...career };
}

export async function findCareer(name, real) {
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

export const careerJobs = new Map();

export function careerOf(id) {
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
export const PB_PREFIXES = {
  worlds: ["{y} Season World Championship/"], msi: ["{y} Mid-Season Invitational/"], first_stand: ["{y} First Stand/"],
  ewc_lol: ["Esports World Cup {y}/"], lec: ["LEC/{y} Season/"], lfl: ["LFL/{y} Season/"], emea_masters: ["EMEA Masters/{y} Season/"],
  lck: ["LCK/{y} Season/"], lpl: ["LPL/{y} Season/"], lcs: ["LCS/{y} Season/"], lta_n: ["LTA North/{y} Season/"],
  lta_s: ["LTA South/{y} Season/"], lta_cross: ["LTA/{y} Season/"], lcp: ["LCP/{y} Season/"], "cblol-brazil": ["CBLOL/{y} Season/"],
  kespa_cup: ["KeSPA Cup {y}/"],
};

export const PB_FILE = path.join(WIKI_DIR, "picksbans.json");

export const pbStore = readJson(PB_FILE, { listed: {}, pages: {} });

export const champKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

export const pickKey = (blue, red) => `${[...blue].sort().join(",")}|${[...red].sort().join(",")}`;

// Colonnes d'une ligne : Phase, Équipe 1, Équipe 2, Score, Vainqueur, Patch, puis les 17 cases de draft dans l'ordre
// (6 bans, picks B1 R1-2 B2-3 R3, 4 bans, picks R4 B4-5 R5) ; la couleur de chaque case dit le côté.
export function parsePicksBans(html) {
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
export async function pbTitles(league, year) {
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

export let pbRunning = false;

export async function crawlDrafts() {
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
export function draftSteps(g) {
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
