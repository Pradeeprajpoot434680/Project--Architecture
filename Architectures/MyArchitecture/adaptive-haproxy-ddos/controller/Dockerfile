FROM node:22-alpine

# The controller shells out to the Docker CLI to read container statistics.
# This requires the host Docker socket to be mounted at /var/run/docker.sock
# (see docker-compose.yml). Socket access is HIGHLY privileged; it is
# acceptable ONLY in an isolated research lab, never with untrusted
# containers. See the README security section.
RUN apk add --no-cache docker-cli

WORKDIR /app
COPY controller.js /app/controller.js

# Run as the non-root 'node' user so files written onto the ./state bind
# mount obey normal host permissions. Access to the Docker socket is granted
# through a supplementary group set in docker-compose.yml (group_add),
# because the socket's GID is host-specific.
USER node

CMD ["node", "controller.js"]
