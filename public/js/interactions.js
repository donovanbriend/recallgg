// recall.gg — interactions (clics, clavier, gestes).
import { $, $$, VIEW_HASH, fmtHour, prefs, save, sel, setSel, store, ui } from "./core.js";
import { go, leavePage, playerHref, profiles, teamHref } from "./pages.js";
import { render, visible } from "./render.js";
import { load } from "./load.js";
import { statsData } from "./stats.js";
import { loadStandings, openChampion, playersData } from "./standings.js";
import { loadTeams } from "./teams.js";
import { codeOf, isFav } from "./fragments.js";
import { openPronos, renderPronos, sendPick } from "./pronos.js";
import { openPreview, shareLink } from "./prematch.js";
import { openCenter, setCompare } from "./compare.js";
import { openAlerts, syncPush } from "./alerts.js";
import { nextGame, showMoments, showVods } from "./vods.js";

// ---------- interactions ----------
// Retour haptique. Android : vibrate(). iOS n'a pas vibrate() et ignore les clics simulés, mais un vrai tap sur un
// <input type="checkbox" switch> (iOS 18+) déclenche le tic du système, même transparent. Donc au toucher d'un élément
// cliquable, on glisse un interrupteur invisible sous le doigt ; il reçoit le tap (→ tic), puis on renvoie le clic
// à l'élément qui était dessous.
export const TAPPABLE = "button, summary, a.btn, .pop a, .tm-card, [data-player], [data-champ], [data-pid], [data-goto]";

export const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function haptic() {
  if (!IOS) navigator.vibrate?.(8);
}

if (IOS) {
  const ghost = document.createElement("input");
  ghost.type = "checkbox";
  ghost.setAttribute("switch", "");
  ghost.tabIndex = -1;
  ghost.ariaHidden = "true";
  ghost.style.cssText = "position:fixed;width:48px;height:48px;margin:0;opacity:0;z-index:2147483647;display:none;touch-action:manipulation";
  let start = null, hideTimer;
  const hide = () => { ghost.style.display = "none"; start = null; };
  document.addEventListener("touchstart", (e) => {
    if (e.touches.length > 1 || e.target === ghost || !e.target.closest?.(TAPPABLE)) return;
    const { clientX: x, clientY: y } = e.touches[0];
    start = { x, y };
    // Dans une feuille ouverte (modale), le reste de la page est inerte : l'interrupteur doit vivre dans la feuille.
    const host = document.querySelector("dialog[open]") || document.body;
    if (ghost.parentNode !== host) host.append(ghost);
    // Le flou (backdrop-filter) de la feuille en fait le repère du position: fixed — on compense.
    let dx = 0, dy = 0;
    if (host !== document.body) { const r = host.getBoundingClientRect(); dx = r.left + host.clientLeft - host.scrollLeft; dy = r.top + host.clientTop - host.scrollTop; }
    Object.assign(ghost.style, { display: "block", left: `${x - dx - 24}px`, top: `${y - dy - 24}px` });
    clearTimeout(hideTimer);
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (start && Math.hypot(e.touches[0].clientX - start.x, e.touches[0].clientY - start.y) > 10) hide(); // c'est un défilement
  }, { passive: true });
  document.addEventListener("touchend", () => { hideTimer = setTimeout(hide, 600); }, { passive: true });
  ghost.addEventListener("click", (e) => {
    e.stopPropagation();
    hide();
    const under = document.elementFromPoint(e.clientX, e.clientY);
    under?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, view: window }));
  });
}

// Changer d'onglet (barre du bas, ou balayage horizontal sur mobile : dir = sens de l'animation).
export const VIEWS = ["upcoming", "results", "standings", "teams"];

