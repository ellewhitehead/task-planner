FROM node:26.15.1-bookworm-slim AS dependencies
WORKDIR /app
ENV CI=true
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@12.31.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
RUN pnpm install --frozen-lockfile

FROM dependencies AS build
COPY tsconfig.json tsconfig.build.json ./
COPY apps/api/src ./apps/api/src
COPY apps/web ./apps/web
COPY packages/shared ./packages/shared
RUN pnpm exec tsc -p tsconfig.build.json && pnpm build

FROM dependencies AS production-dependencies
RUN pnpm install --prod --frozen-lockfile

FROM node:26.15.1-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production WEB_ROOT=/app/apps/web/dist DATABASE_PATH=/data/household.sqlite BACKUP_DIRECTORY=/backups LISTEN_HOST=0.0.0.0
RUN mkdir -p /data /backups && chown node:node /data /backups && chmod 700 /data /backups
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=production-dependencies /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/compiled/apps/api/src ./apps/api/src
COPY --from=build /app/compiled/packages/shared/openapi.json ./packages/shared/openapi.json
COPY --from=build /app/apps/web/dist ./apps/web/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/src/main.js"]
