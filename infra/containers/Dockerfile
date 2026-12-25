FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS source
WORKDIR /app
COPY package.json bun.lock ./
COPY apps ./apps
COPY packages ./packages

FROM source AS tools
RUN bun install --frozen-lockfile
RUN bun --filter @anyko/database generate

FROM tools AS build
RUN bun --filter @anyko/web build

FROM source AS production
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production --chown=bun:bun /app /app
COPY --from=tools --chown=bun:bun /app/packages/database/generated /app/packages/database/generated
USER bun

FROM runtime AS api
ARG ANYKO_RELEASE
LABEL org.opencontainers.image.revision=$ANYKO_RELEASE io.anyko.component=api
WORKDIR /app/apps/api
EXPOSE 3021
CMD ["bun", "src/index.ts"]

FROM runtime AS worker
ARG ANYKO_RELEASE
LABEL org.opencontainers.image.revision=$ANYKO_RELEASE io.anyko.component=worker
WORKDIR /app/apps/worker
EXPOSE 3022
CMD ["bun", "src/index.ts"]

FROM runtime AS web
ARG ANYKO_RELEASE
LABEL org.opencontainers.image.revision=$ANYKO_RELEASE io.anyko.component=web
ENV PORT=3020
COPY --from=build --chown=bun:bun /app/apps/web/.next /app/apps/web/.next
WORKDIR /app/apps/web
EXPOSE 3020
CMD ["bun", "--bun", "next", "start", "--hostname", "0.0.0.0"]

FROM tools AS migrator
ARG ANYKO_RELEASE
LABEL org.opencontainers.image.revision=$ANYKO_RELEASE io.anyko.component=migrator
ENV NODE_ENV=production
COPY scripts/publish-packages.ts scripts/provision-production.ts scripts/smoke-document.ts /app/scripts/
USER bun
WORKDIR /app/packages/database
CMD ["bun", "run", "migrate"]
