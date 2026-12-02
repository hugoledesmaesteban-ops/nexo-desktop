import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isTauri } from "../lib/env";
import { toggleCaptureVisibility } from "../lib/tauri";
import { preferences } from "../services/preferences";
import { voice } from "../services/webrtc";

function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    navigator.maxTouchPoints > 1
  );
}

interface ScreenShareProps {
  isSharing?: boolean;
}

export function ScreenShare({ isSharing = false }: ScreenShareProps) {
  const call = useSyncExternalStore(voice.subscribe, voice.getSnapshot);
  const prefs = useSyncExternalStore(
    preferences.subscribe,
    preferences.getSnapshot,
  );
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [needsInteraction, setNeedsInteraction] = useState(isMobileDevice);
  const [playBlocked, setPlayBlocked] = useState(false);
  const desktop = isTauri();
  const stream = call.remoteScreenStream;

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    voice.registerVideoElement(el);
    if (!stream) {
      el.srcObject = null;
      setPlayBlocked(false);
      return () => voice.registerVideoElement(null);
    }
    el.srcObject = stream;
    setPlayBlocked(false);
    void el
      .play()
      .then(() => setPlayBlocked(false))
      .catch(() => setPlayBlocked(true));
    return () => {
      el.srcObject = null;
      voice.registerVideoElement(null);
    };
  }, [stream]);

  useEffect(() => {
    if (!stream || stream.getAudioTracks().length === 0) return;
    void voice.resumeMedia();
  }, [stream]);

  const activateMedia = (): void => {
    const el = videoRef.current;
    if (el && stream && !el.srcObject) el.srcObject = stream;
    void voice.resumeMedia().then(() => {
      if (el && el.paused) void el.play().catch(() => {});
    });
    setNeedsInteraction(false);
    setPlayBlocked(false);
  };

  const reconnectVideo = (): void => {
    const el = videoRef.current;
    if (!el || !stream) return;
    el.srcObject = null;
    el.srcObject = stream;
    void el.play().catch(() => setNeedsInteraction(true));
  };

  const toggleShare = async (): Promise<void> => {
    try {
      if (call.screenSharing) {
        voice.stopScreenShare();
      } else {
        await voice.startScreenShare();
      }
    } catch {}
  };

  const reinforceVisibility = (): void => {
    void toggleCaptureVisibility(true).catch((error: unknown) => {
      console.error("No se pudo reforzar WDA_EXCLUDEFROMCAPTURE:", error);
    });
  };

  const toggleFullscreen = async (): Promise<void> => {
    const el = videoRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {}
  };

  return (
    <section className="card screen-card">
      <div className="card__head">
        <div className="screen-card__title">
          <h2>Pantalla compartida</h2>
          {stream && (
            <button
              type="button"
              className="button button--small button--fullscreen"
              onClick={() => void toggleFullscreen()}
            >
              ⛶ Pantalla completa
            </button>
          )}
        </div>
        <span
          className={`status-pill ${call.screenSharing || isSharing ? "status-pill--ok" : ""}`}
        >
          {call.screenSharing || isSharing ? "Transmitiendo" : "Sin compartir"}
        </span>
      </div>

      <div className="row">
        <button
          type="button"
          className={`button ${call.screenSharing ? "" : "button--primary"}`}
          disabled={call.screenShareStarting}
          onClick={() => void toggleShare()}
        >
          {call.screenShareStarting
            ? "Eligiendo fuente…"
            : call.screenSharing
              ? "🖥 Dejar de compartir"
              : "🖥 Compartir pantalla"}
        </button>

        {call.screenSharing && prefs.hideFromCapture && (
          <button
            type="button"
            className="button button--small"
            onClick={reinforceVisibility}
          >
            Reforzar invisibilidad
          </button>
        )}
      </div>

      <p className="text-hint">
        {desktop
          ? "En la app de escritorio elegís qué pantalla o ventana compartir. El audio del sistema se captura de forma nativa (WASAPI loopback) y no depende del selector de Windows."
          : "El selector del navegador/Windows te permite elegir pantalla completa, ventana específica o monitor. Elegí la fuente antes de confirmar."}
      </p>

      <div className="screen-exclusion">
        <span className="screen-exclusion__icon" aria-hidden="true">
          ✓
        </span>
        <div>
          <strong>No compartir esta aplicación</strong>
          <p>
            Si activaste "Ocultar Nexo al compartir pantalla" en Configuración,
            el flag se aplica de nuevo automáticamente antes de abrir el
            selector.
          </p>
        </div>
      </div>

      {call.screenShareError && (
        <p className="alert alert--error">{call.screenShareError}</p>
      )}

      <div className="screen-stage">
        {stream ? (
          <>
            <video
              ref={videoRef}
              className="screen-video"
              style={{ objectFit: "contain" }}
              autoPlay
              playsInline
              muted
              aria-label="Pantalla compartida por el otro usuario"
            />
            {(needsInteraction || playBlocked || call.audioBlocked) && (
              <button
                type="button"
                className="screen-unlock"
                onClick={activateMedia}
              >
                ▶️ Tocar para ver y activar audio
              </button>
            )}
            <button
              type="button"
              className="button button--small"
              onClick={reconnectVideo}
            >
              Reconectar video
            </button>
          </>
        ) : (
          <div className="empty">
            <span className="empty__mark">🖥</span>
            <p>Esperando la pantalla del otro usuario…</p>
          </div>
        )}
        <p className="text-hint screen-audio-hint">
          Si no escuchás, tocá la pantalla o el botón de Activar Audio.
        </p>
      </div>
    </section>
  );
}
