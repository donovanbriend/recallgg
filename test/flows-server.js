// Serveur des scénarios e2e (test/flows.cjs) : le vrai serveur, sans réseau, avec des données de départ connues.
// Jamais la prod : les scénarios s'inscrivent aux pronos, créent des ligues, etc.
//   node test/flows-server.js [port]   (écoute sur toutes les interfaces : CT100 doit le joindre)
import express from "express";
import path from "node:path";
import { boot } from "./harness.js";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const PORT = Number(process.argv[2] || 3995);
const fonts = { archivo: "@fontsource-variable/archivo", "martian-mono": "@fontsource-variable/martian-mono", anton: "@fontsource/anton", inter: "@fontsource-variable/inter" };

const t = await boot({
  host: "0.0.0.0", port: PORT,
  before(app) {
    // Comme le Dockerfile : polices copiées depuis node_modules, puis public/ (server.js).
    for (const [dir, pkg] of Object.entries(fonts)) app.use(`/fonts/${dir}`, express.static(path.join(ROOT, "node_modules", pkg)));
    app.use(express.static(path.join(ROOT, "public"), { extensions: ["html"] }));
  },
});
const { state } = t;
for (const [slug, name, region] of [["worlds", "Worlds", "INTERNATIONAL"], ["lec", "LEC", "EMEA"], ["lck", "LCK", "CORÉE"], ["lfl", "La Ligue Française", "EMEA"]])
  state.leagues.set(slug, { id: slug, slug, name, image: "", region });
const team = (code, name, slug, league) => {
  state.teams.push({ slug, name, code, image: "", league, players: [{ id: `p-${code}`, name: code === "KC" ? "Caliste" : `${code}Adc`, role: "bottom", image: "" }] });
  state.lastMatch.set(`${code}|${name}`.toLowerCase(), { id: "x", league: league.toLowerCase(), domestic: league.toLowerCase(), at: new Date().toISOString() });
};
team("KC", "Karmine Corp", "karmine-corp", "LEC"); team("G2", "G2 Esports", "g2-esports", "LEC"); team("T1", "T1", "t1", "LCK"); team("GEN", "Gen.G", "gen-g", "LCK");
state.champions.names = { Ahri: "Ahri", Caitlyn: "Caitlyn" };
const ev = (id, a, b, league, hours, bestOf = 3) => {
  const e = t.event({ id, a, b, league, in: hours * 60, bestOf });
  e.teams.forEach((x) => { x.name = state.teams.find((tm) => tm.code === x.code)?.name || x.code; });
};
ev("9001", "KC", "G2", "lec", 26);
ev("9002", "T1", "GEN", "lck", 50, 5);
ev("9003", "KC", "T1", "worlds", 120, 5);
console.log(`serveur de scénarios prêt sur :${PORT}`);
