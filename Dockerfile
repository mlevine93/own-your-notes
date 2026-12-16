# One container, one data folder. Everything you own lives in /data.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# better-sqlite3 ships ready-made binaries for Linux x64/arm64, so no compiler is needed.
# --ignore-scripts skips its source build; the next line fails the build loudly if the binary doesn't load.
RUN npm ci --ignore-scripts && node -e "new (require('better-sqlite3'))(':memory:').exec('select 1')"
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production OYN_DATA_DIR=/data OYN_HOST=0.0.0.0 PORT=3000
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
