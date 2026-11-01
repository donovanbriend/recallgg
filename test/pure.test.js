// Tests des fonctions pures du serveur : node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickWinner, seriesProb, winProb, swissTree, slugify, isoWeek, isoTen, scorePick, mean, round, pctR } from "../lib/pure.js";

const side = (o) => ({ inhibitors: 0, towers: 0, kills: 0, gold: 0, ...o });

test("pickWinner : inhibiteurs > tours > kills > golds", () => {
  assert.equal(pickWinner(side({ inhibitors: 1, towers: 3 }), side({ towers: 9, kills: 30 })), 0);
  assert.equal(pickWinner(side({ towers: 4 }), side({ towers: 9 })), 1);
  assert.equal(pickWinner(side({ towers: 5, kills: 20 }), side({ towers: 5, kills: 21 })), 1);
  assert.equal(pickWinner(side({ gold: 60000 }), side({ gold: 59000 })), 0);
  assert.equal(pickWinner(side({}), side({})), 0, "égalité parfaite : côté bleu par défaut");
});

test("winProb / seriesProb : bornes et symétrie", () => {
  assert.equal(winProb(1500, 1500), 0.5);
  assert.ok(Math.abs(winProb(1600, 1500) + winProb(1500, 1600) - 1) < 1e-12);
  for (const bo of [1, 3, 5]) {
    assert.ok(Math.abs(seriesProb(0.5, bo) - 0.5) < 1e-12, `BO${bo} à 50 %`);
    assert.ok(Math.abs(seriesProb(0.6, bo) + seriesProb(0.4, bo) - 1) < 1e-12, `BO${bo} symétrique`);
  }
  // Une série longue amplifie l'écart du favori.
  assert.ok(seriesProb(0.6, 5) > seriesProb(0.6, 3) && seriesProb(0.6, 3) > 0.6);
  assert.ok(Math.abs(seriesProb(0.6, 3) - 0.648) < 1e-9);
});

test("swissTree : groupes de bilan, qualifiées et éliminées", () => {
  const m = (id, a, b, winA, state = "completed") => ({ id: String(id), state, teams: [
    { code: a, name: a, image: "", wins: winA ? 1 : 0, outcome: state === "completed" ? (winA ? "win" : "loss") : null },
    { code: b, name: b, image: "", wins: winA ? 0 : 1, outcome: state === "completed" ? (winA ? "loss" : "win") : null }] });
  // A gagne 3 fois, B perd 3 fois.
  const r = swissTree([m(1, "A", "B", true), m(2, "C", "D", true), m(3, "A", "C", true), m(4, "B", "D", false), m(5, "A", "D", true), m(6, "B", "C", false)]);
  assert.deepEqual(r.qualified.map((t) => t.code), ["A"]);
  assert.deepEqual(r.eliminated.map((t) => t.code), ["B"]);
  assert.equal(r.tree[0].pools[0].w, 0); // ronde 1 : groupe 0-0
  assert.equal(r.tree[1].pools.length, 2); // ronde 2 : 1-0 et 0-1
  assert.equal(r.tree[1].pools[0].w, 1); // trié du meilleur bilan au pire
});

test("utilitaires", () => {
  assert.equal(slugify("Karmine Corp Blue"), "karmine-corp-blue");
  assert.equal(slugify("K'Santé"), "k-sante");
  assert.equal(slugify(null), "");
  assert.equal(isoWeek(new Date(2026, 0, 1)), "2026-W1");
  assert.equal(isoWeek(new Date(2026, 10, 2)), "2026-W45");
  assert.equal(isoTen(Date.UTC(2026, 0, 1, 12, 0, 37, 512)), "2026-01-01T12:00:30.000Z");
  assert.equal(mean([]), null); assert.equal(mean([1, 2, 3]), 2);
  assert.equal(round(1.26), 1.3); assert.equal(round(null), null);
  assert.equal(pctR(1, 3), 33); assert.equal(pctR(1, 0), null);
});

test("scorePick : vainqueur, score exact, bonus, contre le modèle", () => {
  const match = { id: "1", start: "2026-10-01", teams: [{ code: "KC", wins: 3, outcome: "win" }, { code: "G2", wins: 1, outcome: "loss" }] };
  const pre = { a: "KC", b: "G2", p: 0.3 }; // le modèle voyait G2 favori à 70 %
  assert.deepEqual(scorePick({ winner: "G2" }, match, pre), { good: false, exact: false, fb: false, long: false, upset: false, points: 0 });
  const r = scorePick({ winner: "KC", score: "3-1", bonus: { fb: "KC", long: "plus" } }, match, pre, { fb: "KC", long: "moins" });
  assert.equal(r.points, 3); // vainqueur + score exact + premier sang
  assert.ok(r.exact && r.fb && !r.long && r.upset);
  assert.equal(scorePick({ winner: "KC", score: "3-0" }, match, pre).points, 1);
  assert.equal(scorePick({ winner: "KC" }, { ...match, teams: match.teams.map((t) => ({ ...t, outcome: null })) }, pre), null, "match sans vainqueur");
});