export function switchView(view, dir = 0) {
  if (ui.route) { leavePage(view); return; }
  if (view === prefs.view) return;
  setMenu(false);
  prefs.view = view; save();
  history.replaceState(null, "", "#" + VIEW_HASH[view]);
  render();
  window.scrollTo({ top: 0 });
  if (dir) $("#app").animate([{ transform: `translateX(${dir * 48}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 260, easing: "cubic-bezier(.2,.9,.3,1)" });
}

// Gestes tactiles : balayer à gauche/droite change d'onglet ; tirer depuis le haut recharge (appli installée,
// où il n'y a pas de « tirer pour actualiser » natif).
export const STANDALONE = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

if (STANDALONE) document.documentElement.classList.add("standalone");

export const NO_SWIPE = ".cmp-pick, .pg-table, .leagues, .st-bracket, .sw-tree, .td-list, .gold, .seg, .pl-roles, .pop, .draft, .pb, input, select, textarea";

export let gesture = null;

document.addEventListener("touchstart", (e) => {
  gesture = null;
  if (e.touches.length !== 1 || document.querySelector("dialog[open]") || $(".top").classList.contains("open")) return;
  if (e.target.closest?.(NO_SWIPE)) return;
  const { clientX: x, clientY: y } = e.touches[0];
  gesture = { x, y, dir: null, top: window.scrollY <= 0, dx: 0, dy: 0 };
}, { passive: true });

document.addEventListener("touchmove", (e) => {
  if (!gesture) return;
  const g = gesture, dx = e.touches[0].clientX - g.x, dy = e.touches[0].clientY - g.y;
  g.dx = dx; g.dy = dy;
  if (!g.dir && Math.hypot(dx, dy) > 12) g.dir = Math.abs(dx) > Math.abs(dy) * 1.4 ? "h" : dy > 0 && g.top && STANDALONE ? "pull" : "v";
  if (g.dir === "h") {
    const i = VIEWS.indexOf(prefs.view), edge = (dx > 0 && i === 0) || (dx < 0 && i === VIEWS.length - 1);
    $("#app").style.transform = `translateX(${dx * (edge ? .12 : .35)}px)`;
  } else if (g.dir === "pull") {
    const d = Math.min(dy * .5, 110);
    const ptr = $("#ptr");
    ptr.style.transform = `translate(-50%, ${d}px) rotate(${d * 3}deg)`;
    ptr.style.opacity = Math.min(1, d / 60);
    ptr.classList.toggle("ready", d >= 70);
  }
}, { passive: true });

document.addEventListener("touchend", () => {
  const g = gesture; gesture = null;
  if (!g) return;
  if (g.dir === "h") {
    $("#app").style.transform = "";
    const i = VIEWS.indexOf(prefs.view) + (g.dx < -70 ? 1 : g.dx > 70 ? -1 : 0);
    if (VIEWS[i] && VIEWS[i] !== prefs.view) { haptic(); switchView(VIEWS[i], g.dx < 0 ? 1 : -1); }
  } else if (g.dir === "pull") {
    const ptr = $("#ptr");
    if (ptr.classList.contains("ready")) { haptic(); refreshAll(); }
    else { ptr.style.transform = ""; ptr.style.opacity = 0; }
  }
});

export async function refreshAll() {
  const ptr = $("#ptr");
  ptr.classList.remove("ready"); ptr.classList.add("spin");
  ptr.style.transform = "translate(-50%, 64px)";
  const jobs = [load()];
  if (prefs.view === "standings" && prefs.standLeague) {
    statsData.clear(); playersData.clear();
    jobs.push(loadStandings(prefs.standLeague));
  }
  if (prefs.view === "teams") jobs.push(loadTeams());
  if (ui.route) profiles.clear();
  await Promise.all(jobs.map((j) => Promise.resolve(j).catch(() => {})));
  ui.lastSig = ""; render();
  ptr.classList.remove("spin"); ptr.style.transform = ""; ptr.style.opacity = 0;
}

// Pastille de l'icône (appli installée) : matchs en direct des équipes suivies.
export function updateBadge() {
  if (!("setAppBadge" in navigator)) return;
  const n = prefs.favs.length ? ui.data.events.filter((e) => e.state === "inProgress" && isFav(e)).length : 0;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

// Liens partagés : /m/<id> ouvre l'appli sur ce match, /pronos sur les pronostics.
export let deepLink = location.pathname.match(/^\/m\/(\d+)/)?.[1] || (location.pathname === "/pronos" || location.pathname.startsWith("/p/") ? "pronos" : null);

// Invitation à une ligue privée : /pronos?g=CODE
ui.pendingGroup = new URLSearchParams(location.search).get("g")?.toUpperCase() || null;

export function openDeepLink() {
  const target = deepLink; deepLink = null;
  if (target === "pronos") { history.replaceState(null, "", "/#" + VIEW_HASH[prefs.view]); openPronos(); return; }
  focusMatch(target, true);
  history.replaceState(null, "", "/#" + VIEW_HASH[prefs.view]);
}

// Amène un match à l'écran (bon onglet, filtres levés au besoin) et le fait briller un instant.
export function focusMatch(id, resetFilters = false) {
  const ev = ui.byId.get(id);
  if (!ev) { flash("Ce match n'est plus dans le calendrier."); return; }
  const view = ev.state === "completed" ? "results" : "upcoming";
  if (resetFilters || !visible(ev)) { prefs.leagues = []; prefs.favOnly = false; save(); }
  if (view !== prefs.view) switchView(view); else render();
  const el = $(`#app [data-match="${CSS.escape(ev.id)}"]`);
  if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.classList.add("hl"); setTimeout(() => el.classList.remove("hl"), 2400); }
}

// Menu burger (mobile) : les réglages et les feuilles Pronos / Alertes / Agenda.
export function setMenu(open) {
  $(".top").classList.toggle("open", open);
  $("#menuBtn").setAttribute("aria-expanded", open);
  $("#scrim").hidden = !open;
}

document.addEventListener("keydown", (e) => { if (e.key === "Escape") setMenu(false); });

document.addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("button, summary, a.btn, .tm-card")) haptic();
  if (t.closest("#menuBtn")) { setMenu(!$(".top").classList.contains("open")); return; }
  if (t.closest("#scrim")) { setMenu(false); return; }
  if (t.closest("#pronoBtn, #alertBtn, #icsBtn")) setMenu(false);
  const tab = t.closest(".tabs button");
  if (tab) { switchView(tab.dataset.view); return; }
  const stab = t.closest("[data-stab]");
  if (stab) { prefs.standTab = stab.dataset.stab; save(); render(); return; }
  const prole = t.closest("[data-prole]");
  if (prole) { prefs.playerRole = prole.dataset.prole; save(); render(); return; }
  const mrole = t.closest("[data-mrole]");
  if (mrole) { prefs.metaRole = mrole.dataset.mrole; save(); render(); return; }
  const scope = t.closest("[data-scope]");
  if (scope) { prefs.statScope = scope.dataset.scope; ui.playersAll = false; ui.metaAll = false; save(); render(); return; }
  const champ = t.closest("[data-champ]");
  if (champ) { e.preventDefault(); openChampion(champ.dataset.champ); return; }
  const pid = t.closest("[data-pid]");
  if (pid) { go(playerHref(JSON.parse(pid.dataset.pfb || "{}").name, pid.dataset.pid)); return; }
  const plink = t.closest("[data-plink]");
  if (plink) { go(plink.dataset.plink); return; }
  const link = t.closest("a[data-link]");
  if (link) { e.preventDefault(); go(link.getAttribute("href")); return; }
  const linkTo = t.closest("[data-link-to]");
  if (linkTo) { go(linkTo.dataset.linkTo); return; }
  if (t.closest("[data-back]")) { if (history.state?.app) history.back(); else leavePage(); return; }
  const sp = t.closest("[data-share-page]");
  if (sp) { shareLink(location.href, `${sp.dataset.sharePage} — recall.gg`); return; }
  const ct = t.closest("[data-cmp-type]");
  if (ct) { ui.cmpSearch = { side: null, q: "", res: null }; setCompare({ type: ct.dataset.cmpType, a: "", b: "" }); return; }
  const cc = t.closest("[data-cmp-change]");
  if (cc) { ui.cmpSearch = { side: cc.dataset.cmpChange, q: "", res: null }; render(); $(`[data-cmp-q="${cc.dataset.cmpChange}"]`)?.focus(); return; }
  const cp = t.closest("[data-cmp-pick]");
  if (cp) { ui.cmpSearch = { side: null, q: "", res: null }; setCompare({ [cp.dataset.cmpPick]: cp.dataset.key }); return; }
  const center = t.closest("[data-center]");
  if (center) { openCenter(center.dataset.center); return; }
  if (t.closest("#cmpBtn")) { go("/comparer"); return; }
  const pv = t.closest("[data-preview]");
  if (pv) { openPreview(pv.dataset.preview); return; }
  const pvr = t.closest("[data-preview-reveal]");
  if (pvr) { ui.previewReveal = true; openPreview(pvr.dataset.previewReveal); return; }
  const gotoEl = t.closest("[data-goto]");
  if (gotoEl) { focusMatch(gotoEl.dataset.goto); return; }
  const sh = t.closest("[data-share]");
  if (sh) {
    const ev = ui.byId.get(sh.dataset.share);
    if (ev) shareLink(`${location.origin}/m/${ev.id}`, `${codeOf(ev.teams[0])} contre ${codeOf(ev.teams[1])} — recall.gg`);
    return;
  }
  if (t.closest("[data-share-pronos]")) { shareLink(`${location.origin}/pronos`, "Pronos LoL entre amis — recall.gg"); return; }
  const chip = t.closest(".chip");
  if (chip && prefs.view === "standings" && chip.dataset.league !== undefined) {
    if (chip.dataset.league === prefs.standLeague) return;
    prefs.standLeague = chip.dataset.league; ui.metaAll = false; save();
    ui.standingsData = { leagues: ui.standingsData?.leagues || [] }; render();
    loadStandings(prefs.standLeague); return;
  }
  if (chip && chip.dataset.league !== undefined) {
    const slug = chip.dataset.league;
    setSel(!slug ? [] : sel().includes(slug) ? sel().filter((s) => s !== slug) : [...sel(), slug]);
    save(); render(); return;
  }
  if (t.closest("[data-reset]")) {
    setSel([]); prefs.favOnly = false; ui.teamQuery = "";
    const input = $("#teamSearch"); if (input) input.value = "";
    save(); render(); return;
  }
  if (t.closest("#favOnly")) {
    if (!prefs.favs.length && !prefs.favOnly) { flash("Clique l'étoile à côté d'une équipe pour la suivre."); return; }
    prefs.favOnly = !prefs.favOnly; save(); render(); return;
  }
  if (t.closest("#spoil")) { prefs.spoil = !prefs.spoil; save(); render(); syncPush(); return; }
  if (t.closest("#icsBtn")) { openIcs(); return; }
  const st = t.closest(".star");
  if (st) {
    e.stopPropagation();
    const code = st.dataset.star;
    prefs.favs = prefs.favs.includes(code) ? prefs.favs.filter((c) => c !== code) : [...prefs.favs, code];
    save(); render(); syncPush(); updateBadge();
    $$(`#teamSheet [data-star="${CSS.escape(code)}"]`).forEach((b) => b.setAttribute("aria-pressed", prefs.favs.includes(code)));
    return;
  }
  if (t.closest("[data-reveal]")) { ui.standingsReveal = true; render(); return; }
  if (t.closest("[data-next-game]")) { nextGame(t.closest("[data-next-game]")); return; }
  const mo = t.closest("[data-moments]");
  if (mo) { showMoments(mo); return; }
  if (t.closest("[data-meta-all]")) { ui.metaAll = true; render(); return; }
  if (t.closest("[data-players-all]")) { ui.playersAll = true; render(); return; }
  if (t.closest("#pronoBtn")) { openPronos(); return; }
  if (t.closest("#alertBtn")) { openAlerts(); return; }
  if (t.closest("#langBtn")) { window.__setLang?.(window.__lang === "en" ? "fr" : "en"); return; }
  if (t.closest("#themeBtn")) {
    const order = ["auto", "light", "dark"], cur = window.__themePref?.() || "auto";
    const next = order[(order.indexOf(cur) + 1) % 3];
    window.__setTheme?.(next);
    flash(`Thème : ${{ auto: "automatique (suit le téléphone)", light: "clair", dark: "sombre" }[next]}`);
    return;
  }
  const pick = t.closest("[data-pick]");
  if (pick) { sendPick(pick); return; }
  if (t.closest("[data-prono-logout]")) { ui.pronoUser = null; store.set("prono", null); renderPronos(); return; }
  const player = t.closest("[data-player]");
  if (player && player.closest(".tm-card")) { go(playerHref(player.dataset.pname, player.dataset.player)); return; }
  const copy = t.closest("[data-copy]");
  if (copy) {
    navigator.clipboard?.writeText(copy.dataset.copy).then(() => { copy.textContent = "Copié"; }, () => copy.previousElementSibling?.select());
    return;
  }
  const card = t.closest(".tm-card");
  if (card && !t.closest("summary, a, button")) { go(teamHref(card.dataset.team)); return; }
  const vod = t.closest("[data-vods]");
  if (vod) { showVods(vod); return; }
  $$("details.more[open]").forEach((d) => { if (!d.contains(t)) d.open = false; });
});

