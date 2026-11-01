// API générale et sécurité : en-têtes, limites de débit, proxy d'images, santé, calendrier, pages et aperçus.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import http from "node:http";
import { boot } from "./harness.js";

let t, imgFetches;
before(async () => { t = await boot(); });
after(() => t.close());
beforeEach(() => {
  t.reset();
  t.state.updatedAt = new Date().toISOString();
  t.state.leagues.set("lec", { id: "1", slug: "lec", name: "LEC", image: "", region: "EMEA" });
  imgFetches = [];
  t.setFetch(async (url) => {
    if (/static\.lolesports\.com/.test(url)) { imgFetches.push(url); return new Response(await sharp({ create: { width: 64, height: 64, channels: 4, background: "#e33" } }).png().toBuffer(), { headers: { "content-type": "binary/octet-stream" } }); }
    return null;
  });
});

test("en-têtes de sécurité sur toutes les réponses", async () => {
  for (const p of ["/", "/api/schedule", "/healthz", "/equipe/x"]) {
    const r = await t.get(p);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff", p);
    assert.equal(r.headers.get("x-frame-options"), "DENY", p);
    const csp = r.headers.get("content-security-policy");
    assert.match(csp, /script-src 'self';/, p);
    assert.ok(!/unsafe-eval|script-src[^;]*unsafe-inline/.test(csp), "pas de JS inline autorisé");
  }
});

test("/api : revalidation (no-cache + ETag → 304)", async () => {
  t.event({ id: "m1" });
  const a = await t.get("/api/schedule?v=2");
  assert.equal(a.headers.get("cache-control"), "no-cache");
  const etag = a.headers.get("etag");
  assert.ok(etag);
  // Requête brute : le fetch de Node ajoute « Cache-Control: no-cache » aux requêtes conditionnelles (un navigateur non).
  const status = await new Promise((ok, ko) => http.get(t.base + "/api/schedule?v=2", { headers: { "if-none-match": etag } }, (r) => { r.resume(); ok(r.statusCode); }).on("error", ko));
  assert.equal(status, 304);
});

test("limites de débit : 429 au-delà du quota par minute", async () => {
  t.mods.http.hits.clear();
  const codes = [];
  for (let i = 0; i < 32; i++) {
    const r = await fetch(t.base + "/api/pronos/login", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    codes.push(r.status);
  }
  assert.equal(codes.filter((c) => c === 429).length, 2, "30 écritures/min puis 429");
  t.mods.http.hits.clear();
});

test("corps JSON trop gros refusé (8 Ko)", async () => {
  const r = await t.post("/api/pronos/login", { name: "Ana", pin: "1234", pad: "x".repeat(9000) });
  assert.equal(r.status, 413);
});

test("proxy d'images : hôtes autorisés seulement, WebP redimensionné, mis en cache", async () => {
  assert.equal((await t.get("/img?u=" + encodeURIComponent("https://evil.com/a.png"))).status, 403);
  assert.equal((await t.get("/img?u=" + encodeURIComponent("http://169.254.169.254/latest/meta-data"))).status, 403);
  assert.equal((await t.get("/img?u=pas-une-url")).status >= 400, true);
  assert.equal(imgFetches.length, 0, "aucune requête sortante pour un hôte refusé");
  const u = "/img?w=64&u=" + encodeURIComponent("https://static.lolesports.com/teams/kc.png");
  const r = await t.get(u);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/webp");
  await t.get(u);
  assert.equal(imgFetches.length, 1, "deuxième fois servie depuis le disque");
});

test("/healthz : 200 si le calendrier est frais, 503 sinon", async () => {
  assert.equal((await t.get("/healthz")).status, 200);
  t.state.updatedAt = new Date(Date.now() - 20 * 60e3).toISOString();
  assert.equal((await t.get("/healthz")).status, 503);
  t.state.updatedAt = null;
  assert.equal((await t.get("/healthz")).status, 503);
});

test("/api/status : tâches, compteurs, mémoire", async () => {
  t.mods.config.jobOf("schedule").runs = 3;
  const r = await t.get("/api/status");
  assert.equal(r.status, 200);
  assert.equal(r.body.jobs.schedule.runs, 3);
  assert.equal(typeof r.body.counts.events, "number");
  assert.ok(r.body.mem > 0);
});

test("calendrier : matchs, ligues, dédoublonnage des streams (v=2)", async () => {
  t.event({ id: "m1", in: 60 });
  t.event({ id: "m2", in: -500, state: "completed", wins: [2, 0], winner: "KC" });
  const r = await t.get("/api/schedule?v=2");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.events.map((e) => e.id).sort(), ["m1", "m2"]);
  const e = r.body.events.find((x) => x.id === "m1");
  assert.equal(e.teams[0].code, "KC");
  assert.ok(Array.isArray(r.body.streamSets) || e.streams, "streams présents");
});

test("export .ics : un VEVENT par match, échappé", async () => {
  t.event({ id: "m1", in: 60, a: "KC", b: "G2" });
  const r = await t.get("/calendar.ics");
  assert.match(r.headers.get("content-type"), /text\/calendar/);
  assert.match(r.body, /BEGIN:VCALENDAR/);
  assert.equal((r.body.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(r.body, /SUMMARY:.*KC.*G2/);
});

test("pages : balises d'aperçu, échappées (pas d'injection HTML)", async () => {
  t.event({ id: "m1", in: 60, a: "KC", b: "G2" });
  let r = await t.get("/m/m1");
  assert.equal(r.status, 200);
  assert.match(r.body, /<meta property="og:image" content="[^"]+\/og\/match\/m1\.png/);
  t.event({ id: "m2", in: 60, a: '"><script>alert(1)</script>', b: "G2" });
  r = await t.get("/m/m2");
  assert.ok(!r.body.includes("<script>alert(1)"), "nom d'équipe injecté dans la page");
});

test("images de partage : PNG 1200×630", async () => {
  t.event({ id: "m1", in: 60 });
  for (const p of ["/og/home.png", "/og/match/m1.png", "/og/pronos.png"]) {
    const r = await fetch(t.base + p);
    assert.equal(r.headers.get("content-type"), "image/png", p);
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 630], p);
  }
});

test("ressources inconnues : 404 propres, pas de plantage", async () => {
  for (const p of ["/api/event/nope", "/api/profile/team/nope", "/api/profile/player/nope", "/api/profile/champion/nope", "/api/live/nope", "/api/pronos/group/NOPE"]) {
    const r = await t.get(p);
    assert.ok([400, 404].includes(r.status) || (r.status === 200 && p.includes("/live/")), `${p} → ${r.status}`);
  }
  assert.equal((await t.get("/api/search?q=")).status, 200);
});
