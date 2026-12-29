// recall.gg — pronostics entre amis.
import { $, esc, fmtDayShort, fmtHour, fmtWdShort, isTbd, leagueName, prefs, relDay, store, ui } from "./core.js";
import { icon } from "./icons.js";
import { mine } from "./render.js";
import { SHARE_ICON, logo, oddsText, score } from "./fragments.js";
import { flash } from "./interactions.js";
import { shareLink } from "./prematch.js";
import { syncPush } from "./alerts.js";

// ======================================================================
// Pronostics entre amis : pseudo + code, verrouillés au coup d'envoi
// ======================================================================
ui.pronoUser = store.get("prono", null);

export let pronoData = null;

export let pronoGroup = store.get("pronoGroup", null);

export let pronoMsg = "";

export const postJson = async (url, body) => { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const d = await r.json().catch(() => ({})); return { ok: r.ok, ...d }; };

export async function loadPronos() {
  try { pronoData = await (await fetch(`/api/pronos?name=${encodeURIComponent(ui.pronoUser?.name || "")}${pronoGroup ? `&group=${pronoGroup}` : ""}`, { headers: ui.pronoUser?.pin ? { "x-prono-pin": ui.pronoUser.pin } : {} })).json(); }
  catch { pronoData = { board: [], picks: {}, failed: true }; }
  if (pronoGroup && !pronoData.group && pronoData.groups && !pronoData.groups.some((g) => g.code === pronoGroup)) { pronoGroup = null; store.set("pronoGroup", null); }
}

export function openPronos() {
  $("#pronoDialog").showModal();
  renderPronos();
  loadPronos().then(renderPronos);
}

export function pronoMatchHtml(ev) {
  const mine = pronoData?.picks[ev.id]?.picks.find((p) => p.me);
  const count = pronoData?.picks[ev.id]?.count || 0;
  const d = new Date(ev.start);
  const scores = ev.bestOf >= 2 ? Array.from({ length: Math.ceil(ev.bestOf / 2) }, (_, i) => `${Math.ceil(ev.bestOf / 2)}-${i}`) : [];
  const teamBtn = (t) => `<button type="button" class="pr-team" data-pick="${ev.id}" data-winner="${esc(t.code)}" aria-pressed="${mine?.winner === t.code}">${logo(t)}<b>${esc(t.code)}</b></button>`;
  const bonusBtn = (kind, val, label) => `<button type="button" class="pr-score" data-bonus="${ev.id}" data-bk="${kind}" data-bv="${esc(val)}" aria-pressed="${mine?.bonus?.[kind] === val}">${esc(label)}</button>`;
  return `<li class="pr-match">
    <div class="pr-when">${esc(relDay(d) || fmtWdShort.format(d) + " " + fmtDayShort.format(d))} · ${fmtHour.format(d)} · ${esc(leagueName(ev.league))}${count ? ` · ${count} prono${count > 1 ? "s" : ""}` : ""}${ev.odds != null ? ` · <span class="pr-model">modèle : ${esc(oddsText(ev))}</span>` : ""}</div>
    <div class="pr-teams">${teamBtn(ev.teams[0])}<span>contre</span>${teamBtn(ev.teams[1])}</div>
    ${mine && scores.length ? `<div class="pr-scores"><span>Score de ${esc(mine.winner)}</span>${scores.map((sc) => `<button type="button" class="pr-score" data-pick="${ev.id}" data-winner="${esc(mine.winner)}" data-score="${sc}" aria-pressed="${mine.score === sc}">${sc.replace("-", "–")}</button>`).join("")}</div>` : ""}
    ${mine ? `<div class="pr-scores pr-bonus"><span>Bonus game 1 · 1er sang</span>${bonusBtn("fb", ev.teams[0].code, ev.teams[0].code)}${bonusBtn("fb", ev.teams[1].code, ev.teams[1].code)}</div>
    <div class="pr-scores pr-bonus"><span>Durée game 1</span>${bonusBtn("long", "moins", "− de 30 min")}${bonusBtn("long", "plus", "+ de 30 min")}<button type="button" class="linklike pr-sharepick" data-share-pick="${ev.id}">${SHARE_ICON} partager mon prono</button></div>` : ""}
  </li>`;
}

