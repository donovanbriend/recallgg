// recall.gg — point d'entrée. Le code est réparti dans lib/ (un module par domaine) ;
// l'ordre des imports fixe l'ordre d'enregistrement des routes Express.
import express from "express";
import path from "node:path";
import { LIVE_SECONDS, PORT, SCHEDULE_MINUTES, jobOf, log, state } from "./lib/config.js";
import { app } from "./lib/http.js";
import { refreshLeagues, refreshLineups, refreshLive, refreshSchedule, refreshTeams } from "./lib/api.js";
import { crawlGames, refreshChampions } from "./lib/games.js";
import { notifyAll } from "./lib/push.js";
import "./lib/streams.js";
import { purgeImages } from "./lib/routes.js";
import "./lib/pronos.js";
import { enrichAll, playAll } from "./lib/enrich.js";
import "./lib/elo.js";
import "./lib/profiles.js";
import { crawlDrafts } from "./lib/wiki.js";
import { warmPreviews } from "./lib/live.js";
import "./lib/stats.js";
import "./lib/og.js";

app.use(express.static("public", {
  extensions: ["html"],
  setHeaders(res, file) {
    if (res.req.query.v || file.includes(`${path.sep}fonts${path.sep}`)) res.set("Cache-Control", "public, max-age=31536000, immutable");
    else if (file.endsWith("sw.js")) res.set("Cache-Control", "no-cache");
  },
}));

// Alertes Discord (facultatif : ALERT_WEBHOOK=https://discord.com/api/webhooks/…) :
// une tâche qui échoue 3 fois de suite, puis son rétablissement.
const ALERT_WEBHOOK = process.env.ALERT_WEBHOOK || "";

async function alert(text) {
  log("warn", "alert", text);
  if (!ALERT_WEBHOOK) return;
  try {
    await fetch(ALERT_WEBHOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "recall.gg", content: text.slice(0, 1900) }), signal: AbortSignal.timeout(10000) });
  } catch (err) { console.error("alerte non envoyée :", err.message); }
}

// Une tâche ne se relance pas tant que l'exécution précédente tourne (le crawl peut dépasser 30 min).
async function guard(name, fn) {
  const j = jobOf(name);
  if (j.running) { j.skipped = (j.skipped || 0) + 1; return; }
  j.running = true; j.lastStart = Date.now();
  try {
    await fn(); state.lastError = null; j.ok = true;
    if (j.alerted) { j.alerted = false; alert(`✅ recall.gg : la tâche « ${name} » refonctionne.`); }
    j.streak = 0;
  } catch (err) {
    state.lastError = `${name}: ${err.message || err}`; j.ok = false; log("error", name, err.message || String(err));
    if (++j.streak >= 3 && !j.alerted) { j.alerted = true; alert(`⚠️ recall.gg : la tâche « ${name} » échoue depuis ${j.streak} passages — ${err.message || err}`); }
  }
  finally { j.running = false; j.runs++; j.lastEnd = Date.now(); j.ms = j.lastEnd - j.lastStart; }
}

await guard("leagues", refreshLeagues);

await guard("live", refreshLive);

await guard("schedule", refreshSchedule);

await guard("teams", refreshTeams);

guard("lineups", refreshLineups).then(() => guard("crawl", crawlGames)).then(() => guard("previews", warmPreviews)).then(() => guard("enrich", enrichAll)).then(() => guard("drafts", crawlDrafts)).then(() => guard("play", playAll));

guard("champions", refreshChampions);

guard("images", purgeImages);

setInterval(() => guard("images", purgeImages), 24 * 3600e3);

setInterval(() => guard("schedule", refreshSchedule), SCHEDULE_MINUTES * 60e3);

setInterval(() => guard("live", refreshLive), LIVE_SECONDS * 1000);

setInterval(() => guard("leagues", refreshLeagues), 6 * 3600e3);

setInterval(() => guard("teams", refreshTeams), 12 * 3600e3);

setInterval(() => guard("lineups", refreshLineups).then(() => guard("crawl", crawlGames)).then(() => guard("previews", warmPreviews)).then(() => guard("enrich", enrichAll)).then(() => guard("drafts", crawlDrafts)).then(() => guard("play", playAll)), 30 * 60e3);

setInterval(() => guard("notify", notifyAll), 30e3);

setInterval(() => guard("champions", refreshChampions), 12 * 3600e3);

app.listen(PORT, () => console.log(`recall.gg écoute sur :${PORT} — ${state.events.size} matchs, ${state.live.size} en direct, ${state.teams.length} équipes`));
