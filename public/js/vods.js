// recall.gg — VOD.
import { linkHtml } from "./fragments.js";
import { draftHtml, fmtClock, fmtGold } from "./livescore.js";
import { $, esc, prefs } from "./core.js";

// ---------- VODs ----------
// En mode Sans spoil, les games se dévoilent une par une (sinon le nombre de games trahit le score).
export function vodBoxHtml(box) {
  const { games, mid, revealed } = box._vods;
  if (!games.length) return `<span class="note">Aucune VOD publiée pour ce match.</span>`;
  let h = games.slice(0, revealed).map((g) => {
    const fr = g.vods.filter((v) => v.locale === "fr-FR");
    const shown = (fr.length ? fr : g.vods).slice(0, 3);
    const links = shown.length ? shown.map((v) => linkHtml({ ...v, label: v.provider === "youtube" ? "YouTube" : "Twitch" })).join("") : `<span class="note">VOD pas encore disponible</span>`;
    return `<div class="g" data-game="${g.id}"><b>Game ${g.number}</b>${links}<button class="btn ghost sm" data-moments="${g.id}" data-mid="${mid}">Moments clés</button>${draftHtml(g.draft, g.steps)}</div>`;
  }).join("");
  if (prefs.spoil) {
    h += box._vods.over ? `<span class="note">Pas d'autre game : le match s'est joué en ${games.length}.</span>` : `<button class="btn ghost" data-next-game>Game suivante</button>`;
  }
  return h;
}

export async function showVods(btn) {
  const host = btn.closest("[data-match]") || btn.parentElement;
  const existing = $(".vods", host);
  if (existing) { existing.remove(); btn.textContent = "Revoir les games"; return; }
  btn.textContent = "Chargement…";
  const box = document.createElement("div");
  box.className = "vods";
  try {
    const d = await getJson(`/api/event/${btn.dataset.vods}`);
    const games = d.games.filter((g) => g.state === "completed");
    box._vods = { games, mid: btn.dataset.vods, revealed: prefs.spoil ? 1 : games.length, over: false };
    box.innerHTML = vodBoxHtml(box);
  } catch {
    box.innerHTML = `<span class="note">Impossible de récupérer les VODs pour l'instant. Réessaie dans une minute.</span>`;
  }
  host.append(box);
  btn.textContent = "Masquer les VODs";
}

export function nextGame(btn) {
  const box = btn.closest(".vods");
  const v = box._vods;
  if (v.revealed < v.games.length) v.revealed++; else v.over = true;
  box.innerHTML = vodBoxHtml(box);
}

// Moments clés : courbe d'écart de golds + liste d'actions avec lien vers la VOD au bon moment.
// Le début d'une VOD (startMillis) pointe sur la draft, sa fin (endMillis) sur la chute du nexus : on s'ancre sur la fin.
// Une VOD sans fin connue reprend le décalage draft → partie mesuré sur une autre VOD de la même game.
export function vodGameStart(vods, dur) {
  const ref = vods.find((x) => x.end);
  const draft = ref ? ref.end - dur - ref.start : 0;
  return (v) => (v.end ? v.end - dur : (v.start || 0) + draft);
}

export const vodAt = (v, base, at) => {
  const t = Math.max(0, Math.round(base + at - 15));
  if (v.provider === "youtube") return `https://www.youtube.com/watch?v=${v.param}&t=${t}s`;
  if (v.provider === "twitch") return `https://www.twitch.tv/videos/${v.param}?t=${t}s`;
  return v.url;
};

