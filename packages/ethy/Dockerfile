# Build context: ethereumjs-monorepo root (not packages/ethy alone).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY config ./config
COPY tsconfig.json tsconfig.prod.cjs.json tsconfig.prod.esm.json ./
RUN npm ci && npm run build -w @ethereumjs/ethy

FROM node:22-slim AS run
WORKDIR /app
COPY --from=build /app /app
USER node
VOLUME ["/data"]
EXPOSE 8545
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8545/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/app/packages/ethy/bin/ethy.mjs"]
CMD ["--headless", "--data-dir", "/data"]