FROM node:22-alpine

# No extra npm dependencies: the application only uses Node.js built-in modules.
WORKDIR /app
COPY server.js /app/server.js

EXPOSE 3000

CMD ["node", "server.js"]
