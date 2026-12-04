"use strict";

function attachSmokeHarnesses({
  win,
  record,
  webContentsId,
  onAppLoaded,
  deps: {
    app,
    BrowserWindow,
    shell,
    crypto,
    fs,
    path,
    process,
    setTimeout,
    PI_AGENT_DIR,
    isPathInside,
    envNameForProvider,
    appSettingsPath,
    readJson,
    applyCustomApiEnvironment,
    clearModelRuntime,
    pendingAuthPrompts,
    rejectAuthPromptsForSender,
    ensureBackend,
    restartBackend,
    setRuntimeModel,
    setRuntimeThinking,
    saveCustomApi,
    deleteCustomApi,
  },
}) {
  const captureArg = process.argv.find((arg) => arg.startsWith("--capture-ui="));
  const smokeArg = process.argv.find((arg) => arg.startsWith("--smoke-output="));
  const controlsSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-controls-output="));
  const customApiSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-output="));
  const fixesSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-fixes-output="));
  const contextBenchmarkArg = process.argv.find((arg) => arg.startsWith("--benchmark-context-output="));
  const liveThinkingSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-live-thinking-output="));

  if (liveThinkingSmokeArg) {
    const liveThinkingOutputPath = liveThinkingSmokeArg.slice("--smoke-live-thinking-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const settingsFile = appSettingsPath();
        const settingsExisted = fs.existsSync(settingsFile);
        const settingsSnapshot = settingsExisted ? fs.readFileSync(settingsFile) : null;
        const original = { ...record.config };
        const report = { success: false, profile: "ghost" };
        let sessionFile;
        try {
          await restartBackend(record, {
            cwd: original.cwd,
            surface: "codex",
            profile: "ghost",
            routeTier: "full",
            provider: original.provider,
            modelId: original.modelId,
            thinkingLevel: "max",
            sessionPath: undefined,
          });
          const backend = ensureBackend(record);
          await backend.command({
            type: "prompt",
            message: "这是实时 thinking 界面验证，不要调用任何工具。请在内部详细比较四种分布式一致性协议在双区域故障、网络分区、写入延迟和恢复复杂度方面的差异，完成充分推理后最终只输出一行推荐。",
          });
          const deadline = Date.now() + 3 * 60_000;
          let observation;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 350));
            observation = await win.webContents.executeJavaScript(`(() => {
              const panel = document.querySelector('.thinking-only-message.live .thinking-content');
              const liveBadge = document.querySelector('.thinking-only-message.live .reasoning-live-badge');
              return {
                thinkingChars: panel?.innerText?.length || 0,
                liveBadge: liveBadge?.textContent?.trim() || '',
                thinkingOnly: Boolean(document.querySelector('.thinking-only-message.live')),
                toolTimelineVisible: Boolean(document.querySelector('.tool-timeline')),
              };
            })()`);
            if (observation?.thinkingChars >= 120 && observation?.liveBadge) break;
            const state = await backend.command({ type: "get_state" });
            if (!state?.isStreaming) break;
          }
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(liveThinkingOutputPath), { recursive: true });
          fs.writeFileSync(liveThinkingOutputPath, image.toPNG());
          const stateDuringCapture = await backend.command({ type: "get_state" });
          report.observation = observation;
          report.stateDuringCapture = { isStreaming: stateDuringCapture?.isStreaming, thinkingLevel: stateDuringCapture?.thinkingLevel };
          report.success = Boolean(
            observation?.thinkingChars >= 120 &&
            observation?.liveBadge &&
            observation?.thinkingOnly &&
            !observation?.toolTimelineVisible &&
            stateDuringCapture?.isStreaming
          );
          if (stateDuringCapture?.isStreaming) await backend.command({ type: "abort" });
          const settleDeadline = Date.now() + 30_000;
          while (Date.now() < settleDeadline) {
            const state = await backend.command({ type: "get_state" });
            if (!state?.isStreaming) {
              sessionFile = state?.sessionFile;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          if (record.backend) {
            await record.backend.stop();
            record.backend = null;
          }
          if (sessionFile) {
            const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
            const safe = isPathInside(sessionsRoot, sessionFile);
            try {
              if (safe && fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
              report.sessionCleanup = { safe, removed: safe && !fs.existsSync(sessionFile) };
              if (!report.sessionCleanup.removed) report.success = false;
            } catch (error) {
              report.sessionCleanup = { safe, removed: false, error: error instanceof Error ? error.message : String(error) };
              report.success = false;
            }
          } else {
            report.sessionCleanup = { safe: false, removed: false, error: "Session file was unavailable after live capture" };
            report.success = false;
          }
          try {
            if (settingsExisted && settingsSnapshot) fs.writeFileSync(settingsFile, settingsSnapshot);
            else if (fs.existsSync(settingsFile)) fs.unlinkSync(settingsFile);
            report.settingsRestored = true;
          } catch (error) {
            report.settingsRestored = false;
            report.settingsRestoreError = error instanceof Error ? error.message : String(error);
            report.success = false;
          }
          fs.writeFileSync(`${liveThinkingOutputPath}.json`, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (contextBenchmarkArg) {
    const benchmarkOutputPath = contextBenchmarkArg.slice("--benchmark-context-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const settingsFile = appSettingsPath();
        const settingsExisted = fs.existsSync(settingsFile);
        const settingsSnapshot = settingsExisted ? fs.readFileSync(settingsFile) : null;
        const original = { ...record.config };
        const generatedSessionFiles = [];
        const report = {
          success: false,
          model: { provider: original.provider, id: original.modelId },
          requestedThinkingLevel: "max",
          modes: [],
        };
        const requestedProfilesArg = process.argv.find((arg) => arg.startsWith("--benchmark-context-profiles="));
        const allowedProfiles = ["codex", "ultra", "quantum", "ghost"];
        const requestedProfiles = requestedProfilesArg
          ?.slice("--benchmark-context-profiles=".length)
          .split(",")
          .map((profile) => profile.trim())
          .filter((profile) => allowedProfiles.includes(profile));
        const profiles = requestedProfiles?.length ? [...new Set(requestedProfiles)] : allowedProfiles;
        const prompts = [
          "这是上下文占用基准的第 1 轮，禁止调用任何工具或读取文件。请在内部充分推理：为六个服务 A-F 设计两区域部署。约束：A 与 B 不得同区；C 必须与 A 同区；D 依赖 B 和 C；E 只能在区域二但故障时要由区域一接管；F 必须靠近 D；区域一容量 11，区域二容量 10；A-F 容量分别为 3、4、2、3、2、3；跨区依赖每条成本 5，同区成本 1；还要满足任一区域故障后核心链 A/C/D/F 中至少三个服务可在剩余区域以降级容量运行。比较可行方案并找出最低成本稳健方案。最终只输出一行：T1:<部署>|<成本>|<故障结论>。",
          "这是同一基准的第 2 轮，禁止调用工具。沿用上一轮状态并充分推理：现在区域二容量下降 2，B 的容量需求增加 1，新增约束是 D 与 F 在正常状态必须同区，但故障恢复时允许拆分；迁移一个服务成本 4，跨区依赖成本仍为 5。判断应保留原方案、局部迁移还是重新布局，并验证两种单区故障。最终只输出一行：T2:<策略>|<迁移集合>|<新成本>|<是否满足>。",
          "这是同一基准的第 3 轮，禁止调用工具。继续沿用前两轮结论并充分推理：加入三档流量低/中/高，概率 0.25/0.5/0.25；高流量时 A、B、D 各增加容量 1；每单位预留容量成本 2，故障时每个未恢复核心服务罚分 20。比较至少三个候选布局的期望成本、最坏情况和迁移代价，不能只看平均值。最终只输出一行：T3:<首选布局>|<期望成本>|<最坏成本>|<关键理由>。",
          "这是同一基准的第 4 轮，禁止调用工具。基于前三轮完整状态做最终压力复核：区域一发生故障的概率调整为 0.08，区域二为 0.12，同时要求正常状态跨区依赖不超过两条、任一故障下核心链恢复时间不超过 8 分钟；A/C 恢复各 2 分钟，B/D/F 各 3 分钟，可并行两项。检查前一轮首选是否仍最优，必要时修正，并给出唯一最终方案。最终只输出一行：T4:<最终布局>|<正常跨区数>|<最坏恢复时间>|<总评>。",
        ];

        const sumUsage = (messages) => messages
          .filter((message) => message?.role === "assistant" && message.usage)
          .reduce((totals, message) => {
            for (const key of ["input", "output", "reasoning", "cacheRead", "cacheWrite", "totalTokens"]) {
              totals[key] += Number(message.usage?.[key] || 0);
            }
            return totals;
          }, { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 });

        const runTurn = async (backend, prompt, turnNumber) => {
          const beforeMessages = await backend.command({ type: "get_messages" });
          const beforeCount = beforeMessages?.messages?.length || 0;
          await backend.command({ type: "prompt", message: prompt });
          const deadline = Date.now() + 5 * 60_000;
          let newMessages = [];
          let finalState;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 600));
            const [state, messageData] = await Promise.all([
              backend.command({ type: "get_state" }),
              backend.command({ type: "get_messages" }),
            ]);
            newMessages = (messageData?.messages || []).slice(beforeCount);
            finalState = state;
            if (!state?.isStreaming && newMessages.some((message) => message.role === "assistant")) break;
          }
          if (!newMessages.some((message) => message.role === "assistant")) {
            throw new Error(`第 ${turnNumber} 轮等待模型完成超时`);
          }
          const assistants = newMessages.filter((message) => message.role === "assistant");
          const failed = assistants.find((message) => message.stopReason === "error");
          if (failed) throw new Error(`第 ${turnNumber} 轮模型错误：${failed.errorMessage || "unknown"}`);
          const stats = await backend.command({ type: "get_session_stats" });
          const thinkingChars = assistants.reduce((sum, message) => sum + (
            Array.isArray(message.content)
              ? message.content.filter((block) => block.type === "thinking").reduce((blockSum, block) => blockSum + String(block.thinking || "").length, 0)
              : 0
          ), 0);
          const finalText = [...assistants].reverse().flatMap((message) =>
            Array.isArray(message.content)
              ? message.content.filter((block) => block.type === "text").map((block) => block.text || "")
              : [String(message.content || "")]
          ).find((text) => text.trim()) || "";
          const allAssistantText = assistants.flatMap((message) =>
            Array.isArray(message.content)
              ? message.content.filter((block) => block.type === "text").map((block) => String(block.text || ""))
              : [String(message.content || "")]
          ).join("\n");
          return {
            turn: turnNumber,
            context: stats?.contextUsage || null,
            usage: sumUsage(assistants),
            thinkingChars,
            assistantMessages: assistants.length,
            finalText: finalText.trim().slice(0, 300),
            internalMarkerLeak: /<\/?(?:reasoning_digest|reasoning_removed)(?:\s[^>]*)?>/i.test(allAssistantText),
            state: { sessionId: finalState?.sessionId, thinkingLevel: finalState?.thinkingLevel },
          };
        };

        try {
          for (const profile of profiles) {
            await restartBackend(record, {
              cwd: original.cwd,
              surface: "codex",
              profile,
              routeTier: "full",
              provider: original.provider,
              modelId: original.modelId,
              thinkingLevel: "max",
              sessionPath: undefined,
            });
            const backend = ensureBackend(record);
            const state = await backend.command({ type: "get_state" });
            const modeResult = {
              profile,
              model: state?.model ? { provider: state.model.provider, id: state.model.id } : null,
              effectiveThinkingLevel: state?.thinkingLevel,
              turns: [],
            };
            for (let index = 0; index < prompts.length; index += 1) {
              modeResult.turns.push(await runTurn(backend, prompts[index], index + 1));
            }
            const finalState = await backend.command({ type: "get_state" });
            const finalStats = await backend.command({ type: "get_session_stats" });
            modeResult.finalContext = finalStats?.contextUsage || null;
            modeResult.sessionTotals = finalStats?.tokens || null;
            report.modes.push(modeResult);
            if (finalState?.sessionFile) generatedSessionFiles.push(finalState.sessionFile);
            await backend.stop();
            record.backend = null;
          }
          report.success = report.modes.length === profiles.length && report.modes.every((mode) =>
            mode.turns.length === prompts.length && mode.turns.every((turn) => turn.context?.tokens != null && !turn.internalMarkerLeak));
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          if (record.backend) {
            await record.backend.stop();
            record.backend = null;
          }
          const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
          report.sessionCleanup = generatedSessionFiles.map((sessionFile) => {
            const safe = isPathInside(sessionsRoot, sessionFile);
            try {
              if (safe && fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
              return { file: path.basename(sessionFile), safe, removed: safe && !fs.existsSync(sessionFile) };
            } catch (error) {
              report.success = false;
              return { file: path.basename(sessionFile), safe, removed: false, error: error instanceof Error ? error.message : String(error) };
            }
          });
          if (report.sessionCleanup.length !== profiles.length || report.sessionCleanup.some((entry) => !entry.safe || !entry.removed)) {
            report.success = false;
          }
          try {
            if (settingsExisted && settingsSnapshot) {
              fs.writeFileSync(settingsFile, settingsSnapshot);
            } else if (fs.existsSync(settingsFile)) {
              fs.unlinkSync(settingsFile);
            }
            report.settingsRestored = true;
          } catch (error) {
            report.settingsRestored = false;
            report.settingsRestoreError = error instanceof Error ? error.message : String(error);
            report.success = false;
          }
          fs.mkdirSync(path.dirname(benchmarkOutputPath), { recursive: true });
          fs.writeFileSync(benchmarkOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (fixesSmokeArg) {
    const fixesOutputPath = fixesSmokeArg.slice("--smoke-fixes-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const originalOpenExternal = shell.openExternal;
        const openedExternalUrls = [];
        const report = { success: false };
        try {
          shell.openExternal = async (url) => {
            openedExternalUrls.push(url);
          };
          const windowsBefore = BrowserWindow.getAllWindows().length;
          await win.webContents.executeJavaScript(`
            for (const url of [
              "https://example.com/docs",
              "mailto:test@example.com",
              "file:///C:/Windows/System32/calc.exe",
              "javascript:globalThis.__unsafeLinkExecuted = true",
              "data:text/html,unsafe"
            ]) {
              const anchor = document.createElement("a");
              anchor.href = url;
              anchor.target = "_blank";
              anchor.rel = "noopener noreferrer";
              anchor.click();
            }
          `);
          await new Promise((resolve) => setTimeout(resolve, 250));
          const windowsAfter = BrowserWindow.getAllWindows().length;
          const unsafeExecuted = await win.webContents.executeJavaScript("Boolean(globalThis.__unsafeLinkExecuted)");

          let authPromptRejected = false;
          const authSmokeId = crypto.randomUUID();
          pendingAuthPrompts.set(authSmokeId, {
            senderId: webContentsId,
            resolve() {},
            reject() { authPromptRejected = true; },
          });
          rejectAuthPromptsForSender(webContentsId, "smoke cleanup");

          Object.assign(report, {
            success:
              windowsAfter === windowsBefore &&
              !unsafeExecuted &&
              openedExternalUrls.length === 2 &&
              openedExternalUrls.includes("https://example.com/docs") &&
              openedExternalUrls.includes("mailto:test@example.com") &&
              authPromptRejected &&
              !pendingAuthPrompts.has(authSmokeId),
            windowsBefore,
            windowsAfter,
            unsafeExecuted,
            openedExternalUrls,
            authPromptRejected,
            authPromptRemoved: !pendingAuthPrompts.has(authSmokeId),
          });
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          shell.openExternal = originalOpenExternal;
          fs.mkdirSync(path.dirname(fixesOutputPath), { recursive: true });
          fs.writeFileSync(fixesOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          if (record.backend) await record.backend.stop();
          app.exit(report.success ? 0 : 1);
        }
      }, 1200);
    });
  } else if (customApiSmokeArg) {
    const customApiOutputPath = customApiSmokeArg.slice("--smoke-custom-api-output=".length);
    const customApiBaseArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-base="));
    const customApiPromptArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-prompt="));
    const customApiExpectedArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-expected="));
    onAppLoaded(() => {
      setTimeout(async () => {
        const settingsFile = appSettingsPath();
        const modelsFile = path.join(PI_AGENT_DIR, "models.json");
        const settingsExisted = fs.existsSync(settingsFile);
        const modelsExisted = fs.existsSync(modelsFile);
        const settingsSnapshot = settingsExisted ? fs.readFileSync(settingsFile) : null;
        const modelsSnapshot = modelsExisted ? fs.readFileSync(modelsFile) : null;
        const secret = `beichen-smoke-${crypto.randomUUID()}`;
        const report = { success: false };
        try {
          const saved = await saveCustomApi(record, {
            name: "Beichen Custom API Smoke",
            baseUrl: customApiBaseArg?.slice("--smoke-custom-api-base=".length) || "http://127.0.0.1:65534/v1",
            api: "openai-completions",
            apiKey: secret,
            modelId: "beichen-smoke-model",
            modelName: "Beichen Smoke Model",
            contextWindow: 32768,
            maxTokens: 4096,
            reasoning: true,
            imageInput: false,
            extendedThinking: true,
            thinkingFormat: "openai",
            supportsDeveloperRole: false,
            authHeader: false,
            useApiKey: true,
          });
          const backend = ensureBackend(record);
          const [state, models] = await Promise.all([
            backend.command({ type: "get_state" }),
            backend.command({ type: "get_available_models" }),
          ]);
          const settingsText = fs.readFileSync(settingsFile, "utf8");
          const modelsText = fs.readFileSync(modelsFile, "utf8");
          const registered = (models?.models || []).some((model) =>
            model.provider === saved.providerId && model.id === saved.modelId);
          const encryptedAtRest = !settingsText.includes(secret) && settingsText.includes("encryptedApiKey");
          const modelsUseEnvironment = !modelsText.includes(secret) && modelsText.includes(envNameForProvider(saved.providerId));
          const publicShapeIsSafe = saved.customApis.every((entry) => !("apiKey" in entry) && !("encryptedApiKey" in entry));
          let promptVerified = true;
          let assistantText;
          if (customApiPromptArg) {
            const beforeMessages = await backend.command({ type: "get_messages" });
            const beforeAssistantCount = (beforeMessages?.messages || []).filter((message) => message.role === "assistant").length;
            await backend.command({ type: "prompt", message: customApiPromptArg.slice("--smoke-custom-api-prompt=".length) });
            const deadline = Date.now() + 45_000;
            while (Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 300));
              const [currentState, currentMessages] = await Promise.all([
                backend.command({ type: "get_state" }),
                backend.command({ type: "get_messages" }),
              ]);
              const assistants = (currentMessages?.messages || []).filter((message) => message.role === "assistant");
              if (!currentState?.isStreaming && assistants.length > beforeAssistantCount) {
                const lastAssistant = assistants.at(-1);
                assistantText = Array.isArray(lastAssistant?.content)
                  ? lastAssistant.content.filter((block) => block.type === "text").map((block) => block.text || "").join("")
                  : String(lastAssistant?.content || "");
                break;
              }
            }
            const expected = customApiExpectedArg?.slice("--smoke-custom-api-expected=".length);
            promptVerified = Boolean(assistantText) && (!expected || assistantText.includes(expected));
          }
          const deleted = await deleteCustomApi(record, saved.providerId);
          const removedFromPublicList = !deleted.customApis.some((entry) => entry.providerId === saved.providerId);
          Object.assign(report, {
            success:
              registered &&
              state?.model?.provider === saved.providerId &&
              state?.model?.id === saved.modelId &&
              encryptedAtRest &&
              modelsUseEnvironment &&
              publicShapeIsSafe &&
              promptVerified &&
              removedFromPublicList,
            providerId: saved.providerId,
            modelId: saved.modelId,
            registered,
            activeModel: state?.model ? { provider: state.model.provider, id: state.model.id } : null,
            encryptedAtRest,
            modelsUseEnvironment,
            publicShapeIsSafe,
            promptVerified,
            assistantText,
            removedFromPublicList,
          });
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          if (record.backend) await record.backend.stop();
          try {
            if (settingsExisted && settingsSnapshot) {
              fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
              fs.writeFileSync(settingsFile, settingsSnapshot);
            } else if (fs.existsSync(settingsFile)) {
              fs.unlinkSync(settingsFile);
            }
            if (modelsExisted && modelsSnapshot) {
              fs.mkdirSync(path.dirname(modelsFile), { recursive: true });
              fs.writeFileSync(modelsFile, modelsSnapshot);
            } else if (fs.existsSync(modelsFile)) {
              fs.unlinkSync(modelsFile);
            }
            applyCustomApiEnvironment(readJson(settingsFile, {}));
            clearModelRuntime();
            report.originalFilesRestored = true;
          } catch (restoreError) {
            report.originalFilesRestored = false;
            report.restoreError = restoreError instanceof Error ? restoreError.message : String(restoreError);
            report.success = false;
          }
          fs.mkdirSync(path.dirname(customApiOutputPath), { recursive: true });
          fs.writeFileSync(customApiOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (controlsSmokeArg) {
    const controlsOutputPath = controlsSmokeArg.slice("--smoke-controls-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const original = { ...record.config, routeTier: "full" };
        const report = { success: false };
        let generatedSessionDir;
        let generatedSessionFile;
        try {
          let backend = ensureBackend(record);
          let before = await backend.command({ type: "get_state" });
          if (!before?.sessionFile || !fs.existsSync(before.sessionFile)) {
            const sessionId = before?.sessionId || crypto.randomUUID();
            const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
            fs.mkdirSync(sessionsRoot, { recursive: true });
            if (before?.sessionFile && isPathInside(sessionsRoot, before.sessionFile)) {
              generatedSessionFile = before.sessionFile;
              fs.mkdirSync(path.dirname(generatedSessionFile), { recursive: true });
            } else {
              generatedSessionDir = fs.mkdtempSync(path.join(sessionsRoot, "beichen-pi-session-smoke-"));
              generatedSessionFile = path.join(generatedSessionDir, `${new Date().toISOString().replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
            }
            fs.writeFileSync(generatedSessionFile, `${JSON.stringify({
              type: "session",
              version: 3,
              id: sessionId,
              timestamp: new Date().toISOString(),
              cwd: record.config.cwd,
            })}\n`, "utf8");
            await restartBackend(record, { sessionPath: generatedSessionFile, routeTier: "full" });
            backend = ensureBackend(record);
            before = await backend.command({ type: "get_state" });
          }
          const available = await backend.command({ type: "get_available_thinking_levels" });
          const levels = available?.levels || ["off"];
          const requested = ["low", "medium", "off", "high", "xhigh", "max", "minimal"]
            .find((level) => levels.includes(level) && level !== before?.thinkingLevel) || before?.thinkingLevel || "off";
          const modelSwitch = before?.model
            ? await setRuntimeModel(record, before.model.provider, before.model.id)
            : null;
          const thinkingSwitch = await setRuntimeThinking(record, requested);
          const afterDirectSwitch = await backend.command({ type: "get_state" });
          const sameCwdVariant = process.platform === "win32"
            ? record.config.cwd.replace(/^([a-zA-Z]):/, (_match, drive) => `${drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()}:`)
            : path.join(record.config.cwd, ".");
          const sessionFileBeforeSameCwdRestart = (await backend.command({ type: "get_state" }))?.sessionFile;
          await restartBackend(record, { cwd: sameCwdVariant, routeTier: "full" });
          backend = ensureBackend(record);
          const afterSameCwdRestart = await backend.command({ type: "get_state" });
          const sameCwdSessionPreserved = Boolean(before?.sessionId) && afterSameCwdRestart?.sessionId === before.sessionId;
          const alternateProfile = record.config.profile === "quantum" ? "ghost" : "quantum";
          await restartBackend(record, { profile: alternateProfile, routeTier: "full" });
          backend = ensureBackend(record);
          const afterProfileSwitch = await backend.command({ type: "get_state" });
          await restartBackend(record, { routeTier: "light" });
          backend = ensureBackend(record);
          const afterLightRouteSwitch = await backend.command({ type: "get_state" });
          Object.assign(report, {
            success:
              thinkingSwitch.level === requested &&
              afterDirectSwitch?.thinkingLevel === requested &&
              sameCwdSessionPreserved &&
              afterProfileSwitch?.thinkingLevel === requested &&
              afterLightRouteSwitch?.thinkingLevel === requested,
            before: {
              provider: before?.model?.provider,
              modelId: before?.model?.id,
              thinkingLevel: before?.thinkingLevel,
            },
            availableLevels: levels,
            requested,
            modelSwitch,
            thinkingSwitch,
            afterDirectSwitch: afterDirectSwitch?.thinkingLevel,
            sameCwdVariant,
            sameCwdSessionPreserved,
            sessionIdBefore: before?.sessionId,
            sessionFileBeforeSameCwdRestart,
            configuredSessionPathAfterSameCwdRestart: record.config.sessionPath,
            sessionIdAfterSameCwdRestart: afterSameCwdRestart?.sessionId,
            sessionFileAfterSameCwdRestart: afterSameCwdRestart?.sessionFile,
            exercisedProfile: alternateProfile,
            afterProfileSwitch: afterProfileSwitch?.thinkingLevel,
            afterLightRouteSwitch: afterLightRouteSwitch?.thinkingLevel,
          });
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          try {
            await restartBackend(record, {
              cwd: original.cwd,
              surface: original.surface,
              profile: original.profile,
              routeTier: "full",
              provider: original.provider,
              modelId: original.modelId,
              thinkingLevel: original.thinkingLevel,
              sessionPath: original.sessionPath,
            });
            const restored = await ensureBackend(record).command({ type: "get_state" });
            report.restoredThinkingLevel = restored?.thinkingLevel;
          } catch (restoreError) {
            report.restoreError = restoreError instanceof Error ? restoreError.message : String(restoreError);
            report.success = false;
          }
          if (record.backend) await record.backend.stop();
          if (generatedSessionFile) {
            const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
            if (!isPathInside(sessionsRoot, generatedSessionFile) || (generatedSessionDir && !isPathInside(sessionsRoot, generatedSessionDir))) {
              report.generatedSessionCleanupError = "Generated session path escaped the Pi sessions directory";
              report.success = false;
            } else {
              try {
                if (fs.existsSync(generatedSessionFile)) fs.unlinkSync(generatedSessionFile);
                if (generatedSessionDir && fs.existsSync(generatedSessionDir)) fs.rmdirSync(generatedSessionDir);
                report.generatedSessionCleaned = !fs.existsSync(generatedSessionFile) && (!generatedSessionDir || !fs.existsSync(generatedSessionDir));
              } catch (cleanupError) {
                report.generatedSessionCleaned = false;
                report.generatedSessionCleanupError = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
                report.success = false;
              }
            }
          }
          fs.mkdirSync(path.dirname(controlsOutputPath), { recursive: true });
          fs.writeFileSync(controlsOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (smokeArg) {
    const smokeOutputPath = smokeArg.slice("--smoke-output=".length);
    const autoRouteSmoke = process.argv.includes("--smoke-auto-route");
    onAppLoaded(() => {
      setTimeout(async () => {
        let backend = ensureBackend(record);
        try {
          const before = await backend.command({ type: "get_state" });
          const beforeMessages = await backend.command({ type: "get_messages" });
          const beforeAssistantCount = (beforeMessages?.messages || []).filter((message) => message.role === "assistant").length;
          await backend.command({ type: "prompt", message: autoRouteSmoke ? "你好" : "只回复：北辰 Pi RPC 正常" });
          const deadline = Date.now() + 180_000;
          let settledMessages;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 700));
            const [state, currentMessages] = await Promise.all([
              backend.command({ type: "get_state" }),
              backend.command({ type: "get_messages" }),
            ]);
            const assistantCount = (currentMessages?.messages || []).filter((message) => message.role === "assistant").length;
            if (
              !state?.isStreaming &&
              assistantCount > beforeAssistantCount &&
              (state?.messageCount || 0) > (before?.messageCount || 0)
            ) {
              settledMessages = currentMessages.messages;
              break;
            }
          }
          if (!settledMessages) throw new Error("等待助手最终回复超时");
          const lastAssistant = [...settledMessages].reverse().find((message) => message.role === "assistant");
          const last = Array.isArray(lastAssistant?.content)
            ? lastAssistant.content.filter((block) => block.type === "text").map((block) => block.text || "").join("")
            : String(lastAssistant?.content || "");
          let restored;
          if (autoRouteSmoke) {
            await restartBackend(record, { routeTier: "full" });
            backend = ensureBackend(record);
            const [restoredState, restoredCommands, restoredMessages] = await Promise.all([
              backend.command({ type: "get_state" }),
              backend.command({ type: "get_commands" }),
              backend.command({ type: "get_messages" }),
            ]);
            restored = {
              routeTier: record.config.routeTier,
              thinkingLevel: restoredState?.thinkingLevel,
              commandCount: restoredCommands?.commands?.length || 0,
              messageCount: restoredMessages?.messages?.length || 0,
            };
          }
          await new Promise((resolve) => setTimeout(resolve, 900));
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(smokeOutputPath), { recursive: true });
          fs.writeFileSync(smokeOutputPath, image.toPNG());
          fs.writeFileSync(
            `${smokeOutputPath}.json`,
            `${JSON.stringify({
              success: lastAssistant?.stopReason !== "error",
              lastAssistantText: last,
              error: lastAssistant?.stopReason === "error" ? lastAssistant.errorMessage : undefined,
              provider: lastAssistant?.provider,
              model: lastAssistant?.model,
              usage: lastAssistant?.usage,
              autoRouteSmoke,
              restored,
            }, null, 2)}\n`,
            "utf8",
          );
          console.log(`[beichen-smoke] ${JSON.stringify(last)}`);
        } catch (error) {
          fs.writeFileSync(
            `${smokeOutputPath}.json`,
            `${JSON.stringify({ success: false, error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`,
            "utf8",
          );
          console.error("[beichen-smoke]", error);
        } finally {
          await backend.stop();
          app.exit(0);
        }
      }, 2200);
    });
  } else if (captureArg) {
    const capturePath = captureArg.slice("--capture-ui=".length);
    const captureLayoutReportArg = process.argv.find((arg) => arg.startsWith("--capture-layout-report="));
    onAppLoaded(() => {
      setTimeout(async () => {
        try {
          if (process.argv.includes("--capture-scroll-bottom")) {
            await win.webContents.executeJavaScript(
              "document.querySelector('.settings-content')?.scrollTo({ top: document.querySelector('.settings-content')?.scrollHeight || 0, behavior: 'instant' })",
            );
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          const captureTopContext = process.argv.includes("--capture-top-context");
          win.webContents.sendInputEvent({
            type: "mouseMove",
            x: captureTopContext ? 440 : 1320,
            y: captureTopContext ? 68 : 720,
            movementX: 0,
            movementY: 0,
          });
          await new Promise((resolve) => setTimeout(resolve, 180));
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(capturePath), { recursive: true });
          fs.writeFileSync(capturePath, image.toPNG());
          if (captureLayoutReportArg) {
            const reportPath = captureLayoutReportArg.slice("--capture-layout-report=".length);
            const layout = await win.webContents.executeJavaScript(`(() => {
              const rect = (selector) => {
                const value = document.querySelector(selector)?.getBoundingClientRect();
                return value ? { x: value.x, y: value.y, width: value.width, height: value.height, right: value.right } : null;
              };
              const search = document.querySelector('.sidebar-search');
              const input = document.querySelector('.sidebar-search input');
              const searchStyle = search ? getComputedStyle(search) : null;
              const inputStyle = input ? getComputedStyle(input) : null;
              return {
                viewport: { width: innerWidth, height: innerHeight },
                sidebarCollapsed: document.querySelector('.app-shell')?.classList.contains('sidebar-collapsed') || false,
                sidebar: rect('.sidebar'),
                workspace: rect('.workspace'),
                transcript: rect('.transcript-inner'),
                composer: rect('.composer'),
                search: rect('.sidebar-search'),
                searchStyle: searchStyle ? { backgroundColor: searchStyle.backgroundColor, borderColor: searchStyle.borderColor, color: searchStyle.color } : null,
                inputStyle: inputStyle ? { backgroundColor: inputStyle.backgroundColor, color: inputStyle.color, boxShadow: inputStyle.boxShadow } : null,
              };
            })()`);
            fs.mkdirSync(path.dirname(reportPath), { recursive: true });
            fs.writeFileSync(reportPath, `${JSON.stringify(layout, null, 2)}\n`, "utf8");
          }
        } finally {
          if (record.backend) await record.backend.stop();
          app.exit(0);
        }
      }, 5000);
    });
  }
}

module.exports = { attachSmokeHarnesses };
