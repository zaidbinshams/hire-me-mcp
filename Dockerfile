# The hosted version. Build and run it from this folder:
#   docker build -t hire-me-mcp .
#   docker run --rm -p 3000:3000 -e MCP_API_KEY=<at least 32 characters> hire-me-mcp

FROM node:24-slim AS build
WORKDIR /app
# Copied before the code, so changing the code doesn't reinstall the packages.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Starts again from a clean image: no source code and no development tools.
FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Don't run as root.
USER node
EXPOSE 3000
CMD ["node", "dist/http.js"]
