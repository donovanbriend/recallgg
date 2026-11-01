// Fonctions pures du front : on extrait leur source de public/app.js et public/js/*.js, puis on l'évalue.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const pub = new URL("../public/", import.meta.url);
const jsDir = new URL("js/", pub);
const src = [new URL("app.js", pub), ...(fs.existsSync(jsDir) ? fs.readdirSync(jsDir).map((f) => new URL(f, jsDir)) : [])].map((u) => fs.readFileSync(u, "utf8")).join("\n");
const grab = (name) => {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `${name} introuvable dans le front`);
  let depth = 0, j = src.indexOf("{", i);
  for (; j < src.length; j++) { if (src[j] === "{") depth++; else if (src[j] === "}" && --depth === 0) break; }
  return src.slice(i, j + 1);
};
const ctx = vm.createContext({ simForce: new Map(), Math, Date, Object });
vm.runInContext(`const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  ${grab("weekendRange")} ${grab("countdown")} ${grab("simulate")}`, ctx);

test("weekendRange : du vendredi 0 h au dimanche 23:59", () => {
  for (const d of ["2026-11-02T12:00", "2026-11-06T09:00", "2026-11-07T20:00", "2026-11-08T22:00"]) {
    const [a, b] = ctx.weekendRange(new Date(d));
    assert.equal(new Date(a).getDay(), 5, `${d} → vendredi`);
    assert.equal(new Date(a).getHours(), 0);
    assert.equal(new Date(b).getDay(), 0, `${d} → dimanche`);
    assert.equal((b - a) / 3600e3 > 71 && (b - a) / 3600e3 < 73, true);
  }
});

test("countdown", () => {
  assert.equal(ctx.countdown(0), "imminent");
  assert.equal(ctx.countdown(90e3), "dans 1:30");
  assert.equal(ctx.countdown(2 * 3600e3 + 5 * 60e3), "dans 2 h 05");
  assert.equal(ctx.countdown(3 * 86400e3 + 4 * 3600e3), "dans 3 j 4 h");
});

test("simulate : probabilités cohérentes et « et si » forcés", () => {
  const sec = { rows: [{ code: "A", w: 5 }, { code: "B", w: 5 }, { code: "C", w: 0 }], remaining: [{ id: "m1", a: "A", b: "B", p: 50 }] };
  const r = ctx.simulate(sec, 2000);
  for (const c of ["A", "B", "C"]) assert.ok(Math.abs(r[c].reduce((s, x) => s + x, 0) - 1) < 1e-9, `${c} : somme = 1`);
  assert.equal(r.C[2], 1, "C finit dernier à coup sûr");
  assert.ok(Math.abs(r.A[0] - 0.5) < 0.06, "A premier ~50 %");
  ctx.simForce.set("m1", "B");
  const f = ctx.simulate(sec, 500);
  assert.equal(f.B[0], 1, "B forcé vainqueur → premier");
  ctx.simForce.clear();
});
