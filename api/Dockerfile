# syntax=docker/dockerfile:1

FROM rust:1-slim-bookworm AS builder
WORKDIR /app
# Dependencies build in their own layer against an empty main, so code-only
# changes recompile just this crate instead of the whole dependency tree.
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs && cargo build --release --locked --bin api
COPY . .
# Cargo compares mtimes: without the touch, sources older than the layer above
# would count as already built and the empty main would ship.
RUN touch src/main.rs && cargo build --release --locked --bin api

# Distroless: glibc + CA certs only, no shell, runs as non-root.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=builder /app/target/release/api /app/api
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD ["/app/api", "healthcheck"]
ENTRYPOINT ["/app/api"]
