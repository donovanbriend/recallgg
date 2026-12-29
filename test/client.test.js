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
  ${grab("weekendRange")} ${grab("countdown")} ${grab("simulate")} ${grab("isWhiteLogo")}`, ctx);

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

// Constantes fléchées sur une ligne (« export const x = … ») : rendues globales dans le bac à sable.
const grabConst = (name) => {
  const m = src.match(new RegExp(`^export const ${name} = .*$`, "m"));
  assert.ok(m, `${name} introuvable dans le front`);
  return m[0].replace(/^export const /, "var ");
};
const ui2 = vm.createContext({ Math, Date, Object, String, prefs: { favs: [], spoil: false, view: "upcoming" } });
vm.runInContext(["esc", "isTbd", "isFav", "INTERNATIONAL", "BIG_STAGE", "hideScore", "lost", "bothTbd", "codeOf", "isClose", "dayKey", "startOfDay", "interest"].map(grabConst).join("\n") +
  ["score", "forecast", "relDay", "rgbToHsl", "hashHue", "groupByDay", "split", "stateClass"].map(grab).join("\n"), ui2);
const plain = (x) => JSON.parse(JSON.stringify(x)); // tableaux du bac à sable → tableaux ordinaires
const ev = (o = {}) => ({ id: "1", start: new Date(Date.now() + 3600e3).toISOString(), state: "unstarted", league: "lec", block: "Semaine 3", bestOf: 3,
  teams: [{ code: "KC", wins: null, outcome: null }, { code: "G2", wins: null, outcome: null }], ...o });
const done = (o = {}) => ev({ state: "completed", start: new Date(Date.now() - 86400e3).toISOString(), teams: [{ code: "KC", wins: 2, outcome: "win" }, { code: "G2", wins: 1, outcome: "loss" }], ...o });

test("esc : neutralise tout ce qui permettrait d'injecter du HTML", () => {
  assert.equal(ui2.esc(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  assert.equal(ui2.esc(null), ""); assert.equal(ui2.esc(0), "0");
});

test("score et mode Sans spoil", () => {
  ui2.prefs.spoil = false;
  assert.equal(ui2.score(ev()), null, "pas de score avant le match");
  assert.equal(ui2.score(done()), "2 – 1");
  assert.equal(ui2.lost(done(), 1), true);
  ui2.prefs.spoil = true;
  assert.equal(ui2.score(done()), "? – ?");
  assert.equal(ui2.lost(done(), 1), false, "le perdant n'est pas grisé en Sans spoil");
  assert.equal(ui2.score(ev({ state: "inProgress", teams: [{ code: "KC", wins: 1 }, { code: "G2", wins: 0 }] })), "? – ?");
  ui2.prefs.spoil = false;
});

test("cote du modèle et match serré", () => {
  assert.equal(ui2.forecast(ev({ odds: 77 })), "KC favori à 77 %");
  assert.equal(ui2.forecast(ev({ odds: 45 })), "Match serré · G2 favori à 55 %");
  assert.equal(ui2.forecast(ev({ odds: 50 })), "Match serré : 50-50");
  assert.equal(ui2.forecast(ev()), "");
  assert.equal(ui2.isClose(ev({ odds: 58 })), true);
  assert.equal(ui2.isClose(ev({ odds: 59 })), false);
  assert.equal(ui2.isClose(ev({ odds: 42 })), true);
  assert.equal(ui2.isClose(done({ odds: 50 })), false, "plus d'intérêt une fois joué");
  assert.equal(ui2.codeOf({ code: "TBD" }), "À déf.");
});

test("« À ne pas manquer » : équipes suivies, international, phases finales, matchs serrés, BO5", () => {
  ui2.prefs.favs = ["KC"];
  assert.equal(ui2.interest(ev({ odds: 80 })), 4);
  ui2.prefs.favs = [];
  assert.equal(ui2.interest(ev({ odds: 80 })), 0, "un match LEC ordinaire");
  assert.equal(ui2.interest(ev({ league: "worlds", block: "Quarts de finale", bestOf: 5, odds: 52 })), 2 + 2 + 2 + 1);
});

test("jours relatifs et regroupement par jour", () => {
  const now = new Date();
  assert.equal(ui2.relDay(now), "Aujourd'hui");
  assert.equal(ui2.relDay(new Date(now.getTime() + 86400e3)), "Demain");
  assert.equal(ui2.relDay(new Date(now.getTime() - 86400e3)), "Hier");
  assert.equal(ui2.relDay(new Date(now.getTime() + 3 * 86400e3)), null);
  const d = (h) => ev({ start: new Date(2026, 10, 7, h).toISOString() });
  const g = ui2.groupByDay([d(17), d(20), ev({ start: new Date(2026, 10, 8, 17).toISOString() })]);
  assert.deepEqual(plain(g.map((x) => x.events.length)), [2, 1]);
});

test("À venir : direct d'abord, sinon prochain match de mes équipes en affiche", () => {
  ui2.prefs.favs = ["T1"]; ui2.prefs.view = "upcoming";
  const a = ev({ id: "a" }), b = ev({ id: "b", start: new Date(Date.now() + 7200e3).toISOString(), teams: [{ code: "T1" }, { code: "GEN" }] });
  let s = ui2.split([a, b]);
  assert.equal(s.next.id, "b", "mon équipe passe avant le match plus proche");
  assert.deepEqual(plain(s.list.map((e) => e.id)), ["a"]);
  const live = ev({ id: "l", state: "inProgress" });
  s = ui2.split([live, a, b]);
  assert.equal(s.next, null); assert.deepEqual(plain(s.live.map((e) => e.id)), ["l"]);
  ui2.prefs.view = "results";
  s = ui2.split([done({ id: "x" }), done({ id: "y" }), a]);
  assert.deepEqual(plain(s.list.map((e) => e.id)), ["y", "x"], "résultats du plus récent au plus ancien");
  ui2.prefs.view = "upcoming"; ui2.prefs.favs = [];
});

test("couleurs : rgbToHsl exact, teinte de repli stable", () => {
  assert.deepEqual(plain(ui2.rgbToHsl(255, 0, 0)), [0, 1, 0.5]);
  assert.deepEqual(plain(ui2.rgbToHsl(0, 0, 255).map((x) => Math.round(x * 100) / 100)), [240, 1, 0.5]);
  assert.deepEqual(plain(ui2.rgbToHsl(128, 128, 128).slice(0, 2)), [0, 0]);
  assert.equal(ui2.hashHue("KC"), ui2.hashHue("KC"));
  assert.ok(ui2.hashHue("KC") >= 0 && ui2.hashHue("KC") < 360);
  assert.notEqual(ui2.hashHue("KC"), ui2.hashHue("G2"));
});

test("isWhiteLogo : seuls les logos entièrement blancs sont noircis sur le thème clair", () => {
  const px = (...cols) => cols.flat();
  const W = [255, 255, 255, 255], Y = [255, 255, 0, 255], N = [255, 255, 255, 0], K = [20, 20, 20, 255];
  assert.equal(ctx.isWhiteLogo(px(W, W, W, W, N, N)), true);
  assert.equal(ctx.isWhiteLogo(px(W, W, Y, Y)), false);
  assert.equal(ctx.isWhiteLogo(px(Y, Y, Y, N)), false);
  assert.equal(ctx.isWhiteLogo(px(W, K)), false);
  assert.equal(ctx.isWhiteLogo(px(N, N)), false, "image vide");
});

test("design system : tailles de texte et capitales restent dans l'échelle (voir l'en-tête de app.css)", () => {
  const css = fs.readFileSync(new URL("app.css", pub), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // Hors échelle assumés : le mot-symbole (18, 24) et les titres en Anton.
  const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, sel, body]) => !/Anton/.test(body) && !/\.mark|\.af-title/.test(sel));
  const sizes = new Set(rules.flatMap(([, , b]) => [...b.matchAll(/font(?:-size)?: [^;}]*?(?<![\d.])([\d.]+)px/g)].map((m) => +m[1])));
  assert.deepEqual([...sizes].filter((n) => ![12, 14, 16, 20, 32].includes(n)), []);
  assert.deepEqual(rules.filter(([, , b]) => /text-transform: uppercase/.test(b)).map(([, s]) => s.trim()), []);
  assert.ok(!/var\(--(?:mono|display|radius|btn-radius)\)/.test(css), "ancien jeton encore utilisé");
});
