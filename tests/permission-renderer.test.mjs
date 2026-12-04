import assert from "node:assert/strict";
import test from "node:test";
import { PERMISSION_MODES, parseApprovalRequest, permissionCopy } from "../src/permissionCopy.ts";
import { BYPASS_SHORT, safetyCopy } from "../src/safetyCopy.ts";
import { permissionDetailsCopy } from "../src/permissionDetailsCopy.ts";

test("every permission mode has a label and a plain-language hint in both languages", () => {
  for (const locale of ["en", "zh"]) {
    const text = permissionCopy[locale];
    for (const mode of PERMISSION_MODES) {
      assert.ok(text[mode]?.trim(), `${locale} ${mode} label`);
      assert.ok(text.modeHint[mode]?.trim(), `${locale} ${mode} hint`);
    }
    for (const key of ["approve", "deny", "retry", "sensitive", "shortcut", "planNotice", "approvePlan", "approveStepwise"]) {
      assert.ok(text[key]?.trim(), `${locale} ${key}`);
    }
  }
  assert.deepEqual(Object.keys(permissionCopy.en.tools).sort(), Object.keys(permissionCopy.zh.tools).sort());
  assert.deepEqual(Object.keys(permissionCopy.en.reasons).sort(), Object.keys(permissionCopy.zh.reasons).sort());
  for (const value of [...Object.values(permissionCopy.zh.modeHint), permissionCopy.zh.planNotice]) assert.match(value, /[一-鿿]/);
  // The menu hint is the one safety statement (src/safetyCopy.ts), checked against the code there.
  for (const locale of ["en", "zh"]) {
    assert.equal(permissionCopy[locale].modeHint.bypass, BYPASS_SHORT[locale]);
    assert.equal(safetyCopy(locale).bypassShort, BYPASS_SHORT[locale]);
  }
  assert.match(permissionCopy.en.modeHint.bypass, /command sandbox still apply/);
});

test("the approval card reads the permission extension layout and keeps unknown requests verbatim", () => {
  const message = ["允许这一次操作？", "", ".env, src/a.ts", "", "敏感文件 · Sensitive: .env (secrets)", "敏感文件 · Sensitive: .github/workflows/ci.yml (automation)"].join("\n");
  assert.deepEqual(parseApprovalRequest("工作台权限 · apply_patch", message, "en"), {
    tool: "apply_patch", label: "Apply patch", summary: ".env, src/a.ts",
    sensitive: [{ path: ".env", reason: "secrets", label: "Secrets or credentials" }, { path: ".github/workflows/ci.yml", reason: "automation", label: "CI automation" }],
  });
  const shell = parseApprovalRequest("工作台权限 · PowerShell", "允许这一次操作？\r\n\r\nGet-ChildItem\r\nRemove-Item old.txt", "zh");
  assert.equal(shell.label, "运行 PowerShell");
  assert.equal(shell.summary, "Get-ChildItem\nRemove-Item old.txt");
  assert.deepEqual(shell.sensitive, []);
  const other = parseApprovalRequest("Extension question", "Proceed with the import?", "en");
  assert.deepEqual(other, { tool: "", label: "Extension question", summary: "Proceed with the import?", sensitive: [] });
  assert.equal(parseApprovalRequest(undefined, undefined, "zh").label, "等待审批");
  assert.equal(parseApprovalRequest("工作台权限 · custom_tool", "允许这一次操作？\n\nx", "en").label, "custom_tool");
});

