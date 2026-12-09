FROM node:22-bookworm-slim AS node

#  Bot dependencies 
FROM node:22-bookworm-slim AS bot-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

#  Portal UI build 
FROM node:22-bookworm-slim AS ui-build
WORKDIR /app/ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci
COPY ui/ ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm prune --omit=dev && npm cache clean --force

#  Runtime 
FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    APP_ENV=stage

RUN apt-get update && apt-get install -y --no-install-recommends psmisc \
 && rm -rf /var/lib/apt/lists/*

# Node runtime for the bot and the UI
COPY --from=node /usr/local/bin/node /usr/local/bin/node

RUN groupadd -g 1000 app && useradd -u 1000 -g app -m -s /bin/bash app

WORKDIR /app

COPY agent/requirements.txt agent/requirements.txt
RUN pip install -r agent/requirements.txt cryptography

COPY --from=bot-deps /app/node_modules node_modules
COPY package.json package-lock.json ./
COPY src src
COPY agent agent
COPY config config
# Seed copy of config/default_<env>.yaml; the bot and the UI edit it, so it lives on a volume
COPY config /opt/seed/config
COPY --from=ui-build /app/ui ui

COPY docker/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

COPY gcp-service-account.json  /app/gcp-service-account.json

RUN printf '#!/bin/sh\n# no-op: the bot is managed by docker-entrypoint.sh\nexit 0\n' > /usr/local/bin/npm \
 && chmod +x /usr/local/bin/npm /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p auth_store media_store message_cache sellers logs \
 && chown -R app:app /app

USER app

EXPOSE 3000 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/health', timeout=4); u.urlopen('http://127.0.0.1:3000/login', timeout=4)" || exit 1


ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
