# Separate public-shaped synthetic QA image. Never the repository default image.
# From repository root: docker build -f ops/qa-preview/Dockerfile .
FROM node:24-bookworm-slim AS node24
FROM postgis/postgis:17-3.7 AS base
USER root
COPY --from=node24 /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl openssl tini util-linux libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 10001 campusqa \
    && useradd -m -u 10001 -g campusqa -s /usr/sbin/nologin campusqa
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/17/bin

FROM base AS deps
COPY --from=node24 /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=node24 /usr/local/include/node /usr/local/include/node
RUN apt-get update && apt-get install -y --no-install-recommends make g++ python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /tmp/qa-build
COPY package.json package-lock.json ./
RUN npm_config_nodedir=/usr/local npm_config_build_from_source=true \
    node /usr/local/lib/node_modules/npm/bin/npm-cli.js ci --omit=dev --no-audit --no-fund

FROM base AS qa-map-data
WORKDIR /tmp/qa-map-data
COPY ops/qa-preview/prepare-pune-map.sh ./prepare-pune-map.sh
RUN /bin/bash ./prepare-pune-map.sh

FROM base AS qa
WORKDIR /app
# Do not copy the checkout wholesale: no .env files, snapshots or local work.
COPY --from=deps /tmp/qa-build/node_modules /app/node_modules
COPY package.json server.js database.js idempotency.js sms-provider.js places-autocomplete.js index.html campuspool.css campuspool-icon.svg registration-ui.js mobility-ui.js manifest.webmanifest sw.js 404.html 503.html /app/
COPY stage1-otp/*.js /app/stage1-otp/
COPY stage1-otp/migrations/*.sql /app/stage1-otp/migrations/
COPY e2e/registration-test-server.cjs e2e/registration-provider-fixture.cjs /app/e2e/
COPY ops/qa-preview/launch.sh ops/qa-preview/egress-guard.cjs ops/qa-preview/gateway.cjs ops/qa-preview/browser.js ops/qa-preview/boundary.cjs /app/ops/qa-preview/
COPY ops/qa-preview/assets/ /app/ops/qa-preview/assets/
COPY ops/qa-preview/pune-map.js ops/qa-preview/pune-address.js ops/qa-preview/pune-map-notice.txt /app/ops/qa-preview/
COPY --from=qa-map-data /tmp/qa-map-data/output/ /app/ops/qa-preview/assets/pune/
USER campusqa:campusqa
ENV HOME=/home/campusqa \
    PGDATA=/var/lib/postgresql/qa-preview-unused \
    CP_QA_PROFILE=render \
    CP_QA_TEST_ONLY=YES
# Replace postgres-image ENTRYPOINT: this never reads or writes its PGDATA.
# Exact public service metadata and absence of provider/DB vars are verified at boot.
ENTRYPOINT ["/usr/bin/tini", "--", "/bin/bash", "/app/ops/qa-preview/launch.sh"]
