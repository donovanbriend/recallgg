// recall.gg — notifications Web Push.
import webpush from "web-push";
import { isoWeek } from "./pure.js";
import { LEAGUES, PUSH_FILE, VAPID_FILE, log, readJson, saveJson, state } from "./config.js";
import { publicEvent } from "./streams.js";
import { odds } from "./elo.js";
import { app } from "./http.js";
import { authProno } from "./pronos.js";

// ---------- notifications (Web Push) ----------
export let vapid = readJson(VAPID_FILE, null);

if (!vapid) { vapid = webpush.generateVAPIDKeys(); saveJson(VAPID_FILE, vapid); }

webpush.setVapidDetails("https://recall.miraki.fr", vapid.publicKey, vapid.privateKey);

export const savePush = () => saveJson(PUSH_FILE, state.push);

// Pastille de l'icône : nombre de matchs en direct des équipes suivies.
export const liveFor = (favs) => [...state.events.values()].filter((e) => state.live.has(e.id) && e.teams.some((t) => favs.includes(t.code))).length;

// Un abonné veut un match si une équipe suivie (non coupée) y joue, ou si sa ligue est suivie en entier.
export function wantsMatch(s, ev) {
  const muted = s.muted || [];
  return ev.teams.some((t) => s.favs.includes(t.code) && !muted.includes(t.code)) || (s.leagues || []).includes(ev.league);
}

// Semaine ISO (clé du récap du lundi).
// Récap du lundi : résultats de la semaine passée pour les équipes / ligues de l'abonné.
export function digestFor(s) {
  const since = Date.now() - 7 * 86400e3;
  const list = [...state.completed.values(), ...[...state.events.values()].filter((e) => e.state === "completed")]
    .filter((m, i, all) => Date.parse(m.start) > since && all.findIndex((x) => x.id === m.id) === i && wantsMatch(s, m))
    .sort((a, b) => a.start.localeCompare(b.start));
  if (!list.length) return null;
  const line = (m) => `${m.teams[0].code} ${m.teams[0].wins ?? 0}–${m.teams[1].wins ?? 0} ${m.teams[1].code}`;
  const up = [...state.events.values()].filter((e) => e.state === "unstarted" && wantsMatch(s, e) && Date.parse(e.start) - Date.now() < 7 * 86400e3).length;
  return {
    title: `Ta semaine LoL : ${list.length} match${list.length > 1 ? "s" : ""}`,
    body: `${list.slice(-6).map(line).join(" · ")}${up ? ` — ${up} à venir cette semaine` : ""}`,
    safe: `${list.length} match${list.length > 1 ? "s" : ""} joué${list.length > 1 ? "s" : ""} cette semaine, ${up} à venir. Résultats masqués (Sans spoil).`,
  };
}

