// Test de bout en bout (puppeteer) : parcourt les vues, ouvre les fenêtres, et vérifie qu'aucun bouton visible
// n'est recouvert par un autre élément (bug du calque ::after qui avalait les taps), sans erreur JS.
// Lancé par scripts/e2e.sh dans l'image zenika/alpine-chrome:with-puppeteer. Code de sortie 1 si échec.
const puppeteer = require("puppeteer");
const BASE = process.env.BASE || "http://192.168.1.60:3005";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const fail = (where, msg) => { failures.push(`${where} : ${msg}`); console.log(`✗ ${where} : ${msg}`); };

async function deadButtons(page, where) {
  const dead = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("button, a[href], [data-plink], [data-goto], summary")) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      // Contenu d'un <details> fermé : Chrome le mesure quand même, mais il n'est pas affiché.
      if (el.closest("details:not([open]) > :not(summary)") || (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden" || st.pointerEvents === "none" || +st.opacity === 0) continue;
      const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
      const hit = document.elementFromPoint(x, y);
      if (!hit || el.contains(hit) || hit.contains(el)) continue;
      // Un dialogue modal ouvert recouvre légitimement la page.
      if (document.querySelector("dialog[open]") && !el.closest("dialog[open]")) continue;
      // Barres fixes (onglets mobiles, en-tête) au-dessus du contenu qui défile : normal.
      if (hit.closest(".tabs, .top, .tools, #ptr, .toast")) continue;
      out.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${[...el.classList].join(".")} « ${(el.textContent || "").trim().slice(0, 30)} » sous ${hit.tagName.toLowerCase()}.${[...hit.classList].join(".")}`);
    }
    return out.slice(0, 5);
  });
  for (const d of dead) fail(where, `bouton recouvert : ${d}`);
}

async function visit(page, label, fn) {
  try { await fn(); await wait(1800); await deadButtons(page, label); console.log(`✓ ${label}`); }
  catch (err) { fail(label, err.message); }
}

(async () => {
  const browser = await puppeteer.launch({ args: ["--no-sandbox"] });
  for (const [w, h, dev] of [[1280, 900, "bureau"], [390, 844, "mobile"]]) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    page.on("pageerror", (e) => fail(dev, `erreur JS : ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) fail(dev, `console : ${m.text()}`); });
    // Préférences posées avant tout script de la page (sinon la fenêtre de première visite s'ouvre).
    await page.evaluateOnNewDocument(() => { if (!localStorage.getItem("faille:myLeagues")) localStorage.setItem("faille:myLeagues", "[]"); localStorage.setItem("faille:lang", '"fr"'); });
    await page.goto(BASE + "/", { waitUntil: "networkidle0" });
    for (const [view, hash] of [["upcoming", "a-venir"], ["results", "resultats"], ["standings", "classements"], ["teams", "equipes"]]) {
      await visit(page, `${dev} · onglet ${hash}`, async () => {
        await page.evaluate((v) => localStorage.setItem("faille:view", JSON.stringify(v)), view);
        await page.goto(`${BASE}/#${hash}`, { waitUntil: "networkidle0" });
        const empty = await page.$eval("#app", (el) => el.textContent.trim().length);
        if (!empty) throw new Error("vue vide");
      });
    }
    for (const tab of ["players", "meta", "duos", "draft", "tstats", "records", "power"]) {
      await visit(page, `${dev} · classements/${tab}`, async () => {
        await page.evaluate((t) => { localStorage.setItem("faille:view", '"standings"'); localStorage.setItem("faille:standTab", JSON.stringify(t)); }, tab);
        await page.goto(`${BASE}/#classements`, { waitUntil: "networkidle0" });
      });
    }
    for (const path of ["/equipe/karmine-corp", "/joueur/Caliste", "/champion/ahri", "/comparer?type=joueur&a=Caliste&b=Hans%20Sama", "/status", "/multi?s=twitch:otplol_|A,twitch:lec|B"]) {
      await visit(page, `${dev} · ${path}`, async () => {
        const r = await page.goto(BASE + path, { waitUntil: "networkidle0" });
        if (!r.ok() && r.status() !== 304) throw new Error(`HTTP ${r.status()}`);
      });
    }
    await page.goto(BASE + "/", { waitUntil: "networkidle0" });
    await page.waitForSelector("#app .tl-row, #app .hero, #app .empty", { timeout: 8000 }).catch(() => {});
    for (const [btn, dlg] of [["#pronoBtn", "#pronoDialog"], ["#leaguesBtn", "#leagueDialog"], ["#searchBtn", "#searchDialog"], ["#alertBtn", "#alertDialog"]]) {
      await visit(page, `${dev} · ouvre ${dlg}`, async () => {
        if (dev === "mobile") { await page.click("#menuBtn"); await wait(400); }
        else if (await page.$(`#morePanel ${btn}`)) { await page.click("#moreBtn"); await wait(300); } // bureau : outils rangés sous « Plus »
        await page.waitForSelector(btn, { visible: true });
        await page.click(btn);
        await page.waitForSelector(`${dlg}[open]`, { timeout: 4000 }).catch(async () => {
          const why = await page.evaluate((b) => { const r = document.querySelector(b).getBoundingClientRect(); const h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return `sous le clic : ${h?.outerHTML.slice(0, 90)} · ouvertes : ${[...document.querySelectorAll("dialog[open]")].map((d) => d.id).join(",") || "aucune"} · ${location.pathname}`; }, btn);
          throw new Error("la fenêtre ne s'ouvre pas (" + why + ")");
        });
        await page.keyboard.press("Escape");
        await wait(300);
      });
    }
    await page.close();
  }
  await browser.close();
  console.log(failures.length ? `\n${failures.length} problème(s)` : "\nTout est bon.");
  process.exit(failures.length ? 1 : 0);
})();
