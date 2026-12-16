# syntax=docker/dockerfile:1

# ---------- Stage 1: build the React frontend ----------
FROM node:24-alpine AS web
WORKDIR /src/web
RUN npm install -g pnpm@11.7.0
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
# Vite writes the production bundle into ../internal/server/dist so the Go
# embed directive can pick it up in the next stage.
RUN pnpm build

# ---------- Stage 2: compile the Go server with embedded frontend ----------
FROM golang:1.27-alpine AS build
RUN apk add --no-cache ca-certificates
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
# Overwrite the committed placeholder/bundle with the freshly built frontend.
COPY --from=web /src/internal/server/dist ./internal/server/dist
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/mahjong ./cmd/server

# ---------- Stage 3: small runtime image ----------
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata wget \
    && addgroup -S mahjong \
    && adduser -S -G mahjong mahjong \
    && mkdir -p /data \
    && chown mahjong:mahjong /data \
    && chmod 700 /data
COPY --from=build /out/mahjong /usr/local/bin/mahjong
USER mahjong
ENV ADDR=:8080 \
    DATA_DIR=/data
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/mahjong"]
