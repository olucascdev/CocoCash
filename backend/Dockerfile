FROM golang:1.27.4-alpine3.24 AS build

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ENV CGO_ENABLED=0
RUN go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api \
 && go build -trimpath -ldflags="-s -w" -o /out/admin ./cmd/admin \
 && go build -trimpath -ldflags="-s -w" -o /out/backup ./cmd/backup

FROM alpine:3.24
RUN apk add --no-cache ca-certificates ffmpeg tzdata \
 && addgroup -S cococash \
 && adduser -S -D -H -u 10001 -G cococash cococash \
 && mkdir -p /app /data /backups \
 && chown -R cococash:cococash /data /backups
COPY --from=build /out/api /out/admin /out/backup /app/
ENV APP_PORT=8080 SQLITE_PATH=/data/cococash.db BACKUP_DIR=/backups
USER cococash
WORKDIR /app
VOLUME ["/data", "/backups"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
 CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["/app/api"]