export function goldChart(tl) {
  const pts = tl.points;
  if (pts.length < 2) return "";
  const W = 300, H = 84, mid = H / 2, dur = pts.at(-1)[0] || 1;
  const max = Math.max(1000, ...pts.map((p) => Math.abs(p[1] - p[2])));
  const xy = pts.map((p) => [(p[0] / dur) * W, mid - ((p[1] - p[2]) / max) * (mid - 6)]);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const area = `${line}L${W},${mid}L0,${mid}Z`;
  const peak = (sign) => { const v = Math.max(0, ...pts.map((p) => sign * (p[1] - p[2]))); return v ? "+" + fmtGold(v) : "—"; };
  const ticks = tl.moments.filter((m) => ["dragon", "baron", "fight"].includes(m.kind))
    .map((m) => `<circle cx="${((m.t / dur) * W).toFixed(1)}" cy="${m.side === "blue" ? 4 : H - 4}" r="2.4" class="${m.side}"/>`).join("");
  const uid = "g" + tl.gameId;
  return `<figure class="gold"><figcaption><span class="blue">${esc(tl.blue)} ${peak(1)}</span><span>Écart de golds</span><span class="red">${esc(tl.red)} ${peak(-1)}</span></figcaption>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Écart de golds entre ${esc(tl.blue)} et ${esc(tl.red)} au fil de la game">
      <defs><clipPath id="${uid}t"><rect width="${W}" height="${mid}"/></clipPath><clipPath id="${uid}b"><rect y="${mid}" width="${W}" height="${mid}"/></clipPath></defs>
      <path d="${area}" class="fill blue" clip-path="url(#${uid}t)"/><path d="${area}" class="fill red" clip-path="url(#${uid}b)"/>
      <line x1="0" x2="${W}" y1="${mid}" y2="${mid}" class="axis"/><path d="${line}" class="ln"/>${ticks}
    </svg><div class="gold-x"><span>0:00</span><span>${fmtClock(dur)}</span></div></figure>`;
}

// GET JSON tolérant : si le serveur redémarre (le proxy renvoie alors une page d'erreur), on réessaie deux fois.
export async function getJson(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      const d = r.headers.get("content-type")?.includes("json") ? await r.json() : null;
      if (d && r.ok) return d;
      if (d?.error && r.status < 500) throw Object.assign(new Error(d.error), { final: true });
      throw new Error(d?.error || "Serveur indisponible");
    } catch (err) {
      if (err.final || i >= tries - 1) throw err;
      await new Promise((ok) => setTimeout(ok, 2500));
    }
  }
}

export async function showMoments(btn) {
  const gameEl = btn.closest(".g");
  if (btn.dataset.busy) return; // double tap pendant le chargement
  const open = $(".moments", gameEl);
  const failed = open?.classList.contains("failed");
  open?.remove();
  if (open && !failed) { btn.textContent = "Moments clés"; return; }
  btn.textContent = "Analyse de la game…";
  btn.dataset.busy = "1";
  const box = document.createElement("div");
  box.className = "moments";
  try {
    const tl = await getJson(`/api/timeline?match=${btn.dataset.mid}&game=${btn.dataset.moments}`);
    const v = btn.closest(".vods")._vods.games.find((g) => g.id === btn.dataset.moments);
    const vod = v?.vods.find((x) => x.locale === "fr-FR" && x.param) || v?.vods.find((x) => x.param);
    const base = vod ? vodGameStart(v.vods, tl.dur)(vod) : 0;
    box.innerHTML = goldChart(tl) + `<ol class="mo-list">${tl.moments.map((m) => `<li class="${m.kind}">
      <time>${fmtClock(m.t)}</time><i class="side ${m.side || ""}"></i><b>${esc(m.code || "")}</b><span>${esc(m.label)}</span>
      ${vod ? `<a href="${esc(vodAt(vod, base, m.at ?? m.t))}" target="_blank" rel="noopener">Voir</a>` : ""}</li>`).join("")}</ol>`;
  } catch (err) {
    box.classList.add("failed");
    box.innerHTML = `<span class="note">${esc(err.message || "Stats indisponibles")}.</span>`;
  }
  delete btn.dataset.busy;
  gameEl.append(box);
  btn.textContent = box.classList.contains("failed") ? "Réessayer" : "Masquer les moments";
}
