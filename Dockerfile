FROM oven/bun:1 AS base
WORKDIR /app

FROM base AS install
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM base
COPY --from=install /app/node_modules node_modules
COPY index.ts tsconfig.json package.json ./

ENTRYPOINT ["bun", "run", "index.ts"]
