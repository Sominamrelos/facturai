# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
WORKDIR /app
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install -g pnpm@12.21.0

# -------------------- Stage 1: Dependencies & Build --------------------
FROM base AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/web/package.json ./apps/web/package.json
COPY packages/arca/package.json ./packages/arca/package.json
COPY packages/invoicing/package.json ./packages/invoicing/package.json
COPY packages/agent/package.json ./packages/agent/package.json
COPY packages/pdf/package.json ./packages/pdf/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/whatsapp/package.json ./packages/whatsapp/package.json

RUN pnpm install --frozen-lockfile

COPY apps ./apps
COPY packages ./packages

ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

# -------------------- Stage 2: Minimal Production Runner --------------------
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs \
  && mkdir -p /app/.arca-cache /app/apps/web/.data \
  && chown -R nextjs:nodejs /app

COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "apps/web/server.js"]
