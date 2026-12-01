# Build stage
FROM node:24-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies (native addon install scripts are not needed for tsc)
RUN npm ci --ignore-scripts

# Copy source code
COPY . .

# Build the application
RUN npm run build

# Production dependencies stage
FROM node:24-alpine AS deps

WORKDIR /app

# Keep native build tools in this discarded stage so sqlite3 can fall back to
# node-gyp if GitHub Releases prebuild downloads hit transient rate limits.
RUN apk add --no-cache python3 make g++

# Copy package files
COPY package*.json ./

# Install only production dependencies and strip any intermediate node-gyp
# artifacts if a source fallback build occurred.
RUN npm ci --omit=dev && \
    test -f node_modules/sqlite3/build/Release/node_sqlite3.node && \
    mv node_modules/sqlite3/build/Release/node_sqlite3.node /tmp/node_sqlite3.node && \
    rm -rf node_modules/sqlite3/build && \
    mkdir -p node_modules/sqlite3/build/Release && \
    mv /tmp/node_sqlite3.node node_modules/sqlite3/build/Release/node_sqlite3.node

# Production stage
FROM node:24-alpine AS production

WORKDIR /app

# The same immutable image runs the API, updater and independent job worker.
# No tools are downloaded while an update is in progress.
RUN apk add --no-cache docker-cli docker-cli-compose mariadb-client \
    mariadb-connector-c util-linux ca-certificates tar su-exec iproute2

# Copy package files and production dependencies from deps stage
COPY package*.json ./
COPY --from=deps /app/node_modules ./node_modules

# Copy built application from builder stage
COPY --from=builder /app/dist ./dist
COPY deployment/compose-bootstrap.mjs ./deployment/compose-bootstrap.mjs
COPY deployment/docker-entrypoint.sh /usr/local/bin/console-entrypoint
RUN chmod 755 /usr/local/bin/console-entrypoint
COPY network/tcp-observation.js ./network/

# Verify native addons (sqlite3, sharp) load cleanly in the final runtime image
RUN node dist/main.js self-test

# Expose the application port
EXPOSE 3000

# Set environment variables
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data

# Inject application version from package.json at build time
ARG APP_VERSION=unknown
ENV APP_VERSION=${APP_VERSION}
ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=${SOURCE_COMMIT}
RUN node -e "require('fs').writeFileSync('/app/release-metadata.json', JSON.stringify({version:process.env.APP_VERSION,sourceCommit:process.env.SOURCE_COMMIT}))"
LABEL org.opencontainers.image.version=${APP_VERSION} \
      org.opencontainers.image.revision=${SOURCE_COMMIT} \
      org.opencontainers.image.source="https://github.com/databk/rustdesk-console"

# Create data directory for database and build artifact persistence
RUN mkdir -p /data

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api/login-options', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"

# Start the application
ENTRYPOINT ["console-entrypoint"]
CMD ["sh", "-c", "if [ \"${DB_MIGRATE_ON_START:-1}\" = 1 ]; then node dist/main.js migrate || exit $?; fi; exec node dist/main.js"]
