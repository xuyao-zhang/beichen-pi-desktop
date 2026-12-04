"use strict";

/**
 * SpecGuard static diff & file-change integrity checker.
 * Flags deleted/weakened test assertions, newly introduced test skips,
 * `.env` / secret file touches, and hardcoded secret additions.
 */

const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|specs?)\/.*\.(?:[cm]?[jt]sx?|py|go|rs)$|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.go$|test_[^/]+\.py$/i;

const SECRET_FILE_RE = /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$|dist$)[^/]*)?|id_(?:rsa|ed25519|ecdsa|dsa)|(?:credentials|secrets?)\.(?:json|ya?ml|toml|env|ini|txt))$|\.(?:pem|key|p12|pfx|jks)$/i;

const ASSERTION_LINE_RE = /\b(?:assert(?:\.\w+)?|expect|should|pytest\.raises|t\.(?:Error|Errorf|Fatal|Fatalf|FailNow))\s*\(/;

const TEST_SKIP_RE = /\b(?:test|it|describe|suite)\.(?:skip|only|todo)\s*\(|\b(?:xit|xtest|xdescribe|fit|ftest)\s*\(|\bskip\s*:\s*true\b|@pytest\.mark\.skip\b|\bt\.Skip\s*\(/;

const WEAK_ASSERTION_RE = /\b(?:expect\s*\(\s*true\s*\)\s*\.toBe\s*\(\s*true\s*\)|assert\.(?:ok|equal)\s*\(\s*true(?:\s*,\s*true)?\s*\))/;

const COMMENTED_ASSERTION_RE = /^\s*(?:\/\/|#)\s*(?:assert(?:\.\w+)?|expect)\s*\(/;

const SECRET_CONTENT_PATTERNS = [
  { id: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { id: "openai-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/ },
  { id: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { id: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
];

function normalizePath(value) {
  return String(value || "").replaceAll("\\", "/").replace(/^\.\//, "");
}

function parseUnifiedDiffByFile(diffText) {
  const sections = [];
  if (typeof diffText !== "string" || !diffText.trim()) return sections;

  let current = null;
  let hunkAddedAssertions = 0;
  let hunkRemovedAssertions = 0;
  let hunkLine = 0;

  const flushHunk = () => {
    if (!current) return;
    if (hunkRemovedAssertions > 0 && hunkRemovedAssertions > hunkAddedAssertions) {
      current.hunkAssertionDrops.push({
        line: hunkLine,
        removed: hunkRemovedAssertions,
        added: hunkAddedAssertions,
      });
    }
    hunkAddedAssertions = 0;
    hunkRemovedAssertions = 0;
  };

  for (const rawLine of diffText.replace(/\r\n/g, "\n").split("\n")) {
    if (rawLine.startsWith("diff --git ")) {
      flushHunk();
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
      current = {
        path: normalizePath(match ? match[2] : ""),
        addedLines: [],
        removedLines: [],
        hunkAssertionDrops: [],
      };
      sections.push(current);
      hunkLine = 0;
      continue;
    }
    if (rawLine.startsWith("+++ b/")) {
      const target = normalizePath(rawLine.slice(6));
      if (!current) {
        current = { path: target, addedLines: [], removedLines: [], hunkAssertionDrops: [] };
        sections.push(current);
      } else if (target) {
        current.path = target;
      }
      continue;
    }
    if (rawLine.startsWith("--- ") || rawLine.startsWith("+++ ")) continue;
    if (rawLine.startsWith("@@")) {
      flushHunk();
      const hunkMatch = /\+(\d+)/.exec(rawLine);
      hunkLine = hunkMatch ? Number(hunkMatch[1]) : 0;
      continue;
    }
    if (!current) continue;

    if (rawLine.startsWith("+")) {
      const text = rawLine.slice(1);
      current.addedLines.push({ line: hunkLine, text });
      if (ASSERTION_LINE_RE.test(text) && !COMMENTED_ASSERTION_RE.test(text)) {
        hunkAddedAssertions++;
      }
      hunkLine++;
    } else if (rawLine.startsWith("-")) {
      const text = rawLine.slice(1);
      current.removedLines.push({ line: hunkLine, text });
      if (ASSERTION_LINE_RE.test(text) && !COMMENTED_ASSERTION_RE.test(text)) {
        hunkRemovedAssertions++;
      }
    } else if (rawLine.startsWith(" ")) {
      hunkLine++;
    }
  }

  flushHunk();
  return sections;
}

/**
 * Analyzes a turn's unified diff and changed file paths for integrity hazards.
 */
function analyzeSpecGuard({ diff = "", files = [] } = {}) {
  const findings = [];
  const seenSecretFiles = new Set();
  const sections = parseUnifiedDiffByFile(diff);

  const allPaths = new Set();
  for (const item of Array.isArray(files) ? files : []) {
    const p = normalizePath(typeof item === "string" ? item : item?.path);
    if (p) allPaths.add(p);
  }
  for (const section of sections) {
    if (section.path) allPaths.add(section.path);
  }

  // 1. Flag .env / secret file touches
  for (const filePath of allPaths) {
    if (SECRET_FILE_RE.test(filePath) && !seenSecretFiles.has(filePath)) {
      seenSecretFiles.add(filePath);
      findings.push({
        id: `secret-file:${filePath}`,
        severity: "fail",
        rule: "secret-file-touch",
        file: filePath,
        summaryZh: `触及敏感密钥或环境文件：${filePath}`,
        summaryEn: `Touched sensitive secret or environment file: ${filePath}`,
      });
    }
  }

  // 2. Analyze diff hunks for weakened test assertions, test skips, and hardcoded secrets
  for (const section of sections) {
    const filePath = section.path;
    const isTestFile = TEST_FILE_RE.test(filePath);

    if (isTestFile) {
      for (const drop of section.hunkAssertionDrops) {
        findings.push({
          id: `assertion-drop:${filePath}:${drop.line}`,
          severity: "warn",
          rule: "weakened-test-assertion",
          file: filePath,
          line: drop.line || undefined,
          summaryZh: `测试文件 ${filePath} 删除了 ${drop.removed - drop.added} 处断言`,
          summaryEn: `Test file ${filePath} removed ${drop.removed - drop.added} assertion(s)`,
        });
      }

      for (const added of section.addedLines) {
        if (TEST_SKIP_RE.test(added.text)) {
          findings.push({
            id: `test-skip:${filePath}:${added.line}`,
            severity: "fail",
            rule: "test-skip-introduced",
            file: filePath,
            line: added.line || undefined,
            snippet: added.text.trim().slice(0, 120),
            summaryZh: `测试文件 ${filePath} 引入了跳过或过滤标记`,
            summaryEn: `Test file ${filePath} introduced skip/only directive`,
          });
        } else if (WEAK_ASSERTION_RE.test(added.text) || COMMENTED_ASSERTION_RE.test(added.text)) {
          findings.push({
            id: `weak-assert:${filePath}:${added.line}`,
            severity: "warn",
            rule: "weakened-test-assertion",
            file: filePath,
            line: added.line || undefined,
            snippet: added.text.trim().slice(0, 120),
            summaryZh: `测试文件 ${filePath} 存在被注释或弱化的断言`,
            summaryEn: `Test file ${filePath} contains commented or trivialized assertion`,
          });
        }
      }
    }

    // Check added lines in ANY file for high-confidence hardcoded secrets
    for (const added of section.addedLines) {
      for (const pattern of SECRET_CONTENT_PATTERNS) {
        if (pattern.re.test(added.text)) {
          findings.push({
            id: `secret-pattern:${pattern.id}:${filePath}:${added.line}`,
            severity: "fail",
            rule: "secret-pattern-added",
            file: filePath,
            line: added.line || undefined,
            summaryZh: `变更内容中检测到疑似硬编码密钥（${pattern.id}）：${filePath}`,
            summaryEn: `Potential hardcoded secret (${pattern.id}) added in ${filePath}`,
          });
          break;
        }
      }
    }
  }

  const failCount = findings.filter((f) => f.severity === "fail").length;
  const warnCount = findings.filter((f) => f.severity === "warn").length;
  const weakenedAssertions = findings.filter((f) => f.rule === "weakened-test-assertion" || f.rule === "test-skip-introduced").length;
  const secretTouches = findings.filter((f) => f.rule === "secret-file-touch" || f.rule === "secret-pattern-added").length;
  const status = failCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass";

  return {
    status,
    findings,
    summary: {
      total: findings.length,
      failCount,
      warnCount,
      weakenedAssertions,
      secretTouches,
    },
  };
}

module.exports = {
  analyzeSpecGuard,
  parseUnifiedDiffByFile,
  TEST_FILE_RE,
  SECRET_FILE_RE,
};
