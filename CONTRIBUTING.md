# Contribuer à recall.gg

## Le cycle d'une modification

```sh
cd /root/faille-src
git switch main && git pull                 # partir de main à jour
git switch -c feat/alertes-par-joueur       # une branche par sujet
# … modifications …
npm test                                    # obligatoire
scripts/flows.sh                            # si le front a changé
git add -p && git commit                    # message en français, ce qui change pour l'utilisateur
git push -u origin feat/alertes-par-joueur
```

Puis sur GitHub : **Compare & pull request** → la CI lance `npm test` → relire le diff → **Squash and merge** → supprimer la branche.

Déployer ensuite depuis l'hôte :

```sh
git switch main && git pull
scripts/deploy.sh
```

## Le déploiement n'est pas automatique

Un push sur `main` (ou une fusion de PR) **ne met rien en ligne**. Seul `scripts/deploy.sh`, lancé à la main sur l'hôte Proxmox, déploie.
Il refuse de partir si :

- les tests échouent ;
- on n'est pas sur `main` ;
- il y a des modifications non commitées ;
- `main` local n'est pas identique à `origin/main` (pas poussé, ou pas à jour).

Pour une urgence ou pour tester une branche en prod : `FORCE=1 scripts/deploy.sh` (et `SKIP_TESTS=1` pour sauter les tests).
À éviter : la prod ne correspond alors plus à `main`.

Pourquoi pas de déploiement automatique : le serveur est chez soi (CT100, derrière la box), GitHub ne peut pas le joindre, et le
déploiement passe par `pct` sur l'hôte. Voir la section « Aller plus loin » si on veut l'automatiser.

## Revenir en arrière

```sh
git switch main && git revert <sha>   # crée un commit qui annule, puis PR comme d'habitude
# urgence : redéployer un état précédent sans toucher à main
git switch --detach <sha-qui-marchait> && FORCE=1 scripts/deploy.sh && git switch main
```

`data/` n'est pas versionné : en cas de corruption, restaurer depuis `/root/backups/recall` (`scripts/backup.sh`).

## Réglages GitHub

- Settings → General → Pull Requests : autoriser seulement **Squash merging**, cocher *Automatically delete head branches*.
- **Pas de protection de branche** : sur un dépôt privé, GitHub la réserve aux comptes Pro. Rien n'empêche donc techniquement
  un push direct sur `main` ou la fusion d'une PR rouge : la règle tient par discipline (et `deploy.sh` exige `main` = `origin/main`).

## Aller plus loin (optionnel)

Pour déployer automatiquement après fusion, l'option la plus simple ici : un timer systemd sur l'hôte qui, toutes les 5 min,
fait `git fetch` et lance `scripts/deploy.sh` si `origin/main` a bougé. Pas de port ouvert, pas de runner GitHub à maintenir.
