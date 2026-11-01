// Pronos de bout en bout via l'API HTTP : comptes, sécurité, pronos, confidentialité, ligues privées, secours, partage, classement.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { boot } from "./harness.js";

let t;
before(async () => { t = await boot(); });
after(() => t.close());
beforeEach(() => t.reset());

const ana = { name: "Ana", pin: "1234" };
const bob = { name: "Bob", pin: "5678" };

test("inscription, reconnexion, mauvais code", async () => {
  let r = await t.post("/api/pronos/login", ana);
  assert.equal(r.status, 200); assert.equal(r.body.created, true);
  r = await t.post("/api/pronos/login", { name: "ana", pin: "1234" }); // insensible à la casse
  assert.equal(r.status, 200); assert.equal(r.body.created, false); assert.equal(r.body.name, "Ana");
  r = await t.post("/api/pronos/login", { name: "Ana", pin: "9999" });
  assert.equal(r.status, 400); assert.match(r.body.error, /autre code/);
});

test("le code n'est jamais stocké en clair (scrypt salé)", async () => {
  await t.post("/api/pronos/login", ana);
  const u = t.state.pronos.users.ana;
  assert.match(u.pin, /^s1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(u).includes("1234"));
});

test("ancien hachage sha256 migré en scrypt à la connexion", async () => {
  t.state.pronos.users.ana = { name: "Ana", pin: t.mods.pronos.pinHash("Ana", "1234") };
  const r = await t.post("/api/pronos/login", ana);
  assert.equal(r.status, 200);
  assert.ok(t.state.pronos.users.ana.pin.startsWith("s1$"));
  assert.equal((await t.post("/api/pronos/login", ana)).status, 200, "toujours valide après migration");
});

test("validation du pseudo et du code", async () => {
  for (const bad of [{ name: "A", pin: "1234" }, { name: "x".repeat(21), pin: "1234" }, { name: "<script>", pin: "1234" }, { name: "Ana", pin: "12" }, { name: "Ana", pin: "abcd" }, { name: "Ana", pin: "123456789" }, {}])
    assert.equal((await t.post("/api/pronos/login", bad)).status, 400, JSON.stringify(bad));
  assert.equal((await t.post("/api/pronos/login", { name: "Zoé 2_k.", pin: "00000000" })).status, 200, "accents, chiffres, 8 chiffres");
});

test("anti force brute : 5 mauvais codes bloquent le pseudo, même avec le bon", async () => {
  await t.post("/api/pronos/login", ana);
  for (let i = 0; i < 5; i++) await t.post("/api/pronos/login", { name: "Ana", pin: "0000" });
  const r = await t.post("/api/pronos/login", ana);
  assert.equal(r.status, 400); assert.match(r.body.error, /Trop d'essais/);
  assert.equal((await t.post("/api/pronos/login", bob)).status, 200, "les autres pseudos ne sont pas bloqués");
});

test("anti force brute : un bon code remet le compteur à zéro", async () => {
  await t.post("/api/pronos/login", ana);
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 4; i++) await t.post("/api/pronos/login", { name: "Ana", pin: "0000" });
    assert.equal((await t.post("/api/pronos/login", ana)).status, 200, `tour ${round}`);
  }
});

test("prono : enregistré avant le match, refusé après le coup d'envoi", async () => {
  t.event({ id: "m1", in: 60 });
  t.event({ id: "m2", in: -5 });
  t.event({ id: "m3", in: 60, b: "TBD" });
  await t.post("/api/pronos/login", ana);
  assert.equal((await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: "KC", score: "2-1" })).status, 200);
  assert.deepEqual({ ...t.state.pronos.picks.m1.ana, at: 0 }, { winner: "KC", score: "2-1", at: 0 });
  assert.equal((await t.post("/api/pronos/pick", { ...ana, match: "m2", winner: "KC" })).status, 409, "commencé");
  assert.equal((await t.post("/api/pronos/pick", { ...ana, match: "m3", winner: "KC" })).status, 409, "équipes inconnues");
  assert.equal((await t.post("/api/pronos/pick", { ...ana, match: "nope", winner: "KC" })).status, 404);
  assert.equal((await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: "T1" })).status, 400, "équipe hors du match");
  assert.equal((await t.post("/api/pronos/pick", { ...bob, match: "m1", winner: "KC" })).status, 200, "inscription à la volée");
  assert.equal((await t.post("/api/pronos/pick", { name: "Ana", pin: "0000", match: "m1", winner: "G2" })).status, 400, "mauvais code");
  assert.equal(t.state.pronos.picks.m1.ana.winner, "KC");
});

test("un match en direct (getLive) est fermé même si l'heure prévue n'est pas passée", async () => {
  t.event({ id: "m1", in: 30 });
  t.state.live.set("m1", { streams: [], teams: [{ wins: 0 }, { wins: 0 }], ids: [], games: [{ number: 1, state: "inProgress" }] });
  await t.post("/api/pronos/login", ana);
  assert.equal((await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: "KC" })).status, 409);
});

