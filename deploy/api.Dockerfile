# The one place that sets the exact Node version. CI reads it from this line, and Dependabot updates it.
FROM node:26.15.1-bookworm-slim AS base
WORKDIR /app

FROM base AS dependencies
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Installs the pnpm version that package.json names.
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
RUN pnpm install --frozen-lockfile

FROM dependencies AS build
COPY tsconfig.json tsconfig.build.json ./
COPY apps/api/src ./apps/api/src
COPY apps/web/index.html apps/web/tsconfig.json apps/web/vite.config.ts ./apps/web/
COPY apps/web/public ./apps/web/public
COPY apps/web/src ./apps/web/src
COPY packages/shared/openapi.json ./packages/shared/openapi.json
COPY packages/shared/src ./packages/shared/src
RUN pnpm exec tsc -p tsconfig.build.json && pnpm build

FROM dependencies AS production-dependencies
RUN pnpm install --prod --frozen-lockfile

FROM base AS runtime
ENV NODE_ENV=production WEB_ROOT=/app/apps/web/dist DATABASE_PATH=/data/household.sqlite LISTEN_HOST=0.0.0.0
RUN mkdir /data && chown node:node /data && chmod 700 /data
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=production-dependencies /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/compiled/apps/api/src ./apps/api/src
COPY --from=build /app/compiled/packages/shared ./packages/shared
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/apps/web/dist ./apps/web/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/src/main.js"]
