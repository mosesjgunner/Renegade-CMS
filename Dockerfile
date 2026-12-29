FROM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm ci

FROM node:24-alpine AS production-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
# Do not auto-install optional peer tooling such as Next's Playwright test peer
# or Lexical's TypeScript peer in the operational runtime dependency tree.
RUN npm ci --omit=dev --omit=peer

# npm installs devOptional peer satisfactions (the root devDependencies
# typescript and @playwright/test) even with --omit=dev --omit=peer, because
# production packages peer-depend on them optionally (Lexical, Next). Nothing
# in the runtime imports them; remove the dev/test toolchain explicitly.
RUN rm -rf node_modules/typescript node_modules/@playwright \
    node_modules/playwright node_modules/playwright-core

# Upstream npm esbuild executables embed older Go standard libraries. Keep the
# supported esbuild API/version, but build the shipped executable from its exact
# upstream source with a patched Go toolchain and retain inspectable build info.
FROM golang:1.27.2-alpine AS esbuild-runtime
WORKDIR /src
ADD --checksum=sha256:04cb2d38fb6af093577aa8bf174add7286099b65ef7854480cbbb8ff061cef1f https://codeload.github.com/evanw/esbuild/tar.gz/609683d892977362a0f99026cb74b96263d728a9 /tmp/esbuild.tar.gz
RUN tar -xzf /tmp/esbuild.tar.gz --strip-components=1 -C /src && \
    CGO_ENABLED=0 go build -trimpath -buildvcs=false -o /out/esbuild ./cmd/esbuild && \
    go version -m /out/esbuild > /out/esbuild-build.txt

FROM node:24-alpine AS builder
ARG BUILD_SHA
ENV BUILD_SHA=$BUILD_SHA
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN npm run build:extension-sdk && npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ARG APP_VERSION=0.5.1
ARG BUILD_SHA
LABEL org.opencontainers.image.version=$APP_VERSION \
	org.opencontainers.image.revision=$BUILD_SHA
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
ENV APP_VERSION=$APP_VERSION BUILD_SHA=$BUILD_SHA
# npm is an operational CLI in this image. Patch its bundled compatible leaves
# without re-resolving npm's private development/test dependency graph.
RUN npm install --global npm@12.2.0 && \
    npm install --prefix /opt/npm-patches --ignore-scripts --no-audit --no-fund --save-exact brace-expansion@5.0.12 undici@6.28.1 && \
    rm -rf /usr/local/lib/node_modules/npm/node_modules/brace-expansion /usr/local/lib/node_modules/npm/node_modules/undici && \
    cp -a /opt/npm-patches/node_modules/brace-expansion /usr/local/lib/node_modules/npm/node_modules/brace-expansion && \
    cp -a /opt/npm-patches/node_modules/undici /usr/local/lib/node_modules/npm/node_modules/undici && \
    rm -rf /opt/npm-patches
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
# The operations backup task executes PostgreSQL 17 clients and GNU tar inside
# the production worker, not on the Compose host or in the database container.
RUN apk add --no-cache ffmpeg poppler-utils postgresql17-client tar
RUN mkdir -p /app/media /app/backups /tmp/renegade-worker && chown -R nextjs:nodejs /app /tmp/renegade-worker
# The web server uses Next's standalone output. Payload's migration and worker
# CLIs require runtime dependencies (including tsx for the worker), but NOT
# build or test harnesses (such as vitest, tinypool, eslint, playwright).
# Production node_modules are isolated via a dedicated --omit=dev stage.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./standalone
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./standalone/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./standalone/public
# Source-based worker/CLI imports use the same approved font receipt as the web bundle.
COPY --from=builder --chown=nextjs:nodejs /app/public/fonts/licenses ./public/fonts/licenses
COPY --from=production-dependencies --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/package.json /app/package-lock.json ./
COPY --from=builder --chown=nextjs:nodejs /app/build-provenance.json ./
COPY --from=builder --chown=nextjs:nodejs /app/next.config.ts /app/tsconfig.json ./
COPY --from=builder --chown=nextjs:nodejs /app/src ./src
# Extension discovery in the source-based CLI imports the archive inspector;
# package workers link to this SDK's built entry point. Ship both, without
# installing the authoring/test toolchain in production.
COPY --from=builder --chown=nextjs:nodejs /app/packages/extension-sdk/src ./packages/extension-sdk/src
COPY --from=builder --chown=nextjs:nodejs /app/packages/extension-sdk/package.json ./packages/extension-sdk/package.json
COPY --from=builder --chown=nextjs:nodejs /app/packages/extension-sdk/dist ./packages/extension-sdk/dist
COPY --from=builder --chown=nextjs:nodejs /app/scripts/install-bundled-ffmpeg.mjs ./scripts/install-bundled-ffmpeg.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scripts/ffmpeg-bundle.json ./scripts/ffmpeg-bundle.json
COPY --from=builder --chown=nextjs:nodejs /app/docker ./docker
COPY --from=builder --chown=nextjs:nodejs /app/theme-packages ./theme-packages
COPY --from=esbuild-runtime /out/esbuild /tmp/runtime-esbuild
COPY --from=esbuild-runtime /out/esbuild-build.txt ./esbuild-build.txt
RUN node docker/install-runtime-esbuild.mjs && rm /tmp/runtime-esbuild
USER nextjs
EXPOSE 3000
CMD ["node", "standalone/server.js"]

# Optional target used by the media-heavy worker for text rendering.
FROM runner AS media-heavy
USER root
RUN apk add --no-cache font-dejavu
USER nextjs