test("prono : score invalide ignoré, bonus filtré, annulation", async () => {
  t.event({ id: "m1", in: 60, bestOf: 5 });
  await t.post("/api/pronos/login", ana);
  await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: "G2", score: "2-1", bonus: { fb: "T1", long: "plus" } });
  let p = t.state.pronos.picks.m1.ana;
  assert.equal(p.score, null, "2-1 impossible en BO5");
  assert.deepEqual(p.bonus, { fb: null, long: "plus" }, "premier sang d'une équipe absente refusé");
  await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: "G2", score: "3-2" });
  assert.equal(t.state.pronos.picks.m1.ana.score, "3-2");
  assert.equal(t.state.pronos.picks.m1.ana.bonus, undefined, "pas de bonus vide stocké");
  await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: null });
  assert.equal(t.state.pronos.picks.m1.ana, undefined);
});

test("confidentialité : le prono d'un autre est invisible avant le match", async () => {
  const ev = t.event({ id: "m1", in: 60 });
  await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: "KC", score: "2-0" });
  await t.post("/api/pronos/pick", { ...bob, match: "m1", winner: "G2" });
  // Bob connecté voit le sien et le nombre total, pas celui d'Ana.
  let r = await t.get("/api/pronos?name=Bob", { "x-prono-pin": "5678" });
  assert.equal(r.body.picks.m1.count, 2);
  assert.deepEqual(r.body.picks.m1.picks.map((p) => p.name), ["Bob"]);
  // Personne ne peut se faire passer pour Ana sans son code.
  for (const h of [{}, { "x-prono-pin": "0000" }]) {
    r = await t.get("/api/pronos?name=Ana", h);
    assert.ok(!JSON.stringify(r.body.picks).includes('"KC"'), "prono d'Ana lisible sans son code : " + JSON.stringify(h));
  }
  // Une fois le match commencé, tout le monde voit tout.
  ev.start = new Date(Date.now() - 60e3).toISOString(); ev.state = "inProgress";
  r = await t.get("/api/pronos");
  assert.deepEqual(r.body.picks.m1.picks.map((p) => p.name).sort(), ["Ana", "Bob"]);
});

test("ligues privées : créer, rejoindre, classement séparé, quitter", async () => {
  let r = await t.post("/api/pronos/group", { ...ana, action: "create", groupName: "Les copains" });
  assert.equal(r.status, 200); assert.match(r.body.code, /^[A-Z0-9]{6}$/);
  const code = r.body.code;
  assert.deepEqual((await t.get(`/api/pronos/group/${code.toLowerCase()}`)).body, { name: "Les copains", members: 1 });
  r = await t.post("/api/pronos/group", { ...bob, action: "join", code: code.toLowerCase() });
  assert.equal(r.status, 200); assert.equal(r.body.groups[0].members, 2);
  await t.post("/api/pronos/group", { ...bob, action: "join", code }); // deux fois = sans effet
  assert.equal(t.state.pronos.groups[code].members.length, 2);
  assert.equal((await t.post("/api/pronos/group", { ...bob, action: "join", code: "ZZZZZZ" })).status, 404);
  // Le propriétaire part : la ligue passe au membre suivant ; le dernier qui part la supprime.
  await t.post("/api/pronos/group", { ...ana, action: "leave", code });
  assert.equal(t.state.pronos.groups[code].owner, "bob");
  await t.post("/api/pronos/group", { ...bob, action: "leave", code });
  assert.equal(t.state.pronos.groups[code], undefined);
});

test("ligues privées : nom validé, 5 créations au maximum", async () => {
  assert.equal((await t.post("/api/pronos/group", { ...ana, action: "create", groupName: "x" })).status, 400);
  assert.equal((await t.post("/api/pronos/group", { ...ana, action: "create", groupName: "<b>hack</b>" })).status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await t.post("/api/pronos/group", { ...ana, action: "create", groupName: `Ligue ${i}` })).status, 200);
  assert.equal((await t.post("/api/pronos/group", { ...ana, action: "create", groupName: "Ligue 6" })).status, 400);
  assert.equal((await t.post("/api/pronos/group", { ...ana, action: "hack", code: Object.keys(t.state.pronos.groups)[0] })).status, 400);
});

test("classement d'une ligue privée : seulement ses membres", async () => {
  const done = t.event({ id: "m1", in: -120, state: "completed", wins: [2, 0], winner: "KC" });
  t.state.pronos.users.ana = { name: "Ana" }; t.state.pronos.users.bob = { name: "Bob" }; t.state.pronos.users.cyd = { name: "Cyd" };
  t.state.pronos.picks.m1 = { ana: { winner: "KC" }, bob: { winner: "G2" }, cyd: { winner: "KC", score: "2-0" } };
  t.state.pronos.groups.ABCDEF = { name: "A", owner: "ana", members: ["ana", "bob"] };
  const all = t.mods.pronos.pronoBoard();
  assert.deepEqual(all.map((r) => [r.name, r.points]), [["Cyd", 2], ["Ana", 1], ["Bob", 0]]);
  const grp = t.mods.pronos.pronoBoard(["ana", "bob"]);
  assert.deepEqual(grp.map((r) => r.name), ["Ana", "Bob"]);
  assert.ok(done);
});

