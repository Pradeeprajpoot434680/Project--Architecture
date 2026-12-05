FROM node:24-alpine

ENV NODE_ENV=production

WORKDIR /app

COPY package*.json ./

RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public

RUN mkdir -p /app/logs && chown -R node:node /app

USER node

EXPOSE 3000 9001

CMD ["node", "src/server.js"]
