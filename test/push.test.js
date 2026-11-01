// Alertes Web Push : abonnement, qui reçoit quoi, texte Sans spoil, pas de doublon, nettoyage des abonnements morts.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import webpush from "web-push";
import { boot } from "./harness.js";

let t, sent;
before(async () => { t = await boot(); });
after(() => t.close());
beforeEach(() => {
  t.reset();
  sent = [];
  // On remplace l'envoi réel : chaque notification est notée (abonné, contenu).
  webpush.sendNotification = async (sub, payload) => { sent.push({ to: sub.endpoint, ...JSON.parse(payload) }); return {}; };
});

const EP = (n) => `https://fcm.googleapis.com/fcm/send/${n}`;
const sub = (n, o = {}) => ({ sub: { endpoint: EP(n), keys: { p256dh: "x", auth: "y" } }, favs: [], muted: [], leagues: [], opts: { before: true, games: true, end: true, prono: true, digest: true }, spoil: false, prono: null, ...o });
const addSub = (n, o) => { t.state.push.subs[EP(n)] = sub(n, o); };
const to = (n) => sent.filter((m) => m.to === EP(n));

test("seuls les vrais services de notification sont acceptés", () => {
  const { validPushEndpoint: ok } = t.mods.push;
  for (const u of ["https://fcm.googleapis.com/fcm/send/a", "https://web.push.apple.com/abc", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://db5p.notify.windows.com/w/?token=1"]) assert.ok(ok(u), u);
  for (const u of ["http://fcm.googleapis.com/x", "https://push.apple.com.evil.com/x", "https://evil.com/fcm.googleapis.com", "https://127.0.0.1/x", "file:///etc/passwd", "", null, 42]) assert.ok(!ok(u), String(u));
});

test("abonnement : listes nettoyées, ligue inconnue ignorée, prono lié seulement avec le bon code", async () => {
  await t.post("/api/pronos/login", { name: "Ana", pin: "1234" });
  let r = await t.post("/api/push", { sub: { endpoint: "https://evil.com/x" }, favs: ["KC"] });
  assert.equal(r.status, 400);
  r = await t.post("/api/push", { sub: { endpoint: EP(1) }, favs: ["KC", 42], leagues: ["lec", "pas-une-ligue"], opts: { before: 1, end: true, evil: true }, prono: { name: "Ana", pin: "9999" } });
  assert.equal(r.status, 200);
  const s = t.state.push.subs[EP(1)];
  assert.deepEqual(s.favs, ["KC", "42"]);
  assert.deepEqual(s.leagues, ["lec"]);
  assert.deepEqual(s.opts, { before: true, games: false, end: true, prono: false, digest: false });
  assert.equal(s.prono, null, "mauvais code : pas de lien avec le compte prono");
  await t.post("/api/push", { sub: { endpoint: EP(1) }, prono: { name: "Ana", pin: "1234" } });
  assert.equal(t.state.push.subs[EP(1)].prono, "ana");
  await t.post("/api/push/remove", { endpoint: EP(1) });
  assert.equal(t.state.push.subs[EP(1)], undefined);
});

test("wantsMatch : équipes suivies, équipes coupées, ligues entières", () => {
  const { wantsMatch } = t.mods.push;
  const ev = { league: "lec", teams: [{ code: "KC" }, { code: "G2" }] };
  assert.ok(wantsMatch({ favs: ["KC"] }, ev));
  assert.ok(!wantsMatch({ favs: ["T1"] }, ev));
  assert.ok(!wantsMatch({ favs: ["KC"], muted: ["KC"] }, ev), "équipe coupée");
  assert.ok(wantsMatch({ favs: ["KC", "G2"], muted: ["KC"] }, ev), "l'autre équipe suivie compte encore");
  assert.ok(wantsMatch({ favs: [], leagues: ["lec"] }, ev));
  assert.ok(!wantsMatch({ favs: [], leagues: ["lck"] }, ev));
});

test("15 min avant : seulement aux abonnés concernés, une seule fois", async () => {
  t.event({ id: "m1", in: 10, a: "KC", b: "G2" });
  addSub(1, { favs: ["KC"] });
  addSub(2, { favs: ["T1"] });
  addSub(3, { leagues: ["lec"] });
  addSub(4, { favs: ["KC"], opts: { before: false } });
  await t.mods.push.notifyAll();
  assert.equal(to(1).length, 1); assert.equal(to(2).length, 0); assert.equal(to(3).length, 1); assert.equal(to(4).length, 0);
  assert.match(to(1)[0].title, /^KC – G2 dans 10 min$/);
  assert.equal(to(1)[0].url, "/m/m1");
  await t.mods.push.notifyAll();
  assert.equal(sent.length, 2, "pas de doublon au passage suivant");
});

test("fin de match : score, ou texte neutre en Sans spoil", async () => {
  t.event({ id: "m1", in: -90, state: "completed", wins: [2, 1], winner: "KC" });
  addSub(1, { favs: ["KC"] });
  addSub(2, { favs: ["KC"], spoil: true });
  await t.mods.push.notifyAll();
  assert.equal(to(1)[0].title, "KC 2–1 G2");
  assert.equal(to(2)[0].title, "KC – G2 terminé");
  assert.ok(!/2–1|2-1/.test(JSON.stringify(to(2)[0])), "aucun score en Sans spoil");
});

test("début de chaque game, avec le score de la série", async () => {
  t.event({ id: "m1", in: -40 });
  t.state.live.set("m1", { streams: [], teams: [{ wins: 1 }, { wins: 0 }], ids: [], games: [{ number: 1, state: "completed" }, { number: 2, state: "inProgress" }] });
  addSub(1, { favs: ["G2"] });
  addSub(2, { favs: ["G2"], spoil: true });
  await t.mods.push.notifyAll();
  assert.equal(to(1)[0].title, "Game 2 : KC – G2");
  assert.match(to(1)[0].body, /^Série 1–0/);
  assert.ok(!/1–0/.test(to(2)[0].body), "série masquée en Sans spoil");
});

test("rappel de prono : 1 h avant, seulement à ceux qui n'ont pas encore pronostiqué", async () => {
  t.event({ id: "m1", in: 50 });
  t.state.pronos.picks.m1 = { bob: { winner: "KC" } };
  addSub(1, { favs: ["KC"], prono: "ana" });
  addSub(2, { favs: ["KC"], prono: "bob" });
  addSub(3, { favs: ["KC"] }); // pas de compte prono lié
  await t.mods.push.notifyAll();
  assert.equal(to(1).length, 1); assert.equal(to(1)[0].url, "/pronos");
  assert.equal(to(2).length, 0); assert.equal(to(3).length, 0);
});

test("premier passage après un démarrage : rien n'est envoyé (pas de rafale)", async () => {
  t.state.push.boot = false;
  t.event({ id: "m1", in: 5 });
  t.event({ id: "m2", in: -60, state: "completed", wins: [2, 0], winner: "KC" });
  addSub(1, { favs: ["KC"] });
  await t.mods.push.notifyAll();
  assert.equal(sent.length, 0);
  await t.mods.push.notifyAll();
  assert.equal(sent.length, 0, "les matchs existants sont considérés comme déjà notifiés");
});

test("abonnement expiré (410) supprimé, autre erreur conservée", async () => {
  webpush.sendNotification = async (s) => { throw Object.assign(new Error("gone"), { statusCode: s.endpoint === EP(1) ? 410 : 500 }); };
  t.event({ id: "m1", in: 10 });
  addSub(1, { favs: ["KC"] });
  addSub(2, { favs: ["KC"] });
  await t.mods.push.notifyAll();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(t.state.push.subs[EP(1)], undefined);
  assert.ok(t.state.push.subs[EP(2)]);
});

test("récap du lundi : matchs de la semaine des équipes suivies, version Sans spoil", () => {
  t.event({ id: "a", in: -2 * 1440, state: "completed", wins: [2, 0], winner: "KC" });
  t.event({ id: "b", in: -3 * 1440, a: "T1", b: "GEN", league: "lck", state: "completed", wins: [1, 2], winner: "GEN" });
  t.event({ id: "c", in: -9 * 1440, state: "completed", wins: [0, 2], winner: "G2" }); // trop vieux
  t.event({ id: "d", in: 2 * 1440 });
  const d = t.mods.push.digestFor({ favs: ["KC"] });
  assert.equal(d.title, "Ta semaine LoL : 1 match");
  assert.equal(d.body, "KC 2–0 G2 — 1 à venir cette semaine");
  assert.ok(!/2–0/.test(d.safe));
  assert.equal(t.mods.push.digestFor({ favs: ["FNC"] }), null, "rien à dire = pas de notification");
  assert.match(t.mods.push.digestFor({ favs: [], leagues: ["lck"] }).body, /^T1 1–2 GEN/);
});

test("alertes « test » : abonnement inconnu → 404", async () => {
  assert.equal((await t.post("/api/push/test", { endpoint: EP(9) })).status, 404);
  addSub(1, {});
  assert.equal((await t.post("/api/push/test", { endpoint: EP(1) })).status, 200);
  assert.equal(sent[0].body, "Les alertes fonctionnent.");
});
