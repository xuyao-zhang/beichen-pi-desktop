"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { git, OID } = require("./git.cjs");
const { relativeFile } = require("./schema.cjs");
const { readProjectFile } = require("./observations.cjs");

const MAX_PATCH_BYTES = 1024 * 1024;
const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_UNTRACKED = 80;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

function decode(buffer) {
  try { return UTF8.decode(buffer); } catch { return null; }
}

async function lineEndingOptions(cwd, signal) {
  const keys = [
    ["core.autocrlf", /^(?:true|false|input|yes|no|on|off|1|0)$/],
    ["core.eol", /^(?:lf|crlf|native)$/],
  ];
  const settings = await Promise.all(keys.map(async ([key, allowed]) => {
    const { code, stdout } = await git(cwd, ["config", "--includes", "--get", key],
      { signal, exitCodes: [1], useInstalledConfiguration: true, maxBuffer: 1024 });
    if (code === 1) return [];
    const value = stdout.toString("utf8").trim().toLowerCase();
    if (!allowed.test(value)) throw new Error("unsafe_background_git_config");
    return ["-c", `${key}=${value}`];
  }));
  return settings.flat();
}

async function captureWorkspaceDiff({ cwd, baseCommit }, signal) {
  if (!OID.test(baseCommit)) throw new Error("invalid_automation_base");
  const flags = ["--no-ext-diff", "--no-textconv", "--no-color", "--binary", "--full-index", "--relative"];
  const endings = await lineEndingOptions(cwd, signal);
  const [patch, names, status] = await Promise.all([
    git(cwd, [...endings, "diff", ...flags, baseCommit, "--", "."], { signal, maxBuffer: MAX_PATCH_BYTES }),
    git(cwd, ["ls-files", "-z", "--others", "--exclude-standard", "--", "."], { signal }),
    git(cwd, [...endings, "diff", ...flags, "--name-status", "-z", "--no-renames", baseCommit, "--", "."], { signal }),
  ]);
  const hasBinary = /^(?:GIT binary patch|Binary files )/m.test(patch.stdout.toString("utf8"));
  const hashes = crypto.createHash("sha256").update(baseCommit).update("\0").update(patch.stdout).update("\0").update(names.stdout);
  const preview = [patch.stdout];
  const untracked = names.stdout.toString("utf8").split("\0").filter(Boolean);
  let bytes = patch.stdout.length;
  let bounded = untracked.length > MAX_UNTRACKED;
  let binary = hasBinary;

  for (const filename of untracked.slice(0, MAX_UNTRACKED)) {
    signal?.throwIfAborted();
    try {
      const relative = relativeFile(filename);
      if (path.posix.normalize(relative) !== relative || relative !== filename) throw new Error("unreviewable_path");
      const file = await readProjectFile(cwd, relative, signal, MAX_PREVIEW_BYTES);
      if (!file.bytes) throw new Error("unreviewable_path");
      hashes.update("\0").update(relative).update("\0").update(file.digest);
      bytes += file.bytes.length;
      const contents = decode(file.bytes);
      const heading = "\n--- /dev/null\n+++ " + JSON.stringify(relative) + "\n";
      if (contents === null || file.bytes.includes(0)) {
        binary = true;
        if (preview.reduce((total, chunk) => total + chunk.length, 0) < MAX_PREVIEW_BYTES) {
          preview.push(Buffer.from(heading + "Binary file · " + file.bytes.length + " bytes\n"));
        }
      } else if (preview.reduce((total, chunk) => total + chunk.length, 0) < MAX_PREVIEW_BYTES) {
        const lines = contents.split("\n");
        if (lines.at(-1) === "") lines.pop();
        preview.push(Buffer.from(heading + lines.map((line) => "+" + line + "\n").join("")));
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      bounded = true;
    }
  }
  const previewBytes = Buffer.concat(preview);
  const text = previewBytes.subarray(0, MAX_PREVIEW_BYTES).toString("utf8");
  const changes = Math.floor(status.stdout.toString("utf8").split("\0").filter(Boolean).length / 2) + untracked.length;
  return {
    revision: hashes.digest("hex"), baseCommit, changes, bytes, preview: text, binary,
    truncated: bounded || previewBytes.length > MAX_PREVIEW_BYTES,
  };
}

const MAX_ESCALATION_DIFF_CHARS = 12_000;

function buildEscalationPrompt({ receipt, item, projectRoot }) {
  const lines = [
    `Continue investigating and resolving the automation run "${receipt.jobTitle}".`,
    "",
    "### Automation Provenance",
    `- Report / Receipt ID: ${receipt.id}`,
    `- Job ID: ${receipt.jobId}`,
    `- Run state: ${receipt.state}`,
    `- Triage state: ${item.state}`,
    `- Project root: ${projectRoot}`,
  ];
  if (receipt.binding?.cwd) lines.push(`- Worktree directory: ${receipt.binding.cwd}`);
  if (receipt.binding?.branch) lines.push(`- Worktree branch: ${receipt.binding.branch}`);
  if (receipt.binding?.baseCommit) lines.push(`- Base commit: ${receipt.binding.baseCommit}`);
  if (receipt.finishedAt) lines.push(`- Finished at: ${new Date(receipt.finishedAt).toISOString()}`);
  if (receipt.issue) lines.push(`- Issue: ${receipt.issue}`);
  if (item.report?.result?.exitCode !== undefined) lines.push(`- Exit code: ${item.report.result.exitCode}`);
  if (item.report?.merge?.applied === false && Array.isArray(item.report.merge.blocked) && item.report.merge.blocked.length) {
    lines.push(`- Merge conflicts on: ${item.report.merge.blocked.join(", ")}`);
  }
  if (item.diff) {
    lines.push("", `### Captured Worktree Diff (${item.diff.changes} changed file(s))`);
    if (item.diff.preview) {
      const excerpt = item.diff.preview.length > MAX_ESCALATION_DIFF_CHARS
        ? item.diff.preview.slice(0, MAX_ESCALATION_DIFF_CHARS) + "\n… (diff truncated for handoff)"
        : item.diff.preview;
      lines.push("```diff", excerpt, "```");
    } else {
      lines.push("No visible file changes were recorded in the worktree.");
    }
  }
  lines.push("", "Please inspect the context above, verify the current repository state, and propose or apply the next steps.");
  return lines.join("\n");
}

module.exports = { captureWorkspaceDiff, buildEscalationPrompt };