test("classement : séries, badges, bonus et « Le modèle »", async () => {
  t.state.pronos.users.ana = { name: "Ana" };
  t.state.pronos.picks = {};
  for (let i = 0; i < 6; i++) {
    const id = `s${i}`;
    t.event({ id, in: -1000 + i, state: "completed", wins: [2, 1], winner: "KC" });
    t.state.pronos.picks[id] = { ana: { winner: "KC", score: "2-1" } };
    t.state.elo.pre.set(id, { a: "KC", b: "G2", p: 0.3 }); // le modèle donnait G2 : chaque bon prono est « contre le modèle »
  }
  // Bonus game 1 sur le premier match : premier sang KC, game de 25 min de jeu.
  t.state.games.games.g1 = { id: "g1", match: "s0", n: 1, dur: 2000, play: 1500, firsts: { blood: "KC" } };
  t.state.pronos.picks.s0.ana.bonus = { fb: "KC", long: "moins" };
  const [ana, bot] = t.mods.pronos.pronoBoard();
  assert.equal(ana.points, 6 * 2 + 2);
  assert.equal(ana.best, 6); assert.equal(ana.exact, 6); assert.equal(ana.upsets, 6); assert.equal(ana.bonus, 2);
  assert.deepEqual(ana.badges.map((b) => b.id).sort(), ["exact5", "streak5", "upset3"]);
  assert.equal(bot.name, "Le modèle"); assert.equal(bot.total, 6); assert.equal(bot.good, 0);
});

test("code de secours : réinitialise le code une seule fois", async () => {
  await t.post("/api/pronos/login", ana);
  const { body } = await t.post("/api/pronos/recovery", ana);
  assert.match(body.code, /^[A-Z0-9x]{4}-[A-Z0-9x]{4}-[A-Z0-9x]{4}$/i);
  assert.equal((await t.post("/api/pronos/reset", { name: "Ana", code: "AAAA-BBBB-CCCC", pin: "4321" })).status, 400, "mauvais code de secours");
  let r = await t.post("/api/pronos/reset", { name: "ana", code: body.code.toLowerCase(), pin: "4321" });
  assert.equal(r.status, 200, "tirets et casse tolérés");
  assert.equal((await t.post("/api/pronos/login", { name: "Ana", pin: "4321" })).status, 200);
  assert.equal((await t.post("/api/pronos/login", ana)).status, 400, "l'ancien code ne marche plus");
  r = await t.post("/api/pronos/reset", { name: "Ana", code: body.code, pin: "1111" });
  assert.equal(r.status, 400, "code de secours à usage unique");
});

test("code de secours : force brute bloquée", async () => {
  await t.post("/api/pronos/login", ana);
  await t.post("/api/pronos/recovery", ana);
  for (let i = 0; i < 5; i++) await t.post("/api/pronos/reset", { name: "Ana", code: crypto.randomBytes(6).toString("hex"), pin: "4321" });
  assert.equal((await t.post("/api/pronos/reset", { name: "Ana", code: "x", pin: "4321" })).status, 429);
});

test("partage signé : lien valide, falsifié, ou sans prono", async () => {
  t.event({ id: "m1", in: 60 });
  await t.post("/api/pronos/pick", { ...ana, match: "m1", winner: "KC", score: "2-0" });
  assert.equal((await t.post("/api/pronos/share", { ...bob, match: "m1" })).status, 404, "Bob n'a pas de prono");
  const { body } = await t.post("/api/pronos/share", { ...ana, match: "m1" });
  assert.match(body.url, /^\/p\/m1\.[\w-]+\.[\w-]{16}$/);
  const page = await t.get(body.url);
  assert.equal(page.status, 200);
  assert.match(page.body, /Ana met KC 2–0 — KC contre G2/);
  // Changer le joueur dans le lien (voler le prono de quelqu'un) casse la signature.
  const [id, , sig] = body.url.slice(3).split(".");
  const forged = `/p/${id}.${Buffer.from("bob").toString("base64url")}.${sig}`;
  assert.equal((await t.get(forged)).status, 302);
  assert.equal((await t.get("/p/n.importe.quoi")).status, 302);
  assert.equal((await t.get(`/og/p/${body.url.slice(3)}.png`)).headers.get("content-type"), "image/png");
});

test("lire les pronos ne crée jamais de compte, même avec un code", async () => {
  await t.get("/api/pronos?name=Fantome", { "x-prono-pin": "1234" });
  assert.equal(t.state.pronos.users.fantome, undefined);
});
