// recall.gg — alertes Web Push.
import { $, $$, esc, prefs, save, ui } from "./core.js";

// ======================================================================
// Alertes sur le téléphone (Web Push) pour les équipes suivies
// ======================================================================
export const b64ToBytes = (b) => Uint8Array.from(atob((b + "=".repeat((4 - (b.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export async function currentSub() {
  if (!pushSupported()) return null;
  // getRegistration() répond tout de suite ; .ready attendrait sans fin si le service worker n'a pas pu s'installer
  // (navigation privée, stockage bloqué…) et la fenêtre Alertes resterait vide.
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function syncPush() {
  const sub = await currentSub().catch(() => null);
  if (!sub) return;
  await fetch("/api/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sub, favs: prefs.favs, muted: prefs.alertMuted, leagues: prefs.alertLeagues, opts: prefs.alerts, spoil: prefs.spoil, prono: ui.pronoUser }) }).catch(() => {});
}

export async function openAlerts() {
  $("#alertDialog").showModal();
  renderAlerts();
}

export async function renderAlerts(msg = "") {
  const box = $("#alertBody");
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  if (!pushSupported()) {
    box.innerHTML = `<h2>Alertes</h2><p>${ios && !standalone ? "Sur iPhone, les alertes ne marchent que depuis l'appli : ajoute recall.gg à l'écran d'accueil (Partager → Sur l'écran d'accueil), puis ouvre-la depuis l'icône." : "Ce navigateur ne gère pas les notifications web."}</p>`;
    return;
  }
  const sub = await currentSub().catch(() => null);
  const opt = (k, label, hint = "") => `<label class="al-opt"><input type="checkbox" data-alert="${k}" ${prefs.alerts[k] ? "checked" : ""}><span>${label}${hint ? `<small>${hint}</small>` : ""}</span></label>`;
  const anything = prefs.favs.length || prefs.alertLeagues.length;
  const teamChip = (c) => `<button type="button" class="al-chip" data-al-team="${esc(c)}" aria-pressed="${!prefs.alertMuted.includes(c)}">${esc(c)}</button>`;
  const leagueChip = (l) => `<button type="button" class="al-chip lg" data-al-league="${esc(l.slug)}" aria-pressed="${prefs.alertLeagues.includes(l.slug)}">${esc(l.name)}</button>`;
  box.innerHTML = `<h2>Alertes</h2>
    ${prefs.spoil ? `<p>Le mode Sans spoil est actif : les alertes ne donneront aucun score.</p>` : ""}
    <h3 class="al-h">Équipes suivies</h3>
    ${prefs.favs.length ? `<div class="al-chips">${prefs.favs.map(teamChip).join("")}</div><p class="al-hint">Touche une équipe pour couper ses alertes sans la retirer de tes favoris.</p>` : `<p class="al-hint">Aucune équipe suivie : ajoute-en avec l'étoile, ou suis une ligue entière ci-dessous.</p>`}
    <h3 class="al-h">Ligues entières</h3>
    <div class="al-chips">${ui.data.leagues.map(leagueChip).join("")}</div>
    <h3 class="al-h">Quand ?</h3>
    <div class="al-opts">${opt("before", "15 min avant le match", "avec « match serré » quand le modèle hésite")}${opt("games", "Début de chaque game")}${opt("end", "Fin du match et score")}
      ${opt("prono", "Rappel de prono 1 h avant", ui.pronoUser ? `si tu n'as pas encore pronostiqué (${esc(ui.pronoUser.name)})` : "connecte-toi d'abord aux pronos")}
      ${opt("digest", "Récap du lundi", "les résultats de la semaine de tes équipes")}</div>
    <div class="al-actions">${sub ? `<button type="button" class="btn" id="alTest">Envoyer un test</button><button type="button" class="btn ghost" id="alOff">Couper les alertes</button>` : `<button type="button" class="btn primary" id="alOn" ${anything ? "" : "disabled"}>Activer les alertes</button>`}</div>
    <p class="al-msg">${esc(msg)}</p>`;
  $$("[data-alert]", box).forEach((c) => c.addEventListener("change", () => { prefs.alerts[c.dataset.alert] = c.checked; save(); syncPush(); }));
  $$("[data-al-team]", box).forEach((b) => b.addEventListener("click", () => {
    const c = b.dataset.alTeam;
    prefs.alertMuted = prefs.alertMuted.includes(c) ? prefs.alertMuted.filter((x) => x !== c) : [...prefs.alertMuted, c];
    save(); syncPush(); b.setAttribute("aria-pressed", String(!prefs.alertMuted.includes(c)));
  }));
  $$("[data-al-league]", box).forEach((b) => b.addEventListener("click", () => {
    const l = b.dataset.alLeague;
    prefs.alertLeagues = prefs.alertLeagues.includes(l) ? prefs.alertLeagues.filter((x) => x !== l) : [...prefs.alertLeagues, l];
    save(); syncPush(); renderAlerts();
  }));
  $("#alOn")?.addEventListener("click", async () => {
    try {
      if ((await Notification.requestPermission()) !== "granted") return renderAlerts("Notifications refusées : autorise-les dans les réglages du téléphone.");
      const { key } = await (await fetch("/api/push/key")).json();
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, ko) => setTimeout(() => ko(new Error("service worker indisponible")), 8000))]);
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
      await syncPush();
      renderAlerts("Alertes activées.");
    } catch (err) { renderAlerts("Activation impossible : " + (err.message || err)); }
  });
  $("#alTest")?.addEventListener("click", async () => {
    const r = await fetch("/api/push/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    renderAlerts(r.ok ? "Test envoyé : la notification devrait arriver dans quelques secondes." : "Échec de l'envoi du test.");
  });
  $("#alOff")?.addEventListener("click", async () => {
    await fetch("/api/push/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    await sub.unsubscribe();
    renderAlerts("Alertes coupées.");
  });
}
