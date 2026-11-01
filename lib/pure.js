// recall.gg — fonctions pures (sans état ni réseau), partagées par le serveur et testées dans test/.
// Tout ce qui est ici doit rester déterministe : mêmes entrées, même sortie.

export const isoTen = (ms) => { const d = new Date(ms); d.setUTCSeconds(Math.floor(d.getUTCSeconds() / 10) * 10, 0); return d.toISOString(); };

export const stripTag = (name) => name.replace(/^\S+\s+/, "");

export const sideScore = (t) => [t.inhibitors, t.towers, t.kills, t.gold];

export function pickWinner(a, b) {
  const x = sideScore(a), y = sideScore(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 0 : 1;
  return 0;
}

export const pubTeam = (t) => ({ code: t.code, name: t.name, image: t.image });

export function swissTree(matches) {
  const rec = new Map(), team = new Map(), busy = new Set();
  const get = (code) => rec.get(code) || { w: 0, l: 0 };
  const rounds = [];
  const pool = (r, w, l) => {
    const round = (rounds[r] ||= { n: r + 1, pools: [] });
    let p = round.pools.find((x) => x.w === w && x.l === l);
    if (!p) round.pools.push((p = { w, l, matches: [], waiting: [] }));
    return p;
  };
  const sorted = [...matches].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  for (const m of sorted) {
    if (m.teams.some((t) => !t.code || t.code === "TBD")) continue;
    for (const t of m.teams) team.set(t.code, pubTeam(t));
    const r0 = get(m.teams[0].code);
    pool(r0.w + r0.l, r0.w, r0.l).matches.push({ id: m.id, state: m.state, teams: m.teams.map((t) => ({ code: t.code, image: t.image, wins: t.wins, outcome: t.outcome })) });
    if (m.state === "completed") for (const t of m.teams) { const x = { ...get(t.code) }; if (t.outcome === "win") x.w++; else x.l++; rec.set(t.code, x); }
    else for (const t of m.teams) busy.add(t.code);
  }
  // Équipes encore en lice dont l'adversaire n'est pas connu : elles attendent dans leur groupe.
  for (const [code, x] of rec) if (x.w < 3 && x.l < 3 && !busy.has(code)) pool(x.w + x.l, x.w, x.l).waiting.push(team.get(code));
  for (const r of rounds) r?.pools.sort((a, b) => b.w - a.w);
  const out = (pred) => [...rec].filter(([, x]) => pred(x)).map(([code, x]) => ({ ...team.get(code), w: x.w, l: x.l })).sort((a, b) => b.w - a.w || a.l - b.l);
  return { tree: rounds.filter(Boolean), qualified: out((x) => x.w >= 3), eliminated: out((x) => x.l >= 3).sort((a, b) => b.w - a.w) };
}

export const winProb = (ra, rb) => 1 / (1 + 10 ** ((rb - ra) / 400));

export function seriesProb(p, bo) {
  if (bo === 3) return p * p * (3 - 2 * p);
  if (bo === 5) return p ** 3 * (10 - 15 * p + 6 * p * p);
  return p;
}

export const slugify = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export const round = (n, d = 1) => (n == null ? null : +n.toFixed(d));

export const pctR = (n, d) => (d ? Math.round((n / d) * 100) : null);

export const isoWeek = (d) => { const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const day = x.getUTCDay() || 7; x.setUTCDate(x.getUTCDate() + 4 - day); const y = new Date(Date.UTC(x.getUTCFullYear(), 0, 1)); return `${x.getUTCFullYear()}-W${Math.ceil(((x - y) / 86400e3 + 1) / 7)}`; };

// Points d'un prono, et le détail (pour les badges).
export function scorePick(p, m, pre, bonus = null) {
  const win = m.teams.find((t) => t.outcome === "win");
  if (!win) return null;
  const lose = m.teams.find((t) => t !== win);
  const score = `${win.wins ?? 0}-${lose.wins ?? 0}`;
  const good = p.winner === win.code, exact = good && !!p.score && p.score === score;
  const b = p.bonus ? bonus : null;
  const fb = !!(b?.fb && p.bonus?.fb && p.bonus.fb === b.fb), long = !!(b?.long && p.bonus?.long && p.bonus.long === b.long);
  // « Contre le modèle » : bon prono alors que le modèle donnait l'autre équipe favorite (≥ 60 %).
  const fav = pre && pre.p !== 0.5 ? (pre.p > 0.5 ? pre.a : pre.b) : null;
  const upset = good && fav && fav !== p.winner && Math.max(pre.p, 1 - pre.p) >= 0.6;
  return { good, exact, fb, long, upset, points: (good ? 1 : 0) + (exact ? 1 : 0) + (fb ? 1 : 0) + (long ? 1 : 0) };
}
