FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
RUN npm ci

COPY src ./src
COPY scripts ./scripts
COPY skills ./skills
COPY assets ./assets
COPY plugin.json mcp_config.json .mcp.json ./

RUN npm run build && npm prune --omit=dev

ENV CODECK_DISABLE_UPDATE_CHECK=1

CMD ["node", "dist/codeck.bundle.js", "mcp", "start"]
