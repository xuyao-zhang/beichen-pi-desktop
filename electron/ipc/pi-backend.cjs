"use strict";

const { getActivePrivacyGate, resolveModelTargetWithBaseUrl } = require("../local-compute/privacy-gate.cjs");
const AIRGAP_PROMPT_COMMANDS = new Set(["prompt", "steer", "follow_up", "compact"]);

function createPiBackendClass({
  app,
  path,
  process,
  spawn,
  EventEmitter,
  setTimeout,
  clearTimeout,
  ROOT_DIR,
  PI_BASE_RPC_ARGS,
  CONTEXT_SCOPE_COMMANDS,
  GOVERNED_RUN_COMMANDS,
  POLICY_COMMAND,
  POLICY_REQUIRED,
  POWERSHELL_TOOL,
  RULES_COMMAND,
  RULES_REQUIRED,
  OPERATOR_COMMAND,
  COMPOSER_COMMAND,
  DIAGNOSTIC_TAIL_LINES,
  PiStderrReader,
  allowsContextReports,
  normalizeContextPolicy,
  normalizeContextTarget,
  normalizePermissionMode,
  hasNativePermissionPolicy,
  workspaceToolsEnabled,
  createRendererEventCoalescer,
  searchToolsEnvironment,
  buildSystemPrompt,
  getProfile,
  pathsEqual,
  stopChild,
  unpackedPath,
  applyCustomApiEnvironment,
  resolveNodeRuntime,
  resolvePiCli,
  resolveContextExtension,
  resolveWorkspaceExtension,
  resolvePermissionExtension,
  resolveRulesExtension,
  resolveArtifactExtension,
  resolveMcpExtension,
  resolveOperatorExtension,
  resolveComposerExtension,
  workspaceStateDirectory,
  rulesRuntimeOptions,
  sessionDatabasePath,
  artifactDatabasePath,
  resolveSandboxHelper,
  pluginPiContributions,
  getProjectEnvironment,
  getWorktreeArchiveIpc,
  readAppSettings,
  PI_AGENT_DIR,
}) {
  return class PiBackend {
    constructor(ownerWindow, config, observeEvent = undefined, { filterEnvironment, bindMcp, bindWeb, bindOperator, bindComposer, bindProjectEnv, documents } = {}) {
      this.ownerWindow = ownerWindow;
      this.config = config;
      this.observeEvent = observeEvent;
      this.filterEnvironment = filterEnvironment;
      this.bindMcp = bindMcp;
      this.bindWeb = bindWeb;
      this.bindOperator = bindOperator;
      this.bindComposer = bindComposer;
      this.bindProjectEnv = bindProjectEnv;
      this.documents = documents;
      this.child = null;
      this.stdoutBuffer = "";
      this.stderrTail = [];
      this.pending = new Map();
      this.sequence = 0;
      this.nativeEvents = new EventEmitter();
      this.stderrEvents = new EventEmitter();
      this.readySignalSent = false;
      this.stopPromise = null;
      this.contextEnabled = allowsContextReports(config);
    }

    emit(channel, payload) {
      try {
        this.observeEvent?.(this, channel, payload);
      } catch {
        if (!this.ownerWindow.isDestroyed()) this.ownerWindow.webContents.send("workbench:tasks", null);
      }
      if (channel === "pi:event") this.nativeEvents.emit("pi", payload);
      if (channel === "backend:status" && (payload.state === "stopped" || payload.state === "error")) {
        this.nativeEvents.emit("pi", { type: "worker_exit" });
      }
      if (!this.ownerWindow.isDestroyed()) {
        // r3-ux: the renderer gets accumulated tool output at most 10 times a second per tool (observers above see every event).
        this.rendererEvents ??= createRendererEventCoalescer((name, data) => {
          if (!this.ownerWindow.isDestroyed()) this.ownerWindow.webContents.send(name, data);
        });
        this.rendererEvents.send(channel, payload);
      }
    }

    onNativeEvent(listener) {
      this.nativeEvents.on("pi", listener);
      return () => this.nativeEvents.off("pi", listener);
    }

    onStderr(listener) {
      this.stderrEvents.on("line", listener);
      return () => this.stderrEvents.off("line", listener);
    }

    releaseToolBindings() {
      this.mcpBinding?.revoke();
      this.mcpBinding = undefined;
      this.webBinding?.close();
      this.webBinding = undefined;
      const operator = this.operatorBinding;
      this.operatorBinding = undefined;
      try { operator?.dispose(); } catch { process.stderr.write("Operator question settlement unavailable.\n"); }
      this.projectEnvBinding?.close();
      this.projectEnvBinding = undefined;
    }

    buildArgs() {
      const profile = getProfile(this.config.profile);
      const lightRoute = this.config.routeTier === "light";
      // Never let an opened folder trust itself: a trusted project's .pi/settings.json can name an arbitrary
      // package-manager executable that Pi runs on the host for missing project packages before any permission check.
      const args = [...PI_BASE_RPC_ARGS];
      // r4-plugins: enabled plugins add skills and prompt templates; approved ones add Pi extensions (and their tools).
      const plugins = pluginPiContributions(this.config);
      this.pluginKey = plugins.key;

      if (!this.config.sessionPath || !this.config.inheritSessionSelection) {
        if (this.config.provider) args.push("--provider", this.config.provider);
        if (this.config.modelId) args.push("--model", this.config.modelId);
        args.push("--thinking", this.config.thinkingLevel || profile.recommendedThinking);
      }
      if (this.config.sessionPath) args.push("--session", this.config.sessionPath);

      args.push("--system-prompt", buildSystemPrompt(this.config.surface, this.config.profile, this.config.routeTier));

      if (lightRoute) {
        args.push("--no-tools", "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-context-files");
      } else if (this.config.surface === "chatgpt") {
        args.push("--no-tools");
      } else if (!workspaceToolsEnabled(this.config)) {
        // r2-safety: an unknown surface or route never starts Pi with built-in tools the permission extension does not gate.
        args.push("--no-tools", "--no-skills", "--no-extensions", "--no-prompt-templates");
      } else {
        const tools = ["read", POWERSHELL_TOOL, "edit", "write", "grep", "find", "ls"];
        if (this.contextEnabled) tools.push("beichen_recall_tool_result");
        if (workspaceToolsEnabled(this.config)) tools.push("apply_patch", "multi_edit", "read_artifact", "publish_artifact");
        if (this.mcpBinding) tools.push("mcp_list", "mcp_call");
        if (this.webBinding) tools.push("web_search", "web_fetch");
        if (this.operatorBinding) tools.push("AskUserQuestion", "TodoWrite");
        if (this.documents) tools.push("read_document");
        if (this.projectEnvBinding) tools.push(...this.projectEnvBinding.tools);
        tools.push(...plugins.tools.filter((tool) => !tools.includes(tool)));
        args.push("--no-extensions");
        args.push("--tools", tools.join(","));
        if (workspaceToolsEnabled(this.config)) args.push("--extension", resolveRulesExtension(), "--extension", resolvePermissionExtension());
        args.push("--extension", resolveContextExtension());
        if (workspaceToolsEnabled(this.config)) args.push("--extension", resolveWorkspaceExtension());
        if (workspaceToolsEnabled(this.config)) args.push("--extension", resolveArtifactExtension());
        if (this.mcpBinding) args.push("--extension", resolveMcpExtension());
        if (this.webBinding) args.push("--extension", unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "web-tools.ts")));
        if (this.operatorBinding) args.push("--extension", resolveOperatorExtension());
        if (this.documents) args.push("--extension", this.documents.extension);
        if (this.composerAssist) args.push("--extension", resolveComposerExtension());
        for (const extension of this.projectEnvBinding?.extensions ?? []) args.push("--extension", extension);
        // r2-safety: a folder the person explicitly trusted adds its skills and prompt templates (text only).
        args.push(...getProjectEnvironment().trustArgs(this.config.cwd));
        args.push(...plugins.args);
      }

      return args;
    }

    assertAirGapAllowed() {
      const gate = getActivePrivacyGate();
      if (!gate?.isAirGapped?.()) return;
      const target = resolveModelTargetWithBaseUrl(
        {
          provider: this.config?.provider,
          modelId: this.config?.modelId,
          baseUrl: this.config?.baseUrl,
        },
        { readAppSettings, piAgentDir: PI_AGENT_DIR },
      );
      const check = gate.assertModelAllowed(target);
      if (!check?.allowed) {
        throw Object.assign(new Error(check?.reason || "Air-Gapped privacy mode blocks non-loopback models."), {
          code: check?.code || "airgap_cloud_model_blocked",
        });
      }
    }

    start() {
      if (this.child) return;
      if (this.stopPromise) throw new Error("Pi 引擎正在停止");
      this.assertAirGapAllowed();

      // A PiBackend instance can be reused after an unexpected process exit. All
      // process-scoped state must therefore be reset before every spawn.
      this.readySignalSent = false;
      this.stdoutBuffer = "";
      this.stderrTail = [];
      this.stderrReader = new PiStderrReader();
      this.contextRun = 0;
      this.contextTransitions = 0;
      this.rawContextTransitions = [];
      this.clearContextReport();
      this.releaseToolBindings();
      applyCustomApiEnvironment();
      const cliPath = resolvePiCli();
      const profile = getProfile(this.config.profile);
      try { this.mcpBinding = this.bindMcp?.(this); }
      catch { process.stderr.write("MCP broker binding unavailable.\n"); }
      try { this.webBinding = this.bindWeb?.(this); }
      catch { process.stderr.write("Web evidence broker binding unavailable.\n"); }
      try { this.operatorBinding = this.bindOperator?.(this); }
      catch { process.stderr.write("Operator broker binding unavailable.\n"); }
      try { this.composerAssist = this.bindComposer?.(this); }
      catch {
        this.composerAssist = undefined;
        process.stderr.write("Composer assist binding unavailable.\n");
      }
      try { this.projectEnvBinding = this.bindProjectEnv?.(this); }
      catch { process.stderr.write("Outside-file approval broker binding unavailable.\n"); }
      const privacyGate = getActivePrivacyGate();
      const privacyMode = privacyGate?.getMode?.();
      const privacyModeFile = privacyGate?.getStatus?.()?.modeFilePath;
      const env = {
        ...searchToolsEnvironment(this.filterEnvironment?.(process.env) ?? process.env, { exclude: [this.config.cwd] }),
        ...this.mcpBinding?.environment,
        ...this.webBinding?.environment,
        ...this.operatorBinding?.environment,
        ...this.composerAssist?.environment,
        ...this.projectEnvBinding?.environment,
        ...(privacyMode ? { BEICHEN_PRIVACY_MODE: privacyMode } : {}),
        ...(privacyModeFile ? { BEICHEN_PRIVACY_MODE_FILE: privacyModeFile } : {}),
        BEICHEN_CONTEXT_MODE: profile.contextMode,
        BEICHEN_CONTEXT_POLICY: this.contextEnabled ? normalizeContextPolicy(this.config.contextPolicy) : "off",
        BEICHEN_CONTEXT_TARGET_TOKENS: String(normalizeContextTarget(this.config.contextTargetTokens)),
        BEICHEN_WORKBENCH_WORKSPACE_STATE: workspaceToolsEnabled(this.config) ? workspaceStateDirectory() : "",
        BEICHEN_WORKBENCH_RULES_STATE: workspaceToolsEnabled(this.config) ? rulesRuntimeOptions().stateDir : "",
        BEICHEN_WORKBENCH_SESSION_DATABASE: sessionDatabasePath(),
        BEICHEN_WORKBENCH_SANDBOX_HELPER: resolveSandboxHelper(),
        BEICHEN_WORKBENCH_PERMISSION_MODE: normalizePermissionMode(this.config.permissionMode),
        BEICHEN_ARTIFACT_DATABASE: workspaceToolsEnabled(this.config) ? artifactDatabasePath() : "",
        BEICHEN_ARTIFACT_ACCESS: workspaceToolsEnabled(this.config) ? "publish" : "",
        BEICHEN_ARTIFACT_TASK_ID: "",
        BEICHEN_DOCUMENT_HOST: this.documents?.host ?? "",
        FORCE_COLOR: "0",
      };
      if (!app.isPackaged) env.ELECTRON_RUN_AS_NODE = "1";

      this.emit("backend:status", { state: "starting", message: "正在启动 Pi 引擎" });
      let child;
      try {
        child = spawn(resolveNodeRuntime(), [cliPath, ...this.buildArgs()], {
          cwd: this.config.cwd,
          env,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        this.releaseToolBindings();
        this.emit("backend:status", {
          state: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      this.child = child;

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");

      child.stdout.on("data", (chunk) => {
        if (this.child === child) this.consumeStdout(chunk);
      });
      child.stderr.on("data", (chunk) => {
        if (this.child === child) this.consumeStderr(chunk);
      });

      let finalized = false;
      const handleProcessError = (error) => {
        if (finalized || this.child !== child) return;
        finalized = true;
        this.child = null;
        this.releaseToolBindings();
        this.clearContextReport();
        this.emit("backend:status", { state: "error", message: error.message });
        this.rejectPending(error);
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            // The process may have already exited after closing its input pipe.
          }
        }
      };

      // Without an error listener, an EPIPE from a crashed child can terminate the
      // Electron main process before the child-process exit event is delivered.
      child.stdin.on("error", handleProcessError);
      child.once("error", handleProcessError);

      child.once("exit", (code, signal) => {
        if (finalized) return;
        finalized = true;
        if (this.child !== child) return;
        this.stderrReader.finish(
          (line) => this.rememberDiagnostic(line),
          (line) => this.stderrEvents.emit("line", line),
        );
        const details = this.stderrTail.at(-1) || `Pi 已退出（${code ?? signal ?? "unknown"}）`;
        this.child = null;
        this.releaseToolBindings();
        this.clearContextReport();
        this.emit("backend:status", { state: "stopped", message: details });
        this.rejectPending(new Error(details));
      });
    }

    rememberDiagnostic(line) {
      this.stderrTail.push(line);
      if (this.stderrTail.length > DIAGNOSTIC_TAIL_LINES) this.stderrTail.shift();
    }

    clearContextReport() {
      this.eligibleContextRun = 0;
      this.nextContextReport = null;
      if (this.contextEnabled) this.emit("context:report", null);
    }

    consumeStderr(chunk) {
      let currentReport;
      this.stderrReader ??= new PiStderrReader();
      this.stderrReader.consume(
        chunk,
        (report) => {
          if (!this.contextEnabled || this.contextTransitions || this.rawContextTransitions.length) return;
          if (report.run === this.eligibleContextRun) currentReport = report;
          // Stderr and stdout are independent pipes. Retain one report that
          // arrives before its corresponding agent_start on stdout.
          else if (report.run === this.contextRun + 1) this.nextContextReport = report;
        },
        (line) => this.rememberDiagnostic(line),
        (line) => this.stderrEvents.emit("line", line),
      );
      if (currentReport) this.emit("context:report", currentReport);
    }

    startContextRun() {
      this.contextRun += 1;
      const report = this.nextContextReport;
      this.nextContextReport = null;
      if (this.contextTransitions || this.rawContextTransitions.length) return;
      this.eligibleContextRun = this.contextRun;
      this.emit("context:report", report?.run === this.contextRun ? report : null);
    }

    consumeStdout(chunk) {
      this.stdoutBuffer += chunk;
      let newlineIndex;
      while ((newlineIndex = this.stdoutBuffer.indexOf("\n")) >= 0) {
        const raw = this.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, "");
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
        if (!raw.trim()) continue;

        let message;
        try {
          message = JSON.parse(raw);
        } catch {
          this.rememberDiagnostic(`无法解析 Pi 输出：${raw.slice(0, 180)}`);
          continue;
        }

        if (!this.readySignalSent) {
          this.readySignalSent = true;
          this.emit("backend:status", { state: "ready", message: "Pi 引擎已就绪" });
        }

        if (message.type === "response" && message.id && this.pending.has(message.id)) {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.success) pending.resolve(message.data ?? null);
          else pending.reject(new Error(message.error || `${message.command || "command"} failed`));
          continue;
        }
        if (message.type === "response" && this.rawContextTransitions.length) {
          const transitionIndex = this.rawContextTransitions.findIndex(
            (transition) => transition.type === message.command && transition.id === message.id,
          );
          if (transitionIndex >= 0) this.rawContextTransitions.splice(transitionIndex, 1);
        }

        if (message.type === "agent_start" && this.contextEnabled) this.startContextRun();
        if (message.type === "agent_settled" && workspaceToolsEnabled(this.config)) getWorktreeArchiveIpc().wake();
        this.emit("pi:event", message);
      }
    }

    async command(payload, timeoutMs, beforeWrite) {
      if (AIRGAP_PROMPT_COMMANDS.has(payload?.type)) {
        this.assertAirGapAllowed();
      }
      if (workspaceToolsEnabled(this.config) && GOVERNED_RUN_COMMANDS.has(payload.type)) {
        const capabilities = await this.nativeWorkbenchExtensions();
        if (!capabilities.permission) throw new Error(POLICY_REQUIRED);
        if (!capabilities.rules) throw new Error(RULES_REQUIRED);
      }
      beforeWrite?.();
      const result = await this.sendCommand(payload, timeoutMs);
      if (payload.type === "get_commands" && Array.isArray(result?.commands)) {
        return { ...result, commands: result.commands.filter(({ name }) => ![POLICY_COMMAND, RULES_COMMAND, OPERATOR_COMMAND, COMPOSER_COMMAND].includes(name)) };
      }
      return result;
    }

    async nativePermissionPolicyAvailable() {
      return (await this.nativeWorkbenchExtensions()).permission;
    }

    async nativeWorkbenchExtensions() {
      this.start();
      const child = this.child;
      const extensions = await this.sendCommand({ type: "get_commands" }, 15_000);
      if (child !== this.child) throw new Error("Pi 引擎在扩展检查期间已变更");
      const rules = extensions?.commands?.some(({ name, source, sourceInfo }) =>
        name === RULES_COMMAND && source === "extension" && pathsEqual(sourceInfo?.path, resolveRulesExtension()));
      const operator = this.operatorBinding && [OPERATOR_COMMAND, "grill-me"].every((command) =>
        extensions?.commands?.some(({ name, source, sourceInfo }) =>
          name === command && source === "extension" && pathsEqual(sourceInfo?.path, resolveOperatorExtension())));
      return { permission: hasNativePermissionPolicy(extensions?.commands, resolvePermissionExtension()), rules: rules === true,
        operator: operator === true };
    }

    sendCommand(payload, timeoutMs) {
      this.start();
      const child = this.child;
      const id = payload.id || `desktop-${Date.now()}-${++this.sequence}`;
      if (this.pending.has(id)) return Promise.reject(new Error("Pi 命令 ID 已在使用"));
      const command = { ...payload, id };
      const effectiveTimeout =
        timeoutMs || (payload.type === "compact" || payload.type === "export_html" ? 10 * 60_000 : 120_000);

      const changesContextScope = this.contextEnabled && CONTEXT_SCOPE_COMMANDS.has(payload.type);
      if (changesContextScope) {
        this.contextTransitions += 1;
        this.clearContextReport();
      }
      const response = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${payload.type} 超时`));
        }, effectiveTimeout);
        this.pending.set(id, { resolve, reject, timer });

        try {
          child.stdin.write(`${JSON.stringify(command)}\n`, (error) => {
            if (!error || !this.pending.has(id)) return;
            clearTimeout(timer);
            this.pending.delete(id);
            reject(error);
          });
        } catch (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        }
      });
      if (!changesContextScope) return response;
      return response.finally(() => {
        if (this.child === child) this.contextTransitions -= 1;
      });
    }

    raw(payload) {
      this.start();
      const child = this.child;
      let transition;
      if (this.contextEnabled && CONTEXT_SCOPE_COMMANDS.has(payload?.type)) {
        transition = { type: payload.type, id: payload.id };
        this.rawContextTransitions.push(transition);
        this.clearContextReport();
      }
      return new Promise((resolve, reject) => {
        const onWritten = (error) => {
          if (!error) {
            resolve();
            return;
          }
          if (transition && this.child === child) {
            this.rawContextTransitions = this.rawContextTransitions.filter((pending) => pending !== transition);
          }
          reject(error);
        };
        try {
          child.stdin.write(`${JSON.stringify(payload)}\n`, onWritten);
        } catch (error) {
          onWritten(error);
        }
      });
    }

    rejectPending(error) {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(error);
      }
      this.pending.clear();
    }

    async stop() {
      if (this.stopPromise) return this.stopPromise;
      if (!this.child) return;
      const child = this.child;
      this.child = null;
      this.releaseToolBindings();
      this.nativeEvents.emit("pi", { type: "worker_exit" });
      this.clearContextReport();
      this.rejectPending(new Error("Pi 引擎正在重启"));

      // The stop is done when the process is gone AND its pipes are closed (see app/child-stop.cjs), so no pipe flush is
      // still queued for libuv when the app goes on to quit.
      const stopPromise = stopChild(child, { timers: { setTimeout, clearTimeout } });

      this.stopPromise = stopPromise;
      try {
        await stopPromise;
      } finally {
        if (this.stopPromise === stopPromise) this.stopPromise = null;
      }
    }
  };
}

module.exports = { createPiBackendClass };
