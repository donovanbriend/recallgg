// Thème avant le premier rendu (pas de flash) : auto suit le système, sinon clair / sombre forcé.
(function () {
  var pref = "auto";
  try { pref = JSON.parse(localStorage.getItem("faille:theme")) || "auto"; } catch (e) {}
  var mq = window.matchMedia("(prefers-color-scheme: light)");
  function apply() {
    var t = pref === "auto" ? (mq.matches ? "light" : "dark") : pref;
    var root = document.documentElement;
    root.dataset.theme = t; root.dataset.themePref = pref;
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.content = t === "light" ? "#F3F3F5" : "#08090B";
  }
  apply();
  mq.addEventListener ? mq.addEventListener("change", apply) : mq.addListener(apply);
  window.__setTheme = function (p) { pref = p; try { localStorage.setItem("faille:theme", JSON.stringify(p)); } catch (e) {} apply(); };
  window.__themePref = function () { return pref; };
})();
