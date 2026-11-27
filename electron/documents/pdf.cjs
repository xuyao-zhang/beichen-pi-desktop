"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { issue } = require("./scope.cjs");
const { count } = require("./text.cjs");

const MAX_PDF = 16 * 1024 * 1024;

class PdfExtractor {
  constructor() {
    this.active = new Set();
  }

  async read(bytes, input, signal) {
    const startPage = count(input.startPage, 1, 2000);
    const pageCount = count(input.pageCount, 1, 4);
    signal?.throwIfAborted();
    if (this.active.size >= 2) throw issue("pdf_busy");
    const copy = new Uint8Array(bytes);
    const worker = new Worker(path.join(__dirname, "pdf-worker.mjs"), {
      workerData: { bytes: copy, startPage, pageCount },
      transferList: [copy.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 8 },
      execArgv: [], stdout: true, stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    this.active.add(worker);
    let timer;
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        timer = setTimeout(() => reject(issue("pdf_timeout")), 15_000);
        worker.once("message", (value) => {
          if (typeof value?.issue === "string" && /^document_[a-z_]+$/.test(value.issue)) reject(new Error(value.issue));
          else if (value?.result) resolve(value.result);
          else reject(issue("pdf_invalid"));
        });
        worker.once("error", (error) => reject(issue(error?.code === "ERR_WORKER_OUT_OF_MEMORY" ? "pdf_resource_limit" : "pdf_worker_failed")));
        worker.once("exit", () => reject(issue("pdf_worker_failed")));
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      await worker.terminate().catch(() => {});
      this.active.delete(worker);
    }
  }

  async close() {
    await Promise.allSettled([...this.active].map((worker) => worker.terminate()));
  }
}

module.exports = { PdfExtractor, MAX_PDF };
