# Bun 1.4.5 on Alpine, pinned by digest. No npm dependency: bun:sqlite and Bun.password are built in.
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b
WORKDIR /app
# Code stays owned by root and read-only for the app user; only /data is writable.
COPY package.json ./
COPY src ./src
COPY public ./public
COPY admin ./admin
COPY test ./test
ENV NODE_ENV=production PORT=4455 DB_PATH=/data/cap35.db
USER bun
EXPOSE 4455
CMD ["bun", "src/main.ts"]
