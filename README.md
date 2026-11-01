# recall.gg

Calendrier, résultats, stats et pronos de l'esport League of Legends. Données : API lolesports (calendrier, direct, livestats) et Leaguepedia (carrières, drafts).
En ligne sur https://recall.miraki.fr — conteneur `faille` sur CT100 (`/opt/faille`, port 3005).

Règles et workflow (branches, PR, déploiement) : `CONTRIBUTING.md` et `CLAUDE.md`.

## Organisation

- `server.js` — point d'entrée : charge les modules, sert `public/`, lance les tâches de fond.
- `lib/` — un module par domaine : `config` (état partagé, fichiers, journal), `http` (Express et middlewares), `api` (lolesports), `games` (livestats, crawl), `enrich`, `elo`, `pronos`, `push`, `streams`, `routes`, `profiles`, `wiki`, `live`, `stats`, `og` (images de partage), `pure` (fonctions pures testées).
  `config.js` et `http.js` n'importent aucun autre module local : ce sont les seuls que les autres utilisent dès leur chargement.
- `public/app.js` — point d'entrée du front ; `public/js/` un module par vue. L'état d'interface réaffecté entre modules vit dans l'objet `ui` (`js/core.js`).
- `public/i18n.js` — version anglaise (dictionnaire appliqué au rendu), `public/theme.js` — thème clair/sombre.
- `config/` — réglages modifiables sans rebuild (`team-leagues.json`…), jamais écrasés au déploiement.
- `data/` — données (hors git). Pronos, abonnés push, clés VAPID et games sont sauvegardés par `scripts/backup.sh`.

## Commandes

```sh
npm test                 # 70 tests (node:test) : le vrai serveur sans réseau (pronos, alertes, pauses, Elo, wiki, API, sécurité) + le front
scripts/flows.sh         # 18 scénarios cliqués (pronos, ligues, thème, langue, recherche, alertes) contre un serveur jetable — jamais la prod
scripts/e2e.sh           # test de bout en bout dans un Chrome headless sur CT100 (BASE=… pour viser un autre serveur)
scripts/deploy.sh        # lance npm test (annule si échec), déploie les fichiers suivis par git sur CT100, attend /healthz
scripts/backup.sh        # sauvegarde data/ et config/ dans /root/backups/recall (14 gardées)
PORT=3999 node server.js # serveur local (avec une copie de data/, push.json vidé)
```

Variables d'environnement (`/opt/faille/.env`) : `ALERT_WEBHOOK` (alerte Discord après 3 échecs d'une tâche), `LEAGUES`, `IMG_MAX_MB`, `LOLESPORTS_API_KEY`.
État des tâches : https://recall.miraki.fr/status

## Choix techniques

- **Pas de base de données.** Les données utilisateur font quelques Ko (pronos, abonnés push) et games.json ~7 Mo ; tout est en mémoire,
  écrit atomiquement (fichier temporaire + rename), et sauvegardé par un simple tar. SQLite n'apporterait rien de mesurable à cette échelle :
  à reconsidérer si les pronos dépassent quelques milliers de joueurs ou si games.json devient trop lourd à réécrire.
- **Pas de framework front ni de build** : modules ES servis tels quels, préchargés par `<link rel="modulepreload">`.
- Après un changement du front, incrémenter `SHELL` dans `public/sw.js`.
