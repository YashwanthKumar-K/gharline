import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Mic, Square, Upload } from "lucide-react";
import { Banner } from "./Banner";

interface VoiceRecorderProps {
  idleLabel: string;
  uploadLabel?: string;
  languageHint?: string;
  busy?: boolean;
  busyLabel?: string;
  disabled?: boolean;
  maxSeconds?: number;
  variant?: "hero" | "compact";
  /** Enable press-and-hold (>=350ms release submits) plus quick tap-to-toggle (<350ms). */
  holdToTalk?: boolean;
  onAudioReady: (blob: Blob, filename: string) => void;
  onRecordingChange?: (recording: boolean) => void;
  onMicLevel?: (level: number) => void;
}

const BAR_COUNT = 28;
const FFT_SIZE = 256;
const SMOOTHING = 0.75;
const REDUCED_MOTION_INTERVAL_MS = 250;
const HOLD_THRESHOLD_MS = 350;

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | undefined {
  if (typeof window === "undefined") return undefined;
  const win = window as Window & { webkitAudioContext?: AudioContextConstructor };
  return window.AudioContext || win.webkitAudioContext;
}

function pickSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/ogg",
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime));
}

function extensionForMime(mime: string): string {
  if (mime.includes("mp4")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  return "webm";
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handleChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(mq.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", handleChange);
      return () => mq.removeEventListener("change", handleChange);
    }
    mq.addListener(handleChange);
    return () => mq.removeListener(handleChange);
  }, []);

  return reduced;
}

