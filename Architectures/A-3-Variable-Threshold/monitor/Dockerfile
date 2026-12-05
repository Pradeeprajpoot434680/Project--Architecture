FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /monitor
COPY server.js ./server.js
COPY public ./public
USER node
EXPOSE 8080
CMD ["node", "server.js"]
