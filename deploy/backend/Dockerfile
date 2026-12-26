FROM golang:1.23-alpine AS builder
WORKDIR /src
COPY go.mod ./
RUN go mod download
COPY main.go ./
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/modelisation-backend .

FROM alpine:3.21
RUN apk add --no-cache git ca-certificates && adduser -D -u 1000 appuser
WORKDIR /app
COPY --from=builder /out/modelisation-backend /app/modelisation-backend
USER appuser
EXPOSE 8081
ENV LISTEN_ADDR=:8081
ENV WORKSPACE_PARENT_DIR=/data/modelisation
ENTRYPOINT ["/app/modelisation-backend"]
