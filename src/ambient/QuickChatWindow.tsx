import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Pin, PinOff, Sparkles, X } from "lucide-react";
import { Keycaps } from "../design/Keycaps.tsx";
import { usePreference } from "../settings/usePreferences.ts";
import { ambientCopy } from "./ambientCopy";
import "./ambient.css";

export default function QuickChatWindow() {
  const [locale] = usePreference("general.locale");
  const copy = ambientCopy(locale).quickChat;
  const api = window.beichen?.ambient;
  const [prompt, setPrompt] = useState("");
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [promoting, setPromoting] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (!api?.quickChatStatus) return;
    let active = true;
    void api.quickChatStatus().then((status) => {
      if (active && status) setAlwaysOnTop(status.alwaysOnTop);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api]);

  const togglePin = async () => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    try {
      const updated = await api?.configureQuickChat?.({ alwaysOnTop: next });
      if (updated) setAlwaysOnTop(updated.alwaysOnTop);
    } catch {
      // Keep UI responsive even if IPC is unavailable in preview.
    }
  };

  const closeWindow = () => {
    if (api?.toggleQuickChat) {
      void api.toggleQuickChat().catch(() => undefined);
    } else {
      window.close();
    }
  };

  const promote = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError(copy.emptyHint);
      inputRef.current?.focus();
      return;
    }
    if (!api?.promoteQuickChat || promoting) return;
    setPromoting(true);
    setError("");
    try {
      const result = await api.promoteQuickChat({ prompt: trimmed });
      if (result?.ok) {
        setPrompt("");
      } else {
        setError(copy.promoteFailed);
      }
    } catch {
      setError(copy.promoteFailed);
    } finally {
      setPromoting(false);
    }
  };

  return (
    <main className="amb-qc-shell" data-testid="quick-chat-window">
      <header className="amb-qc-header">
        <div className="amb-qc-brand">
          <Sparkles size={15} strokeWidth={1.75} aria-hidden="true" />
          <span>北辰 Pi · {copy.title}</span>
        </div>
        <div className="amb-qc-header-actions">
          <button
            type="button"
            className="wb-icon-btn"
            aria-pressed={alwaysOnTop}
            aria-label={alwaysOnTop ? copy.pinOn : copy.pinOff}
            title={alwaysOnTop ? copy.pinOn : copy.pinOff}
            data-testid="quick-chat-pin"
            onClick={() => void togglePin()}
          >
            {alwaysOnTop ? <Pin size={15} strokeWidth={1.75} aria-hidden="true" /> : <PinOff size={15} strokeWidth={1.75} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={copy.close}
            title={copy.close}
            data-testid="quick-chat-close"
            onClick={closeWindow}
          >
            <X size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="amb-qc-body">
        <p className="amb-qc-subtitle">{copy.subtitle}</p>
        <textarea
          ref={inputRef}
          className="amb-qc-textarea"
          aria-label={copy.title}
          data-testid="quick-chat-input"
          placeholder={copy.placeholder}
          value={prompt}
          onChange={(event) => {
            setPrompt(event.currentTarget.value);
            if (error) setError("");
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              closeWindow();
            } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void promote();
            }
          }}
        />
        {error ? <p className="amb-qc-error" role="alert">{error}</p> : null}
      </div>

      <footer className="amb-qc-footer">
        <div className="wb-key-hints">
          <span className="wb-key-hint">
            <Keycaps chord="Ctrl+Enter" />
            <span>{copy.shortcutHint}</span>
          </span>
          <span className="wb-key-hint">
            <Keycaps chord="Esc" />
            <span>{copy.closeHint}</span>
          </span>
        </div>
        <button
          type="button"
          className="wb-btn wb-btn--primary"
          disabled={promoting || !prompt.trim()}
          data-testid="quick-chat-promote"
          onClick={() => void promote()}
        >
          <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{promoting ? copy.promoting : copy.promote}</span>
        </button>
      </footer>
    </main>
  );
}
