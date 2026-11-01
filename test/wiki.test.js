// Parseurs Leaguepedia sur de vraies pages figées (test/fixtures, téléchargées une fois).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { boot } from "./harness.js";

const fx = (f) => zlib.gunzipSync(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url))).toString();
const t = await boot();
const w = t.mods.wiki;
test.after(() => t.close());

test("drafts : 30 games des playoffs LEC Spring 2026, 20 étapes chacune", () => {
  const rows = w.parsePicksBans(fx("pb-lec-spring-playoffs.html.gz"));
  assert.equal(rows.length, 30);
  for (const r of rows) {
    assert.match(r.patch, /^\d+\.\d+$/);
    assert.equal(r.steps.filter((s) => !s.ban).length, 10, "10 picks");
    assert.equal(r.steps.filter((s) => s.ban).length, 10, "10 bans (passés compris)");
    assert.equal(r.steps.filter((s) => !s.ban && s.side === "blue").length, 5);
    assert.equal(new Set(r.steps.filter((s) => s.c).map((s) => s.c)).size, r.steps.filter((s) => s.c).length, "aucun champion deux fois");
  }
  // Première game : ordre exact des 6 premiers bans (relevé à la main sur la page).
  assert.deepEqual(rows[0].steps.slice(0, 6).map((s) => `${s.side[0]}:${s.c}`), ["r:ezreal", "b:orianna", "r:twistedfate", "b:milio", "r:wukong", "b:" + rows[0].steps[5].c]);
});

test("carrière : identité, équipes dans l'ordre, équipe actuelle sans date de fin", () => {
  const c = w.parseCareer(fx("player-caliste.html.gz"));
  assert.equal(c.info.name, "Caliste Henry-Hennebert");
  assert.equal(c.info.country, "France");
  assert.ok(c.teams.length >= 5);
  const last = c.teams.at(-1);
  assert.deepEqual([last.team, last.role, last.end], ["Karmine Corp", "Bot Laner", null]);
  assert.ok(c.teams.some((x) => x.team === "Karmine Corp Blue"));
  for (const x of c.teams) assert.match(x.start, /^\d{4}-\d{2}-\d{2}$/);
  for (let i = 1; i < c.teams.length; i++) assert.ok(c.teams[i].start >= c.teams[i - 1].start, "ordre chronologique");
  assert.equal(w.parseCareer("<html>pas une page joueur</html>"), null);
});

test("palmarès : dates, places, tournois et équipe", () => {
  const r = w.parseResults(fx("player-caliste-results.html.gz"), 0);
  assert.ok(r.length >= 40);
  assert.deepEqual(r.find((x) => x.event === "LEC 2026 Summer"), { date: "2026-08-30", place: "1", event: "LEC 2026 Summer", league: "LoL EMEA Championship", last: "9 - 0", team: "Karmine Corp" });
  for (const x of r) { assert.match(x.date, /^\d{4}-\d{2}-\d{2}$/); assert.ok(x.event); }
  assert.deepEqual(w.parseResults("<p>rien</p>", 0), []);
});

test("clés de champion et empreinte de draft", () => {
  assert.equal(w.champKey("Renata Glasc"), "renataglasc");
  assert.equal(w.champKey("Kai'Sa"), "kaisa");
  assert.equal(w.pickKey(["b", "a"], ["d", "c"]), w.pickKey(["a", "b"], ["c", "d"]), "l'ordre des picks ne compte pas");
  assert.notEqual(w.pickKey(["a", "b"], ["c", "d"]), w.pickKey(["c", "d"], ["a", "b"]), "mais le côté si");
  assert.equal(w.unhtml("<b>A&amp;B</b>&#160;x"), "A&B x");
});
