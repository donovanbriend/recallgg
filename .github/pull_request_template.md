## Quoi et pourquoi

<!-- Ce qui change pour l'utilisateur, et la raison. -->

## Vérifié

- [ ] `npm test` vert
- [ ] `scripts/flows.sh` (si le front a changé)
- [ ] `SHELL` incrémenté dans `public/sw.js` (si le front a changé)
- [ ] Testé sur mobile / iPhone si ça touche l'interface mobile
- [ ] Format de `data/` changé → version de cache bumpée, migration ou purge prévue

## Après fusion

- [ ] `git switch main && git pull && scripts/deploy.sh`
