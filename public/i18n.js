// recall.gg — version anglaise. Le front est écrit en français ; en anglais, ce dictionnaire traduit
// les textes affichés (nœuds texte + title / placeholder / aria-label) au fil des rendus.
// Les dates passent par Intl avec la locale choisie (voir LOCALE dans app.js).
(function () {
  var lang = "fr";
  try { lang = JSON.parse(localStorage.getItem("faille:lang")) || (navigator.language || "fr").slice(0, 2); } catch (e) {}
  if (lang !== "en") lang = "fr";
  window.__lang = lang;
  document.documentElement.lang = lang;
  window.__setLang = function (l) { try { localStorage.setItem("faille:lang", JSON.stringify(l)); } catch (e) {} location.reload(); };
  if (lang === "fr") return;

  var D = {
    "À venir": "Upcoming", "Résultats": "Results", "Classements": "Standings", "Équipes": "Teams", "Mes équipes": "My teams",
    "Seulement les équipes suivies": "Only followed teams", "Sans spoil": "No spoilers", "Masquer scores et vainqueurs": "Hide scores and winners",
    "Pronos": "Predictions", "Pronostics": "Predictions", "Pronostiquer entre amis": "Predict with friends", "Comparer": "Compare", "Comparateur": "Comparator",
    "Deux joueurs ou deux équipes": "Two players or two teams", "Rechercher": "Search", "Équipes, joueurs, champions": "Teams, players, champions",
    "Thème": "Theme", "Automatique": "Automatic", "Clair": "Light", "Sombre": "Dark", "Alertes": "Alerts", "Notifs quand tes équipes jouent": "Notifications when your teams play",
    "Agenda": "Calendar", "Google Agenda, Apple Calendrier": "Google Calendar, Apple Calendar", "Aller au contenu": "Skip to content",
    "Chargement du calendrier…": "Loading schedule…", "Chargement…": "Loading…", "Fermer": "Close", "Partager": "Share", "Copier": "Copy", "Copié": "Copied",
    "Aujourd'hui": "Today", "Demain": "Tomorrow", "Hier": "Yesterday", "Toutes": "All", "Toutes les ligues": "All leagues", "Toutes les dates": "All dates", "Aucun match ce week-end": "No match this weekend", "Les prochains matchs sont dans le calendrier complet.": "The next matches are in the full schedule.", "Voir toutes les dates": "See all dates", "Match serré : 50-50": "Close match: 50-50", "Tous": "All", "Tout": "All", "Ce week-end": "This weekend",
    "À ne pas manquer": "Don't miss", "En direct": "Live", "Live": "Live", "Terminé": "Finished", "contre": "vs", "vs": "vs", "Serré": "Close",
    "Face-à-face": "Head-to-head", "Face-à-face ›": "Head-to-head ›", "Face-à-face sur 12 mois": "Head-to-head (12 months)", "Première rencontre depuis un an": "First meeting in a year",
    "forme": "form", "Revoir les games": "Rewatch games", "Moments clés": "Key moments", "Centre du match": "Match center", "Centre du match ›": "Match center ›",
    "Stats de la game masquées (Sans spoil)": "Game stats hidden (no spoilers)", "Stats de la game en attente…": "Waiting for game stats…",
    "Prochain match": "Next match", "Ton équipe joue": "Your team plays", "La semaine": "This week", "Tes équipes": "Your teams", "Surprises": "Upsets", "Jusqu'au bout": "Went the distance",
    "Pas de grosse surprise.": "No big upset.", "Aucune série allée au bout.": "No series went the distance.", "Pas de match cette semaine.": "No match this week.",
    "Aucun match programmé": "No match scheduled", "Aucun résultat récent": "No recent result", "Afficher toutes les ligues": "Show all leagues",
    "Diffusion prévue": "Scheduled on", "En direct sur": "Live on", "Plus": "More", "Game suivante": "Next game", "Aucune VOD publiée pour ce match.": "No VOD published for this match.",
    "VOD pas encore disponible": "VOD not available yet", "Écart de golds": "Gold difference", "Fil du match": "Match feed", "kills": "kills", "Voir": "Watch",
    "Bans et ordre des picks pas (encore) disponibles pour cette game.": "Bans and pick order not available (yet) for this game.",
    // classements & stats
    "Classement": "Standings", "Joueurs": "Players", "Champions": "Champions", "Synergies": "Synergies", "Draft": "Draft", "Records": "Records", "Mondial": "World",
    "Chargement du classement…": "Loading standings…", "Classement indisponible": "Standings unavailable", "Classement masqué": "Standings hidden",
    "Afficher quand même": "Show anyway", "Affiches pas encore connues.": "Matchups not known yet.", "Qualifiée": "Qualified", "Éliminée": "Eliminated",
    "Qualifiées": "Qualified", "Éliminées": "Eliminated", "Bilan": "Record", "Et si… simulation de fin de saison": "What if… season simulation", "tout remettre au modèle": "reset to the model",
    "Chargement des joueurs…": "Loading players…", "Trier par": "Sort by", "Games": "Games", "Victoires": "Wins", "Défaites": "Losses", "Participation": "Kill participation",
    "Part des dégâts": "Damage share", "Gold / min": "Gold / min", "Wards / min": "Wards / min", "Kills / game": "Kills / game", "Morts / game": "Deaths / game",
    "Drakes / game": "Drakes / game", "Nashors / game": "Barons / game", "Tours / game": "Towers / game", "Durée moyenne": "Average length",
    "Premier sang": "First blood", "Première tour": "First tower", "Premier drake": "First drake", "Gold @15 (écart)": "Gold @15 (diff)", "CS @15 (écart)": "CS @15 (diff)",
    "Écart de gold à 15 min": "Gold diff at 15 min", "Écart de CS à 15 min": "CS diff at 15 min", "Dégâts": "Damage", "Particip.": "KP", "Côté bleu": "Blue side",
    "Ce qui fait gagner": "What wins games", "Durée des games": "Game length", "Drakes tués": "Drakes taken", "Records d'une game": "Single-game records", "minutes": "minutes",
    "Le plus de kills": "Most kills", "Meilleure ligne sans mourir": "Best deathless line", "Le plus de CS par minute": "Most CS per minute", "Plus grosse part des dégâts": "Biggest damage share",
    "Plus grosse avance en lane à 15 min": "Biggest lane lead at 15 min", "Plus gros comebacks": "Biggest comebacks", "Games les plus sanglantes": "Bloodiest games",
    "Games les plus longues": "Longest games", "Games les plus courtes": "Shortest games", "Popularité et victoires": "Popularity and wins",
    "Ordre de draft": "Draft order", "taux de victoire": "win rate", "Premiers picks": "First picks", "champions pris en tout premier": "champions picked first",
    "Aveugle ou en contre, champion par champion": "Blind or counter, champion by champion", "Poste": "Role", "À l'aveugle": "Blind", "En contre": "Counter",
    "Équipe au 1er pick": "First-pick team", "Pick à l'aveugle": "Blind pick", "Pick en contre": "Counter pick",
    "Le modèle est-il fiable ?": "Is the model reliable?", "Bons favoris, semaine par semaine": "Correct favourites, week by week", "Profils superposés": "Overlaid profiles",
    "Champions en commun": "Champions in common", "Champions favoris": "Favourite champions", "Profil de jeu": "Play profile", "Forme": "Form", "Elo du modèle": "Model Elo",
    "Courbe d'or moyenne": "Average gold curve", "victoires": "wins", "défaites": "losses", "moyenne": "average", "Victoires par côté": "Wins by side",
    "Champions par poste": "Champions by role", "Champions les plus joués": "Most played champions", "Carrière": "Career", "Parcours": "Career path", "Titres": "Titles",
    "Effectif": "Roster", "Derniers résultats": "Recent results", "Prochains matchs": "Upcoming matches", "Dernières games": "Recent games", "Par ligue": "By league",
    "Ses joueurs": "Its players", "Duels en lane": "Lane matchups", "Objets les plus construits": "Most built items", "Popularité": "Popularity",
    "Victoires selon la durée": "Wins by game length", "Retour": "Back", "Changer": "Change", "changer": "change", "Introuvable": "Not found", "Introuvable.": "Not found.",
    "Joueurs ": "Players", "Top": "Top", "Jungle": "Jungle", "Mid": "Mid", "ADC": "ADC", "Support": "Support",
    // pronos & alertes
    "À pronostiquer": "To predict", "Pronos des derniers matchs": "Recent predictions", "Inviter": "Invite", "inviter": "invite", "quitter": "leave", "Créer": "Create", "Rejoindre": "Join",
    "Entrer": "Enter", "Code oublié ?": "Forgot code?", "Code oublié": "Forgot code", "← retour": "← back", "code de secours": "recovery code", "Connecté :": "Signed in:",
    "Général": "Global", "+ Créer ou rejoindre une ligue privée": "+ Create or join a private league", "Durée game 1": "Game 1 length", "Bonus game 1 · 1er sang": "Game 1 bonus · first blood",
    "− de 30 min": "under 30 min", "+ de 30 min": "over 30 min", "Aucun match dans les 7 prochains jours.": "No match in the next 7 days.",
    "Masqué en mode Sans spoil.": "Hidden in no-spoiler mode.", "Le classement apparaîtra après les premiers matchs pronostiqués.": "Standings appear after the first predicted matches.",
    "Équipes suivies": "Followed teams", "Ligues entières": "Whole leagues", "Quand ?": "When?", "Envoyer un test": "Send a test", "Couper les alertes": "Turn off alerts", "Activer les alertes": "Turn on alerts",
    "15 min avant le match": "15 min before the match", "Début de chaque game": "Start of each game", "Fin du match et score": "End of match and score",
    "Rappel de prono 1 h avant": "Prediction reminder 1 h before", "Récap du lundi": "Monday recap", "Pseudo": "Nickname", "Code": "PIN",
    // recherche
    "Tape au moins 2 lettres.": "Type at least 2 letters.", "Recherche…": "Searching…", "Équipe": "Team", "Joueur": "Player", "Champion": "Champion",
    "Stats en compétition": "Competitive stats", "Équipe, joueur, champion…": "Team, player, champion…", "Chercher une équipe ou un joueur": "Search a team or player",
    "Heures affichées dans ton fuseau · données lolesports.com": "Times shown in your time zone · data from lolesports.com",
    "Pas de match aujourd'hui.": "No match today.", "Langue": "Language", "Français": "French", "À déf.": "TBD", "Prochain match —": "Next match —", "Ton équipe joue —": "Your team plays —",
    "Mes ligues": "My leagues", "Choisir les ligues affichées": "Choose displayed leagues", "Choisis tes ligues": "Choose your leagues",
    "Internationales": "International", "Ligues majeures": "Major leagues", "Ligues régionales et académies": "Regional leagues and academies", "Tout cocher": "Select all",
    "Le calendrier, les résultats et les alertes ne montreront que celles-ci (plus les matchs de tes équipes suivies). Modifiable à tout moment depuis le menu.": "Schedule, results and alerts will only show these (plus your followed teams' matches). Change it anytime from the menu.",
    "QUARTS DE FINALE": "QUARTERFINALS", "Quarts de finale": "Quarterfinals", "Demi-finales": "Semifinals", "Finale": "Final", "Système suisse": "Swiss stage", "Saison régulière": "Regular season",
  };
  var P = [
    [/^dans (\d+) j (\d+) h$/, "in $1d $2h"], [/^dans (\d+) h (\d+)$/, "in $1h $2"], [/^dans (\d+):(\d+)$/, "in $1:$2"], [/^dans (\d+) min$/, "in $1 min"], [/^imminent$/, "starting"],
    [/^(\d+) en direct$/, "$1 live"], [/^(\d+) matchs? à venir$/, "$1 upcoming"], [/^Tous les matchs sont joués$/, "All matches played"],
[/^À jour · (.*)$/, "Up to date · $1"], [/^(\d+) games? analysées?\.$/, "$1 games analysed."],
    [/^il y a (\d+) (s|min|h|j)$/, function (m, n, u) { return n + " " + ({ s: "s", min: "min", h: "h", j: "d" })[u] + " ago"; }],
    [/^(Aujourd'hui|Demain|Hier) — (.*)$/, function (m, d, r) { return { "Aujourd'hui": "Today", Demain: "Tomorrow", Hier: "Yesterday" }[d] + " — " + r; }],
    [/^modèle (.*)$/, "model $1"], [/^Match serré · (.*) favori à (\d+) %$/, "Close match · $1 favoured at $2%"], [/^(.*) favori à (\d+) %$/, "$1 favoured at $2%"], [/^((?:.* · )?)Semaine (\d+)$/, "$1Week $2"],
    [/^Pas de match aujourd'hui · prochain (.*) à (.*)\.$/, function (m, d, h) { return "No match today · next " + (d === "demain" ? "tomorrow" : d) + " at " + h + "."; }],
    [/^Enregistrer \((\d+)\)$/, "Save ($1)"], [/^(.*) · BO(\d)$/, "$1 · BO$2"],
    [/^Rechercher \((⌘K|Ctrl K)\)$/, "Search ($1)"],
    [/^Game (\d+)$/, "Game $1"], [/^(\d+) games?$/, "$1 games"], [/^Thème : (.*)$/, "Theme: $1"],
  ];
  var WEEK = { lundi: "Monday", mardi: "Tuesday", mercredi: "Wednesday", jeudi: "Thursday", vendredi: "Friday", samedi: "Saturday", dimanche: "Sunday" };
  function tr(t) {
    var k = t.trim();
    if (!k || k.length > 160) return null;
    if (D[k] != null) return t.replace(k, D[k]);
    for (var i = 0; i < P.length; i++) if (P[i][0].test(k)) return t.replace(k, k.replace(P[i][0], P[i][1]));
    if (WEEK[k.toLowerCase()]) return t.replace(k, WEEK[k.toLowerCase()]);
    return null;
  }
  var ATTRS = ["title", "placeholder", "aria-label"];
  function walk(root) {
    if (root.nodeType === 3) { var x = tr(root.nodeValue); if (x != null && x !== root.nodeValue) root.nodeValue = x; return; }
    if (root.nodeType !== 1 || root.tagName === "SCRIPT" || root.tagName === "STYLE") return;
    for (var a = 0; a < ATTRS.length; a++) { var v = root.getAttribute(ATTRS[a]); if (v) { var y = tr(v); if (y != null && y !== v) root.setAttribute(ATTRS[a], y); } }
    for (var c = root.firstChild; c; c = c.nextSibling) walk(c);
  }
  var busy = false;
  var mo = new MutationObserver(function (list) {
    if (busy) return; busy = true;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.type === "characterData") walk(m.target);
      else for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
    }
    busy = false;
  });
  document.addEventListener("DOMContentLoaded", function () {
    walk(document.body);
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    document.title = "recall.gg — LoL esports schedule";
  });
})();
