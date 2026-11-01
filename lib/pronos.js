// recall.gg — pronostics, ligues privées, partage.
import path from "node:path";
import crypto from "node:crypto";
import { scorePick as scorePickPure } from "./pure.js";
import { DATA, PRONOS_FILE, readJson, saveJson, state } from "./config.js";
import { allGames } from "./games.js";
import { gdur } from "./enrich.js";
import { app } from "./http.js";
import { publicEvent } from "./streams.js";

// ---------- pronostics : pseudo + code PIN, verrouillés au début du match ----------
export const savePronos = () => saveJson(PRONOS_FILE, state.pronos);

// Ancien format : sha256 (4 chiffres = 10 000 essais hors ligne si le fichier fuit). Nouveau : scrypt salé,
// migré à la première connexion réussie.
export const pinHash = (name, pin) => crypto.createHash("sha256").update(`recall|${name.toLowerCase()}|${pin}`).digest("hex");

export const scryptHash = (secret, salt = crypto.randomBytes(16).toString("hex")) => `s1$${salt}$${crypto.scryptSync(secret, salt, 32, { N: 16384 }).toString("hex")}`;

export function checkSecret(stored, secret, legacy) {
  if (!stored) return false;
  if (!stored.startsWith("s1$")) return stored === legacy;
  const [, salt, hash] = stored.split("$");
  const got = crypto.scryptSync(secret, salt, 32, { N: 16384 });
  return crypto.timingSafeEqual(got, Buffer.from(hash, "hex"));
}

// Anti-force brute : 5 codes faux de suite bloquent le pseudo 15 min, 20 essais ratés bloquent l'IP 15 min.
// Persisté dans data/security.json : un redémarrage ne remet plus les compteurs à zéro.
export const SECURITY_FILE = path.join(DATA, "security.json");

export const pinFails = new Map(Object.entries(readJson(SECURITY_FILE, {}).pinFails || {}));

export let securityTimer = null;

export const saveSecurity = () => {
  clearTimeout(securityTimer);
  securityTimer = setTimeout(() => {
    for (const [k, f] of pinFails) if (f.until && f.until < Date.now() - 3600e3) pinFails.delete(k);
    saveJson(SECURITY_FILE, { pinFails: Object.fromEntries(pinFails), shareSecret: SHARE_SECRET });
  }, 2000);
  securityTimer.unref?.();
};

export const lockedFor = (k) => { const f = pinFails.get(k); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60e3) : 0; };

export function failPin(k, max) {
  const f = pinFails.get(k) || { n: 0, until: 0 };
  if (f.until && f.until <= Date.now()) { f.n = 0; f.until = 0; }
  if (++f.n >= max) f.until = Date.now() + 15 * 60e3;
  pinFails.set(k, f);
  saveSecurity();
}

export function authProno(body, ip) {
  const name = String(body?.name || "").trim();
  const pin = String(body?.pin || "");
  const wait = Math.max(lockedFor(`n|${name.toLowerCase()}`), lockedFor(`ip|${ip}`));
  if (wait) return { error: `Trop d'essais : réessaie dans ${wait} min.` };
  if (!/^[\p{L}\p{N} ._-]{2,20}$/u.test(name)) return { error: "Pseudo : 2 à 20 lettres ou chiffres." };
  if (!/^\d{4,8}$/.test(pin)) return { error: "Code : 4 à 8 chiffres." };
  const key = name.toLowerCase();
  const user = state.pronos.users[key];
  if (!user) {
    if (Object.keys(state.pronos.users).length >= 300) return { error: "Trop de joueurs inscrits." };
    state.pronos.users[key] = { name, pin: scryptHash(`${key}|${pin}`), at: new Date().toISOString() };
    savePronos();
    return { key, created: true };
  }
  if (!checkSecret(user.pin, `${key}|${pin}`, pinHash(name, pin))) {
    failPin(`n|${key}`, 5); failPin(`ip|${ip}`, 20);
    return { error: "Ce pseudo existe déjà avec un autre code." };
  }
  if (pinFails.delete(`n|${key}`)) saveSecurity();
  if (!user.pin.startsWith("s1$")) { user.pin = scryptHash(`${key}|${pin}`); savePronos(); }
  return { key };
}

