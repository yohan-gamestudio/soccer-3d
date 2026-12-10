FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY game.html player.html ./
COPY src/ src/
COPY server/ server/
USER node
EXPOSE 3000
CMD ["node", "server/server.js"]
