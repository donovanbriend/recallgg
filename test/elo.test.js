// Modèle Elo : apprentissage, prior par ligue, cotes, fiabilité.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.js";

let t;
before(async () => { t = await boot(); });
after(() => t.close());
beforeEach(() => t.reset());

let n = 0;
const played = (a, b, wa, wb, { league = "lec", daysAgo = 10, bestOf = 3 } = {}) => {
  const id = `e${n++}`;
  t.state.completed.set(id, { id, start: new Date(Date.now() - daysAgo * 86400e3 + n * 1000).toISOString(), league, bestOf,
    teams: [{ code: a, name: a, wins: wa, outcome: wa > wb ? "win" : "loss" }, { code: b, name: b, wins: wb, outcome: wb > wa ? "win" : "loss" }] });
  return id;
};
const R = (code) => t.state.elo.ratings.get(`${code}|${code}`.toLowerCase());

test("une équipe qui gagne tout monte, celle qui perd tout descend, la somme est conservée", () => {
  for (let i = 0; i < 6; i++) played("AAA", "BBB", 2, 0);
  t.mods.elo.rateAll();
  assert.ok(R("AAA") > 1560 && R("BBB") < 1560);
  assert.ok(Math.abs(R("AAA") + R("BBB") - 2 * 1560) < 1e-6, "Elo à somme nulle");
});

test("prior par ligue : un champion LCK part devant un champion LFL", () => {
  played("LCKA", "LCKB", 2, 0, { league: "lck" });
  played("LFLA", "LFLB", 2, 0, { league: "lfl" });
  t.mods.elo.rateAll();
  assert.ok(R("LCKB") > R("LFLA"), "même le perdant LCK reste au-dessus du gagnant LFL après un match");
});

test("un match international pèse plus (K 36 contre 28)", () => {
  played("X1", "Y1", 1, 0, { league: "lec", bestOf: 1 });
  played("X2", "Y2", 1, 0, { league: "worlds", bestOf: 1 });
  t.mods.elo.rateAll();
  // Même situation (adversaires de même niveau, victoire 1-0) : seul K diffère. Les Worlds n'ont pas de prior → 1450.
  assert.ok(Math.abs(R("X1") - 1560 - 14) < 1e-9, "LEC : +28 × 0,5");
  assert.ok(Math.abs(R("X2") - 1450 - 18) < 1e-9, "Worlds : +36 × 0,5");
});

test("cotes : favori > 50 %, null si trop peu de games jouées, symétriques", () => {
  for (let i = 0; i < 4; i++) played("AAA", "BBB", 2, 1);
  played("NEW", "AAA", 0, 2);
  t.mods.elo.rateAll();
  const ev = (a, b, bo = 3) => ({ bestOf: bo, teams: [{ code: a, name: a }, { code: b, name: b }] });
  const p = t.mods.elo.odds(ev("AAA", "BBB"));
  assert.ok(p > 50 && p < 100, `p=${p}`);
  assert.equal(t.mods.elo.odds(ev("AAA", "BBB")) + t.mods.elo.odds(ev("BBB", "AAA")), 100);
  assert.ok(t.mods.elo.odds(ev("AAA", "BBB", 5)) >= p, "un BO5 avantage le favori");
  assert.equal(t.mods.elo.odds(ev("NEW", "AAA")), null, "NEW : 2 games seulement");
  assert.equal(t.mods.elo.odds(ev("TBD", "AAA")), null);
});

test("prédictions d'avant-match : calculées avant le résultat, et fiabilité sur 90 jours", () => {
  for (let i = 0; i < 5; i++) played("AAA", "BBB", 2, 0);
  const upset = played("AAA", "BBB", 0, 2);
  played("OLD", "ZZZ", 2, 0, { daysAgo: 200 });
  t.mods.elo.rateAll();
  const pre = t.state.elo.pre.get(upset);
  assert.ok(pre.p > 0.5 && pre.winner === "BBB", "le modèle voyait AAA, BBB a gagné");
  // 1er AAA–BBB : même prior → 50/50, exclu ; puis 4 bons favoris et 1 surprise. OLD–ZZZ : trop vieux.
  assert.equal(t.state.elo.n, 5);
  assert.equal(t.state.elo.acc, 80);
});
