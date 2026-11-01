// recall.gg — recherche globale.
import { $, esc, imgUrl } from "./core.js";
import { logo } from "./fragments.js";
import { go, playerHref, teamHref } from "./pages.js";
import { ROLE_FR } from "./standings.js";
import { champImg } from "./livescore.js";
import { champHref } from "./stats.js";
import { setMenu } from "./interactions.js";

// ---------- recherche globale (Ctrl K / « / ») ----------
export let srResults = [], srIndex = 0, srTimer = null, srSeq = 0;

export function openSearch() {
  const d = $("#searchDialog");
  if (!d.open) d.showModal();
  $("#srInput").value = ""; srResults = []; paintSearch();
  setTimeout(() => $("#srInput").focus(), 30);
}

export function paintSearch(loading = false) {
  const q = $("#srInput").value.trim();
  const list = $("#srList");
  if (q.length < 2) { list.innerHTML = `<li class="sr-empty">Tape au moins 2 lettres.</li>`; return; }
  if (loading && !srResults.length) { list.innerHTML = `<li class="sr-empty">Recherche…</li>`; return; }
  if (!srResults.length) { list.innerHTML = `<li class="sr-empty">Aucun résultat pour « ${esc(q)} ».</li>`; return; }
  list.innerHTML = srResults.map((r, i) => `<li role="option" id="sr${i}" aria-selected="${i === srIndex}" data-sr="${i}">${r.img}<span><b>${esc(r.label)}</b><small>${esc(r.sub)}</small></span><em>${r.kind}</em></li>`).join("");
  $("#srInput").setAttribute("aria-activedescendant", `sr${srIndex}`);
  $(`#sr${srIndex}`)?.scrollIntoView({ block: "nearest" });
}

export async function runSearch() {
  const q = $("#srInput").value.trim(), seq = ++srSeq;
  if (q.length < 2) { srResults = []; paintSearch(); return; }
  paintSearch(true);
  const d = await fetch(`/api/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => ({}));
  if (seq !== srSeq) return; // une frappe plus récente a déjà relancé
  srResults = [
    ...(d.teams || []).map((t) => ({ kind: "Équipe", label: t.name, sub: t.code, img: logo(t, "sr-img"), href: teamHref(t.slug) })),
    ...(d.players || []).map((p) => ({ kind: "Joueur", label: p.name, sub: `${p.team} · ${ROLE_FR[p.role] || ""}`, img: p.image ? `<img class="sr-img round" src="${imgUrl(p.image)}" alt="">` : `<span class="sr-img round"></span>`, href: playerHref(p.name, p.id) })),
    ...(d.champions || []).map((c) => ({ kind: "Champion", label: c.name, sub: "Stats en compétition", img: champImg(c, "sr-img"), href: champHref(c) })),
  ];
  srIndex = 0; paintSearch();
}

export function pickSearch(i) {
  const r = srResults[i];
  if (!r) return;
  $("#searchDialog").close();
  go(r.href);
}

document.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) { e.preventDefault(); openSearch(); return; }
  if (!$("#searchDialog").open || e.target.id !== "srInput") return;
  if (e.key === "ArrowDown") { e.preventDefault(); srIndex = Math.min(srResults.length - 1, srIndex + 1); paintSearch(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); srIndex = Math.max(0, srIndex - 1); paintSearch(); }
  else if (e.key === "Enter") { e.preventDefault(); pickSearch(srIndex); }
});

document.addEventListener("input", (e) => { if (e.target.id === "srInput") { clearTimeout(srTimer); srTimer = setTimeout(runSearch, 160); } });

document.addEventListener("click", (e) => {
  if (e.target.closest?.("#searchBtn")) { setMenu?.(false); openSearch(); return; }
  const li = e.target.closest?.("[data-sr]");
  if (li) { e.preventDefault(); pickSearch(+li.dataset.sr); }
});

// Photo de joueur introuvable : on la masque (pas d'onerror en ligne, la CSP l'interdit).
document.addEventListener("error", (e) => { if (e.target.matches?.(".tm-ph, .pr-ph")) e.target.style.visibility = "hidden"; }, true);
