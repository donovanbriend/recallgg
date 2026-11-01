// recall.gg — avant-match et partage.
import { $, esc, leagueName, prefs, ui } from "./core.js";
import { cmpRow, goldFmt, mmss, playerHref, teamHref } from "./pages.js";
import { ROLE_FR, dec } from "./standings.js";
import { champImg } from "./livescore.js";
import { logo, oddsText } from "./fragments.js";
import { flash } from "./interactions.js";

// Avant-match : les deux équipes comparées sur la compétition, puis les duels poste par poste.
ui.previewReveal = false;

export async function openPreview(id, retry = 0) {
  const ev = ui.byId.get(id);
  const box = $("#teamSheet");
  if (!retry) { box.innerHTML = `<p class="ts-empty">Analyse des deux équipes…</p>`; if (!$("#teamDialog").open) $("#teamDialog").showModal(); }
  if (prefs.spoil && !ui.previewReveal) {
    box.innerHTML = `<h2>Face-à-face</h2><p>Les stats d'avant-match révèlent les résultats récents des deux équipes (mode Sans spoil).</p><button type="button" class="btn" data-preview-reveal="${id}">Afficher quand même</button>`;
    return;
  }
  let d;
  try { const r = await fetch(`/api/preview/${id}`); d = await r.json(); if (!r.ok) throw new Error(d.error); }
  catch (err) { box.innerHTML = `<p class="ts-empty">${esc(err.message || "Avant-match indisponible")}.</p>`; return; }
  if (!$("#teamDialog").open) return;
  const [a, b] = d.teams;
  const mmss = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "–");
  const num = (n) => (n == null ? "–" : dec(n));
  const row = cmpRow;
  const pct = (n) => (n == null ? "–" : `${n} %`);
  const scope = (t) => (t.scope === "tournament" ? `${t.games} games · ${esc(leagueName(d.league))}` : `${t.games} dernières games`);
  const duel = (role) => {
    const p = a.players.find((x) => x.role === role), q = b.players.find((x) => x.role === role);
    const side = (x) => (x ? `<div data-plink="${esc(playerHref(x.name, x.id))}"><b>${esc(x.name)}</b><small>KDA ${dec(x.kda)} · ${x.kp} % KP</small><small>${dec(x.csm)} CS/min${x.gd15 != null ? ` · ${goldFmt(x.gd15)} @15` : ""}</small><span>${x.champs.map((c) => champImg(c)).join("")}</span></div>` : `<div><small>–</small></div>`);
    return `<li><h4>${ROLE_FR[role]}</h4>${side(p)}${side(q)}</li>`;
  };
  box.innerHTML = `<header class="pv-head">${logo(a)}<div data-plink="${teamHref(a.code.toLowerCase())}"><b>${esc(a.code)}</b><small>${scope(a)}</small></div><em>contre</em><div data-plink="${teamHref(b.code.toLowerCase())}"><b>${esc(b.code)}</b><small>${scope(b)}</small></div>${logo(b)}</header>
    ${ev?.odds != null ? `<p class="af-odds pv-odds">Le modèle voit <b>${esc(oddsText(ev))}</b><i style="--p:${ev.odds}%"></i></p>` : ""}
    ${d.h2h ? `<p class="pv-h2h">Face-à-face sur 12 mois : <b>${esc(a.code)} ${d.h2h.a}–${d.h2h.b} ${esc(b.code)}</b></p>` : `<p class="pv-h2h">Première rencontre depuis un an</p>`}
    <h3>${a.scope === "tournament" && b.scope === "tournament" ? `Sur ${esc(leagueName(d.league))}${d.tournament ? " " + esc(d.tournament) : ""}` : "Sur leurs dernières games"}</h3>
    <ul class="pv-rows">
      ${row("Victoires", a.games ? Math.round((a.wins / a.games) * 100) : null, b.games ? Math.round((b.wins / b.games) * 100) : null, pct)}
      ${row("Premier sang", a.firstBlood, b.firstBlood, pct)}
      ${row("Première tour", a.firstTower, b.firstTower, pct)}
      ${row("Premier drake", a.firstDrake, b.firstDrake, pct)}
      ${row("Gold @15 (écart)", a.gd15, b.gd15, goldFmt)}
      ${row("Kills par game", a.kills, b.kills)}
      ${row("Morts par game", a.deaths, b.deaths, num, true)}
      ${row("Drakes par game", a.drakes, b.drakes)}
      ${row("Nashors par game", a.barons, b.barons)}
      ${row("Tours par game", a.towers, b.towers)}
      ${row("Durée moyenne", a.dur, b.dur, mmss, true)}
      ${row("Durée des victoires", a.winDur, b.winDur, mmss, true)}
    </ul>
    ${d.pending ? `<p class="mt-note">Premier sang, tour et drake : calcul en cours…</p>` : ""}
    <h3>Duels</h3><ul class="pv-duels">${["top", "jungle", "mid", "bottom", "support"].map(duel).join("")}</ul>`;
  if (d.pending && retry < 6) setTimeout(() => { if ($("#teamDialog").open) openPreview(id, retry + 1); }, 5000);
}

// Partage : feuille de partage du système (iOS, Android), sinon copie du lien.
export async function shareLink(url, title) {
  if (navigator.share) {
    try { await navigator.share({ title, url }); return; } catch (err) { if (err.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(url); flash("Lien copié"); } catch { flash(url); }
}