export function groupBarHtml() {
  const groups = pronoData?.groups || [];
  const chip = (code, label) => `<button type="button" class="al-chip lg" data-pgroup="${code || ""}" aria-pressed="${(pronoGroup || "") === (code || "")}">${esc(label)}</button>`;
  const cur = groups.find((g) => g.code === pronoGroup);
  return `<div class="al-chips pr-groups">${chip(null, "Général")}${groups.map((g) => chip(g.code, g.name)).join("")}</div>
    ${cur ? `<p class="al-hint">Ligue « ${esc(cur.name)} » · ${cur.members} membre${cur.members > 1 ? "s" : ""} · code <b class="mono">${esc(cur.code)}</b> · <button type="button" class="linklike" data-pgroup-invite="${cur.code}">inviter</button> · <button type="button" class="linklike" data-pgroup-leave="${cur.code}">quitter</button></p>` : ""}
    <details class="pr-gform"><summary class="linklike">+ Créer ou rejoindre une ligue privée</summary>
      <div class="pr-login"><input id="pgName" placeholder="Nom de la nouvelle ligue" maxlength="30"><button type="button" class="btn" data-pgroup-create>Créer</button></div>
      <div class="pr-login"><input id="pgCode" placeholder="Code d'invitation" maxlength="6" autocapitalize="characters"><button type="button" class="btn" data-pgroup-join>Rejoindre</button></div>
    </details>`;
}

