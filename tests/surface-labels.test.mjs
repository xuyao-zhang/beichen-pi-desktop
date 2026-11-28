import assert from "node:assert/strict";
import test from "node:test";
import { surfaceLabels } from "../src/workbenchSurfaceLabels.ts";
import { automationCopy } from "../src/automationPanelCopy.ts";
import { workflowCopy } from "../src/workbenchWorkflowCopy.ts";
import { ecosystemCopy } from "../src/ecosystemPanelCopy.ts";

test("shell labels stay identical to each lazily loaded panel's own copy", () => {
  for (const locale of ["en", "zh"]) {
    const labels = surfaceLabels(locale);
    assert.equal(labels.automation, automationCopy(locale).heading);
    assert.equal(labels.workflows, workflowCopy(locale).title);
    assert.equal(labels.workflowFailure, workflowCopy(locale).networkFailure);
    assert.equal(labels.ecosystem, ecosystemCopy(locale).title);
  }
});
