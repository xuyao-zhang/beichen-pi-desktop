import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Circle, CircleDot, ListChecks, MessageCircleQuestion } from "lucide-react";
import type { Locale } from "./types";
import type { OperatorCard, OperatorQuestion, OperatorResponse, TodoItem, WorkbenchOperatorApi, WorkbenchOperatorView } from "./operatorTypes";
import "./workbenchOperator.css";

const copy = {
  zh: {
    title: "问答与任务", checklist: "任务清单", requested: "等待你的回答", interview: "决策访谈", other: "自定义回答", answer: "提交回答", cancel: "取消提问",
    typing: "填写回答", remaining: "剩余", inputState: "正在读取当前会话…", empty: "此会话暂无提问或任务清单。", history: "问答记录",
    pending: "待办", in_progress: "进行中", completed: "完成", answered: "已回答", cancelled: "已取消", timed_out: "已超时", interrupted: "已中断",
    failed: "操作未完成，请重新读取当前会话。", closed: "这项提问已关闭或会话已切换。", invalid: "请检查所选选项和回答内容。",
    choose: (min: number, max: number) => min === max ? `选 ${min} 项` : `选 ${min}–${max} 项`,
    progress: (done: number, total: number) => `已完成 ${done} / ${total}`,
  },
  en: {
    title: "Questions and tasks", checklist: "Task checklist", requested: "Your answer is needed", interview: "Decision interview", other: "Other answer", answer: "Submit answers", cancel: "Cancel question",
    typing: "Your answer", remaining: "Time left", inputState: "Reading the current session…", empty: "This session has no questions or checklist yet.", history: "Question history",
    pending: "Pending", in_progress: "In progress", completed: "Complete", answered: "Answered", cancelled: "Cancelled", timed_out: "Timed out", interrupted: "Interrupted",
    failed: "The action could not finish. Try reloading this session.", closed: "This question closed or the session changed.", invalid: "Check the selected options and text.",
    choose: (min: number, max: number) => min === max ? `Choose ${min}` : `Choose ${min}–${max}`,
    progress: (done: number, total: number) => `${done} of ${total} complete`,
  },
};

type Copy = typeof copy.en;
type Entry = { choices: string[]; text: string; other: boolean };
const emptyEntry = (): Entry => ({ choices: [], text: "", other: false });

function errorText(error: unknown, labels: Copy) {
  const value = error instanceof Error ? error.message : String(error);
  if (/operator_(?:question_closed|scope_unavailable)/.test(value)) return labels.closed;
  if (/operator_(?:answer|text|identity)_invalid/.test(value)) return labels.invalid;
  return labels.failed;
}

function validEntry(question: OperatorQuestion, entry?: Entry) {
  if (!entry) return false;
  if (question.kind === "text") return Boolean(entry.text.trim());
  const selected = entry.choices.length + Number(entry.other);
  return selected >= question.minimum && selected <= question.maximum && (!entry.other || Boolean(entry.text.trim()));
}