export function renderPronos() {
  const box = $("#pronoBody");
  if (!ui.pronoUser) {
    if (box.dataset.mode === "reset") {
      box.innerHTML = `<h2>Code oublié</h2>
        <p>Entre ton pseudo, ton code de secours (donné quand tu l'as créé) et un nouveau code.</p>
        <div class="pr-login"><input id="rsName" placeholder="Pseudo" maxlength="20"><input id="rsCode" placeholder="Code de secours" maxlength="20" autocapitalize="characters"><input id="rsPin" placeholder="Nouveau code" inputmode="numeric" maxlength="8" type="password">
        <button type="button" class="btn primary" id="rsGo">Changer</button></div><p class="pr-err" id="prErr"></p>
        <p><button type="button" class="linklike" data-prono-mode="">← retour</button></p>`;
      $("#rsGo").onclick = async () => {
        const d = await postJson("/api/pronos/reset", { name: $("#rsName").value.trim(), code: $("#rsCode").value, pin: $("#rsPin").value.trim() });
        if (!d.ok) { $("#prErr").textContent = d.error || "Échec."; return; }
        ui.pronoUser = { name: d.name, pin: $("#rsPin").value.trim() }; store.set("prono", ui.pronoUser); box.dataset.mode = "";
        pronoMsg = "Code changé. Pense à te générer un nouveau code de secours.";
        await loadPronos(); renderPronos();
      };
      return;
    }
    box.innerHTML = `<h2>Pronostics</h2>
      ${ui.pendingGroup ? `<p class="pr-invite">Tu es invité dans une ligue privée : connecte-toi pour la rejoindre.</p>` : ""}
      <p>Choisis un pseudo et un code de 4 chiffres. Les mêmes te reconnectent sur un autre appareil. 1 point pour le bon vainqueur, +1 pour le score exact, +1 par bonus trouvé.</p>
      <div class="pr-login"><input id="prName" placeholder="Pseudo" maxlength="20" autocomplete="nickname"><input id="prPin" placeholder="Code" inputmode="numeric" maxlength="8" type="password" autocomplete="off">
      <button type="button" class="btn primary" id="prGo">Entrer</button></div><p class="pr-err" id="prErr"></p>
      <p><button type="button" class="linklike" data-prono-mode="reset">Code oublié ?</button></p>`;
    $("#prGo").onclick = loginProno;
    return;
  }
  const soon = ui.data.events.filter((e) => e.state === "unstarted" && !e.teams.some(isTbd) && Date.parse(e.start) - Date.now() < 7 * 86400e3).slice(0, 15);
  const done = ui.data.events.filter((e) => e.state !== "unstarted" && pronoData?.picks[e.id]?.picks.length).reverse().slice(0, 10);
  const board = pronoData?.board || [];
  const pastLine = (e) => {
    const { picks, result } = pronoData.picks[e.id];
    const win = e.teams.find((t) => t.outcome === "win");
    const score = win ? `${win.wins}-${e.teams.find((t) => t !== win).wins}` : null;
    const pts = (p) => {
      if (!win) return "";
      let n = p.winner !== win.code ? 0 : p.score && p.score === score ? 2 : 1;
      if (result?.fb && p.bonus?.fb === result.fb) n++;
      if (result?.long && p.bonus?.long === result.long) n++;
      return n ? `+${n}` : "0";
    };
    const bonusTxt = (p) => [p.bonus?.fb ? `1er sang ${p.bonus.fb}` : "", p.bonus?.long ? `${p.bonus.long === "plus" ? "+" : "−"}30′` : ""].filter(Boolean).join(", ");
    return `<li><div class="pr-when">${esc(e.teams[0].code)} ${prefs.spoil || !win ? "–" : `${e.teams[0].wins}–${e.teams[1].wins}`} ${esc(e.teams[1].code)} · ${esc(leagueName(e.league))}${!prefs.spoil && result?.fb ? ` · 1er sang ${esc(result.fb)}` : ""}</div>
      <div class="pr-others">${picks.map((p) => `<span class="${p.me ? "me" : ""}">${esc(p.name)} : ${esc(p.winner)}${p.score ? " " + p.score.replace("-", "–") : ""}${bonusTxt(p) ? ` <small>(${esc(bonusTxt(p))})</small>` : ""}${prefs.spoil ? "" : ` <b>${pts(p)}</b>`}</span>`).join("")}</div></li>`;
  };
  const badges = (r) => (r.badges || []).map((b) => `<i class="pr-badge" title="${esc(b.desc)}">${esc(b.label)}</i>`).join("");
  const streak = (r) => (r.streak >= 3 ? `<i class="pr-badge hot" title="Série en cours">${icon("fire")}${r.streak}</i>` : "");
  const title = pronoData?.group ? `Classement · ${esc(pronoData.group.name)}` : "Classement";
  box.innerHTML = `<h2>Pronostics</h2>
    <button type="button" class="btn ghost pr-share" data-share-pronos>${SHARE_ICON}<span>Inviter</span></button>
    <p class="pr-me">Connecté : <b>${esc(ui.pronoUser.name)}</b> · <button type="button" class="linklike" data-prono-logout>changer</button> · <button type="button" class="linklike" data-prono-recovery>code de secours</button></p>
    ${pronoMsg ? `<p class="pr-invite">${pronoMsg}</p>` : ""}
    ${groupBarHtml()}
    <h3>À pronostiquer</h3>${soon.length ? `<ul class="pr-list">${soon.map(pronoMatchHtml).join("")}</ul>` : `<p class="ts-empty">Aucun match dans les 7 prochains jours.</p>`}
    <h3>${title}</h3>${prefs.spoil ? `<p class="ts-empty">Masqué en mode Sans spoil.</p>` : board.length ? `<ol class="pr-board">${board.map((r, i) => `<li class="${r.bot ? "bot" : r.name.toLowerCase() === ui.pronoUser.name.toLowerCase() ? "me" : ""}"><span>${i + 1}</span><b>${esc(r.name)}${streak(r)}${badges(r)}</b><em>${r.points} pt${r.points > 1 ? "s" : ""}</em><small>${r.good}/${r.total} bons · ${r.exact} exacts${r.bonus ? ` · ${r.bonus} bonus` : ""}${r.best >= 3 ? ` · record ${r.best} d'affilée` : ""}</small></li>`).join("")}</ol>` : `<p class="ts-empty">Le classement apparaîtra après les premiers matchs pronostiqués.</p>`}
    ${pronoData?.model?.acc != null ? `<p class="mt-note">« Le modèle » prend toujours le favori de son classement Elo. Sur les ${pronoData.model.n} derniers matchs (90 jours), il a vu juste ${pronoData.model.acc} % du temps.</p>` : ""}
    ${done.length ? `<h3>Pronos des derniers matchs</h3><ul class="pr-list past">${done.map(pastLine).join("")}</ul>` : ""}`;
  pronoMsg = "";
  if (ui.pendingGroup) joinGroup(ui.pendingGroup);
}

export async function joinGroup(code) {
  ui.pendingGroup = null;
  const info = await fetch(`/api/pronos/group/${encodeURIComponent(code)}`).then((r) => r.json()).catch(() => ({}));
  if (!info.name) { flash("Ligue introuvable."); return; }
  if (!confirm(`Rejoindre la ligue privée « ${info.name} » (${info.members} membre${info.members > 1 ? "s" : ""}) ?`)) return;
  const d = await postJson("/api/pronos/group", { ...ui.pronoUser, action: "join", code });
  if (!d.ok) { flash(d.error || "Impossible de rejoindre."); return; }
  pronoGroup = code; store.set("pronoGroup", code);
  await loadPronos(); renderPronos();
}

// Pronos : ligues privées, bonus, partage, code de secours.
document.addEventListener("click", async (e) => {
  const t = e.target.closest?.("[data-pgroup], [data-pgroup-create], [data-pgroup-join], [data-pgroup-leave], [data-pgroup-invite], [data-bonus], [data-share-pick], [data-prono-recovery], [data-prono-mode]");
  if (!t) return;
  e.preventDefault();
  if (t.dataset.pronoMode != null) { $("#pronoBody").dataset.mode = t.dataset.pronoMode; renderPronos(); return; }
  if (t.dataset.pgroup != null) { pronoGroup = t.dataset.pgroup || null; store.set("pronoGroup", pronoGroup); await loadPronos(); renderPronos(); return; }
  if (t.dataset.pgroupCreate != null) {
    const d = await postJson("/api/pronos/group", { ...ui.pronoUser, action: "create", groupName: $("#pgName").value.trim() });
    if (!d.ok) { flash(d.error || "Création impossible."); return; }
    pronoGroup = d.code; store.set("pronoGroup", d.code); pronoMsg = `Ligue créée. Code d'invitation : <b class="mono">${esc(d.code)}</b>`;
    await loadPronos(); renderPronos(); return;
  }
  if (t.dataset.pgroupJoin != null) { const c = $("#pgCode").value.trim().toUpperCase(); if (c) joinGroup(c); return; }
  if (t.dataset.pgroupLeave) {
    if (!confirm("Quitter cette ligue privée ?")) return;
    await postJson("/api/pronos/group", { ...ui.pronoUser, action: "leave", code: t.dataset.pgroupLeave });
    pronoGroup = null; store.set("pronoGroup", null); await loadPronos(); renderPronos(); return;
  }
  if (t.dataset.pgroupInvite) { shareLink(`${location.origin}/pronos?g=${t.dataset.pgroupInvite}`, "Rejoins ma ligue de pronos LoL sur recall.gg"); return; }
  if (t.dataset.bonus) {
    const mine = pronoData?.picks[t.dataset.bonus]?.picks.find((p) => p.me);
    if (!mine) return;
    const bonus = { ...(mine.bonus || {}) };
    bonus[t.dataset.bk] = bonus[t.dataset.bk] === t.dataset.bv ? null : t.dataset.bv;
    const d = await postJson("/api/pronos/pick", { ...ui.pronoUser, match: t.dataset.bonus, winner: mine.winner, score: mine.score, bonus });
    if (!d.ok) flash(d.error || "Bonus refusé.");
    await loadPronos(); renderPronos(); return;
  }
  if (t.dataset.sharePick) {
    const d = await postJson("/api/pronos/share", { ...ui.pronoUser, match: t.dataset.sharePick });
    if (!d.ok) { flash(d.error || "Partage impossible."); return; }
    shareLink(location.origin + d.url, "Mon prono sur recall.gg"); return;
  }
  if (t.dataset.pronoRecovery != null) {
    if (!confirm("Générer un code de secours ? Il remplace l'ancien et ne s'affiche qu'une fois : note-le.")) return;
    const d = await postJson("/api/pronos/recovery", ui.pronoUser);
    pronoMsg = d.ok ? `Ton code de secours : <b class="mono">${esc(d.code)}</b> — note-le, il permet de changer ton code si tu l'oublies.` : esc(d.error || "Échec.");
    renderPronos();
  }
});

