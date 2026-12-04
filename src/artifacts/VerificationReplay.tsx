import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Globe,
  Maximize2,
  Minimize2,
  MinusCircle,
  Pause,
  Play,
  XCircle,
} from "lucide-react";
import type { ArtifactAnchor, ArtifactRecord, SourceLink, VerificationStep } from "../../electron/artifacts/contracts";
import type { ArtifactText } from "../artifactCopy";
import type { Locale } from "../types";

type VerificationRecord = Extract<ArtifactRecord, { kind: "verification" }>;

function StatusIcon({ state }: { state: "passed" | "failed" | "skipped" }) {
  if (state === "passed") return <CheckCircle2 size={14} className="wb-verify-icon-pass" aria-hidden="true" />;
  if (state === "failed") return <XCircle size={14} className="wb-verify-icon-fail" aria-hidden="true" />;
  return <MinusCircle size={14} className="wb-verify-icon-skip" aria-hidden="true" />;
}

export function VerificationReplay({
  artifact,
  text,
  locale,
  onAnchor,
  onSource,
  onRecording,
}: {
  artifact: VerificationRecord;
  text: ArtifactText;
  locale: Locale;
  onAnchor?: (anchor: ArtifactAnchor) => void;
  onSource?: (source: SourceLink) => void;
  onRecording?: (id: string) => void;
}) {
  const steps = artifact.content.steps ?? [];
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoomImage, setZoomImage] = useState(false);

  const safeIndex = Math.min(stepIndex, Math.max(0, steps.length - 1));
  const activeStep: VerificationStep | undefined = steps[safeIndex];

  useEffect(() => {
    if (!playing || steps.length <= 1) return;
    const timer = window.setInterval(() => {
      setStepIndex((prev) => {
        if (prev >= steps.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [playing, steps.length]);

  const counts = useMemo(() => {
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    for (const check of artifact.content.checks) {
      if (check.state === "passed") passed += 1;
      else if (check.state === "failed") failed += 1;
      else skipped += 1;
    }
    return { passed, failed, skipped, total: artifact.content.checks.length };
  }, [artifact.content.checks]);

  const timeFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    [locale],
  );

  return (
    <div className="wb-verify-replay" data-step-count={steps.length}>
      <div className="wb-verify-summary">
        <span className="wb-badge wb-verify-badge-pass">
          {text.passed}: {counts.passed}
        </span>
        {counts.failed > 0 ? (
          <span className="wb-badge wb-verify-badge-fail">
            {text.failed}: {counts.failed}
          </span>
        ) : null}
        {counts.skipped > 0 ? (
          <span className="wb-badge">
            {text.skipped}: {counts.skipped}
          </span>
        ) : null}
        {artifact.content.url ? (
          <span className="wb-verify-url" title={artifact.content.url}>
            <Globe size={13} aria-hidden="true" />
            <code>{artifact.content.url}</code>
          </span>
        ) : null}
      </div>

      {steps.length > 0 && activeStep ? (
        <section className="wb-verify-timeline" aria-label={text.verifyReplay}>
          <div className="wb-verify-controls">
            <button
              type="button"
              className="wb-icon-btn"
              aria-label={playing ? text.verifyPause : text.verifyPlay}
              title={playing ? text.verifyPause : text.verifyPlay}
              disabled={steps.length <= 1}
              onClick={() => {
                if (!playing && safeIndex >= steps.length - 1) setStepIndex(0);
                setPlaying((prev) => !prev);
              }}
            >
              {playing ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="wb-icon-btn"
              aria-label={text.verifyPrevStep}
              title={text.verifyPrevStep}
              disabled={safeIndex <= 0}
              onClick={() => { setPlaying(false); setStepIndex((i) => Math.max(0, i - 1)); }}
            >
              <ChevronLeft size={13} aria-hidden="true" />
            </button>
            <input
              type="range"
              className="wb-verify-scrubber"
              aria-label={text.verifyScrubber}
              min={0}
              max={Math.max(0, steps.length - 1)}
              step={1}
              value={safeIndex}
              disabled={steps.length <= 1}
              onChange={(event) => {
                setPlaying(false);
                setStepIndex(event.currentTarget.valueAsNumber);
              }}
            />
            <button
              type="button"
              className="wb-icon-btn"
              aria-label={text.verifyNextStep}
              title={text.verifyNextStep}
              disabled={safeIndex >= steps.length - 1}
              onClick={() => { setPlaying(false); setStepIndex((i) => Math.min(steps.length - 1, i + 1)); }}
            >
              <ChevronRight size={13} aria-hidden="true" />
            </button>
            <span className="wb-verify-step-counter">
              {text.verifyStepOf
                .replace("{current}", String(safeIndex + 1))
                .replace("{total}", String(steps.length))}
            </span>
          </div>

          {steps.length > 1 ? (
            <div className="wb-verify-step-pills" role="tablist" aria-label={text.verifySteps}>
              {steps.map((step, index) => (
                <button
                  key={step.id}
                  type="button"
                  role="tab"
                  className="wb-btn wb-verify-pill"
                  aria-selected={index === safeIndex}
                  data-state={step.status}
                  onClick={() => { setPlaying(false); setStepIndex(index); }}
                >
                  <StatusIcon state={step.status} />
                  <span>{index + 1}. {step.title}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="wb-verify-stage" data-active-step={activeStep.id}>
            <header className="wb-verify-stage-header">
              <div className="wb-verify-stage-title">
                <StatusIcon state={activeStep.status} />
                <strong>{activeStep.title}</strong>
                <span className="wb-artifact-check-state" data-state={activeStep.status}>
                  {text[activeStep.status]}
                </span>
              </div>
              <span className="wb-artifact-muted">
                {timeFormatter.format(new Date(activeStep.timestamp))}
              </span>
            </header>

            {activeStep.screenshotDataUrl ? (
              <div className="wb-verify-shot-wrap" data-zoomed={zoomImage}>
                <div className="wb-verify-shot-bar">
                  <span>{text.verifyScreenshot}</span>
                  <button
                    type="button"
                    className="wb-icon-btn"
                    aria-label={zoomImage ? text.canvasCollapse : text.canvasExpand}
                    onClick={() => setZoomImage((prev) => !prev)}
                  >
                    {zoomImage ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
                  </button>
                </div>
                <img
                  className="wb-verify-shot-img"
                  src={activeStep.screenshotDataUrl}
                  alt={activeStep.title}
                />
              </div>
            ) : null}

            {activeStep.domSummary ? (
              <div className="wb-verify-dom-wrap">
                <h4>{text.verifyDomSummary}</h4>
                <pre className="wb-verify-dom">{activeStep.domSummary}</pre>
              </div>
            ) : null}

            {activeStep.assertions?.length ? (
              <div className="wb-verify-assertions">
                <h4>{text.verifyAssertions}</h4>
                <ul>
                  {activeStep.assertions.map((assertion, idx) => (
                    <li key={idx} data-passed={assertion.passed}>
                      <StatusIcon state={assertion.passed ? "passed" : "failed"} />
                      <span className="wb-verify-assertion-name">{assertion.name}</span>
                      {assertion.detail ? <small className="wb-artifact-muted">{assertion.detail}</small> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="wb-verify-checks">
        {artifact.content.checks.map((check) => (
          <section className="wb-artifact-section" key={check.id}>
            <header className="wb-artifact-section-title">
              <h3>{check.label}</h3>
              {onAnchor ? (
                <button className="wb-btn" type="button" onClick={() => onAnchor({ kind: "section", sectionId: check.id })}>
                  {text.section}
                </button>
              ) : null}
            </header>
            <span className="wb-artifact-check-state" data-state={check.state}>{text[check.state]}</span>
            {check.evidence ? <pre className="wb-artifact-text">{check.evidence}</pre> : null}
            {check.source ? (
              <ul className="wb-artifact-sources" aria-label={text.linkedFiles}>
                <li>
                  {onSource ? (
                    <button className="wb-btn" type="button" onClick={() => onSource(check.source!)}>
                      {[check.source.path, check.source.line, check.source.endLine].filter((v) => v !== undefined).join(":")}
                    </button>
                  ) : (
                    <code>{[check.source.path, check.source.line, check.source.endLine].filter((v) => v !== undefined).join(":")}</code>
                  )}
                </li>
              </ul>
            ) : null}
          </section>
        ))}
      </div>

      {onRecording && artifact.content.recordingIds.length > 0 ? (
        <ul className="wb-artifact-sources">
          {artifact.content.recordingIds.map((id, index, recordings) => (
            <li key={id}>
              <button className="wb-btn" type="button" onClick={() => onRecording(id)}>
                {text.inspect}{recordings.length > 1 ? ` ${index + 1}` : ""}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
