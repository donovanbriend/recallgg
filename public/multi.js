// Multi-stream : /multi?s=twitch:otplol_|LEC,youtube:VIDEOID|LCK — 2 à 4 lecteurs côte à côte.
// Un seul lecteur a le son à la fois (bouton « Son : … »).
const grid = document.getElementById("grid"), audio = document.getElementById("audio");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const streams = (new URLSearchParams(location.search).get("s") || "").split(",").filter(Boolean).slice(0, 4).map((x) => {
  const [src, label] = x.split("|");
  const [provider, channel] = src.split(":");
  return { provider, channel, label: label || channel };
}).filter((s) => /^(twitch|youtube)$/.test(s.provider) && /^[\w-]{1,40}$/.test(s.channel));
let active = 0;
const src = (s, muted) => s.provider === "twitch"
  ? `https://player.twitch.tv/?channel=${encodeURIComponent(s.channel)}&parent=${location.hostname}&muted=${muted}&autoplay=true`
  : `https://www.youtube-nocookie.com/embed/${encodeURIComponent(s.channel)}?autoplay=1&mute=${muted ? 1 : 0}&playsinline=1`;
function paint() {
  if (!streams.length) { grid.innerHTML = `<p class="empty">Aucun stream à afficher.</p>`; audio.textContent = ""; return; }
  grid.style.setProperty("--cols", streams.length > 2 ? 2 : streams.length);
  grid.innerHTML = streams.map((s, i) => `<div class="cell"><span class="tag">${esc(s.label)}</span><iframe src="${esc(src(s, i !== active))}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen title="${esc(s.label)}"></iframe></div>`).join("");
  audio.innerHTML = "Son : " + streams.map((s, i) => `<button type="button" data-i="${i}" aria-pressed="${i === active}">${esc(s.label)}</button>`).join(" ");
}
// Changer le son recharge le lecteur concerné (les lecteurs intégrés n'exposent pas de volume sans leur SDK).
audio.addEventListener("click", (e) => {
  const b = e.target.closest("[data-i]");
  if (!b || +b.dataset.i === active) return;
  const frames = grid.querySelectorAll("iframe"), old = active;
  active = +b.dataset.i;
  frames[old].src = src(streams[old], true);   // seuls les deux lecteurs concernés se rechargent
  frames[active].src = src(streams[active], false);
  audio.querySelectorAll("[data-i]").forEach((x) => x.setAttribute("aria-pressed", String(+x.dataset.i === active)));
});
paint();
