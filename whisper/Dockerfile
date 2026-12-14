FROM debian:bookworm-slim AS build

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates cmake curl g++ git make \
 && rm -rf /var/lib/apt/lists/*

ARG WHISPER_VERSION=v1.9.6
ARG WHISPER_COMMIT=96ec4d9823e9d0211944172da35f9f29134af990
RUN git clone --depth 1 --branch "$WHISPER_VERSION" \
    https://github.com/ggml-org/whisper.cpp.git /src \
 && test "$(git -C /src rev-parse HEAD)" = "$WHISPER_COMMIT"
WORKDIR /src
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
    -DWHISPER_BUILD_SERVER=ON -DWHISPER_BUILD_TESTS=OFF \
    -DWHISPER_BUILD_EXAMPLES=ON -DGGML_CUDA=OFF -DGGML_VULKAN=OFF \
    -DGGML_OPENMP=OFF -DBUILD_SHARED_LIBS=OFF \
 && cmake --build build --config Release --target whisper-server -j 4

ARG MODEL_REVISION=fb5ed9369c26eaf08392504d8446da431e0fffb9
ARG MODEL_SHA256=60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe
RUN mkdir -p /models \
 && curl -fL --retry 3 --output /models/ggml-base.bin \
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/${MODEL_REVISION}/ggml-base.bin" \
 && echo "${MODEL_SHA256}  /models/ggml-base.bin" | sha256sum -c -

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates busybox libstdc++6 \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 whisper \
 && useradd --system --uid 10001 --gid 10001 --no-create-home whisper
COPY --from=build /src/build/bin/whisper-server /usr/local/bin/whisper-server
COPY --from=build /models/ggml-base.bin /models/ggml-base.bin
USER whisper
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
 CMD busybox wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
ENTRYPOINT ["/usr/local/bin/whisper-server"]
