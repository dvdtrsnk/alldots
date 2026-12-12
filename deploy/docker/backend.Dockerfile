# The one backend image: every service of backend/services and the migration, seed and
# tenancy CLIs of @alldots/data, built from a `git archive` of backend/, shared/ and deploy/
# (deploy/docker/host/alldots-deploy builds it on the host). The service a container runs is
# its compose `command`.
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm CI=true
RUN corepack enable
WORKDIR /src
COPY shared ./shared
COPY backend ./backend
WORKDIR /src/backend
RUN pnpm install --frozen-lockfile && pnpm -r run build

FROM node:22-bookworm-slim
# ffmpeg: alldots-transcribe normalizes recordings with it.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /src /app
WORKDIR /app/backend
ENV NODE_ENV=production
RUN node scripts/check-native-entrypoints.mjs