export const validScores = (bo) => (bo >= 2 ? Array.from({ length: Math.ceil(bo / 2) }, (_, i) => `${Math.ceil(bo / 2)}-${i}`) : []);

export function resultOf(id) {
  const ev = state.events.get(id);
  if (ev?.state === "completed") return ev;
  return state.completed.get(id) || null;
}

// Bonus sur la game 1 : premier sang (sigle) et durée (plus / moins de 30 min de jeu). Un point chacun.
export function game1Of(matchId) {
  return allGames().find((g) => g.match === matchId && g.n === 1) || null;
}

export function bonusResult(matchId) {
  const g = game1Of(matchId);
  if (!g) return null;
  return { fb: g.firsts?.blood || null, long: g.play || g.dur ? (gdur(g) >= 1800 ? "plus" : "moins") : null };
}

// Points d'un prono (logique pure dans lib/pure.js) ; le bonus se lit sur la game 1 déjà analysée.
export const scorePick = (p, m, pre) => scorePickPure(p, m, pre, p.bonus ? bonusResult(m.id) : null);

export const BADGES = [
  ["streak5", "En feu", "5 bons pronos d'affilée", (x) => x.best >= 5],
  ["streak10", "Inarrêtable", "10 bons pronos d'affilée", (x) => x.best >= 10],
  ["exact5", "Sniper", "5 scores exacts", (x) => x.exact >= 5],
  ["upset3", "Contre le modèle", "3 bons pronos contre le favori du modèle", (x) => x.upsets >= 3],
  ["bonus5", "Œil de lynx", "5 bonus trouvés", (x) => x.bonus >= 5],
  ["fifty", "Fidèle", "50 matchs pronostiqués", (x) => x.total >= 50],
];

export function pronoBoard(members = null) {
  const users = Object.entries(state.pronos.users).filter(([k]) => !members || members.includes(k));
  const board = new Map(users.map(([k, u]) => [k, { key: k, name: u.name, points: 0, good: 0, exact: 0, total: 0, bonus: 0, upsets: 0, streak: 0, best: 0, seq: [] }]));
  const ids = Object.keys(state.pronos.picks).map((id) => [id, resultOf(id)]).filter(([, m]) => m).sort((a, b) => a[1].start.localeCompare(b[1].start));
  for (const [id, m] of ids) {
    for (const [k, p] of Object.entries(state.pronos.picks[id])) {
      const row = board.get(k);
      if (!row) continue;
      const r = scorePick(p, m, state.elo.pre.get(id));
      if (!r) continue;
      row.total++; row.points += r.points;
      if (r.good) { row.good++; row.streak++; row.best = Math.max(row.best, row.streak); } else row.streak = 0;
      if (r.exact) row.exact++;
      row.bonus += (r.fb ? 1 : 0) + (r.long ? 1 : 0);
      if (r.upset) row.upsets++;
    }
  }
  // Le modèle joue aussi : il prend le favori de son Elo d'avant-match sur chaque match pronostiqué (sans score).
  const bot = { name: "Le modèle", bot: true, points: 0, good: 0, exact: 0, total: 0 };
  for (const [id, m] of ids) {
    if (members && !Object.keys(state.pronos.picks[id]).some((k) => members.includes(k))) continue;
    const pre = state.elo.pre.get(id);
    const win = m.teams.find((t) => t.outcome === "win");
    if (!win || !pre || pre.p === 0.5) continue;
    bot.total++;
    if ((pre.p > 0.5 ? pre.a : pre.b) === win.code) { bot.good++; bot.points++; }
  }
  const rows = [...board.values()].filter((r) => r.total).map(({ seq, ...r }) => ({ ...r, badges: BADGES.filter(([, , , ok]) => ok(r)).map(([id, label, desc]) => ({ id, label, desc })) }));
  if (bot.total) rows.push(bot);
  return rows.sort((a, b) => b.points - a.points || b.exact - a.exact || a.total - b.total);
}

// ---- ligues privées : un code d'invitation, un classement à part ----
state.pronos.groups ||= {};

