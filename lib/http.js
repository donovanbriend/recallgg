// recall.gg — application Express et middlewares.
import express from "express";
import compression from "compression";

// ---------- serveur ----------
export const app = express();

app.disable("x-powered-by");

app.use(compression());

app.use(express.json({ limit: "8kb" }));

// Seul Nginx Proxy Manager (réseau docker proxy-net) peut annoncer l'IP du visiteur.
app.set("trust proxy", "172.18.0.0/16");

app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src https://player.twitch.tv https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (req.secure) res.set("Strict-Transport-Security", "max-age=31536000");
  next();
});

// Limites de débit par IP (fenêtre d'une minute), en mémoire. Les routes « lourdes » déclenchent des dizaines
// d'appels au flux lolesports quand la game n'a jamais été analysée.
export const hits = new Map();

export function limit(group, perMinute) {
  return (req, res, next) => {
    const k = `${group}|${req.ip}`, now = Date.now();
    const h = hits.get(k);
    if (!h || now - h.at > 60e3) hits.set(k, { n: 1, at: now });
    else if (++h.n > perMinute) return res.status(429).set("Retry-After", "30").json({ error: "Trop de requêtes, réessaie dans une minute" });
    next();
  };
}

setInterval(() => { for (const [k, h] of hits) if (Date.now() - h.at > 60e3) hits.delete(k); }, 5 * 60e3).unref();

app.use(["/api/timeline", "/api/preview", "/go/vod"], limit("heavy", 30));

app.use(["/api/profile", "/api/search", "/api/players", "/api/stats", "/api/champion", "/api/live/", "/og"], limit("mid", 120));

app.use(["/api/pronos", "/api/push"], limit("write", 30));

app.use("/img", limit("img", 600));

// API : le navigateur revalide toujours (ETag → 304 si rien n'a changé) au lieu de deviner une durée de cache.
app.use("/api", (req, res, next) => { res.set("Cache-Control", "no-cache"); next(); });
