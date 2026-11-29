import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Round 6, settings and Agents: the leftovers the critic and the aesthetics reviewer found are pinned here.

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
function walk(directory, found = []) {
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) walk(relative, found);
    else if (/\.(ts|tsx)$/.test(entry.name)) found.push(relative);
  }
  return found;
}
const strings = (text) => [...text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((match) => match[1]);

test("a settings select is one bordered control: the wrapper is not the kit's .wb-select", () => {
  const select = read("src/settings/controls/Select.tsx");
  assert.match(select, /wb-native-select/);
  assert.doesNotMatch(select, /className=\{`wb-select/, "the wrapper must not take the kit's field class");
  const css = read("src/settings/settings.css");
  assert.doesNotMatch(css, /^\.wb-select\b/m, "settings.css styles .wb-native-select, never the kit's .wb-select");
  assert.match(css, /\.wb-native-select select/);
});

test("a selected segment is lifted out of its track in the dark palettes", () => {
  const kit = read("src/design/controls.css");
  assert.match(kit, /\[data-workbench-tone="charcoal"\] \.wb-segment:is\(/);
});

test("the Workflows and Automations dialogs are on the control kit", () => {
  for (const file of ["src/WorkbenchWorkflowDialogs.tsx", "src/AutomationPanel.tsx"]) {
    const source = read(file);
    assert.doesNotMatch(source, /<select[\s>]/, `${file} has no native select`);
    assert.doesNotMatch(source, /wb-session-editor|wb-modal-actions/, `${file} has no legacy dialog layout`);
    assert.match(source, /MenuSelect/, `${file} uses the kit select`);
    assert.match(source, /wb-form-footer/, `${file} has the kit footer`);
  }
  const copy = read("src/workbenchWorkflowCopy.ts") + read("src/automationPanelCopy.ts");
  assert.doesNotMatch(copy, /thinking: "Reasoning"|thinking: "推理档位"/, "the field is called Thinking, as in the New mission dialog");
});

test("the workflow rows never print a model id or a digest in the body", () => {
  const panel = read("src/WorkbenchWorkflowPanel.tsx");
  assert.doesNotMatch(panel, /step\.model\.provider\}\/\$\{|step\.model\.provider}\/|slice\(0, 16\)/, "no provider/model line and no 16-character digest");
  assert.match(panel, /<MissionRow /, "a workflow step is the Agents page's row");
  const dialogs = read("src/WorkbenchWorkflowDialogs.tsx");
  assert.doesNotMatch(dialogs, /<code className="wb-workflow-hash">\{workflow/, "digests only through Digest, inside Details");
});

test("every disclosure in the Agents and trust surfaces is the kit's, never the native triangle", () => {
  for (const file of [...walk("src").filter((name) => /Workflow|AutomationPanel|MissionDeck|MissionLive|ProjectTrust|WorkbenchMissions/.test(name))]) {
    for (const match of read(file).matchAll(/<details\b[^>]*>/g)) {
      assert.match(match[0], /wb-disclosure|wb-mission-item/, `${file}: ${match[0]}`);
    }
  }
});

test("zh copy has no closing bracket directly before full-width punctuation (the gap Chrome leaves there)", () => {
  const bad = [];
  for (const file of walk("src")) {
    for (const match of read(file).matchAll(/[）】》」][，。；：、！？]/g)) bad.push(`${file}: ${match[0]}`);
  }
  assert.deepEqual(bad, []);
});

test("English copy in the settings and Agents areas uses US spelling and one brand", () => {
  const files = [
    ...walk("src/settings"), "src/missionCopy.ts", "src/workbenchWorkflowCopy.ts", "src/automationPanelCopy.ts", "src/safetyCopy.ts",
    "src/sandboxToolsCopy.ts", "src/WorkbenchProjectTrust.tsx", "src/WorkbenchSafetySettings.tsx", "src/app/appCopy.ts", "src/MissionDeck.tsx",
  ];
  const british = /\b(cancell(ed|ing|ation)|colour\w*|behaviour\w*|summaris\w*|analys(e|ed|ing)\b|licence\w*|customis\w*|organis\w*|initialis\w*)/i;
  const found = [];
  for (const file of files) {
    for (const text of strings(read(file))) {
      if (!/ /.test(text) || (file.endsWith("catalog.ts") && /[一-龥]/.test(text))) continue; // keys, ids and states such as "cancelled"; search keywords
      if (british.test(text) && !/^[a-z ]*colour color|keywords/.test(text)) found.push(`${file}: ${text.slice(0, 60)}`);
      if (/Beichen/.test(text)) found.push(`${file}: brand "${text.slice(0, 60)}"`);
    }
  }
  assert.deepEqual(found, []);
});

test("the project trust card says nothing about CLI flags or package settings", () => {
  const source = read("src/WorkbenchProjectTrust.tsx");
  assert.doesNotMatch(source, /--no-approve|npmCommand|shellPath|Pi settings|Pi extensions|Pi 设置|Pi 扩展/);
  assert.match(source, /wb-project-trust-details/, "the file names sit behind a disclosure");
});

test("the Agents page keeps only its tab strip sticky", () => {
  const css = read("src/design/shell.css");
  assert.match(css, /\.shell-agents-tabs \.wb-tabs \{[^}]*position: sticky/);
  assert.doesNotMatch(css, /\.shell-agents-tabs \{[^}]*sticky/, "the header itself is not sticky");
});
