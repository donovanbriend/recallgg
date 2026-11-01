// recall.gg — images de partage.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import { slugify } from "./pure.js";
import { fetchImage } from "./routes.js";
import { DATA, GAMES_FILE, IMG_DIR, LEAGUES, LINEUP_FILE, SCHEDULE_MINUTES, TIMELINE_DIR, jobStats, log, state } from "./config.js";
import { app } from "./http.js";
import { pronoBoard, readShare } from "./pronos.js";
import { publicEvent } from "./streams.js";
import { playerIndex, resolvePlayer, resolveTeam } from "./profiles.js";
import { aggPlayer, rowsOf } from "./enrich.js";
import { eloRank } from "./elo.js";
import { teamKey } from "./api.js";

// ---------- images de partage (aperçus Discord, iMessage…) ----------
export const OG_FONTS = ["og-fonts/Anton.ttf", "og-fonts/Inter.ttf"];

export const xmlEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

export const svgPng = (svg, width) => new Resvg(svg, { fitTo: width ? { mode: "width", value: width } : undefined, font: { fontFiles: OG_FONTS, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render();

export const dataUri = async (url) => { try { const { buf, type } = await fetchImage(url); return `data:${type};base64,${buf.toString("base64")}`; } catch { return null; } };

// Même extraction de couleur que le front (teinte dominante saturée du logo), rendue ici par resvg.
export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > .5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

export const hueCache = new Map();

export async function teamColor(team) {
  const fallback = { h: [...(team.code || "x")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % 360, s: 10 };
  if (!team.image || team.code === "TBD") return { h: 220, s: 6 };
  if (hueCache.has(team.image)) return hueCache.get(team.image);
  let out = fallback;
  const uri = await dataUri(team.image);
  if (uri) try {
    const px = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="40"><image width="40" height="40" xlink:href="${uri}"/></svg>`).pixels;
    const bins = Array.from({ length: 24 }, () => ({ w: 0, h: 0, s: 0 }));
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 180) continue;
      const [h, s, l] = rgbToHsl(px[i], px[i + 1], px[i + 2]);
      if (s < .28 || l < .12 || l > .9) continue;
      const b = bins[Math.floor(h / 15) % 24], w = s * (1 - Math.abs(l - .5));
      b.w += w; b.h += h * w; b.s += s * w;
    }
    const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
    if (best.w > 4) out = { h: Math.round(best.h / best.w), s: Math.round(Math.min(best.s / best.w, .8) * 100) };
  } catch {}
  hueCache.set(team.image, out);
  return out;
}

export const ogDay = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", timeZone: "Europe/Paris" });

export const ogHour = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

export const W = 1200, H = 630;

// Diagonale de l'affiche (dégradé à 160°) : de (0, 533) à (1200, 97).
export const DIAG_A = "0,0 1200,0 1200,97 0,533", DIAG_B = "0,533 1200,97 1200,630 0,630";

// Affiche du match, sans jamais le score (un lien partagé ne doit spoiler personne).
export async function ogMatchSvg(ev) {
  const [a, b] = ev.teams;
  const [ca, cb] = await Promise.all([teamColor(a), teamColor(b)]);
  const [la, lb] = await Promise.all([a.image ? dataUri(a.image) : null, b.image ? dataUri(b.image) : null]);
  const league = state.leagues.get(ev.league)?.name || ev.league;
  const codeA = a.code && a.code !== "TBD" ? a.code : "À déf.", codeB = b.code && b.code !== "TBD" ? b.code : "À déf.";
  const size = Math.min(200, Math.floor(480 / (Math.max(codeA.length, codeB.length) * .5)));
  const d = new Date(ev.start);
  const when = ev.state === "inProgress" ? "● EN DIRECT" : ev.state === "completed" ? "TERMINÉ" : `${ogDay.format(d)} · ${ogHour.format(d)}`.toUpperCase();
  const right = ev.state === "completed" ? "Revoir les games sur recall.gg" : `${ev.bestOf ? "BO" + ev.bestOf + " · " : ""}recall.gg`;
  const mark = (uri, x, y, clip) => (uri ? `<g clip-path="url(#${clip})" opacity=".16" filter="url(#mono)"><image xlink:href="${uri}" x="${x}" y="${y}" width="560" height="560" preserveAspectRatio="xMidYMid meet"/></g>` : "");
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <clipPath id="ca"><polygon points="${DIAG_A}"/></clipPath><clipPath id="cb"><polygon points="${DIAG_B}"/></clipPath>
    <filter id="mono"><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="2.2"/><feFuncG type="linear" slope="2.2"/><feFuncB type="linear" slope="2.2"/></feComponentTransfer></filter>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset=".4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".5"/></linearGradient>
  </defs>
  <polygon points="${DIAG_A}" fill="hsl(${ca.h}, ${ca.s}%, 36%)"/><polygon points="${DIAG_B}" fill="hsl(${cb.h}, ${cb.s}%, 30%)"/>
  ${mark(la, -70, -90, "ca")}${mark(lb, 710, 160, "cb")}
  <rect width="${W}" height="${H}" fill="url(#shade)"/>
  <g fill="#fff" font-family="Inter" font-size="24" letter-spacing="5" stroke="#fff" stroke-width=".9">
    <text x="64" y="84">${xmlEsc(league.toUpperCase())}</text>
    <text x="1136" y="84" text-anchor="end">${xmlEsc((ev.block || "").toUpperCase())}</text>
  </g>
  <g fill="#fff" font-family="Anton" font-size="${size}">
    <text x="60" y="${190 + size * .82}">${xmlEsc(codeA.toUpperCase())}</text>
    <text x="1140" y="${190 + size * .82}" text-anchor="end">${xmlEsc(codeB.toUpperCase())}</text>
  </g>
  <text x="600" y="${190 + size * .78}" text-anchor="middle" fill="#fff" fill-opacity=".85" font-family="Inter" font-style="italic" font-size="34">contre</text>
  <rect x="64" y="500" width="1072" height="3" fill="#fff" fill-opacity=".85"/>
  <text x="64" y="576" fill="#fff" font-family="Anton" font-size="52">${xmlEsc(when)}</text>
  <text x="1136" y="570" text-anchor="end" fill="#fff" font-family="Inter" font-size="28" stroke="#fff" stroke-width=".6">${xmlEsc(right)}</text>
</svg>`;
}

export function ogBrandSvg(title, lines) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs><radialGradient id="glow" cx=".5" cy="-.2" r=".9"><stop offset="0" stop-color="#7882ff" stop-opacity=".28"/><stop offset="1" stop-color="#7882ff" stop-opacity="0"/></radialGradient></defs>
  <rect width="${W}" height="${H}" fill="#08090B"/><rect width="${W}" height="${H}" fill="url(#glow)"/>
  <path d="M64 56h36l-15 24 15 24H64l15-24z" fill="#F1F2F4"/>
  <text x="116" y="96" fill="#F1F2F4" font-family="Inter" font-size="36" stroke="#F1F2F4" stroke-width="1.2">recall<tspan fill="#6B6F78" stroke="#6B6F78">.gg</tspan></text>
  <text x="64" y="250" fill="#F1F2F4" font-family="Anton" font-size="120">${xmlEsc(title)}</text>
  ${lines}
</svg>`;
}

// Carte « je mets 3–1 KC » : logos, sigles, score annoncé.
export async function ogPickSvg(sh) {
  const ev = sh.ev, [a, b] = ev.teams, p = sh.pick;
  const [la, lb] = await Promise.all([a.image ? dataUri(a.image) : null, b.image ? dataUri(b.image) : null]);
  const league = state.leagues.get(ev.league)?.name || ev.league;
  const d = new Date(ev.start);
  const winner = p.winner === a.code ? a : b;
  const sc = p.score ? p.score.replace("-", "–") : "";
  const logoAt = (uri, x, on) => (uri ? `<image xlink:href="${uri}" x="${x}" y="300" width="150" height="150" opacity="${on ? 1 : .35}" preserveAspectRatio="xMidYMid meet"/>` : "");
  const extra = [p.bonus?.fb ? `1er sang ${p.bonus.fb}` : null, p.bonus?.long ? `game 1 ${p.bonus.long === "plus" ? "+" : "−"} de 30 min` : null].filter(Boolean).join(" · ");
  return ogBrandSvg(`${sh.name.toUpperCase()} MET`, `
    ${logoAt(la, 64, winner === a)}${logoAt(lb, 986, winner === b)}
    <text x="600" y="390" text-anchor="middle" fill="#F1F2F4" font-family="Anton" font-size="110">${xmlEsc(winner.code)}${sc ? " " + sc : ""}</text>
    <text x="600" y="450" text-anchor="middle" fill="#A4A7AE" font-family="Inter" font-size="30">${xmlEsc(`${a.code} contre ${b.code} · ${league} · ${ogDay.format(d)}`)}</text>
    ${extra ? `<text x="600" y="500" text-anchor="middle" fill="#6B6F78" font-family="Inter" font-size="26">${xmlEsc(extra)}</text>` : ""}
    <text x="64" y="586" fill="#6B6F78" font-family="Inter" font-size="26">Et toi ? Pronostique sur recall.gg</text>`).replace("<svg ", '<svg xmlns:xlink="http://www.w3.org/1999/xlink" ');
}

app.get("/og/p/:token.png", async (req, res) => {
  const sh = readShare(req.params.token);
  if (!sh) return res.sendStatus(404);
  try { sendPng(res, await ogPng(`p:${req.params.token}:${sh.pick.at}`, 3600e3, () => ogPickSvg(sh))); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});

export async function ogPronosSvg() {
  const board = pronoBoard().slice(0, 5);
  const rows = board.map((r, i) => `<g transform="translate(64 ${330 + i * 58})">
      <text y="0" fill="#6B6F78" font-family="Anton" font-size="40">${i + 1}</text>
      <text x="64" y="0" fill="#F1F2F4" font-family="Inter" font-size="40" stroke="#F1F2F4" stroke-width=".8">${xmlEsc(r.name)}</text>
      <text x="1072" y="0" text-anchor="end" fill="#F1F2F4" font-family="Anton" font-size="44">${r.points} PT${r.points > 1 ? "S" : ""}</text></g>`).join("");
  return ogBrandSvg("PRONOS", rows || `<text x="64" y="340" fill="#A4A7AE" font-family="Inter" font-size="38">Pronostique les prochains matchs entre amis.</text>`);
}

export const ogCache = new Map();

export async function ogPng(key, ttl, make) {
  const hit = ogCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.png;
  const png = svgPng(await make()).asPng();
  ogCache.set(key, { at: Date.now(), png });
  for (const [k, v] of ogCache) if (Date.now() - v.at > 3600e3) ogCache.delete(k);
  return png;
}

export const sendPng = (res, png) => res.set("Cache-Control", "public, max-age=300").type("png").send(png);

app.get("/og/match/:id.png", async (req, res) => {
  const raw = state.events.get(req.params.id);
  if (!raw) return res.sendStatus(404);
  const ev = publicEvent(raw);
  try { sendPng(res, await ogPng(`m:${ev.id}:${ev.state}`, 10 * 60e3, () => ogMatchSvg(ev))); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});

// Carte du site : la marque, ce qu'on y trouve, et les ligues suivies (logos en blanc).
export async function ogHomeSvg() {
  const slugs = LEAGUES.filter((s) => state.leagues.get(s)?.image).slice(0, 9);
  const logos = (await Promise.all(slugs.map((s) => dataUri(state.leagues.get(s).image)))).filter(Boolean);
  const row = logos.map((uri, i) => `<g transform="translate(${64 + i * 92} 474)"><rect width="72" height="72" rx="20" fill="#fff" fill-opacity=".06" stroke="#fff" stroke-opacity=".12"/>
    <image xlink:href="${uri}" x="14" y="14" width="44" height="44" filter="url(#white)" preserveAspectRatio="xMidYMid meet"/></g>`).join("");
  const feats = ["Tous les matchs, à ton heure", "Streams FR et co-streams", "VODs et moments forts", "Résultats sans spoil"];
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <radialGradient id="g1" cx=".15" cy="-.1" r=".8"><stop offset="0" stop-color="#7882ff" stop-opacity=".32"/><stop offset="1" stop-color="#7882ff" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="1" cy="1.1" r=".7"><stop offset="0" stop-color="#ff5f57" stop-opacity=".18"/><stop offset="1" stop-color="#ff5f57" stop-opacity="0"/></radialGradient>
    <filter id="white"><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="#08090B"/><rect width="${W}" height="${H}" fill="url(#g1)"/><rect width="${W}" height="${H}" fill="url(#g2)"/>
  <path d="M790 60h340l-142 228 142 228H790l142-228z" fill="#fff" fill-opacity=".045"/>
  <path d="M64 92h64l-26 42 26 42H64l26-42z" fill="#F1F2F4"/>
  <text x="150" y="168" fill="#F1F2F4" font-family="Anton" font-size="100">RECALL<tspan fill="#6B6F78">.GG</tspan></text>
  <text x="64" y="252" fill="#F1F2F4" font-family="Inter" font-size="40" stroke="#F1F2F4" stroke-width=".8">Le calendrier des matchs LoL esports</text>
  ${feats.map((f, i) => { const x = 64 + (i % 2) * 520, y = 330 + Math.floor(i / 2) * 54;
    return `<circle cx="${x + 6}" cy="${y - 10}" r="5" fill="#8EA4FF"/><text x="${x + 26}" y="${y}" fill="#A4A7AE" font-family="Inter" font-size="30">${xmlEsc(f)}</text>`; }).join("")}
  ${row}
</svg>`;
}

app.get("/og/home.png", async (req, res) => {
  try { sendPng(res, await ogPng("home", 6 * 3600e3, ogHomeSvg)); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});

export const ogStat = (x, label, value) => `<text x="${x}" y="470" fill="#F1F2F4" font-family="Anton" font-size="72">${xmlEsc(value)}</text><text x="${x}" y="512" fill="#8A8E97" font-family="Inter" font-size="26">${xmlEsc(label)}</text>`;

app.get("/og/joueur/:id.png", async (req, res) => {
  const id = resolvePlayer(req.params.id);
  if (!id) return res.sendStatus(404);
  try {
    sendPng(res, await ogPng(`p:${id}`, 3600e3, () => {
      const info = playerIndex().get(id), st = aggPlayer(rowsOf((p) => p.id === id));
      const dec = (n) => String(n).replace(".", ",");
      const sub = `<text x="64" y="320" fill="#A4A7AE" font-family="Inter" font-size="36">${xmlEsc(`${info.team} · ${{ top: "Top", jungle: "Jungle", mid: "Mid", bottom: "ADC", support: "Support" }[info.role] || ""} · ${st.games} games`)}</text>`;
      const tiles = [["KDA", dec(st.kda)], ["CS / min", dec(st.csm)], ["Participation", `${st.kp} %`], ["Gold @15", st.gd15 == null ? "–" : (st.gd15 > 0 ? "+" : "") + st.gd15]];
      return ogBrandSvg(info.name.toUpperCase(), sub + tiles.map(([l, v], i) => ogStat(64 + i * 270, l, v)).join(""));
    }));
  } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});

app.get("/og/equipe/:slug.png", async (req, res) => {
  const t = resolveTeam(req.params.slug);
  if (!t) return res.sendStatus(404);
  try {
    sendPng(res, await ogPng(`t:${t.slug}`, 3600e3, async () => {
      const uri = t.image ? await dataUri(t.image) : null;
      const r = eloRank(teamKey(t));
      const hist = (state.history.get(teamKey(t)) || []).slice(0, 10);
      const sub = `<text x="64" y="320" fill="#A4A7AE" font-family="Inter" font-size="36">${xmlEsc(t.name)}</text>`;
      const tiles = [["Matchs récents", `${hist.filter((m) => m.outcome === "win").length}–${hist.filter((m) => m.outcome === "loss").length}`], ["Rang du modèle", r ? `#${r.rank}` : "–"], ["Elo", r ? String(r.rating) : "–"]];
      const img = uri ? `<image xlink:href="${uri}" x="860" y="150" width="280" height="280" preserveAspectRatio="xMidYMid meet"/>` : "";
      return ogBrandSvg(t.code, sub + tiles.map(([l, v], i) => ogStat(64 + i * 270, l, v)).join("") + img).replace('<svg xmlns="http://www.w3.org/2000/svg"', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"');
    }));
  } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});

app.get("/og/pronos.png", async (req, res) => {
  try { sendPng(res, await ogPng("pronos", 5 * 60e3, ogPronosSvg)); } catch (err) { log("error", "og", err.stack || err.message); res.sendStatus(500); }
});

// Pages partageables : la même appli, avec des balises d'aperçu propres à chaque lien.
// app.js et app.css sont servis avec un ?v=<empreinte> : cache long côté navigateur, renouvelé à chaque déploiement.
export const assetHash = (f) => crypto.createHash("sha1").update(fs.readFileSync(path.resolve("public", f))).digest("hex").slice(0, 10);

export const ASSET_V = assetHash("app.js");

export const INDEX = fs.readFileSync(path.resolve("public/index.html"), "utf8")
  .replace('href="/app.css"', `href="/app.css?v=${assetHash("app.css")}"`)
  .replace('src="/app.js"', `src="/app.js?v=${assetHash("app.js")}"`);

export function page(req, res, { title, desc, image }) {
  const origin = `${req.protocol}://${req.get("host")}`;
  const v = Math.floor(Date.now() / 600e3); // les aperçus se rafraîchissent toutes les 10 min
  const tags = `<meta property="og:type" content="website"><meta property="og:site_name" content="recall.gg">
  <meta property="og:title" content="${xmlEsc(title)}"><meta property="og:description" content="${xmlEsc(desc)}">
  <meta property="og:image" content="${origin}${image}?v=${v}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
  <meta property="og:url" content="${origin}${req.originalUrl}"><meta name="twitter:card" content="summary_large_image"><meta name="description" content="${xmlEsc(desc)}">\n`;
  res.set("Cache-Control", "no-cache").type("html").send(INDEX.replace("</head>", tags + "</head>"));
}

export const matchDesc = (ev) => {
  const league = state.leagues.get(ev.league)?.name || ev.league;
  const d = new Date(ev.start);
  const when = ev.state === "inProgress" ? "En direct" : ev.state === "completed" ? "Terminé — revoir les games sans spoil" : `${ogDay.format(d)} à ${ogHour.format(d)}`;
  return `${league}${ev.block ? " · " + ev.block : ""} · ${when}`;
};

app.get("/", (req, res) => {
  page(req, res, { title: "recall.gg — matchs LoL esports", desc: "Calendrier des matchs à ton heure, streams FR, VODs et moments forts, résultats sans spoil.", image: "/og/home.png" });
});

app.get("/m/:id", (req, res) => {
  const raw = state.events.get(req.params.id);
  if (!raw) return res.redirect("/");
  const ev = publicEvent(raw);
  page(req, res, { title: `${ev.teams[0].code} contre ${ev.teams[1].code}`, desc: matchDesc(ev), image: `/og/match/${ev.id}.png` });
});

app.get("/pronos", (req, res) => {
  const top = pronoBoard()[0];
  page(req, res, { title: "Pronos entre amis — recall.gg", desc: top ? `En tête : ${top.name} avec ${top.points} pt${top.points > 1 ? "s" : ""}` : "Pronostique les prochains matchs LoL esports.", image: "/og/pronos.png" });
});

app.get("/p/:token", (req, res) => {
  const sh = readShare(req.params.token);
  if (!sh) return res.redirect("/pronos");
  const [a, b] = sh.ev.teams;
  page(req, res, { title: `${sh.name} met ${sh.pick.winner}${sh.pick.score ? " " + sh.pick.score.replace("-", "–") : ""} — ${a.code} contre ${b.code}`, desc: "Et toi, qui gagne ? Pronostique entre amis sur recall.gg.", image: `/og/p/${req.params.token}.png` });
});

app.get("/joueur/:key", (req, res) => {
  const id = resolvePlayer(req.params.key);
  const p = id && playerIndex().get(id);
  if (!p) return res.redirect("/");
  page(req, res, { title: `${p.name} — ${p.team}`, desc: `Stats de ${p.name} (${p.team}) : KDA, écarts à 15 min, champions, builds et dernières games.`, image: `/og/joueur/${encodeURIComponent(id)}.png` });
});

app.get("/champion/:key", (req, res) => {
  const key = slugify(req.params.key);
  const id = Object.keys(state.champions.names).find((c) => slugify(c) === key || slugify(state.champions.names[c]) === key);
  if (!id) return res.redirect("/");
  const name = state.champions.names[id];
  page(req, res, { title: `${name} en compétition`, desc: `${name} en esport : taux de victoire, joueurs, builds, duels en lane et popularité dans les ligues suivies.`, image: "/og/home.png" });
});

app.get("/equipe/:key", (req, res) => {
  const t = resolveTeam(req.params.key);
  if (!t) return res.redirect("/");
  page(req, res, { title: `${t.name} (${t.code})`, desc: `Effectif, stats, prochains matchs et résultats de ${t.name}.`, image: `/og/equipe/${encodeURIComponent(t.slug)}.png` });
});

app.get("/comparer", (req, res) => {
  page(req, res, { title: "Comparateur — recall.gg", desc: "Compare deux joueurs ou deux équipes LoL esports, stat par stat.", image: "/og/home.png" });
});

// Sain = le calendrier s'est actualisé récemment (sinon l'API lolesports ou le serveur est bloqué).
app.get("/healthz", (req, res) => {
  const age = state.updatedAt ? Date.now() - new Date(state.updatedAt).getTime() : Infinity;
  const ok = age < Math.max(15, SCHEDULE_MINUTES * 5) * 60e3;
  res.status(ok ? 200 : 503).json({ ok, events: state.events.size, updatedAt: state.updatedAt, lastError: state.lastError });
});

export const BOOT = Date.now();

app.get("/api/status", (req, res) => {
  const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
  const dirSize = (d) => { try { return fs.readdirSync(d).reduce((n, f) => n + size(path.join(d, f)), 0); } catch { return 0; } };
  res.set("Cache-Control", "no-store").json({
    now: Date.now(), boot: BOOT, version: ASSET_V, mem: process.memoryUsage().rss,
    counts: { events: state.events.size, live: state.live.size, teams: state.teams.length, games: Object.keys(state.games.games).length, pronoUsers: Object.keys(state.pronos.users).length, pushSubs: Object.keys(state.push.subs).length },
    disk: { games: size(GAMES_FILE), lineups: size(LINEUP_FILE), img: dirSize(IMG_DIR), timelines: dirSize(TIMELINE_DIR), wiki: dirSize(path.join(DATA, "wiki")) },
    updatedAt: state.updatedAt, liveAt: state.liveAt, lastError: state.lastError,
    jobs: Object.fromEntries([...jobStats].sort()),
  });
});

app.get("/index.html", (req, res) => res.redirect("/"));
