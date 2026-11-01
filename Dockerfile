FROM node:24-alpine
WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server.js ./
COPY lib ./lib
COPY public ./public

RUN mkdir -p public/fonts \
    && cp -r node_modules/@fontsource-variable/archivo public/fonts/archivo \
    && cp -r node_modules/@fontsource-variable/martian-mono public/fonts/martian-mono \
    && cp -r node_modules/@fontsource/anton public/fonts/anton \
    && cp -r node_modules/@fontsource-variable/inter public/fonts/inter

# Polices TTF pour les images de partage (resvg ne lit pas le woff2 des @fontsource).
ADD https://github.com/google/fonts/raw/main/ofl/anton/Anton-Regular.ttf og-fonts/Anton.ttf
ADD https://github.com/google/fonts/raw/main/ofl/inter/Inter%5Bopsz,wght%5D.ttf og-fonts/Inter.ttf

ENV NODE_ENV=production
EXPOSE 3005

# Pas de root dans le conteneur ; data/ et config/ (volumes) appartiennent à l'uid 1000 sur l'hôte.
RUN chown -R node:node /app
USER node
CMD ["node", "server.js"]
