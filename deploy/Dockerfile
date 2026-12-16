# syntax=docker/dockerfile:1
# Backfire in a container. Build it from the workspace root:
#
#   docker build -f deploy/Dockerfile -t backfire .      (or: npm run docker)
#
# Run it on Linux sharing the computer's network, so it behaves exactly like the program run
# directly (the host's own browser counts as "this computer", cameras need no extra mapping):
#
#   docker run -d --name backfire --restart unless-stopped --network host -v backfire-data:/data backfire
#
# Or with mapped ports (Docker Desktop on Mac/Windows). Map the same number for TCP (the web page)
# and UDP (cameras), on both sides; the host then opens https://localhost:30000 and enters the
# setup code from `docker logs backfire`:
#
#   docker run -d --name backfire -p 30000:30000/tcp -p 30000:30000/udp -v backfire-data:/data backfire
#
# Another port: add --port N after the image name (and map N for TCP and UDP).
# Everything the server keeps (settings, tables, imported playsets) is in /data. The image holds
# no cards: they come only from PDFs the host imports.

FROM node:22-bookworm-slim AS build
# mediasoup downloads a ready video worker; these let it build one if the download fails.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY package.json package-lock.json tsconfig.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/table/package.json packages/table/
COPY packages/pdf-import/package.json packages/pdf-import/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx tsx scripts/release.ts --no-archive

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /src/dist/backfire ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 30000/tcp 30000/udp
ENTRYPOINT ["node", "main.js", "--data", "/data"]
