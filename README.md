# recall.gg

**Calendrier, résultats, stats et pronostics de l'esport League of Legends**, en français et en anglais.
En ligne : **https://recall.miraki.fr**

<p align="center">
  <img src="docs/desktop.png" alt="recall.gg sur ordinateur : prochain match LEC avec forme, face-à-face et probabilité du modèle Elo" width="70%">
  &nbsp;
  <img src="docs/mobile.png" alt="recall.gg sur mobile, navigation par barre d'onglets" width="22%">
</p>

## Fonctionnalités

- **Calendrier et résultats** des ligues suivies, avec le direct (score, or, kills) tiré du flux livestats.
- **Mode sans spoil** : scores masqués partout, y compris dans les notifications et les images de partage.
- **Prédictions** : un modèle Elo maison donne une probabilité pour chaque match, avec la forme récente et le face-à-face.
- **Pronostics entre amis** : sans compte, avec un pseudo et un code PIN haché (scrypt), des liens de partage signés (HMAC) et une image Open Graph générée côté serveur.
- **Pages équipe et joueur** : classements, carrières et drafts (Leaguepedia), graphiques, comparaison de joueurs, statistiques par champion.
- **Alertes push** (Web Push/VAPID) pour les équipes suivies, **multistream** Twitch et YouTube, VOD.
- **PWA installable**, thème clair et sombre, interface FR/EN, navigation au clavier (`Ctrl K`) et attention portée à l'accessibilité.

## Stack et choix techniques

| | |
|---|---|
| Back | Node.js 24, Express, ES modules ; `sharp` et `resvg` pour les images de partage |
| Front | JavaScript sans framework ni build : modules ES servis tels quels, préchargés par `modulepreload` |
| Données | API lolesports (calendrier, direct, livestats) et Leaguepedia (carrières, drafts), avec cache disque |
| Tests | `node:test` (70 tests) et scénarios Puppeteer ; CI GitHub Actions |
| Déploiement | Docker Compose sur un homelab Proxmox, derrière un reverse proxy |

Quelques choix assumés :

- **Pas de base de données.** Les données utilisateur font quelques Ko et `games.json` environ 7 Mo. Tout tient en mémoire, chaque écriture est atomique (fichier temporaire puis `rename`) et la sauvegarde se fait avec un simple `tar`. SQLite deviendrait utile au-delà de quelques milliers de joueurs de pronos.
- **Pas de framework front.** Environ 7 700 lignes de JS découpées en un module par vue. L'état partagé est explicite (objet `ui`) et rien n'est exposé en global.
- **Sécurité** : CSP stricte (aucun JS inline), PIN hachés avec un limiteur d'essais, liens de partage signés, Leaguepedia interrogé à 1 requête / 1,5 s au plus.
- **Observabilité** : `/healthz` (utilisé par le healthcheck Docker), page `/status` qui détaille les tâches de fond, alerte Discord après 3 échecs consécutifs.

## Organisation du code

```
server.js        point d'entrée : charge les modules, sert public/, lance les tâches de fond
lib/             un module par domaine : api (lolesports), games (livestats), elo, pronos, push,
                 streams, wiki (Leaguepedia), stats, og (images de partage), pure (fonctions pures testées)…
public/app.js    point d'entrée du front ; public/js/ contient un module par vue
public/sw.js     service worker (PWA, cache du shell)
config/          réglages modifiables sans rebuild
test/            tests unitaires, vrai serveur sans réseau (harness.js), scénarios navigateur
```

`lib/config.js` et `lib/http.js` n'importent aucun autre module local, ce qui évite les cycles au chargement.

## Lancer en local

```sh
npm ci
npm test                  # 70 tests : pronos, alertes, Elo, wiki, API, sécurité, front
PORT=3999 node server.js  # http://localhost:3999 ; data/ se remplit au premier lancement
```

Variables d'environnement facultatives : `LEAGUES` (ligues suivies), `ALERT_WEBHOOK` (Discord), `IMG_MAX_MB`, `LOLESPORTS_API_KEY`.

Le workflow (branches, PR, déploiement) est décrit dans [`CONTRIBUTING.md`](CONTRIBUTING.md), et les règles du dépôt, pour les humains comme pour les agents IA, dans [`CLAUDE.md`](CLAUDE.md).

---

Projet personnel, non affilié à Riot Games. League of Legends et LoL Esports sont des marques de Riot Games, Inc.
