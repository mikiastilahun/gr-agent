# syntax=docker/dockerfile:1

# ---- build stage -------------------------------------------------------------
FROM node:22-slim AS build
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime stage -----------------------------------------------------------
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Common CLI tooling the agent's sandbox (shell) and stdio MCP servers rely on.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        git curl ca-certificates ripgrep jq python3 python3-pip \
    && rm -rf /var/lib/apt/lists/*

# Pre-install the most commonly used MCP servers so deployments work out of the
# box and the sandboxed agent has a ready toolbox — no cold npx/uvx downloads at
# runtime. Reference them from config.json by command name (they're on PATH).
#   node:   server-filesystem, server-memory, server-sequential-thinking, server-everything
#   python: mcp-server-fetch, mcp-server-git, mcp-server-time
RUN npm install -g \
        @modelcontextprotocol/server-filesystem \
        @modelcontextprotocol/server-memory \
        @modelcontextprotocol/server-sequential-thinking \
        @modelcontextprotocol/server-everything \
    && pip3 install --no-cache-dir --break-system-packages \
        mcp-server-fetch mcp-server-git mcp-server-time

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY --from=build /app/dist ./dist

# Static browser UI served at GET /agent (express reads ./public at runtime).
COPY public ./public

# Working directory the agent's sandbox reads/writes by default.
RUN mkdir -p /workspace
ENV SANDBOX_ROOT=/workspace

# Config is injected at deploy time. Mount a file at /app/config.json or point
# CONFIG_PATH elsewhere, and/or override via MODEL / SYSTEM_PROMPT / MCP_SERVERS.
ENV CONFIG_PATH=/app/config.json
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

# Liveness probe against the /health endpoint (uses node's built-in fetch, so no
# curl/wget needed in the slim image).
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
