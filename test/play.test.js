// Durée de jeu hors pauses : un faux flux livestats (lib/games.js gameWindow) avec une pause connue.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.js";

let t;
before(async () => { t = await boot(); });
after(() => t.close());

const START = Date.parse("2026-10-20T15:00:00Z");
// Les golds montent de 20 par seconde à partir de l'apparition (+20 s), sauf pendant les pauses : l'image est figée.
function feed({ spawn = 20, pauses = [], holes = () => false } = {}) {
  const gameTime = (ts) => {
    let s = (ts - START) / 1000 - spawn;
    for (const [a, len] of pauses) { const from = a; if (s > from) s -= Math.min(len, s - from); }
    return Math.max(0, s);
  };
  return async (url) => {
    const m = url.match(/livestats\/v1\/window\/(\w+)\?startingTime=([^&]+)/);
    if (!m) return null;
    const t0 = Date.parse(decodeURIComponent(m[2]));
    if (holes(t0)) return new Response("", { status: 200 });
    const frames = [];
    for (let k = 0; k < 10; k++) {
      const ts = t0 + k * 1000;
      if (ts < START) continue;
      const s = gameTime(ts);
      const gold = s > 0 ? 2500 + Math.round(s * 20) : 0;
      frames.push({ rfc460Timestamp: new Date(ts).toISOString(), blueTeam: { totalGold: gold ? gold + Math.round(s) : 0 }, redTeam: { totalGold: gold } });
    }
    return new Response(JSON.stringify({ frames }), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("sans pause : durée de jeu = fin − apparition", async () => {
  t.setFetch(feed());
  const r = await t.mods.enrich.computePlay({ id: "g1", start: new Date(START).toISOString(), dur: 1800 });
  assert.deepEqual(r.pauses, []);
  const lag = t.mods.games.CLOCK_LAG / 1000;
  assert.ok(Math.abs(r.play - (1800 - 20 - lag)) <= 1, `play=${r.play}`);
  assert.ok(r.gc.length >= 25 && r.gc.every((d, i) => i === 0 || d >= r.gc[i - 1]), "courbe d'or croissante (le bleu prend 1 or/s)");
});

test("une pause de 3 min au milieu est retrouvée à ~10 s près et retirée", async () => {
  // pause à 10:00 de jeu, 180 s ; la game dure 30 min de jeu → 33 min au mur
  t.setFetch(feed({ pauses: [[600, 180]] }));
  const r = await t.mods.enrich.computePlay({ id: "g2", start: new Date(START).toISOString(), dur: 1980 + 20 });
  assert.equal(r.pauses.length, 1, JSON.stringify(r.pauses));
  const [at, len] = r.pauses[0];
  assert.ok(Math.abs(at - (20 + 600)) <= 12, `début de pause à ${at} s du début`);
  assert.ok(Math.abs(len - 180) <= 12, `durée ${len} s`);
  assert.ok(Math.abs(r.play - 1800) <= 15, `durée de jeu ${r.play} s`);
});

test("deux pauses distinctes", async () => {
  t.setFetch(feed({ pauses: [[300, 120], [1200, 400]] }));
  const r = await t.mods.enrich.computePlay({ id: "g3", start: new Date(START).toISOString(), dur: 1800 + 520 + 20 });
  assert.equal(r.pauses.length, 2, JSON.stringify(r.pauses));
  assert.ok(Math.abs(r.pauses[0][1] - 120) <= 12 && Math.abs(r.pauses[1][1] - 400) <= 12, JSON.stringify(r.pauses));
});

test("flux trop troué : pas de conclusion (null) plutôt qu'une durée fausse", async () => {
  t.setFetch(feed({ holes: (ts) => Math.floor(ts / 60e3) % 2 === 0 }));
  const r = await t.mods.enrich.computePlay({ id: "g4", start: new Date(START).toISOString(), dur: 1800 });
  assert.equal(r, null);
});

test("gdur : durée de jeu si connue, sinon durée murale", () => {
  assert.equal(t.mods.enrich.gdur({ dur: 2000, play: 1700 }), 1700);
  assert.equal(t.mods.enrich.gdur({ dur: 2000 }), 2000);
});