export async function notifyAll() {
  const jobs = [];
  const now = Date.now();
  for (const raw of state.events.values()) {
    const ev = publicEvent(raw);
    if (ev.teams.some((t) => !t.code || t.code === "TBD")) continue;
    const [a, b] = ev.teams;
    const league = state.leagues.get(ev.league)?.name || ev.league;
    const until = Date.parse(ev.start) - now;
    const main = ev.streams.list.find((x) => x.kind === "official");
    const p = odds(raw);
    const close = p != null && Math.abs(p - 50) <= 8 ? " · match serré" : "";
    if (ev.state === "unstarted" && until <= 15 * 60e3 && until > -10 * 60e3) {
      const body = `${league}${ev.bestOf ? " · BO" + ev.bestOf : ""}${main ? " · sur " + main.label : ""}${close}`;
      jobs.push({ key: `before:${ev.id}`, kind: "before", ev, title: `${a.code} – ${b.code} dans ${Math.max(1, Math.round(until / 60e3))} min`, body, safe: body });
    }
    // Rappel de prono, une heure avant, seulement à ceux qui n'ont pas encore choisi.
    if (ev.state === "unstarted" && until <= 65 * 60e3 && until > 40 * 60e3) {
      jobs.push({ key: `prono:${ev.id}`, kind: "prono", ev, title: `Prono : ${a.code} – ${b.code} dans 1 h`, body: `Tu n'as pas encore pronostiqué ce match (${league}).`, safe: `Tu n'as pas encore pronostiqué ce match (${league}).`, url: "/pronos",
        skip: (s) => !s.prono || !!state.pronos.picks[ev.id]?.[s.prono] });
    }
    if (ev.state === "inProgress" && ev.currentGame) {
      jobs.push({ key: `game:${ev.id}:${ev.currentGame}`, kind: "games", ev, title: `Game ${ev.currentGame} : ${a.code} – ${b.code}`,
        body: ev.currentGame > 1 ? `Série ${a.wins ?? 0}–${b.wins ?? 0} · ${league}` : `C'est parti · ${league}`, safe: `C'est parti · ${league}` });
    }
    if (ev.state === "completed" && now - Date.parse(ev.start) < 12 * 3600e3) {
      jobs.push({ key: `end:${ev.id}`, kind: "end", ev, title: `${a.code} ${a.wins ?? 0}–${b.wins ?? 0} ${b.code}`, body: `Terminé · ${league}`,
        safeTitle: `${a.code} – ${b.code} terminé`, safe: `Résultat masqué (Sans spoil) · ${league}` });
    }
  }
  // Récap du lundi, à partir de 10 h (heure de Paris, TZ du conteneur).
  const d = new Date(now);
  if (d.getDay() === 1 && d.getHours() >= 10) jobs.push({ key: `digest:${isoWeek(d)}`, kind: "digest", personal: digestFor, url: "/#resultats" });
  // Premier passage : on considère tout l'existant comme déjà envoyé (pas de rafale au démarrage).
  if (!state.push.boot) { for (const j of jobs) state.push.sent[j.key] = now; state.push.boot = true; savePush(); return; }
  let changed = false;
  for (const j of jobs) {
    if (state.push.sent[j.key]) continue;
    state.push.sent[j.key] = now; changed = true;
    for (const [endpoint, s] of Object.entries(state.push.subs)) {
      if (!s.opts?.[j.kind]) continue;
      if (j.ev && !wantsMatch(s, j.ev)) continue;
      if (j.skip?.(s)) continue;
      const msg = j.personal ? j.personal(s) : j;
      if (!msg) continue;
      const payload = JSON.stringify({ title: s.spoil && msg.safeTitle ? msg.safeTitle : msg.title, body: s.spoil ? msg.safe : msg.body, tag: j.key, url: j.url || (j.ev ? `/m/${j.ev.id}` : "/#a-venir"), badge: liveFor(s.favs) });
      webpush.sendNotification(s.sub, payload, { TTL: 900 }).catch((err) => {
        if (err.statusCode === 404 || err.statusCode === 410) { delete state.push.subs[endpoint]; savePush(); }
        else log("warn", "push", `${err.statusCode || err.message}`);
      });
    }
  }
  for (const [k, at] of Object.entries(state.push.sent)) if (now - at > 8 * 86400e3) { delete state.push.sent[k]; changed = true; }
  if (changed) savePush();
}

// ---------- notifications ----------
// Seuls les vrais services de notification des navigateurs (sinon le serveur posterait vers n'importe quelle URL).
export const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export function validPushEndpoint(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(u.hostname)); } catch { return false; }
}

app.get("/api/push/key", (req, res) => res.json({ key: vapid.publicKey }));

app.post("/api/push", (req, res) => {
  const { sub, favs, muted, leagues, opts, spoil, prono } = req.body || {};
  if (!validPushEndpoint(sub?.endpoint)) return res.status(400).json({ error: "abonnement invalide" });
  if (!state.push.subs[sub.endpoint] && Object.keys(state.push.subs).length >= 2000) return res.status(503).json({ error: "Trop d'abonnements" });
  const list = (x, n) => (Array.isArray(x) ? x : []).map(String).slice(0, n);
  // Rappel de prono : on lie l'abonnement au joueur seulement s'il prouve son code.
  let pronoKey = null;
  if (prono?.name && prono?.pin) { const a = authProno(prono, req.ip); if (!a.error) pronoKey = a.key; }
  state.push.subs[sub.endpoint] = {
    sub, favs: list(favs, 50), muted: list(muted, 50), leagues: list(leagues, 30).filter((l) => LEAGUES.includes(l)),
    opts: Object.fromEntries(["before", "games", "end", "prono", "digest"].map((k) => [k, !!opts?.[k]])),
    spoil: !!spoil, prono: pronoKey, at: new Date().toISOString(),
  };
  savePush();
  res.json({ ok: true });
});

app.post("/api/push/remove", (req, res) => {
  delete state.push.subs[req.body?.endpoint];
  savePush();
  res.json({ ok: true });
});

app.post("/api/push/test", (req, res) => {
  const s = state.push.subs[req.body?.endpoint];
  if (!s) return res.status(404).json({ error: "abonnement inconnu" });
  webpush.sendNotification(s.sub, JSON.stringify({ title: "recall.gg", body: "Les alertes fonctionnent.", tag: "test", url: "/" }))
    .then(() => res.json({ ok: true }), (err) => res.status(502).json({ error: String(err.statusCode || err.message) }));
});
