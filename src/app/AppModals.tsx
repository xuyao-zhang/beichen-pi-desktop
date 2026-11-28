import { useId, useRef, useState } from "react";
import { ArrowUp, EyeOff, Puzzle, Sparkles } from "lucide-react";
import type { Translate } from "../App";
import { withDeferredCopy } from "./deferredCopy";
import { ModalCard } from "../WorkbenchModal";
import { extensionDialogInitialValue } from "../uiUtils";
import type { AuthPromptRequest, ExtensionDialog, Locale } from "../types";

// Sign-in, extension and first-run security dialogs open on demand (P0 entry budget); ModalCard keeps their semantics.
export function AuthPromptModal({
  request,
  onSubmit,
  onCancel,
  t: base,
  locale,
}: {
  request: AuthPromptRequest;
  onSubmit: (value: string) => void;
  onCancel: () => void;
  t: Translate;
  locale: Locale;
}) {
  const t = withDeferredCopy(locale, base);
  const [value, setValue] = useState("");
  const prompt = request.prompt;

  if (prompt.type === "select") {
    return (
      <ModalCard className="auth-modal" icon={<Sparkles size={20} />} title={prompt.message} onEscape={onCancel}>
          <div className="auth-options">
            {prompt.options?.map((option) => (
              <button key={option.id} onClick={() => onSubmit(option.id)}>
                <strong>{option.label}</strong>
                {option.description ? <span>{option.description}</span> : null}
              </button>
            ))}
          </div>
          <div className="modal-actions">
            <button type="button" onClick={onCancel}>{t("cancel")}</button>
          </div>
      </ModalCard>
    );
  }

  return (
    <ModalCard className="auth-modal" icon={<Sparkles size={20} />} title={prompt.message} onEscape={onCancel}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(value);
      }}>
        <input
          autoFocus
          type={prompt.type === "secret" ? "password" : "text"}
          value={value}
          placeholder={prompt.placeholder || t("inputPlaceholder")}
          aria-label={prompt.message}
          onChange={(event) => setValue(event.target.value)}
        />
        <div className="modal-actions">
          <button type="button" onClick={onCancel}>{t("cancel")}</button>
          <button className="primary-button" type="submit" disabled={!value.trim()}>
            {t("continue")}
            <ArrowUp size={15} />
          </button>
        </div>
    </ModalCard>
  );
}

export function ExtensionModal({
  dialog,
  onRespond,
  t: base,
  locale,
}: {
  dialog: ExtensionDialog;
  onRespond: (response: Record<string, unknown>) => Promise<void>;
  t: Translate;
  locale: Locale;
}) {
  const t = withDeferredCopy(locale, base);
  const [value, setValue] = useState(extensionDialogInitialValue(dialog));
  const [responding, setResponding] = useState(false);
  const respondingRef = useRef(false);
  const respond = async (response: Record<string, unknown>) => {
    if (respondingRef.current) return;
    respondingRef.current = true;
    setResponding(true);
    try {
      await onRespond(response);
    } finally {
      respondingRef.current = false;
      setResponding(false);
    }
  };
  const messageId = useId();
  return (
    <ModalCard className="extension-modal" icon={<Puzzle size={20} />} title={dialog.title || t("pluginRequest")}
      describedBy={dialog.message ? messageId : undefined} onEscape={responding ? undefined : () => void respond({ cancelled: true })}>
        {dialog.message ? <p id={messageId}>{dialog.message}</p> : null}
        {dialog.method === "select" ? (
          <div className="auth-options">
            {dialog.options?.map((option) => (
              <button disabled={responding} key={option} onClick={() => void respond({ value: option })}>{option}</button>
            ))}
          </div>
        ) : dialog.method === "input" || dialog.method === "editor" ? (
          <textarea
            autoFocus
            disabled={responding}
            value={value}
            aria-label={dialog.title || t("pluginRequest")}
            placeholder={dialog.placeholder}
            onChange={(event) => setValue(event.target.value)}
          />
        ) : null}
        <div className="modal-actions">
          <button disabled={responding} onClick={() => void respond({ cancelled: true })}>{t("cancel")}</button>
          <button
            className="primary-button"
            disabled={responding}
            onClick={() => void respond(dialog.method === "confirm" ? { confirmed: true } : { value })}
          >
            {t("confirm")}
          </button>
        </div>
    </ModalCard>
  );
}

export function SecurityNoticeModal({ locale, onAccept }: { locale: Locale; onAccept: () => void }) {
  const zh = locale === "zh";
  const bodyId = useId();
  return (
    <ModalCard className="security-notice-modal" backdropClassName="security-notice-backdrop" icon={<EyeOff size={20} />}
      title={zh ? "使用前请确认安全边界" : "Understand the security boundary"} describedBy={bodyId}>
        <p id={bodyId}>{zh
          ? "北辰 Pi 的 Agent 模式不是安全沙箱。确认后，它可以在你选择的工作目录中读取和修改文件、执行 PowerShell，并加载 Pi 技能与扩展。"
          : "Beichen Pi Agent mode is not a security sandbox. It can read and modify files, execute PowerShell, and load Pi skills and extensions in the workspace you select."}</p>
        <ul>
          <li>{zh ? "只打开可信项目，不安装来源不明的技能或扩展。" : "Open only trusted projects and extensions."}</li>
          <li>{zh ? "重要文件先使用 Git 或离线备份保护。" : "Protect important work with Git or offline backups."}</li>
          <li>{zh ? "提示词、附件、文件内容和工具结果可能发送给所选模型服务商。" : "Prompts, attachments, file content, and tool results may be sent to the selected model provider."}</li>
          <li>{zh ? "不要把密钥、隐私文件或无权上传的代码交给模型。" : "Do not provide secrets, private files, or code you are not authorized to upload."}</li>
        </ul>
        <div className="modal-actions">
          <button type="button" onClick={() => window.beichen.close()}>{zh ? "退出" : "Exit"}</button>
          <button className="primary-button" type="button" onClick={onAccept}>{zh ? "我理解并继续" : "I understand and continue"}</button>
        </div>
    </ModalCard>
  );
}