export function VoiceRecorder({
  idleLabel,
  uploadLabel = "Upload audio",
  languageHint,
  busy = false,
  busyLabel = "Processing audio…",
  disabled = false,
  maxSeconds = 30,
  variant = "hero",
  holdToTalk = false,
  onAudioReady,
  onRecordingChange,
  onMicLevel,
}: VoiceRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [hasAnalyser, setHasAnalyser] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [autoStopped, setAutoStopped] = useState(false);

  const reducedMotion = usePrefersReducedMotion();

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const reducedTimerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const meterRef = useRef<HTMLDivElement | null>(null);
  const meterFillRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const isRecordingRef = useRef(false);
  const startingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const pressStartMsRef = useRef(0);
  const pointerHandledRef = useRef(false);
  const lastPointerUpMsRef = useRef(-1000);
  const windowPointerCleanupRef = useRef<(() => void) | null>(null);
  const stopRecordingRef = useRef<(hitCap?: boolean) => void>(() => {});
  const onRecordingChangeRef = useRef(onRecordingChange);
  onRecordingChangeRef.current = onRecordingChange;
  const onMicLevelRef = useRef(onMicLevel);
  onMicLevelRef.current = onMicLevel;
  const lastReportedRecordingRef = useRef(false);

  const detachWindowPointerListeners = useCallback(() => {
    if (windowPointerCleanupRef.current) {
      windowPointerCleanupRef.current();
      windowPointerCleanupRef.current = null;
    }
    activePointerIdRef.current = null;
  }, []);

  const reportRecording = useCallback((next: boolean) => {
    if (lastReportedRecordingRef.current === next) return;
    lastReportedRecordingRef.current = next;
    onRecordingChangeRef.current?.(next);
  }, []);

  const stopVisualLoops = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (reducedTimerRef.current !== null) {
      window.clearInterval(reducedTimerRef.current);
      reducedTimerRef.current = null;
    }
  }, []);

  const cleanupStream = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    stopVisualLoops();

    const sourceNode = sourceNodeRef.current;
    sourceNodeRef.current = null;
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors on torn-down nodes.
      }
    }

    const analyserNode = analyserRef.current;
    analyserRef.current = null;
    if (analyserNode) {
      try {
        analyserNode.disconnect();
      } catch {
        // Ignore disconnect errors on torn-down nodes.
      }
    }

    const audioCtx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (audioCtx && audioCtx.state !== "closed") {
      audioCtx.close().catch(() => {});
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    onMicLevelRef.current?.(0);
  }, [stopVisualLoops]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detachWindowPointerListeners();
      isRecordingRef.current = false;
      startingRef.current = false;
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.onerror = null;
        mediaRecorderRef.current.stop();
      }
      cleanupStream();
      reportRecording(false);
    };
  }, [cleanupStream, detachWindowPointerListeners, reportRecording]);

  // Live microphone-reactive flat bar waveform (or 4 Hz RMS meter for reduced motion).
  useEffect(() => {
    if (!recording || !hasAnalyser) {
      stopVisualLoops();
      return;
    }

    const analyser = analyserRef.current;
    if (!analyser) return;

    if (reducedMotion) {
      const timeData = new Uint8Array(analyser.fftSize);
      const updateMeter = () => {
        const activeAnalyser = analyserRef.current;
        const fillEl = meterFillRef.current;
        const meterEl = meterRef.current;
        if (!activeAnalyser || !fillEl) return;

        activeAnalyser.getByteTimeDomainData(timeData);
        let sumSquares = 0;
        for (let i = 0; i < timeData.length; i += 1) {
          const sample = (timeData[i] - 128) / 128;
          sumSquares += sample * sample;
        }
        const rms = Math.sqrt(sumSquares / timeData.length);
        const level = rms < 0.01 ? 0 : Math.min(1, rms * 3.2);
        onMicLevelRef.current?.(level);
        const pct = Math.min(100, Math.round(rms * 300));
        fillEl.style.width = `${pct}%`;
        if (meterEl) {
          meterEl.setAttribute("aria-valuenow", String(pct));
        }
      };

      updateMeter();
      reducedTimerRef.current = window.setInterval(
        updateMeter,
        REDUCED_MOTION_INTERVAL_MS
      );
      return () => {
        if (reducedTimerRef.current !== null) {
          window.clearInterval(reducedTimerRef.current);
          reducedTimerRef.current = null;
        }
      };
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const freqData = new Uint8Array(analyser.frequencyBinCount);
    const timeData = new Uint8Array(analyser.fftSize);
    let lastWidth = 0;
    let lastHeight = 0;
    let lastDpr = 0;

    const draw = () => {
      const activeAnalyser = analyserRef.current;
      const targetCanvas = canvasRef.current;
      if (!activeAnalyser || !targetCanvas) return;

      const cssWidth = Math.floor(targetCanvas.clientWidth);
      const cssHeight = Math.floor(targetCanvas.clientHeight);
      const dpr = Math.max(1, window.devicePixelRatio || 1);

      if (
        cssWidth > 0 &&
        cssHeight > 0 &&
        (cssWidth !== lastWidth || cssHeight !== lastHeight || dpr !== lastDpr)
      ) {
        lastWidth = cssWidth;
        lastHeight = cssHeight;
        lastDpr = dpr;
        targetCanvas.width = Math.round(cssWidth * dpr);
        targetCanvas.height = Math.round(cssHeight * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      if (lastWidth > 0 && lastHeight > 0) {
        const styles = getComputedStyle(targetCanvas);
        const rootStyles = getComputedStyle(document.documentElement);
        const barColor =
          rootStyles.getPropertyValue("--color-text").trim() ||
          rootStyles.getPropertyValue("--color-on-surface").trim() ||
          styles.color;
        const ruleColor =
          rootStyles.getPropertyValue("--color-border-strong").trim() ||
          rootStyles.getPropertyValue("--color-border").trim() ||
          styles.borderTopColor ||
          styles.color;

        activeAnalyser.getByteFrequencyData(freqData);
        activeAnalyser.getByteTimeDomainData(timeData);
        let sumSquares = 0;
        for (let i = 0; i < timeData.length; i += 1) {
          const sample = (timeData[i] - 128) / 128;
          sumSquares += sample * sample;
        }
        const rms = Math.sqrt(sumSquares / timeData.length);
        onMicLevelRef.current?.(rms < 0.01 ? 0 : Math.min(1, rms * 3.2));
        ctx.clearRect(0, 0, lastWidth, lastHeight);

        const padX = 8;
        const padY = 4;
        const innerW = Math.max(1, lastWidth - padX * 2);
        const innerH = Math.max(4, lastHeight - padY * 2);
        const midY = Math.round(lastHeight / 2);

        // Flat baseline rule
        ctx.fillStyle = ruleColor;
        ctx.fillRect(padX, midY - 1, innerW, 2);

        // Flat rectangular bars driven directly by real speech frequency bins (1..28)
        const gap = innerW < 180 ? 2 : 3;
        const barWidth = Math.max(
          2,
          Math.floor((innerW - gap * (BAR_COUNT - 1)) / BAR_COUNT)
        );
        const totalBarsWidth = barWidth * BAR_COUNT + gap * (BAR_COUNT - 1);
        const startX = Math.floor((lastWidth - totalBarsWidth) / 2);

        ctx.fillStyle = barColor;
        for (let i = 0; i < BAR_COUNT; i += 1) {
          const binIndex = Math.min(freqData.length - 1, i + 1);
          const amplitude = freqData[binIndex] / 255;
          const barHeight = Math.max(4, Math.round(amplitude * innerH));
          const x = startX + i * (barWidth + gap);
          const y = Math.round(midY - barHeight / 2);
          ctx.fillRect(x, y, barWidth, barHeight);
        }
      }

      rafRef.current = window.requestAnimationFrame(draw);
    };

    rafRef.current = window.requestAnimationFrame(draw);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [hasAnalyser, recording, reducedMotion, stopVisualLoops]);

  const stopRecording = useCallback(
    (hitCap = false) => {
      if (hitCap) setAutoStopped(true);
      isRecordingRef.current = false;
      startingRef.current = false;
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
      setRecording(false);
      setHasAnalyser(false);
      cleanupStream();
      reportRecording(false);
    },
    [cleanupStream, reportRecording]
  );
  stopRecordingRef.current = stopRecording;

  const startRecording = async () => {
    if (startingRef.current || isRecordingRef.current) return;
    startingRef.current = true;
    setError(null);
    setAutoStopped(false);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      startingRef.current = false;
      setError(
        "Voice recording is unavailable in this browser. Use Upload audio instead."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        startingRef.current = false;
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;

      // Best-effort Web Audio analyser; failure never blocks MediaRecorder.
      let analyserReady = false;
      const AudioCtx = getAudioContextConstructor();
      if (AudioCtx) {
        try {
          const audioCtx = new AudioCtx();
          if (audioCtx.state === "suspended") {
            audioCtx.resume().catch(() => {});
          }
          const sourceNode = audioCtx.createMediaStreamSource(stream);
          const analyserNode = audioCtx.createAnalyser();
          analyserNode.fftSize = FFT_SIZE;
          analyserNode.smoothingTimeConstant = SMOOTHING;
          sourceNode.connect(analyserNode);

          audioCtxRef.current = audioCtx;
          sourceNodeRef.current = sourceNode;
          analyserRef.current = analyserNode;
          analyserReady = true;
        } catch {
          if (sourceNodeRef.current) {
            try {
              sourceNodeRef.current.disconnect();
            } catch {
              // Ignore
            }
            sourceNodeRef.current = null;
          }
          if (analyserRef.current) {
            try {
              analyserRef.current.disconnect();
            } catch {
              // Ignore
            }
            analyserRef.current = null;
          }
          if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
            const failedCtx = audioCtxRef.current;
            audioCtxRef.current = null;
            failedCtx.close().catch(() => {});
          }
        }
      }

      const mimeType = pickSupportedMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        if (!mountedRef.current) return;
        const finalMime = recorder.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: finalMime });
        chunksRef.current = [];
        if (blob.size > 0) {
          const ext = extensionForMime(finalMime);
          onAudioReady(blob, `note-${Date.now()}.${ext}`);
        } else {
          setError("No audio was captured. Record again or upload an audio file.");
        }
      };

      recorder.onerror = () => {
        if (!mountedRef.current) return;
        setError("Recording stopped unexpectedly. Try again or upload an audio file.");
        stopRecording();
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      startingRef.current = false;
      isRecordingRef.current = true;
      setHasAnalyser(analyserReady);
      setRecording(true);
      reportRecording(true);
      setElapsed(0);

      let seconds = 0;
      timerRef.current = window.setInterval(() => {
        seconds += 1;
        if (seconds >= maxSeconds) {
          setElapsed(maxSeconds);
          stopRecording(true);
        } else {
          setElapsed(seconds);
        }
      }, 1000);
    } catch (err) {
      startingRef.current = false;
      isRecordingRef.current = false;
      cleanupStream();
      setHasAnalyser(false);
      setRecording(false);
      reportRecording(false);
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setError(
          "Microphone access was blocked. Allow microphone permission in your browser settings or use Upload audio."
        );
      } else if (name === "NotFoundError") {
        setError(
          "No microphone was found on this device. Connect a mic or use Upload audio."
        );
      } else {
        setError(
          "Could not start recording. Retry or upload a short audio clip."
        );
      }
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    setAutoStopped(false);
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size === 0) {
      setError("Selected audio file is empty. Choose a valid clip under 30 seconds.");
      return;
    }
    onAudioReady(file, file.name);
  };

  const isDisabled = disabled || busy;
  const isHero = variant === "hero";

  const handleRecordPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (!holdToTalk || isDisabled || isRecordingRef.current || startingRef.current) {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }

    detachWindowPointerListeners();
    pointerHandledRef.current = true;
    activePointerIdRef.current = event.pointerId;
    pressStartMsRef.current = performance.now();

    const onWindowPointerUp = (upEvent: PointerEvent) => {
      if (activePointerIdRef.current !== upEvent.pointerId) return;
      const heldMs = performance.now() - pressStartMsRef.current;
      detachWindowPointerListeners();
      pointerHandledRef.current = false;
      lastPointerUpMsRef.current = performance.now();
      // Hold >= 350ms stops & submits immediately; quick tap (<350ms) stays recording.
      if (heldMs >= HOLD_THRESHOLD_MS && isRecordingRef.current) {
        stopRecordingRef.current(false);
      }
    };

    const onWindowPointerCancel = (cancelEvent: PointerEvent) => {
      if (activePointerIdRef.current !== cancelEvent.pointerId) return;
      detachWindowPointerListeners();
      pointerHandledRef.current = false;
      lastPointerUpMsRef.current = performance.now();
    };

    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    windowPointerCleanupRef.current = () => {
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
    };

    void startRecording();
  };

  const handleRecordClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (
      holdToTalk &&
      event.detail > 0 &&
      (pointerHandledRef.current ||
        performance.now() - lastPointerUpMsRef.current < 400)
    ) {
      pointerHandledRef.current = false;
      return;
    }
    pointerHandledRef.current = false;
    void startRecording();
  };

  const handleRecordContextMenu = (
    event: React.MouseEvent<HTMLButtonElement>
  ) => {
    if (holdToTalk) {
      event.preventDefault();
    }
  };

  const holdButtonStyle: React.CSSProperties | undefined = holdToTalk
    ? {
        touchAction: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
      }
    : undefined;

  const helperCopy = (
    <p
      className="m0 muted"
      style={{ fontSize: "0.875rem", lineHeight: "1.25rem" }}
    >
      Up to <span className="mono-data">{maxSeconds}s</span> (
      {languageHint || "code-mixed or English"}).
    </p>
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-4)",
        minWidth: 0,
      }}
    >
      <div
        className="voice-recorder-actions"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "var(--space-4)",
          minWidth: 0,
        }}
      >
        {recording ? (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "var(--space-4)",
              flex: "1 1 16rem",
              minWidth: 0,
            }}
          >
            <span className="sr-only" role="status" aria-live="polite">
              {holdToTalk
                ? `Recording in progress. Release to send or tap Stop. Maximum ${maxSeconds} seconds.`
                : `Recording in progress. Maximum ${maxSeconds} seconds.`}
            </span>

            {hasAnalyser ? (
              reducedMotion ? (
                <div
                  ref={meterRef}
                  className="pb-waveform-canvas"
                  role="meter"
                  aria-label="Live microphone amplitude"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={0}
                  style={{
                    flex: "1 1 10rem",
                    minWidth: "8rem",
                    height: "var(--space-6)",
                    overflow: "hidden",
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  <div
                    ref={meterFillRef}
                    style={{
                      width: "0%",
                      height: "100%",
                      backgroundColor: "var(--color-text, var(--color-on-surface))",
                    }}
                  />
                </div>
              ) : (
                <canvas
                  ref={canvasRef}
                  className="pb-waveform-canvas"
                  role="img"
                  aria-label="Live microphone waveform"
                  style={{
                    display: "block",
                    flex: "1 1 10rem",
                    minWidth: "8rem",
                    width: "100%",
                    height: "var(--space-12)",
                  }}
                />
              )
            ) : null}

            <button
              type="button"
              className="pb-btn pb-btn-vermilion pb-btn-shadow"
              onClick={() => stopRecording(false)}
              aria-label={`Stop recording. Elapsed ${elapsed} seconds`}
              style={{ flexShrink: 0 }}
            >
              <Square size={16} strokeWidth={2.25} fill="currentColor" aria-hidden="true" />
              <span>Stop</span>
              <span className="mono-data" style={{ fontSize: "0.875rem" }}>
                {formatElapsed(elapsed)} / {formatElapsed(maxSeconds)}
              </span>
            </button>
          </div>
        ) : isHero ? (
          <>
            <button
              type="button"
              className="pb-record-hero"
              onPointerDown={holdToTalk ? handleRecordPointerDown : undefined}
              onClick={handleRecordClick}
              onContextMenu={holdToTalk ? handleRecordContextMenu : undefined}
              disabled={isDisabled}
              aria-label={busy ? busyLabel : idleLabel}
              aria-busy={busy}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                ...holdButtonStyle,
              }}
            >
              {busy ? (
                <Loader2 size={32} strokeWidth={2.25} className="spinner" aria-hidden="true" />
              ) : (
                <Mic size={32} strokeWidth={2.25} aria-hidden="true" />
              )}
            </button>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-2)",
                flex: "1 1 12rem",
                minWidth: 0,
              }}
            >
              <span
                style={{
                  fontSize: "1rem",
                  lineHeight: "1.5rem",
                  fontWeight: 700,
                  color: "var(--color-text, var(--color-on-surface))",
                }}
              >
                {busy ? busyLabel : idleLabel}
              </span>
              {helperCopy}
            </div>
          </>
        ) : (
          <button
            type="button"
            className="pb-btn pb-btn-rani pb-btn-shadow"
            onPointerDown={holdToTalk ? handleRecordPointerDown : undefined}
            onClick={handleRecordClick}
            onContextMenu={holdToTalk ? handleRecordContextMenu : undefined}
            disabled={isDisabled}
            aria-label={busy ? busyLabel : idleLabel}
            aria-busy={busy}
            style={holdButtonStyle}
          >
            {busy ? (
              <>
                <Loader2 size={20} strokeWidth={2} className="spinner" aria-hidden="true" />
                <span>{busyLabel}</span>
              </>
            ) : (
              <>
                <Mic size={20} strokeWidth={2} aria-hidden="true" />
                <span>{idleLabel}</span>
              </>
            )}
          </button>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*"
          onChange={handleFileChange}
          aria-label={uploadLabel}
          style={{ display: "none" }}
        />

        <button
          type="button"
          className="pb-btn pb-btn-white pb-btn-shadow"
          disabled={isDisabled || recording}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={18} strokeWidth={2} aria-hidden="true" />
          <span>{uploadLabel}</span>
        </button>
      </div>

      {recording || !isHero ? helperCopy : null}

      {autoStopped ? (
        <Banner tone="warning" onDismiss={() => setAutoStopped(false)}>
          Stopped automatically at {maxSeconds} seconds for short-clip transcription.
        </Banner>
      ) : null}

      {error ? (
        <Banner tone="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      ) : null}
    </div>
  );
}
