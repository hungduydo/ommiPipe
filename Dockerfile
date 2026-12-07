# One image, two entry points (ADR-001, ADR-016): api is the default command,
# worker overrides it in docker-compose.yml.

FROM node:22-bookworm-slim AS base
ENV CI=true
RUN npm install --global pnpm@11.0.8 && npm cache clean --force
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm build \
 && pnpm install --frozen-lockfile --prod

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=build --chown=node:node /repo /repo
USER node
EXPOSE 3000
CMD ["node", "--import", "./apps/api/dist/instrument.js", "apps/api/dist/main.js"]