function timeLeft(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// Half-filled answers survive moving the card between the composer dock and the inspector tab.
const drafts = new Map<string, Map<string, Entry>>();
function keepDraft(id: string, value: Map<string, Entry>) {
  drafts.delete(id);
  drafts.set(id, value);
  while (drafts.size > 16) drafts.delete(drafts.keys().next().value!);
}

function QuestionCard({ card, text, api, refresh, focusQuestion }: {
  card: OperatorCard; text: Copy; api: WorkbenchOperatorApi; refresh: () => void; focusQuestion: boolean;
}) {
  const identifier = useId();
  const form = useRef<HTMLFormElement>(null);
  const [responses, setResponses] = useState(() => drafts.get(card.id) ?? new Map<string, Entry>());
  const [clock, setClock] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const remaining = card.expiresAt - clock;
  const expired = remaining <= 0;

  useEffect(() => {
    const interval = window.setInterval(() => setClock(Date.now()), 1_000);
    // Never take focus from a field the operator is typing in: Space, Enter or Escape would then answer or cancel.
    const active = document.activeElement;
    const typingElsewhere = active instanceof HTMLElement && active !== document.body && !form.current?.contains(active) &&
      (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT");
    if (focusQuestion && !typingElsewhere) form.current?.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });
    return () => window.clearInterval(interval);
  }, [focusQuestion]);

  function change(id: string, update: (value: Entry) => Entry) {
    setResponses((previous) => {
      const next = new Map(previous).set(id, update(previous.get(id) ?? emptyEntry()));
      keepDraft(card.id, next);
      return next;
    });
  }

  async function send(operation: () => Promise<OperatorCard>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await operation(); drafts.delete(card.id); }
    catch (failure) { setError(errorText(failure, text)); }
    finally { setBusy(false); refresh(); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (expired || !card.questions.every((question) => validEntry(question, responses.get(question.id)))) return;
    const answers: OperatorResponse[] = card.questions.map((question) => {
      const value = responses.get(question.id)!;
      return { id: question.id, choices: value.choices, ...(question.kind === "text" || value.other ? { text: value.text } : {}) };
    });
    void send(() => api.answer({ id: card.id, responses: answers }));
  }

  return (
    <form className="wb-operator-question" aria-labelledby={`${identifier}-label`} ref={form} onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || expired || busy) return;
        event.preventDefault(); event.stopPropagation(); void send(() => api.cancel({ id: card.id }));
      }}>
      <header className="wb-operator-header">
        <strong id={`${identifier}-label`}><MessageCircleQuestion size={15} />{text.requested}</strong>
        <span className="wb-operator-time" title={text.remaining}>{timeLeft(remaining)}</span>
      </header>
      <div className="wb-operator-fields">
        {card.questions.map((question) => {
          const value = responses.get(question.id) ?? emptyEntry();
          const group = `${identifier}-${question.id}`;
          const selected = value.choices.length + Number(value.other);
          return <fieldset key={question.id} disabled={expired || busy}>
            <legend>{question.header}</legend>
            <p>{question.question}</p>
            {question.kind !== "text" ? <>
              {question.kind === "multi" ? <small>{text.choose(question.minimum, question.maximum)}</small> : null}
              {question.options.map((option) => <label className="wb-operator-choice" key={option.id}>
                <input type={question.kind === "single" ? "radio" : "checkbox"} name={group} checked={value.choices.includes(option.id)}
                  disabled={question.kind === "multi" && selected >= question.maximum && !value.choices.includes(option.id)}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    if (question.kind === "single") change(question.id, (prior) => ({ ...prior, choices: [option.id], other: false }));
                    else change(question.id, (prior) => ({ ...prior, choices: checked ? [...prior.choices, option.id] : prior.choices.filter((id) => id !== option.id) }));
                  }} />
                <span>{option.label}{option.description ? <small>{option.description}</small> : null}</span>
              </label>)}
              {question.allowOther ? <label className="wb-operator-choice">
                <input type={question.kind === "single" ? "radio" : "checkbox"} name={group} checked={value.other}
                  disabled={question.kind === "multi" && selected >= question.maximum && !value.other} onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    change(question.id, (prior) => ({ ...prior, other: checked, choices: question.kind === "single" && checked ? [] : prior.choices }));
                  }} />{text.other}
              </label> : null}
            </> : null}
            {question.kind === "text" || value.other ? <label className="wb-operator-written">{text.typing}
              <textarea rows={3} maxLength={2_000} value={value.text} onChange={(event) => {
                const written = event.currentTarget.value;
                change(question.id, (prior) => ({ ...prior, text: written }));
              }} />
            </label> : null}
          </fieldset>;
        })}
      </div>
      {error ? <p className="wb-operator-error" role="alert">{error}</p> : null}
      <div className="wb-operator-actions">
        <button className="wb-btn" type="button" disabled={busy || expired} onClick={() => void send(() => api.cancel({ id: card.id }))}>{text.cancel}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || expired || !card.questions.every((question) => validEntry(question, responses.get(question.id)))}>{text.answer}</button>
      </div>
    </form>
  );
}

