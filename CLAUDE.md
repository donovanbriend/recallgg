# recall.gg — règles du dépôt

Lire d'abord `README.md` (organisation, commandes, choix techniques) et `CONTRIBUTING.md` (branches, PR, déploiement).
Ces règles valent pour tout le monde : humains et agents.

## Workflow git

- **Jamais de commit direct sur `main`.** Une branche par sujet, nommée `type/sujet-court` :
  `feat/…` (fonction), `fix/…` (bug), `perf/…`, `refactor/…`, `test/…`, `chore/…` (outillage, docs).
- Une branche = un sujet relisible. Si un deuxième sujet apparaît, nouvelle branche.
- Messages de commit en français, à l'impératif ou en résumé de ce qui change pour l'utilisateur
  (`Classements : tri par présence`, `Corrige le premier sang côté rouge`). Le « pourquoi » dans le corps si ce n'est pas évident.
- Avant d'ouvrir la PR : `npm test` vert, et `scripts/flows.sh` si le front a changé.
- Fusion dans `main` par PR (squash). **Toute fusion dans `main` est suivie immédiatement d'un déploiement** :
  `git switch main && git pull && scripts/deploy.sh`. Rien n'est automatique, mais `main` = la prod, toujours.
  Une PR qu'on ne veut pas encore mettre en ligne ne se fusionne pas.
- Ne jamais `push --force` sur `main`, ne jamais réécrire un historique déjà poussé.

## Invariants à ne pas casser

- **Front modifié → incrémenter `SHELL` dans `public/sw.js`**, sinon les PWA installées gardent l'ancien shell.
- **Design system** : règles et jetons en tête de `public/app.css` (une forme par fonction, échelles de tailles et d'espacements, rouge réservé au direct). Icônes : Phosphor, dans `public/js/icons.js` et `index.html`. Un test refuse une taille de texte hors échelle.
- **CSP stricte** : pas de JS inline (`onclick=`, `onerror=`, `<script>` sans `src`). Écouteurs dans `public/js/`.
- `lib/config.js` et `lib/http.js` n'importent **aucun** module local (ce sont les seules feuilles utilisées au chargement).
- L'état d'interface partagé entre modules du front vit dans `ui` (`public/js/core.js`) ; `app.js` n'expose rien en global.
- Dans le gros gestionnaire de clics, ne pas nommer une variable locale comme une fonction importée (`go`, `load`…) : TDZ.
- `config/` est édité en place sur le serveur et **jamais écrasé** au déploiement : un nouveau fichier de config doit avoir une valeur par défaut sensée dans le dépôt.
- `data/` est hors git. Toute écriture passe par l'écriture atomique existante (temporaire + rename), jamais `writeFileSync` direct sur le fichier final.
- Format de fichier de `data/` modifié → bumper la version correspondante (`TIMELINE_VERSION`, `ENRICH_VERSION`…) plutôt que casser les caches existants.
- `docker-compose.yml` : garder l'alias réseau `recall` (le proxy NPM vise `recall:3005`).
- Le conteneur tourne en `node` (uid 1000) : tout dossier recréé dans `/opt/faille/data` ou `config` doit être `chown 1000:1000`.
- Les images de partage (`/og/…`) et les notifications ne montrent **jamais** de score (mode Sans spoil).
- Pas de nouvelle dépendance sans raison forte : pas de framework front, pas de build, pas de base de données (voir README).

## Sources de données

- lolesports : clé publique du front (`LOLESPORTS_API_KEY`), usage accepté par le propriétaire du projet.
- Leaguepedia : `action=parse` uniquement, file d'attente 1 req / 1,5 s, cache disque. **Pas de `cargoquery`** (limité en anonyme).
- Ne pas contourner le refus de hotlink du CDN du wiki (`static.wikia.nocookie.net`) : logos lolesports ou initiales.
- Le flux livestats ne renvoie rien pour un horodatage futur : toujours borner à `now − 60 s`.

## Tests

- `npm test` : unitaires + vrai serveur sans réseau (`test/harness.js`). Toute correction de bug ajoute un test qui échouait avant.
- `scripts/flows.sh` : scénarios cliqués contre `test/flows-server.js`. **Jamais contre la prod.**
- `scripts/e2e.sh` : lecture seule sur un serveur réel ; ne crée ni prono ni abonnement push en prod.
- La CI GitHub (`.github/workflows/ci.yml`) relance `npm test` sur chaque PR : une PR rouge ne se fusionne pas (bloqué par la protection de branche sur `main`).

## Serveur

- CT100 a un disque de 20 Go : `deploy.sh` purge le cache docker ; après tout build manuel, `docker builder prune -af`.
- Sauvegarde avant toute manipulation de `data/` en prod : `scripts/backup.sh`.
- Santé : `/healthz` (503 si calendrier > 15 min), détail des tâches : `/status`.
