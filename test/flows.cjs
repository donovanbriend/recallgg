// Scénarios e2e : on clique vraiment (inscription aux pronos, prono, ligue privée, choix des ligues, suivi d'équipe,
// thème, langue, recherche, alertes). Contre test/flows-server.js UNIQUEMENT : ils écrivent des données.
// Lancé par scripts/flows.sh dans l'image zenika/alpine-chrome:with-puppeteer. Code de sortie 1 si échec.
const puppeteer = require("puppeteer");
const BASE = process.env.BASE || (require("fs").existsSync("/out") ? "http://192.168.1.50:3995" : "");
if (!BASE || /miraki|:3005/.test(BASE)) { console.error("refusé : les scénarios écrivent des données, jamais contre la prod"); process.exit(2); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
let page, dev;

async function step(label, fn) {
  if (process.env.ONLY && !label.includes(process.env.ONLY)) return;
  try { await fn(); console.log(`✓ ${dev} · ${label}`); }
  catch (err) {
    failures.push(`${dev} · ${label} : ${err.message}`); console.log(`✗ ${dev} · ${label} : ${err.message}`);
    // Capture de l'écran au moment de l'échec, si un dossier /out est monté.
    if (/timed out/.test(err.message)) await whereStuck().catch((e) => console.log("   débogueur : " + e.message));
    if (require("fs").existsSync("/out")) await page.screenshot({ path: `/out/echec-${dev}-${failures.length}.png` }).catch(() => {});
  }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const attr = (sel, a) => page.$eval(sel, (el, a) => el.getAttribute(a), a);
async function tool(id) { // bouton de la barre d'outils, dans le menu burger sur mobile
  if (dev === "mobile") { await page.click("#menuBtn"); await wait(400); }
  else if (await page.$(`#morePanel ${id}`) && !(await page.$(".tools.more-open"))) { await page.click("#moreBtn"); await wait(300); } // bureau : rangé sous « Plus »
  await page.click(id);
  await settle();
}
// Une fenêtre (feuille) s'ouvre avec une animation : cliquer pendant qu'elle monte rate la cible.
async function settle() {
  await page.waitForFunction(() => { const d = document.querySelector("dialog[open]"); return !d || d.getAnimations({ subtree: true }).every((a) => a.playState !== "running"); }, { timeout: 3000 }).catch(() => {});
  await wait(120);
}
// Page figée ? Le débogueur peut l'interrompre même dans une boucle infinie : on affiche où elle tourne.
async function whereStuck() {
  const cdp = await page.createCDPSession();
  const paused = new Promise((ok) => cdp.once("Debugger.paused", ok));
  await cdp.send("Debugger.enable");
  await cdp.send("Debugger.pause");
  const ev = await Promise.race([paused, wait(3000).then(() => null)]);
  if (ev) console.log("   page figée dans : " + ev.callFrames.slice(0, 6).map((f) => `${f.functionName || "(anonyme)"} ${f.url.split("/").pop()}:${f.location.lineNumber + 1}`).join(" < "));
  else console.log("   (le débogueur n'a pas pu interrompre la page)");
  await cdp.send("Debugger.resume").catch(() => {});
  await cdp.detach().catch(() => {});
}
async function fresh(prefs = {}) {
  await page.goto(BASE + "/", { waitUntil: "networkidle0" });
  await page.evaluate((p) => { localStorage.clear(); for (const [k, v] of Object.entries(p)) localStorage.setItem("faille:" + k, JSON.stringify(v)); }, prefs);
  await page.goto(BASE + "/", { waitUntil: "networkidle0" });
  await wait(600);
}

(async () => {
  // Notifications web : seulement sur une origine sécurisée. Le serveur de test est en HTTP sur le réseau local → on le déclare sûr.
  const browser = await puppeteer.launch({ args: ["--no-sandbox", `--unsafely-treat-insecure-origin-as-secure=${BASE}`], protocolTimeout: 20000 }); // une étape cassée échoue vite
  for (const [w, h, d] of [[1280, 900, "bureau"], [390, 844, "mobile"]]) {
    dev = d;
    page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => failures.push(`${dev} · erreur JS : ${e.message}`));
    page.on("error", (e) => console.log(`   ⚠ onglet planté : ${e.message}`));
    // Confirmations du site (« Quitter cette ligue privée ? ») : on accepte, comme l'utilisateur. Sans réponse, elles figent l'onglet.
    page.on("dialog", async (d) => { if (d.type() !== "confirm") console.log(`   ⚠ boîte native ${d.type()} : ${d.message()}`); await d.accept().catch(() => {}); });
    const nick = `Test${d === "mobile" ? "M" : "B"}${Date.now() % 100000}`;

    await step("première visite : choix des ligues, la LCK disparaît du calendrier", async () => {
      await fresh({ lang: "fr" });
      must(await page.$("#leagueDialog[open]"), "la fenêtre de choix ne s'ouvre pas");
      const lck = '[data-lgpick="lck"]';
      if ((await attr(lck, "aria-pressed")) === "true") await page.click(lck);
      await page.click("#lgSave"); await wait(500);
      must(!(await page.$('[data-match="9002"]')), "T1–GEN (LCK) encore affiché");
      must(await page.$('[data-match="9001"]'), "KC–G2 (LEC) a disparu");
      await page.reload({ waitUntil: "networkidle0" });
      must(!(await page.$("#leagueDialog[open]")), "la fenêtre revient après rechargement");
    });

    await step("fermer la fenêtre sans enregistrer garde la sélection par défaut", async () => {
      await fresh({ lang: "fr" });
      await page.keyboard.press("Escape"); await wait(300);
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("faille:myLeagues")));
      must(Array.isArray(saved) && saved.length, "rien d'enregistré");
      await page.reload({ waitUntil: "networkidle0" });
      must(!(await page.$("#leagueDialog[open]")), "la fenêtre revient");
    });

    await step("suivre KC puis « Mes équipes » : seuls ses matchs restent", async () => {
      await fresh({ lang: "fr", myLeagues: [] });
      await page.click('[data-star="KC"]'); await wait(300);
      must((await attr('[data-star="KC"]', "aria-pressed")) === "true", "étoile pas activée");
      if (dev === "mobile") { await page.click("#menuBtn"); await wait(400); }
      await page.click("#favOnly"); await wait(500);
      must(!(await page.$('[data-match="9002"]')), "T1–GEN encore affiché");
      must(await page.$('[data-match="9001"]') || await page.$(".af-poster"), "les matchs de KC ont disparu");
    });

    await step("thème : auto → clair → sombre, retenu au rechargement", async () => {
      await fresh({ lang: "fr", myLeagues: [] });
      await tool("#themeBtn"); await wait(200);
      must((await attr("html", "data-theme")) === "light", "pas passé en clair");
      if (dev === "mobile") await page.keyboard.press("Escape");
      await tool("#themeBtn"); await wait(200);
      must((await attr("html", "data-theme")) === "dark", "pas passé en sombre");
      await page.reload({ waitUntil: "networkidle0" });
      must((await attr("html", "data-theme")) === "dark", "thème oublié");
    });

    await step("langue : bascule en anglais et retour", async () => {
      await fresh({ lang: "fr", myLeagues: [] });
      await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), tool("#langBtn")]); await wait(500);
      must((await attr("html", "lang")) === "en", "toujours en français");
      must(/Upcoming/.test(await page.$eval("body", (b) => b.innerText)), "onglets pas traduits");
      await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), tool("#langBtn")]);
      must((await attr("html", "lang")) === "fr", "pas revenu en français");
    });

    await step("recherche au clavier : « karm » puis Entrée ouvre la page de l'équipe", async () => {
      await fresh({ lang: "fr", myLeagues: [] });
      if (dev === "mobile") await tool("#searchBtn");
      else { await page.keyboard.down("Control"); await page.keyboard.press("k"); await page.keyboard.up("Control"); }
      await wait(300);
      must(await page.$("#searchDialog[open]"), "recherche pas ouverte");
      await page.keyboard.type("karm"); await wait(900);
      must((await page.$$("[data-sr]")).length >= 1, "aucun résultat");
      await page.keyboard.press("Enter"); await wait(900);
      must(page.url().endsWith("/equipe/karmine-corp"), `URL : ${page.url()}`);
    });

    await step("pronos : inscription, prono, il reste choisi après rechargement", async () => {
      await fresh({ lang: "fr", myLeagues: [] });
      await tool("#pronoBtn"); await page.waitForSelector("#prName", { visible: true });
      await page.type("#prName", nick); await page.type("#prPin", "2468");
      await page.click("#prGo");
      const btn = '[data-pick="9001"][data-winner="KC"]';
      await page.waitForSelector(btn, { visible: true });
      await page.click(btn);
      await page.waitForFunction((b) => document.querySelector(b)?.getAttribute("aria-pressed") === "true", { timeout: 4000 }, btn);
      await page.reload({ waitUntil: "networkidle0" });
      await tool("#pronoBtn"); await page.waitForSelector(btn, { visible: true }); await wait(500);
      must((await attr(btn, "aria-pressed")) === "true", "prono perdu au rechargement");
    });

    await step("pronos : créer une ligue privée, la voir, la quitter", async () => {
      await page.click(".pr-gform summary"); await wait(200);
      await page.type("#pgName", "Les testeurs");
      await page.click("[data-pgroup-create]");
      await page.waitForFunction(() => [...document.querySelectorAll("[data-pgroup]")].some((b) => b.textContent.includes("Les testeurs")), { timeout: 4000 });
      const code = await page.$eval("[data-pgroup-leave]", (b) => b.dataset.pgroupLeave);
      must(/^[A-Z0-9]{6}$/.test(code), `code de ligue : ${code}`);
      await page.click("[data-pgroup-leave]");
      await page.waitForFunction(() => ![...document.querySelectorAll("[data-pgroup]")].some((b) => b.textContent.includes("Les testeurs")), { timeout: 4000 });
      await page.keyboard.press("Escape");
    });

    await step("alertes : la fenêtre liste les équipes suivies, on peut en couper une", async () => {
      await fresh({ lang: "fr", myLeagues: [], favs: ["KC", "G2"] });
      await tool("#alertBtn"); await page.waitForSelector('[data-al-team="KC"]', { visible: true });
      must((await attr('[data-al-team="KC"]', "aria-pressed")) === "true", "KC pas actif");
      await page.click('[data-al-team="KC"]'); await wait(200);
      must((await attr('[data-al-team="KC"]', "aria-pressed")) === "false", "KC pas coupé");
      const muted = await page.evaluate(() => JSON.parse(localStorage.getItem("faille:alertMuted")));
      must(JSON.stringify(muted) === '["KC"]', `préférence : ${JSON.stringify(muted)}`);
      await page.keyboard.press("Escape");
    });

    await page.close();
  }
  await browser.close();
  console.log(failures.length ? `\n${failures.length} problème(s)\n${failures.join("\n")}` : "\nTous les scénarios passent.");
  process.exit(failures.length ? 1 : 0);
})();
