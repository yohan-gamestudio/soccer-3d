FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM nginx:alpine
WORKDIR /usr/share/nginx/html
COPY game.html index.html
COPY game.html player.html ./
COPY src/ src/
COPY --from=deps /app/node_modules/three/build/three.module.js node_modules/three/build/three.module.js
COPY --from=deps /app/node_modules/three/examples/jsm/controls/ node_modules/three/examples/jsm/controls/
EXPOSE 80
