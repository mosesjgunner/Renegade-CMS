"use strict";
(() => {
  // src/modules/creator-studio/carp/execution-worker.ts
  var workerState = { cancelled: false };
  function makeSyntheticFrame(index, width, height) {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#101418";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#e8b13a";
    const x = Math.floor(index % 60 * (width / 60));
    ctx.fillRect(x, 0, Math.ceil(width / 60), height);
    ctx.fillStyle = index % 2 ? "#3aa655" : "#3868c9";
    ctx.fillRect(0, height - 40, width, 40);
    return new VideoFrame(canvas, { timestamp: index * 33333, duration: 33333 });
  }
  async function digestChunks(chunks) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(new Uint8Array(chunk), offset);
      offset += chunk.byteLength;
    }
    const digest = await crypto.subtle.digest("SHA-256", joined);
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `sha256:${hex}`;
  }
  async function runEncode(scope, config, frameCount) {
    const started = performance.now();
    const chunkBuffers = [];
    let errors = 0;
    const encoder = new VideoEncoder({
      output: (chunk) => {
        const buffer = new ArrayBuffer(chunk.byteLength);
        chunk.copyTo(buffer);
        chunkBuffers.push(buffer);
      },
      error: () => {
        errors += 1;
      }
    });
    encoder.configure(config);
    let highWater = 0;
    let framesClosed = 0;
    for (let i = 0; i < frameCount; i++) {
      if (workerState.cancelled) break;
      highWater = Math.max(highWater, encoder.encodeQueueSize);
      const frame = makeSyntheticFrame(i, config.width, config.height);
      try {
        encoder.encode(frame, { keyFrame: i % 30 === 0 });
      } finally {
        frame.close();
        framesClosed += 1;
      }
      if (i % 10 === 9) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const wasCancelled = workerState.cancelled;
    if (!wasCancelled) await encoder.flush();
    try {
      encoder.close();
    } catch {
    }
    scope.postMessage({
      type: "encoded",
      wallMs: Math.round(performance.now() - started),
      chunkCount: chunkBuffers.length,
      totalBytes: chunkBuffers.reduce((sum, chunk) => sum + chunk.byteLength, 0),
      queueHighWater: highWater,
      framesClosed,
      errors,
      wasCancelled,
      outputDigest: await digestChunks(chunkBuffers)
    });
  }
  function installExecutionWorker(scope) {
    scope.onmessage = (event) => {
      const message = event.data;
      if (message.type === "cancel") {
        workerState.cancelled = true;
        return;
      }
      if (message.type !== "run") return;
      workerState.cancelled = false;
      runEncode(scope, message.config, message.frames).catch((error) => {
        scope.postMessage({
          type: "encode-failed",
          error: error instanceof Error ? error.message : String(error)
        });
      });
    };
  }

  // tests/carp/proofs/carp05b/proof-worker-entry.ts
  installExecutionWorker(self);
})();