export async function loginProno() {
  const name = $("#prName").value.trim(), pin = $("#prPin").value.trim();
  const r = await fetch("/api/pronos/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, pin }) });
  const d = await r.json();
  if (!r.ok) { $("#prErr").textContent = d.error; return; }
  ui.pronoUser = { name: d.name, pin };
  store.set("prono", ui.pronoUser);
  syncPush(); // lie les rappels de prono à ce joueur
  if (d.created) pronoMsg = "Bienvenue ! Pense à générer un code de secours (lien ci-dessus) pour ne pas perdre ton compte.";
  await loadPronos();
  renderPronos();
}

export async function sendPick(btn) {
  const mine = pronoData?.picks[btn.dataset.pick]?.picks.find((p) => p.me);
  // Retaper l'équipe déjà choisie annule le prono.
  const cancel = !btn.dataset.score && mine?.winner === btn.dataset.winner;
  const body = { ...ui.pronoUser, match: btn.dataset.pick, winner: cancel ? null : btn.dataset.winner, score: btn.dataset.score || (mine?.winner === btn.dataset.winner ? mine.score : null), bonus: mine?.bonus || null };
  const r = await fetch("/api/pronos/pick", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) flash((await r.json()).error || "Prono refusé.");
  await loadPronos();
  renderPronos();
}
