// Page /status : état des tâches de fond et des données (lu sur /api/status).
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const ago = (t) => {
  if (!t) return "—";
  const s = Math.round((Date.now() - (typeof t === "number" ? t : Date.parse(t))) / 1000);
  if (s < 60) return `il y a ${s} s`;
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return `il y a ${Math.round(s / 86400)} j`;
};
const dur = (ms) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : ms < 60e3 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60e3)} min`);
const mb = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${(b / 1e6).toFixed(1)} Mo`);
const tile = (v, l) => `<div class="tile"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;

async function load() {
  let d;
  try { d = await (await fetch("/api/status", { cache: "no-store" })).json(); }
  catch { $("global").className = "dot bad"; $("sub").textContent = "Serveur injoignable."; return; }
  const jobs = Object.entries(d.jobs);
  const failing = jobs.filter(([, j]) => j.ok === false);
  const stale = !d.updatedAt || Date.now() - Date.parse(d.updatedAt) > 15 * 60e3;
  $("global").className = `dot ${stale ? "bad" : failing.length ? "warn" : "ok"}`;
  $("sub").textContent = `${stale ? "Calendrier pas actualisé depuis " + ago(d.updatedAt) : failing.length ? failing.length + " tâche(s) en échec" : "Tout fonctionne"} · démarré ${ago(d.boot)} · version ${d.version} · ${mb(d.mem)} de RAM`;
  const c = d.counts;
  $("tiles").innerHTML = tile(c.events, "matchs au calendrier") + tile(c.live, "en direct") + tile(c.games, "games analysées") + tile(c.teams, "équipes") + tile(c.pronoUsers, "joueurs de pronos") + tile(c.pushSubs, "abonnés aux notifs") + tile(ago(d.updatedAt).replace("il y a ", ""), "dernier calendrier");
  $("jobs").innerHTML = jobs.map(([name, j]) => `<tr>
    <td><i class="dot ${j.running ? "warn" : j.ok === false ? "bad" : j.ok ? "ok" : ""}"></i></td>
    <td>${esc(name)}${j.running ? " <small>(en cours)</small>" : ""}</td>
    <td>${ago(j.lastEnd)}</td><td class="num">${dur(j.ms)}</td><td class="num">${j.runs}${j.skipped ? ` <small title="sautés car déjà en cours">+${j.skipped}</small>` : ""}</td>
    <td class="num">${j.errors}${j.warnings ? ` <small title="avertissements">/${j.warnings}</small>` : ""}</td>
    <td class="err">${j.lastError ? `${esc(j.lastError)} <small>(${ago(j.lastErrorAt)})</small>` : ""}</td></tr>`).join("");
  const k = d.disk;
  $("disk").innerHTML = tile(mb(k.games), "games.json") + tile(mb(k.img), "images en cache") + tile(mb(k.timelines), "timelines") + tile(mb(k.wiki), "pages wiki") + tile(mb(k.lineups), "lineups.json");
}
load();
setInterval(load, 15000);