test("the approval card separates the network token, preview notes and the exact diff in both languages", () => {
  const message = ["允许这一次操作？", "", "src/a.ts", "", "预览 · Preview: encoding", "", "差异 · Diff:",
    "diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1,2 @@", "-old", "+new", "+next",
    "… 差异已截断 · Diff truncated (812)"].join("\n");
  for (const locale of ["en", "zh"]) {
    const card = parseApprovalRequest("工作台权限 · write", message, locale);
    assert.equal(card.summary, "src/a.ts");
    assert.deepEqual(card.diff, { text: ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1,2 @@", "-old", "+new", "+next"].join("\n"),
      truncatedLines: 812, additions: 2, deletions: 1 });
    assert.deepEqual(card.notes.map(({ note }) => note), ["encoding"]);
    assert.equal(card.notes[0].label, permissionCopy[locale].previewNotes.encoding);
  }
  const shell = parseApprovalRequest("工作台权限 · PowerShell", "允许这一次操作？\n\nGet-ChildItem -Name src\n\n网络 · Network: 已阻止 / Blocked", "en");
  assert.equal(shell.summary, "Get-ChildItem -Name src");
  assert.equal(shell.network, "Network: Blocked");
  const blocked = "允许这一次操作？\n\nls\n\n网络 · Network: 已阻止 / Blocked";
  assert.equal(parseApprovalRequest("工作台权限 · PowerShell", blocked, "zh").network, "网络: 已阻止");
  const online = "允许这一次操作？\n\nls\n\n网络 · Network: Internet 客户端 / Internet client (S-1-15-3-1)";
  assert.equal(parseApprovalRequest("工作台权限 · PowerShell", online, "en").network, "Network: Internet client");
  assert.equal(parseApprovalRequest("工作台权限 · PowerShell", online, "zh").network, "网络: Internet 客户端");
  assert.doesNotMatch(parseApprovalRequest("工作台权限 · PowerShell", online, "zh").network, /S-1-15-3-1|Internet client/);
  assert.doesNotMatch(parseApprovalRequest("工作台权限 · PowerShell", online, "en").network, /S-1-15-3-1|客户端/);
  // A diff marker in a request that is not from the permission extension stays plain text.
  assert.equal(parseApprovalRequest("Other", "差异 · Diff:\n+x", "en").diff, undefined);
  assert.deepEqual(Object.keys(permissionCopy.en.previewNotes).sort(), Object.keys(permissionCopy.zh.previewNotes).sort());
  for (const key of ["diff", "keys"]) assert.ok(permissionCopy.zh[key] && permissionCopy.en[key]);
  assert.match(permissionCopy.zh.diffTruncated(5), /5/);
  assert.equal(permissionCopy.en.reasons.dependencies, "Dependency lockfile");
});

test("approval cards name themselves and the asking rule; plan cards and settled notices parse; errors read in both languages", async () => {
  const { parsePlanCard, parseSettledApproval, describePermissionError } = await import("../src/permissionCopy.ts");
  const message = "允许这一次操作？\n\ngit push origin\n\n规则 · Rule: ask PowerShell(git push*)\n\n审批 · Approval: 0123456789abcdef01234567\n\n差异 · Diff:\n+x";
  const request = parseApprovalRequest("工作台权限 · PowerShell", message, "en");
  assert.equal(request.summary, "git push origin");
  assert.equal(request.approvalId, "0123456789abcdef01234567");
  assert.equal(request.rule, "PowerShell(git push*)");
  assert.equal(request.diff.text, "+x");
  assert.equal(permissionCopy.zh.askedByRule("Edit(src/**)"), "你的规则要求询问：Edit(src/**)");
  assert.deepEqual(parsePlanCard("北辰计划 · Plan · plan-7#3"), { artifact: { id: "plan-7", revision: 3 } });
  assert.deepEqual(parsePlanCard("北辰计划 · Plan"), { artifact: null });
  assert.equal(parsePlanCard("工作台权限 · write"), undefined);
  assert.deepEqual(parseSettledApproval("settled 0123456789abcdef01234567 allow accept-edits"),
    { approvalId: "0123456789abcdef01234567", decision: "allow", mode: "accept-edits" });
  assert.equal(parseSettledApproval("settled nope allow auto"), undefined);
  assert.equal(describePermissionError(new Error("Error invoking remote method 'workbench:plan-decision': Error: plan_decision_stopped"), "en"),
    "The run is stopping, so this plan can no longer be approved.");
  assert.equal(describePermissionError(new Error("permission_mode_stopping"), "zh"), "正在停止当前运行，停止后再切换权限模式。");
  // Every copy key exists in both languages.
  const keys = (value) => Object.keys(value).sort();
  for (const group of ["picker", "errors", "settled"]) {
    assert.deepEqual(keys(permissionCopy.zh[group]), keys(permissionCopy.en[group]), group);
  }
  assert.deepEqual(keys(permissionCopy.zh), keys(permissionCopy.en));
  // The Plan card and effective-rules copy load with those components (src/permissionDetailsCopy.ts).
  for (const group of ["planCard", "rules"]) {
    assert.deepEqual(keys(permissionDetailsCopy.zh[group]), keys(permissionDetailsCopy.en[group]), group);
    for (const value of Object.values(permissionDetailsCopy.zh[group])) if (typeof value === "string") assert.match(value, /[一-鿿]|^[A-Za-z0-9 .:+()\/-]*$/, group);
  }
});
