# One Dockerfile for every Node service; SERVICE picks which one is built.
# Runs on the builder's own CPU type: the packages are plain JavaScript, so an
# ARM image can be built on an x86 machine without slow emulation.
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim AS dependencies
WORKDIR /app
# Copied first, so this layer is rebuilt only when the dependencies change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:26-bookworm-slim
ARG SERVICE
ENV NODE_ENV=production SERVICE_NAME=${SERVICE}
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY shared ./shared
COPY services/${SERVICE} ./services/${SERVICE}
# The numeric id lets Kubernetes verify runAsNonRoot.
USER 1000
EXPOSE 3000
# exec makes node process 1, so it receives SIGTERM. Node runs TypeScript directly.
CMD ["sh", "-c", "exec node services/$SERVICE_NAME/index.ts"]
