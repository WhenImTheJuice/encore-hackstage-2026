FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ffmpeg \
    fonts-dejavu-core \
    fonts-liberation \
    ca-certificates \
    wget \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY tsconfig.json ./
COPY src ./src
COPY fonts ./fonts
COPY assets ./assets

RUN npm run build \
  && npm prune --omit=dev

RUN groupadd --system --gid 1001 ugcworker \
  && useradd --system --uid 1001 --gid ugcworker --create-home ugcworker \
  && chown -R ugcworker:ugcworker /app

USER ugcworker

ENV NODE_ENV=production
ENV UGC_WORKER_PORT=4100

EXPOSE 4100

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.UGC_WORKER_PORT || 4100) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