export function openIcs() {
  const p = new URLSearchParams();
  if (prefs.leagues.length) p.set("leagues", prefs.leagues.join(","));
  if (prefs.favOnly && prefs.favs.length) p.set("teams", prefs.favs.join(","));
  $("#icsUrl").value = `${location.origin}/calendar.ics${p.toString() ? "?" + p : ""}`;
  $("#icsDialog").showModal();
}

$("#icsCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#icsUrl").value); $("#icsCopy").textContent = "Copié"; }
  catch { $("#icsUrl").select(); }
  setTimeout(() => ($("#icsCopy").textContent = "Copier"), 1600);
});

export let flashTimer;

export function flash(msg) {
  $("#status").textContent = msg;
  const toast = $("#toast");
  toast.textContent = msg;
  toast.classList.add("on");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { toast.classList.remove("on"); status(); }, 4000);
}

export function status() {
  if (!ui.data.updatedAt) return;
  const t = new Date(ui.data.liveAt || ui.data.updatedAt);
  $("#status").textContent = ui.data.error ? `Dernière synchro ratée (${ui.data.error}) — données de ${fmtHour.format(t)}` : `À jour · ${fmtHour.format(t)}`;
}

// ---------- menu « Plus » (bureau) : outils secondaires dans un panneau sous le bouton ----------
export function setMore(open) {
  $("#tools").classList.toggle("more-open", open);
  $("#moreBtn").setAttribute("aria-expanded", open);
}
document.addEventListener("click", (e) => {
  const t = e.target;
  if (!t.closest) return;
  if (t.closest("#moreBtn")) {
    const open = !$("#tools").classList.contains("more-open");
    setMore(open);
    if (open) $("#morePanel .toggle")?.focus({ preventScroll: true });
    return;
  }
  // Un outil choisi ferme le panneau (sauf le thème, qu'on fait défiler en cliquant plusieurs fois) ; un clic ailleurs aussi.
  const inPanel = t.closest("#morePanel");
  if (!inPanel || (t.closest("#morePanel .toggle") && !t.closest("#themeBtn"))) setMore(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("#tools").classList.contains("more-open")) { setMore(false); $("#moreBtn").focus(); }
});
// Raccourci affiché dans le champ de recherche : ⌘K sur Mac, Ctrl K ailleurs.
{
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  $("#searchBtn").dataset.kbd = mac ? "⌘K" : "Ctrl K";
  $("#searchBtn").title = `Rechercher (${mac ? "⌘K" : "Ctrl K"})`;
}
