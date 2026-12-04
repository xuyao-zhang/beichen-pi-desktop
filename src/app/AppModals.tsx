import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { ArrowUp, Puzzle, ShieldCheck, Sparkles } from "lucide-react";
import type { Translate } from "../App";
import { withDeferredCopy } from "./deferredCopy";
import { ModalCard } from "../WorkbenchModal";
import { extensionDialogInitialValue } from "../uiUtils";
import type { AuthPromptRequest, ExtensionDialog, Locale } from "../types";
import { safetyStatement } from "../safetyCopy";

const PRIMARY_BTN_STYLE: CSSProperties = {
  background: "var(--wb-accent)",
  borderColor: "var(--wb-accent)",
  color: "var(--wb-accent-text)",
};
const SECONDARY_BTN_STYLE: CSSProperties = {
  color: "var(--wb-text)",
  background: "var(--wb-raised)",
  borderColor: "var(--wb-strong-border)",
};

/** Suppresses the resting focus outline on the non-interactive modal container while preserving inner :focus-visible rings. */
function useQuietModalFocus(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const card = ref.current?.closest<HTMLElement>(".modal-card");
    if (card) card.style.outline = "none";
  }, [ref]);
}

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
  const anchorRef = useRef<HTMLDivElement>(null);
  useQuietModalFocus(anchorRef);
  const prompt = request.prompt;

  if (prompt.type === "select") {
    return (
      <ModalCard className="auth-modal" icon={<Sparkles size={20} />} title={prompt.message} onEscape={onCancel}>
          <div className="auth-options" ref={anchorRef}>
            {prompt.options?.map((option) => (
              <button key={option.id} onClick={() => onSubmit(option.id)}>
                <strong>{option.label}</strong>
                {option.description ? <span>{option.description}</span> : null}
              </button>
            ))}
          </div>
          <div className="modal-actions">
            <button type="button" className="wb-btn" style={SECONDARY_BTN_STYLE} onClick={onCancel}>{t("cancel")}</button>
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
        <div className="modal-actions" ref={anchorRef}>
          <button type="button" className="wb-btn" style={SECONDARY_BTN_STYLE} onClick={onCancel}>{t("cancel")}</button>
          <button className="wb-btn wb-btn--primary" style={PRIMARY_BTN_STYLE} type="submit" disabled={!value.trim()}>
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
  const actionsRef = useRef<HTMLDivElement>(null);
  useQuietModalFocus(actionsRef);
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
        <div className="modal-actions" ref={actionsRef}>
          <button type="button" className="wb-btn" style={SECONDARY_BTN_STYLE} disabled={responding} onClick={() => void respond({ cancelled: true })}>{t("cancel")}</button>
          <button
            type="button"
            className="wb-btn wb-btn--primary"
            style={PRIMARY_BTN_STYLE}
            disabled={responding}
            onClick={() => void respond(dialog.method === "confirm" ? { confirmed: true } : { value })}
          >
            {t("confirm")}
          </button>
        </div>
    </ModalCard>
  );
}

export function SecurityNoticeModal({ locale, onAccept, onLocale }: {
  locale: Locale;
  onAccept: () => void;
  onLocale?: (next: Locale) => void;
}) {
  const zh = locale === "zh";
  const bodyId = useId();
  const actionsRef = useRef<HTMLDivElement>(null);
  useQuietModalFocus(actionsRef);
  return (
    <ModalCard className="security-notice-modal" backdropClassName="security-notice-backdrop" icon={<ShieldCheck size={20} />}
      title={zh ? "使用前请确认安全边界" : "Understand the security boundary"} describedBy={bodyId}>
        {onLocale ? (
          <div className="security-notice-locale" style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
            <div className="wb-segmented" role="group" aria-label={zh ? "界面语言" : "Language"}>
              <button type="button" className="wb-segment" aria-pressed={locale === "zh"} onClick={() => onLocale("zh")}>中文</button>
              <button type="button" className="wb-segment" aria-pressed={locale === "en"} onClick={() => onLocale("en")}>English</button>
            </div>
          </div>
        ) : null}
        <p id={bodyId}>{safetyStatement(locale).slice(0, 2).join(" ")}</p>
        <ul>
          <li>{zh ? "只打开可信项目，不安装来源不明的技能或扩展。" : "Open only trusted projects and extensions."}</li>
          <li>{zh ? "重要文件先使用 Git 或离线备份保护。" : "Protect important work with Git or offline backups."}</li>
          <li>{zh ? "提示词、附件、文件内容和工具结果可能发送给所选模型服务商。" : "Prompts, attachments, file content, and tool results may be sent to the selected model provider."}</li>
          <li>{zh ? "不要把密钥、隐私文件或无权上传的代码交给模型。" : "Do not provide secrets, private files, or code you are not authorized to upload."}</li>
        </ul>
        <div className="modal-actions" ref={actionsRef}>
          <button type="button" className="wb-btn" style={SECONDARY_BTN_STYLE} onClick={() => window.beichen.close()}>{zh ? "退出" : "Exit"}</button>
          <button className="wb-btn wb-btn--primary" style={PRIMARY_BTN_STYLE} type="button" onClick={onAccept}>{zh ? "我理解并继续" : "I understand and continue"}</button>
        </div>
    </ModalCard>
  );
}