export const groupCode = () => { let c; do c = crypto.randomBytes(4).toString("base64url").replace(/[-_]/g, "").slice(0, 6).toUpperCase(); while (c.length < 6 || state.pronos.groups[c]); return c; };

export const myGroups = (key) => Object.entries(state.pronos.groups).filter(([, g]) => g.members.includes(key)).map(([code, g]) => ({ code, name: g.name, members: g.members.length, owner: g.owner === key }));

app.post("/api/pronos/group", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const action = req.body.action;
  if (action === "create") {
    const name = String(req.body.groupName || "").trim();
    if (!/^[\p{L}\p{N} ._'!-]{2,30}$/u.test(name)) return res.status(400).json({ error: "Nom : 2 à 30 caractères." });
    if (myGroups(a.key).filter((g) => g.owner).length >= 5) return res.status(400).json({ error: "5 ligues créées au maximum." });
    const code = groupCode();
    state.pronos.groups[code] = { name, owner: a.key, members: [a.key], at: new Date().toISOString() };
    savePronos();
    return res.json({ ok: true, code, groups: myGroups(a.key) });
  }
  const code = String(req.body.code || "").trim().toUpperCase();
  const g = state.pronos.groups[code];
  if (!g) return res.status(404).json({ error: "Code de ligue inconnu." });
  if (action === "join") {
    if (!g.members.includes(a.key)) { if (g.members.length >= 100) return res.status(400).json({ error: "Ligue complète." }); g.members.push(a.key); savePronos(); }
    return res.json({ ok: true, code, groups: myGroups(a.key) });
  }
  if (action === "leave") {
    g.members = g.members.filter((k) => k !== a.key);
    if (!g.members.length) delete state.pronos.groups[code];
    else if (g.owner === a.key) g.owner = g.members[0];
    savePronos();
    return res.json({ ok: true, groups: myGroups(a.key) });
  }
  res.status(400).json({ error: "action inconnue" });
});

app.get("/api/pronos/group/:code", (req, res) => {
  const g = state.pronos.groups[String(req.params.code).toUpperCase()];
  if (!g) return res.status(404).json({ error: "Code de ligue inconnu." });
  res.json({ name: g.name, members: g.members.length });
});

// ---- code de secours : réinitialiser son code PIN sans e-mail ----
app.post("/api/pronos/recovery", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const code = crypto.randomBytes(9).toString("base64url").replace(/[-_]/g, "x").slice(0, 12).toUpperCase();
  state.pronos.users[a.key].recovery = scryptHash(`${a.key}|${code}`);
  savePronos();
  res.json({ ok: true, code: code.replace(/(.{4})(?=.)/g, "$1-") });
});

app.post("/api/pronos/reset", (req, res) => {
  const name = String(req.body?.name || "").trim(), key = name.toLowerCase();
  const code = String(req.body?.code || "").replace(/[^a-z0-9]/gi, "").toUpperCase();
  const pin = String(req.body?.pin || "");
  const wait = Math.max(lockedFor(`n|${key}`), lockedFor(`ip|${req.ip}`));
  if (wait) return res.status(429).json({ error: `Trop d'essais : réessaie dans ${wait} min.` });
  if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: "Nouveau code : 4 à 8 chiffres." });
  const user = state.pronos.users[key];
  if (!user?.recovery || !checkSecret(user.recovery, `${key}|${code}`, null)) {
    failPin(`n|${key}`, 5); failPin(`ip|${req.ip}`, 20);
    return res.status(400).json({ error: "Pseudo ou code de secours incorrect." });
  }
  user.pin = scryptHash(`${key}|${pin}`);
  delete user.recovery; // usage unique
  savePronos();
  res.json({ ok: true, name: user.name });
});

// ---- carte de partage d'un prono : lien signé (personne ne peut lire le prono d'un autre avant le match) ----
export const SHARE_SECRET = (() => { const f = readJson(SECURITY_FILE, {}); return f.shareSecret || crypto.randomBytes(24).toString("hex"); })();

export const shareToken = (matchId, key) => `${matchId}.${Buffer.from(key).toString("base64url")}.${crypto.createHmac("sha256", SHARE_SECRET).update(`${matchId}|${key}`).digest("base64url").slice(0, 16)}`;

