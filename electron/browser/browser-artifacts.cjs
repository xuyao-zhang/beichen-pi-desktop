"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { ID_PATTERN } = require("./browser-policy.cjs");

const JSON_BYTES = 256 * 1024;
const IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_ARTIFACTS = 200;

class BrowserArtifactStore {
  constructor(stateDirectory, cwd, authority) {
    if (!path.isAbsolute(stateDirectory) || !path.isAbsolute(cwd)) throw new Error("Browser artifacts require an app state directory and an active workspace.");
    const workspace = path.normalize(cwd);
    const key = createHash("sha256").update(process.platform === "win32" ? workspace.toLowerCase() : workspace).digest("hex");
    this.directory = path.join(stateDirectory, "browser-verification", key);
    this.authority = authority ? { sessionId: authority.sessionId, ...(authority.taskId ? { taskId: authority.taskId } : {}) } : undefined;
  }

  metadataPath(id) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new Error("Select a saved browser artifact.");
    return path.join(this.directory, id + ".json");
  }

  async read(id) {
    const file = this.metadataPath(id);
    const metadata = await fs.lstat(file);
    if (!metadata.isFile() || metadata.size > JSON_BYTES) throw new Error("Invalid browser artifact.");
    const value = JSON.parse(await fs.readFile(file, "utf8"));
    if (!value || value.version !== 1 || value.id !== id || !["recording", "screenshot", "verification"].includes(value.kind)) {
      throw new Error("Invalid browser artifact.");
    }
    return value;
  }

  async write(data, image) {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const record = { ...data, id, version: 1, createdAt: Date.now(), authority: this.authority };
    const body = JSON.stringify(record, null, 2) + "\n";
    if (Buffer.byteLength(body) > JSON_BYTES) throw new Error("This browser artifact exceeds the recording size limit.");
    const metadata = this.metadataPath(id);
    const imageFile = path.join(this.directory, id + ".png");
    if (image) {
      if (!Buffer.isBuffer(image) || image.length > IMAGE_BYTES) throw new Error("Preview screenshot is too large.");
      await fs.writeFile(imageFile, image, { flag: "wx", mode: 0o600 });
    }
    try {
      await fs.writeFile(metadata, body, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (image) await fs.unlink(imageFile).catch(() => undefined);
      throw error;
    }
    return this.publicRecord(record);
  }

  publicRecord(record) {
    const { steps, results, authority, ...metadata } = record;
    return {
      ...metadata,
      ...(Array.isArray(steps) ? { stepCount: steps.length } : {}),
      filePath: record.kind === "screenshot"
        ? path.join(this.directory, record.id + ".png")
        : this.metadataPath(record.id),
    };
  }

  async list(accept) {
    let directory;
    try {
      directory = await fs.opendir(this.directory);
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    const records = [];
    let scanned = 0;
    for await (const name of directory) {
      scanned += 1;
      if (scanned > 5000) break;
      if (!name.isFile() || !name.name.endsWith(".json")) continue;
      const id = name.name.slice(0, -5);
      if (!ID_PATTERN.test(id)) continue;
      try {
        const record = await this.read(id);
        if (!accept || accept(record)) records.push(this.publicRecord(record));
      } catch {
        // Another process may still be writing a newly created record.
      }
    }
    return records.sort((left, right) => right.createdAt - left.createdAt).slice(0, MAX_ARTIFACTS);
  }
}

module.exports = { BrowserArtifactStore };
