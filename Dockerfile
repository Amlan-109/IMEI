FROM node:24-alpine

RUN addgroup -S app && adduser -S -G app app
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .
RUN mkdir -p /data && chown -R app:app /app /data

USER app
ENV NODE_ENV=production DB_FILE=/data/tracker.db PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]