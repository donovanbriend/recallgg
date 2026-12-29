// recall.gg — score en direct et drafts.
import { $$, esc, imgUrl, prefs, ui } from "./core.js";
import { icon } from "./icons.js";
import { tip } from "./player-charts.js";

// ======================================================================
// Score en direct (flux de stats, environ une minute de décalage)
// ======================================================================
export let liveStats = {};

export const fmtGold = (g) => (g >= 1000 ? (g / 1000).toFixed(1).replace(".", ",") + "k" : String(g));

export const fmtClock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export const champImg = (c, cls = "ch") => (c.image ? `<img class="${cls}" data-champ="${esc(c.id)}" src="${imgUrl(c.image)}" alt="${esc(c.name)}" title="${esc(c.name)}" loading="lazy">` : `<span class="${cls}" data-champ="${esc(c.id)}" title="${esc(c.name)}"></span>`);

export function liveHtml(ev) {
  if (prefs.spoil) return `<p class="lv-note">Stats de la game masquées (Sans spoil)</p>`;
  const d = liveStats[ev.id];
  if (!d || d.teams.some((t) => t.kills == null)) return `<p class="lv-note">Stats de la game en attente…</p>`;
  const [a, b] = d.teams;
  const share = Math.round((a.gold / Math.max(a.gold + b.gold, 1)) * 100);
  const diff = a.gold - b.gold;
  const stat = (label, x, y) => `<span><b>${x}</b><i>${label}</i><b>${y}</b></span>`;
  const pause = d.state === "paused" ? " · pause" : d.state === "finished" ? " · terminée" : "";
  return `<div class="lv-head"><span>Game ${d.game}${pause}</span><span>${d.clock != null ? fmtClock(d.clock) : ""}</span></div>
    <div class="lv-score"><b>${a.kills}</b><span>kills</span><b>${b.kills}</b></div>
    <div class="lv-bar" style="--share:${share}%"><i></i></div>
    <div class="lv-diff">${diff === 0 ? "Golds à égalité" : `${esc(diff > 0 ? a.code : b.code)} +${fmtGold(Math.abs(diff))} golds`}</div>
    <div class="lv-stats">${stat("tours", a.towers, b.towers)}${stat("drakes", a.dragons.length, b.dragons.length)}${stat("nashors", a.barons, b.barons)}${stat("inhibs", a.inhibitors, b.inhibitors)}</div>
    <div class="lv-champs"><span>${(a.champs || []).map((c) => champImg(c)).join("")}</span><span>${(b.champs || []).map((c) => champImg(c)).join("")}</span></div>
    <button class="btn lv-center" data-center="${ev.id}"><span>Centre du match</span>${icon("next")}</button>`;
}

export function paintLive() {
  for (const el of $$("[data-live]")) { const ev = ui.byId.get(el.dataset.live); if (ev) el.innerHTML = liveHtml(ev); }
}

export async function pollLive() {
  if (document.hidden || !ui.data.events.some((e) => e.state === "inProgress")) return;
  try { liveStats = await (await fetch("/api/live")).json(); paintLive(); } catch {}
}

// Draft d'une game terminée : les 5 champions de chaque équipe.
// Draft complète (Leaguepedia) : 4 phases alignées en colonnes, bans 3+2, picks 3+2, numéro d'ordre sur chaque pick.
export const PB_PHASES = [[0, 6, "Bans"], [6, 12, "Picks"], [12, 16, "Bans"], [16, 20, "Picks"]];

export function stepsHtml(steps) {
  let n = 0;
  const order = steps.map((s) => (s.ban ? null : ++n));
  const row = (side) => {
    const code = steps.find((s) => s.side === side)?.code || "";
    return `<div class="pb-row ${side}"><b>${esc(code)}</b>${PB_PHASES.map(([a, b]) => `<span class="pb-ph">${steps.slice(a, b).map((s, i) => [s, order[a + i]]).filter(([s]) => s.side === side).map(([s, k]) => {
      if (s.ban) return `<span class="pb-ban" title="Ban · ${esc(s.name)}">${s.id ? champImg(s) : ""}</span>`;
      const tip = `Pick ${k} · ${s.name}${s.player ? ` — ${s.player}` : ""}`;
      return `<span class="pb-pick" title="${esc(tip)}">${champImg(s)}<i>${k}</i></span>`;
    }).join("")}</span>`).join("")}</div>`;
  };
  return `<div class="pb"><div class="pb-row pb-head"><b></b>${PB_PHASES.map(([, , l]) => `<span class="pb-ph">${l}</span>`).join("")}</div>${row("blue")}${row("red")}</div>`;
}

export function draftHtml(draft, steps) {
  if (steps?.length === 20) return stepsHtml(steps);
  if (!draft) return "";
  return `<div class="draft">${Object.entries(draft).map(([code, t]) => `<span class="dr-side ${t.side}"><b>${esc(code)}</b>${t.champs.map((c) => champImg(c)).join("")}</span>`).join("")}</div>
    <p class="dr-note">Bans et ordre des picks pas (encore) disponibles pour cette game.</p>`;
}
