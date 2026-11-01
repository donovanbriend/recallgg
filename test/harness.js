// Banc de test : le vrai serveur (tous les modules de lib/), sans tâches de fond ni réseau, dans un dossier temporaire.
// Chaque fichier de test tourne dans son propre processus (node --test) : l'état ne fuit pas d'un fichier à l'autre.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);

// Réseau sortant interdit : un test qui a besoin d'un service externe fournit un faux (setFetch).
const realFetch = globalThis.fetch;
let fake = null;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u)) return realFetch(url, opts);
  const r = fake && (await fake(u, opts));
  if (r) return r;
  throw new Error(`réseau interdit pendant les tests : ${u}`);
};

export async function boot({ data = {}, host = "127.0.0.1", port = 0, before } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recall-test-"));
  fs.mkdirSync(path.join(dir, "data"));
  for (const [name, content] of Object.entries(data)) fs.writeFileSync(path.join(dir, "data", name), JSON.stringify(content));
  for (const d of ["config", "public", "og-fonts"]) if (fs.existsSync(path.join(ROOT, d))) fs.symlinkSync(path.join(ROOT, d), path.join(dir, d));
  process.chdir(dir); // les chemins de config.js (data/, config/) sont résolus au chargement

  const L = (m) => import(path.join(ROOT, "lib", m + ".js"));
  const config = await L("config");
  const http = await L("http");
  const mods = { config, http };
  for (const m of ["api", "games", "push", "streams", "routes", "pronos", "enrich", "elo", "profiles", "wiki", "live", "stats", "og"]) mods[m] = await L(m);

  before?.(http.app, mods); // ex. : servir public/ comme server.js (scénarios e2e)
  const server = await new Promise((ok) => { const s = http.app.listen(port, host, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { state } = config;
  state.updatedAt = new Date().toISOString();

  const t = {
    dir, base, state, mods,
    setFetch(fn) { fake = fn; },
    // Requêtes : les compteurs de limite par IP sont remis à zéro pour ne pas gêner les tests.
    async get(p, headers = {}) { http.hits.clear(); const r = await realFetch(base + p, { headers, redirect: "manual" }); return { status: r.status, headers: r.headers, body: await body(r) }; },
    async post(p, json, headers = {}) {
      http.hits.clear();
      const r = await realFetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(json) });
      return { status: r.status, headers: r.headers, body: await body(r) };
    },
    // Un match normalisé comme ceux de l'API (lib/api.js normEvent). `in` = minutes avant le début (négatif = commencé).
    event({ id, a = "KC", b = "G2", in: mins = 60, state: st = "unstarted", league = "lec", bestOf = 3, wins = [null, null], winner = null } = {}) {
      const ev = {
        id: String(id), start: new Date(Date.now() + mins * 60e3).toISOString(), state: st, league, block: "Semaine 1", bestOf,
        teams: [a, b].map((code, i) => ({ name: code + " Team", code, image: "", wins: wins[i], outcome: winner ? (winner === code ? "win" : "loss") : null, record: null })),
      };
      state.events.set(ev.id, ev);
      return ev;
    },
    reset() {
      state.events.clear(); state.completed.clear(); state.live.clear();
      state.pronos.users = {}; state.pronos.picks = {}; state.pronos.groups = {};
      state.push.subs = {}; state.push.sent = {}; state.push.boot = true;
      state.elo.pre.clear();
      mods.pronos.pinFails.clear();
      state.games.games = {};
    },
    close() { fake = null; return new Promise((ok) => server.close(ok)); },
  };
  return t;
}

async function body(r) {
  const text = await r.text();
  try { return JSON.parse(text); } catch { return text; }
}
