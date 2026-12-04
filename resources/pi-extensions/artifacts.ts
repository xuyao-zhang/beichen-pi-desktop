import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Scope = { root: string; sessionId: string; taskId?: string };
type Artifact = { id: string; kind: string; title: string; revision: number; contentHash: string; content?: unknown };
type Store = {
  list(scope: Scope): Promise<Artifact[]>;
  read(scope: Scope, id: string, revision?: number): Promise<Artifact>;
  publish(scope: Scope, input: unknown): Promise<Artifact>;
  close(): void;
};

export default function workbenchArtifacts(pi: ExtensionAPI) {
  const databasePath = process.env.BEICHEN_ARTIFACT_DATABASE;
  const access = process.env.BEICHEN_ARTIFACT_ACCESS;
  const taskId = process.env.BEICHEN_ARTIFACT_TASK_ID;
  const stateDirectory = process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
  if (!databasePath || !path.isAbsolute(databasePath) || !stateDirectory || !path.isAbsolute(stateDirectory) ||
    (access !== "read" && access !== "publish")) return;
  const require = createRequire(import.meta.url);
  const { openNativeArtifactStore, resolveArtifactScope } = require("../../electron/artifacts/native.cjs") as {
    openNativeArtifactStore(databasePath: string, stateDirectory: string): Store;
    resolveArtifactScope(databasePath: string, root: string, sessionId: string, taskId?: string): Promise<Scope>;
  };
  let store: Store | undefined;
  const getStore = () => store ??= openNativeArtifactStore(databasePath, stateDirectory);
  const scope = (ctx: ExtensionContext, name: string): Promise<Scope> => {
    if (ctx.mode !== "rpc" || !pi.getActiveTools().includes(name)) throw new Error("Artifacts are unavailable in this route");
    return resolveArtifactScope(databasePath, ctx.cwd, ctx.sessionManager.getSessionId(), taskId);
  };

  pi.registerTool({
    name: "read_artifact",
    label: "Read artifact",
    description: "List structured artifact metadata owned by this exact session and task, or read a specified artifact revision. Large artifact bodies are available in the workbench.",
    parameters: { type: "object", properties: {
      id: { type: "string", maxLength: 128 }, revision: { type: "integer", minimum: 1 }, includeContent: { type: "boolean" },
    }, additionalProperties: false },
    async execute(_id, args, _signal, _update, ctx) {
      const bound = await scope(ctx, "read_artifact");
      const input = args as { id?: string; revision?: number; includeContent?: boolean };
      if ((!input.id && input.revision !== undefined) || (input.revision !== undefined && !Number.isSafeInteger(input.revision))) throw new Error("Select a valid artifact revision");
      let result: unknown;
      if (input.id) {
        const { content, ...metadata } = await getStore().read(bound, input.id, input.revision);
        result = input.includeContent && Buffer.byteLength(JSON.stringify(content), "utf8") <= 24 * 1024
          ? { ...metadata, content } : { ...metadata, ...(input.includeContent ? { contentAvailableInWorkbench: true } : {}) };
      } else {
        result = (await getStore().list(bound)).slice(0, 50);
      }
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });

  if (access === "publish") {
    pi.registerTool({
      name: "publish_artifact",
      label: "Publish structured artifact",
      description: "Publish a versioned artifact for this session. Kinds: plan (overview and sections with id, title, body, optional dependsOn/files/verification/commands, where commands are the exact project-root command prefixes that verify the section, such as npm test), architecture (overview, nodes with optional source links, directed edges, optional mermaid diagram), interactive (typed toggle/select/slider/search controls, datasets, table/bar/line/area/scatter/metric views with optional filter/filters), verification (overview, checks with id, label, state and optional toolCallId, optional recordingIds and timestamped screenshot/DOM replay steps), canvas (sandboxed interactive HTML/SVG/Canvas prototype or MCP ui:// resource rendered inside an isolated allow-scripts CSP iframe). For revisions supply id and baseRevision. Use workspace-relative source paths.",
      executionMode: "sequential",
      parameters: { type: "object", properties: {
        id: { type: "string", maxLength: 128 }, baseRevision: { type: "integer", minimum: 1 },
        kind: { type: "string", enum: ["plan", "architecture", "interactive", "verification", "canvas"] }, title: { type: "string", maxLength: 512 },
        content: { type: "object", additionalProperties: true }, sourceRequestId: { type: "string", maxLength: 128 },
      }, required: ["kind", "title", "content"], additionalProperties: false },
      async execute(_id, args, signal, _update, ctx) {
        const bound = await scope(ctx, "publish_artifact");
        signal?.throwIfAborted();
        const { content: _content, ...metadata } = await getStore().publish(bound, args);
        return { content: [{ type: "text", text: JSON.stringify(metadata) }], details: metadata };
      },
    });
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "rpc") pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "read_artifact" && name !== "publish_artifact"));
  });
  pi.on("session_shutdown", () => { store?.close(); store = undefined; });
}