export function readShare(token) {
  const [matchId, k64, sig] = String(token).split(".");
  if (!matchId || !k64 || !sig) return null;
  const key = Buffer.from(k64, "base64url").toString();
  const want = crypto.createHmac("sha256", SHARE_SECRET).update(`${matchId}|${key}`).digest("base64url").slice(0, 16);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const pick = state.pronos.picks[matchId]?.[key];
  const ev = state.events.get(matchId) || state.completed.get(matchId);
  return pick && ev ? { key, name: state.pronos.users[key]?.name || key, pick, ev } : null;
}

if (!readJson(SECURITY_FILE, {}).shareSecret) saveSecurity();

app.post("/api/pronos/share", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const id = String(req.body.match || "");
  if (!state.pronos.picks[id]?.[a.key]) return res.status(404).json({ error: "Pas de prono sur ce match." });
  res.json({ url: `/p/${shareToken(id, a.key)}` });
});

app.post("/api/pronos/login", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  res.json({ ok: true, name: state.pronos.users[a.key].name, created: !!a.created });
});

app.post("/api/pronos/pick", (req, res) => {
  const a = authProno(req.body, req.ip);
  if (a.error) return res.status(400).json(a);
  const ev = state.events.get(String(req.body.match || ""));
  if (!ev) return res.status(404).json({ error: "Match introuvable." });
  const live = publicEvent(ev);
  if (live.state !== "unstarted" || Date.parse(ev.start) <= Date.now()) return res.status(409).json({ error: "Le match a commencé : pronos fermés." });
  const codes = ev.teams.map((t) => t.code);
  if (codes.includes("TBD")) return res.status(409).json({ error: "Équipes pas encore connues." });
  const picks = (state.pronos.picks[ev.id] ||= {});
  if (req.body.winner == null) { delete picks[a.key]; savePronos(); return res.json({ ok: true }); }
  if (!codes.includes(req.body.winner)) return res.status(400).json({ error: "Équipe invalide." });
  const score = req.body.score && validScores(ev.bestOf).includes(req.body.score) ? req.body.score : null;
  const b = req.body.bonus || {};
  const bonus = { fb: codes.includes(b.fb) ? b.fb : null, long: ["plus", "moins"].includes(b.long) ? b.long : null };
  picks[a.key] = { winner: req.body.winner, score, ...(bonus.fb || bonus.long ? { bonus } : {}), at: new Date().toISOString() };
  savePronos();
  res.json({ ok: true });
});

// Les pronos des autres ne sont visibles qu'une fois le match commencé.
app.get("/api/pronos", (req, res) => {
  // « Moi » seulement si le code est prouvé (en-tête, pour ne pas finir dans les URL ni les journaux) :
  // sinon n'importe qui lirait le prono d'un autre avant le match en mettant son pseudo dans l'URL.
  const pin = req.get("x-prono-pin");
  const claimed = String(req.query.name || "").trim().toLowerCase();
  const auth = pin && state.pronos.users[claimed] ? authProno({ name: req.query.name, pin }, req.ip) : null; // jamais d'inscription sur une lecture
  const me = auth && !auth.error ? auth.key : "";
  const group = state.pronos.groups[String(req.query.group || "").toUpperCase()];
  const members = group && group.members.includes(me) ? group.members : null;
  const out = {};
  for (const [id, picks] of Object.entries(state.pronos.picks)) {
    const ev = state.events.get(id);
    const started = !ev || publicEvent(ev).state !== "unstarted";
    const list = Object.entries(picks).filter(([k]) => (started || k === me) && (!members || members.includes(k)))
      .map(([k, p]) => ({ name: state.pronos.users[k]?.name || k, me: k === me, winner: p.winner, score: p.score, bonus: p.bonus || null }));
    if (list.length || !started) out[id] = { count: Object.keys(picks).length, picks: list, result: started ? bonusResult(id) : null };
  }
  res.json({ board: pronoBoard(members), picks: out, model: { acc: state.elo.acc, n: state.elo.n }, groups: state.pronos.users[me] ? myGroups(me) : [], group: members ? { name: group.name } : null });
});
