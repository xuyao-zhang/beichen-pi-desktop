import { useCallback, useEffect, useState } from "react";
import { Check, Lock, Radar, RefreshCw } from "lucide-react";
import type { Locale } from "../types";
import { Segmented, SettingBlock, SettingRow, SettingSection } from "./controls/index.ts";
import { computeHudCopy, type PrivacyMode } from "../computeHud/computeHudCopy";
import "../computeHud/computeHud.css";

export interface LocalRadarSectionProps {
  locale: Locale;
  busy?: boolean;
  onAdopted?: () => void;
}

interface RadarCandidateView {
  id: string;
  engine: string;
  engineLabel?: string;
  baseUrl: string;
  modelId: string;
  modelName?: string;
  loaded?: boolean;
  contextWindow: number;
  quantization?: string;
  cpuSpillover?: boolean;
  silentTruncationRisk?: boolean;
}

export function LocalRadarSection({ locale, busy = false, onAdopted }: LocalRadarSectionProps) {
  const api = window.beichen?.localCompute;
  const copy = computeHudCopy(locale);
  const zh = locale === "zh";

  const [mode, setMode] = useState<PrivacyMode>("cloud");
  const [candidates, setCandidates] = useState<RadarCandidateView[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scannedOnce, setScannedOnce] = useState(false);
  const [adoptedIds, setAdoptedIds] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!api) return;
    let active = true;
    void api.getPrivacyMode().then(
      (next) => {
        if (active && (next === "air-gapped" || next === "hybrid" || next === "cloud")) setMode(next);
      },
      () => undefined,
    );
    const stopPrivacy = api.onPrivacyChanged((payload) => {
      if (active && (payload?.mode === "air-gapped" || payload?.mode === "hybrid" || payload?.mode === "cloud")) {
        setMode(payload.mode);
      }
    });
    return () => {
      active = false;
      stopPrivacy?.();
    };
  }, [api]);

  const scan = useCallback(async () => {
    if (!api) return;
    setScanning(true);
    setNotice("");
    try {
      const list = await api.scanRadar();
      setCandidates((Array.isArray(list) ? list : []) as unknown as RadarCandidateView[]);
      setScannedOnce(true);
    } catch {
      setCandidates([]);
      setScannedOnce(true);
    } finally {
      setScanning(false);
    }
  }, [api]);

  const changeMode = async (next: PrivacyMode) => {
    if (!api || busy) return;
    setMode(next);
    try {
      const res = await api.setPrivacyMode(next);
      if (res?.mode === "air-gapped" || res?.mode === "hybrid" || res?.mode === "cloud") {
        setMode(res.mode);
      }
    } catch {
      // Keep UI responsive.
    }
  };

  const adopt = async (candidate: RadarCandidateView) => {
    if (!api) return;
    try {
      await api.adoptModel(candidate as unknown as Record<string, unknown>);
      setAdoptedIds((prev) => new Set(prev).add(candidate.id));
      setNotice(zh
        ? `已接入 ${candidate.modelName || candidate.modelId}（真实上下文 ${Math.round(candidate.contextWindow / 1024)}K）。`
        : `Adopted ${candidate.modelName || candidate.modelId} (${Math.round(candidate.contextWindow / 1024)}K context).`);
      onAdopted?.();
    } catch {
      setNotice(zh ? "接入本机模型失败。" : "Could not adopt local model.");
    }
  };

  if (!api) return null;

  return (
    <SettingSection
      id="local-radar"
      title={zh ? "本地推理与隐私模式" : "Local inference & privacy shield"}
      description={zh
        ? "按需扫描本机回环引擎（Ollama / LM Studio / llama.cpp / vLLM / SGLang），自动识别真实上下文窗口与显存溢出，并控制 5 路离线隐私总闸。"
        : "Scan loopback local inference servers (Ollama, LM Studio, llama.cpp, vLLM, SGLang) on demand, detect real n_ctx and VRAM spillover, and enforce 5-way offline privacy."}
    >
      <SettingRow
        id="models.privacyMode"
        locale={locale}
        label={zh ? "算力与隐私模式" : "Compute & privacy mode"}
        description={copy.modeDesc[mode]}
      >
        <Segmented
          value={mode}
          onChange={(next) => void changeMode(next as PrivacyMode)}
          options={[
            { value: "air-gapped", label: copy.modes["air-gapped"] },
            { value: "hybrid", label: copy.modes.hybrid },
            { value: "cloud", label: copy.modes.cloud },
          ]}
        />
      </SettingRow>

      {mode === "air-gapped" ? (
        <SettingBlock id="models.airgapLocks">
          <div className="chud-locks">
            <span className="chud-label">
              <Lock size={12} aria-hidden="true" /> {copy.airgapLocksTitle}
            </span>
            {copy.airgapLocks.map((lockText) => (
              <span key={lockText} className="chud-muted">· {lockText}</span>
            ))}
          </div>
        </SettingBlock>
      ) : null}

      <SettingRow
        id="models.localRadar"
        locale={locale}
        label={copy.radarTitle}
        description={zh ? "仅探测 127.0.0.1 / localhost 回环端口，零后台常驻扫描。" : "Probes 127.0.0.1 / localhost loopback ports on demand with zero background polling."}
      >
        <button type="button" className="wb-btn" disabled={busy || scanning} onClick={() => void scan()}>
          {scanning ? <RefreshCw size={14} className="spin" aria-hidden="true" /> : <Radar size={14} aria-hidden="true" />}
          {scanning ? copy.radarScanning : copy.radarScan}
        </button>
      </SettingRow>

      {scannedOnce ? (
        <SettingBlock id="models.localRadarResults">
          {candidates.length ? (
            <ul className="chud-radar-list">
              {candidates.map((item) => {
                const adopted = adoptedIds.has(item.id);
                return (
                  <li key={item.id} className="chud-radar-item">
                    <div className="chud-radar-meta">
                      <span className="chud-radar-name">{item.modelName || item.modelId}</span>
                      <span className="chud-radar-sub">
                        <span>{item.engineLabel || item.engine}</span>
                        <span>{item.baseUrl}</span>
                        <span>n_ctx {Math.round(item.contextWindow / 1024)}K</span>
                        {item.quantization ? <span>{item.quantization}</span> : null}
                        {item.loaded ? <span className="wb-badge wb-badge--success">{copy.radarLoaded}</span> : null}
                        {item.cpuSpillover ? <span className="wb-badge wb-badge--error">{copy.radarSpillover}</span> : null}
                        {item.silentTruncationRisk ? <span className="wb-badge wb-badge--wait">{copy.radarTruncRisk}</span> : null}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="wb-btn wb-btn--sm"
                      disabled={busy || adopted}
                      onClick={() => void adopt(item)}
                    >
                      {adopted ? <Check size={12} aria-hidden="true" /> : null}
                      {adopted ? copy.radarAdopted : copy.radarAdopt}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="wb-setting-empty">{copy.radarEmpty}</p>
          )}
          {notice ? <p className="wb-setting-empty" role="status">{notice}</p> : null}
        </SettingBlock>
      ) : null}
    </SettingSection>
  );
}

export default LocalRadarSection;