function Checklist({ items, text }: { items: TodoItem[]; text: Copy }) {
  const done = items.filter(({ status }) => status === "completed").length;
  return <details className="wb-operator-checklist" open>
    <summary><ListChecks size={15} /><strong>{text.checklist}</strong><span className="wb-operator-time">{text.progress(done, items.length)}</span></summary>
    <ol>
      {items.map((item) => {
        const Icon = item.status === "completed" ? CheckCircle2 : item.status === "in_progress" ? CircleDot : Circle;
        return <li key={item.id} className={`wb-task-${item.status}`}>
          <Icon size={14} role="img" aria-label={text[item.status]} /><span>{item.content}</span>
          {item.status === "in_progress" && item.activeForm && item.activeForm !== item.content ? <small>{item.activeForm}</small> : null}
        </li>;
      })}
    </ol>
  </details>;
}

function History({ rows, text }: { rows: OperatorCard[]; text: Copy }) {
  if (!rows.length) return null;
  return <details className="wb-operator-history">
    <summary>{text.history} <span className="wb-operator-time">{rows.length}</span></summary>
    <ul>
      {rows.map((card) => <li key={card.id}>
        <strong>{card.source === "grill" ? text.interview : card.questions[0]?.header}</strong><small>{text[card.status]}</small>
        {card.responses?.map((response) => {
          const question = card.questions.find(({ id }) => id === response.id);
          const labels = question?.kind !== "text" ? question?.options.filter(({ id }) => response.choices.includes(id)).map(({ label }) => label) : [];
          return <div key={response.id}><small>{question?.header}</small><span>{[...(labels ?? []), response.text].filter(Boolean).join(" · ")}</span></div>;
        })}
      </li>)}
    </ul>
  </details>;
}

export function WorkbenchOperatorPanel({ api, locale, scopeKey, placement = "dock", focusQuestion = true }: {
  api: WorkbenchOperatorApi; locale: Locale; scopeKey: string; placement?: "dock" | "inspector"; focusQuestion?: boolean;
}) {
  const text = copy[locale];
  const [current, setCurrent] = useState<{ scope: string; value?: WorkbenchOperatorView; error?: unknown }>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => api.onChange(() => setRevision((value) => value + 1)), [api, scopeKey]);
  useEffect(() => {
    let active = true;
    void api.view().then((value) => { if (active) setCurrent({ scope: scopeKey, value }); },
      (error) => { if (active) setCurrent({ scope: scopeKey, error }); });
    return () => { active = false; };
  }, [api, scopeKey, revision]);
  const selected = current?.scope === scopeKey ? current : undefined;
  const view = selected?.value;
  if (!view && placement === "dock" && !selected?.error) return null;
  if (placement === "dock" && view && !view.pending && !view.checklist.items.length && !view.interview.enabled) return null;

  return <section className={`wb-operator-panel wb-operator-${placement}`} aria-label={text.title}>
    {selected?.error ? <p className="wb-operator-error" role="alert">{errorText(selected.error, text)}</p> : null}
    {!selected && placement === "inspector" ? <p role="status">{text.inputState}</p> : null}
    {view?.interview.enabled ? <div className="wb-operator-interview"><strong>{text.interview}</strong><span>{view.interview.topic}</span></div> : null}
    {view?.pending ? <QuestionCard key={view.pending.id} card={view.pending} text={text} api={api} refresh={refresh} focusQuestion={focusQuestion} /> : null}
    {view?.checklist.items.length ? <Checklist items={view.checklist.items} text={text} /> : null}
    {placement === "inspector" && view ? <History rows={view.latest} text={text} /> : null}
    {placement === "inspector" && view && !view.pending && !view.latest.length && !view.checklist.items.length && !view.interview.enabled ? <p>{text.empty}</p> : null}
  </section>;
}
