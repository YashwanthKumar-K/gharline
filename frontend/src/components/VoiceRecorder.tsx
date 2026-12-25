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
  onAudioReady: (blob: Blob, filename: string) => void;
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

export function VoiceRecorder({
  idleLabel,
  uploadLabel = "Upload audio",
  languageHint,
  busy = false,
  busyLabel = "Processing audio...",
  disabled = false,
  maxSeconds = 30,
  onAudioReady,
}: VoiceRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [autoStopped, setAutoStopped] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const cleanupStream = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
      cleanupStream();
    };
  }, [cleanupStream]);

  const stopRecording = useCallback((hitCap = false) => {
    if (hitCap) setAutoStopped(true);
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
    cleanupStream();
  }, [cleanupStream]);

  const startRecording = async () => {
    setError(null);
    setAutoStopped(false);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError(
        "Voice recording is unavailable in this browser. Use Upload audio instead."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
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
        setError("Recording stopped unexpectedly. Try again or upload an audio file.");
        stopRecording();
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setElapsed(0);

      timerRef.current = window.setInterval(() => {
        setElapsed((prev) => {
          const next = prev + 1;
          if (next >= maxSeconds) {
            stopRecording(true);
            return maxSeconds;
          }
          return next;
        });
      }, 1000);
    } catch (err) {
      cleanupStream();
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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "var(--space-3)",
        }}
      >
        {recording ? (
          <button
            type="button"
            className="m3-btn m3-btn-error m3-btn-record"
            onClick={() => stopRecording(false)}
            aria-label={`Stop recording. Elapsed ${elapsed} seconds`}
          >
            <span className="recording-dot" aria-hidden="true" />
            <span>Stop</span>
            <span className="mono-data" style={{ marginLeft: "var(--space-1)" }}>
              {formatElapsed(elapsed)} / {formatElapsed(maxSeconds)}
            </span>
            <Square size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className="m3-btn m3-btn-primary m3-btn-record"
            onClick={startRecording}
            disabled={isDisabled}
            aria-busy={busy}
          >
            {busy ? (
              <>
                <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                <span>{busyLabel}</span>
              </>
            ) : (
              <>
                <Mic size={20} strokeWidth={1.75} aria-hidden="true" />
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
          className="m3-btn m3-btn-outlined"
          disabled={isDisabled || recording}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>{uploadLabel}</span>
        </button>
      </div>

      <p
        className="type-body-small"
        style={{
          margin: "var(--space-0)",
          color: "var(--color-on-surface-variant)",
        }}
      >
        Short clips up to <span className="mono-data">{maxSeconds}s</span>{" "}
        ({languageHint || "code-mixed or English"}).
      </p>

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
