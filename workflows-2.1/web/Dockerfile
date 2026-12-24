FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.js schemas.js ga4.js meta.js google-history.js weekly-review.js chat-reply.js ./
COPY public ./public
ENV PORT=8080 NODE_ENV=production
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=60s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "server.js"]
