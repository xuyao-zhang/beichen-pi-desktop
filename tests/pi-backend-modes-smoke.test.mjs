import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT_DIR, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
const EXTENSION_PATH = path.join(ROOT_DIR, "resources", "pi-extensions", "context-modes.ts");

function testPiRpcWithMode(t, contextMode, profilePrompt) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-pi-rpc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "models.json"), JSON.stringify({
    providers: {
      "test-local": {
        baseUrl: "http://127.0.0.1:9/v1",
        api: "openai-completions",
        apiKey: "test-key",
        models: [{ id: "test-model", contextWindow: 32768, maxTokens: 4096 }],
      },
    },
  }));
  return new Promise((resolve, reject) => {
    const args = [
      CLI_PATH,
      "--mode", "rpc",
      "--no-approve",
      "--offline",
      "--no-session",
      "--provider", "test-local",
      "--model", "test-model",
      "--system-prompt", profilePrompt,
      "--tools", "read,powershell,edit,write,grep,find,ls,beichen_recall_tool_result",
      "--extension", EXTENSION_PATH,
    ];

    const env = {
      ...process.env,
      BEICHEN_CONTEXT_MODE: contextMode,
      BEICHEN_CONTEXT_POLICY: "auto",
      BEICHEN_CONTEXT_TARGET_TOKENS: "4096",
      FORCE_COLOR: "0",
      PI_CODING_AGENT_DIR: root,
    };

    const child = spawn(process.execPath, args, {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let state;
    let stderr = "";
    let timedOut = false;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.type === "response" && msg.id === "test-get-state") {
          if (msg.success) state = msg.data;
          child.stdin.end();
        }
      } catch {
        // Ignore startup diagnostics that are not RPC messages.
      }
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.stdin.on("error", () => {});
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`Timeout waiting for Pi RPC response. Stderr: ${stderr}`));
      } else if (code !== 0 || !state) {
        reject(new Error(`Pi exited early with code ${code}. Stderr: ${stderr}`));
      } else {
        resolve(state);
      }
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 15000);
    child.stdin.write(`${JSON.stringify({ type: "get_state", id: "test-get-state" })}\n`);
  });
}

test("Pi RPC loads context-modes extension in quantum mode", async (t) => {
  const state = await testPiRpcWithMode(t, "quantum", "You are Beichen Pi in quantum mode");
  assert.equal(state.model.id, "test-model");
});

test("Pi RPC loads context-modes extension in ghost mode", async (t) => {
  const state = await testPiRpcWithMode(t, "ghost", "You are Beichen Pi in ghost mode");
  assert.equal(state.model.id, "test-model");
});

test("Pi RPC loads context-modes extension in ultra mode", async (t) => {
  const state = await testPiRpcWithMode(t, "ultra", "You are Beichen Pi in ultra mode");
  assert.equal(state.model.id, "test-model");
});
