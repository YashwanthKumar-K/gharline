import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, Volume2 } from "lucide-react";

interface AudioBarProps {
  src: string;
  modelLabel: string | null;
  speakerLabel: string | null;
  languageName?: string;
  cacheHit: boolean | null;
  estimatedInr?: number | null;
  latencyMs?: number | null;
  autoPlaySignal?: number;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function AudioBar({
  src,
  modelLabel,
  speakerLabel,
  languageName,
  cacheHit,
  estimatedInr,
  latencyMs,
  autoPlaySignal,
}: AudioBarProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState<1 | 0.9>(1);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = rate;
  }, [rate]);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError(null);
  }, [src]);

  useEffect(() => {
    if (!autoPlaySignal) return;
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = 0;
    audio.play().catch(() => {
      // Browser autoplay restriction; user can tap Play directly
    });
  }, [autoPlaySignal, src]);

  const togglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
    setError(null);
    if (audio.paused) {
      try {
        await audio.play();
      } catch {
        setError("Audio could not play. Press Read card aloud again to regenerate.");
      }
    } else {
      audio.pause();
    }
  }, []);

  const seekToTime = useCallback((nextTime: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    const clamped = Math.max(0, Math.min(audio.duration, nextTime));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track || duration <= 0) return;
      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      seekToTime(ratio * duration);
    },
    [duration, seekToTime]
  );

  const handleScrubberKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const step = 2;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      seekToTime(currentTime + step);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      seekToTime(currentTime - step);
    } else if (event.key === "Home") {
      event.preventDefault();
      seekToTime(0);
    } else if (event.key === "End") {
      event.preventDefault();
      seekToTime(duration);
    }
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      style={{
        backgroundColor: "var(--color-surface-container)",
        borderRadius: "var(--radius-md)",
        padding: "var(--space-4)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-3)",
      }}
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration || 0);
          e.currentTarget.playbackRate = rate;
        }}
        onTimeUpdate={(e) => {
          if (!dragging) setCurrentTime(e.currentTarget.currentTime);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => {
          setPlaying(false);
          setError("Saved audio could not be loaded. Click Read card aloud to generate it.");
        }}
      />

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-3)",
        }}
      >
        <button
          type="button"
          className="m3-icon-btn m3-icon-btn-primary"
          aria-label={playing ? "Pause call card audio" : "Play call card audio"}
          onClick={togglePlay}
        >
          {playing ? (
            <Pause size={20} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Play size={20} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>

        <div style={{ flex: "1 1 auto", minWidth: 0 }}>
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="Audio playback position"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentTime)}
            aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
            className="audio-scrubber"
            onKeyDown={handleScrubberKeyDown}
            onPointerDown={(e) => {
              setDragging(true);
              e.currentTarget.setPointerCapture(e.pointerId);
              seekFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (dragging) seekFromClientX(e.clientX);
            }}
            onPointerUp={() => setDragging(false)}
            onPointerCancel={() => setDragging(false)}
          >
            <div className="audio-scrubber-track">
              <div
                className="audio-scrubber-fill"
                style={{ width: `${progressPct}%` }}
              />
              <div
                className="audio-scrubber-thumb"
                style={{ left: `${progressPct}%` }}
              />
            </div>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "var(--space-2)",
              marginTop: "calc(var(--space-2) * -1)",
            }}
          >
            <span
              className="mono-data type-body-small"
              style={{ color: "var(--color-on-surface-variant)" }}
            >
              {formatTime(currentTime)}
            </span>
            <span
              className="mono-data type-body-small"
              style={{ color: "var(--color-on-surface-variant)" }}
            >
              {formatTime(duration)}
            </span>
          </div>
        </div>

        <button
          type="button"
          className="m3-btn m3-btn-outlined"
          aria-label={`Playback speed ${rate === 1 ? "normal" : "0.9 times"}. Click to switch.`}
          onClick={() => setRate((prev) => (prev === 1 ? 0.9 : 1))}
          style={{
            padding: "var(--space-0) var(--space-3)",
            minWidth: "var(--size-control-lg)",
            backgroundColor: "var(--color-surface-container-lowest)",
          }}
        >
          <span className="mono-data type-label-small">
            {rate === 1 ? "1×" : "0.9×"}
          </span>
        </button>
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "var(--space-2)",
          color: "var(--color-on-surface-variant)",
        }}
      >
        <Volume2 size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="type-body-small">
          {speakerLabel || (languageName ? `${languageName} voice` : "Spoken voice")}
        </span>
        {modelLabel ? (
          <span
            className="mono-data type-label-small"
            style={{
              padding: "var(--space-1) var(--space-2)",
              borderRadius: "var(--radius-xs)",
              backgroundColor: "var(--color-surface-container-high)",
              color: "var(--color-on-surface)",
            }}
          >
            {modelLabel}
          </span>
        ) : null}
        {cacheHit === true ? (
          <span
            className="type-label-small"
            style={{
              padding: "var(--space-1) var(--space-2)",
              borderRadius: "var(--radius-xs)",
              backgroundColor: "var(--color-success-container)",
              color: "var(--color-on-success-container)",
            }}
          >
            Cached ₹0.00
          </span>
        ) : cacheHit === false && estimatedInr !== null && estimatedInr !== undefined ? (
          <span className="mono-data type-body-small">
            ₹{estimatedInr.toFixed(2)}
            {latencyMs ? ` in ${latencyMs}ms` : ""}
          </span>
        ) : null}
      </div>

      {error ? (
        <p
          role="alert"
          className="type-body-small"
          style={{ margin: "var(--space-0)", color: "var(--color-error)" }}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
