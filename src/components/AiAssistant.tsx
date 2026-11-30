import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { aiAssistant, type AiInsight } from "../services/aiAssistant";
import { aiPipelineService } from "../services/aiPipeline";
import { audioCaptureService } from "../services/audioCapture";
import { chat } from "../services/chat";
import { describeError } from "../services/protocol";

const SAMPLE_TRANSCRIPT =
  "Transcripción en vivo: aquí aparecerá el texto detectado de la conversación.";

const MAX_TRANSCRIPTS = 50;
const AUTO_ANALYSIS_COOLDOWN_MS = 15_000;
const AUTO_TRIGGER_RE = /[?¿]|\b(por qué|porque|qué pasa si|como funciona|cómo funciona)\b/i;

interface TranscriptEntry {
  id: string;
  text: string;
  sentAt: number;
}

function formatTime(sentAt: number): string {
  return new Date(sentAt).toLocaleTimeString("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AiAssistant() {
  const snapshot = useSyncExternalStore(aiAssistant.subscribe, aiAssistant.getSnapshot);
  const chatState = useSyncExternalStore(chat.subscribe, chat.getSnapshot);
  const audioState = useSyncExternalStore(
    audioCaptureService.subscribe,
    audioCaptureService.getSnapshot,
  );
  const [draft, setDraft] = useState("");
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const transcriptsRef = useRef<TranscriptEntry[]>([]);
  const lastAnalysisAtRef = useRef(0);
  const analyzingRef = useRef(false);

  useEffect(() => {
    transcriptsRef.current = transcripts;
  }, [transcripts]);

  const runAnalysis = useCallback(async (source: "auto" | "manual") => {
    if (analyzingRef.current) return;
    const now = Date.now();
    if (source === "auto" && now - lastAnalysisAtRef.current < AUTO_ANALYSIS_COOLDOWN_MS) {
      return;
    }
    analyzingRef.current = true;
    setAnalyzing(true);
    setAnalysisError(null);
    lastAnalysisAtRef.current = now;
    try {
      const frame = await audioCaptureService.captureFrame();
      const contextText = transcriptsRef.current
        .slice(-3)
        .map((entry) => entry.text)
        .join("\n");
      const text = (await aiPipelineService.analyze(frame, contextText)).trim();
      if (!text) {
        setAnalysisError("Gemini no devolvió una respuesta.");
        return;
      }
      const insight: AiInsight = {
        id: crypto.randomUUID(),
        text,
        source,
        sentAt: Date.now(),
        own: true,
      };
      aiAssistant.addInsight(insight);
      if (chat.getSnapshot().canSend) chat.sendAiInsight(text);
    } catch (error) {
      setAnalysisError(describeError(error, "No se pudo analizar la pantalla."));
    } finally {
      analyzingRef.current = false;
      setAnalyzing(false);
    }
  }, []);

  useEffect(() => {
    audioCaptureService.onAudioChunk = (blob) => {
      void aiPipelineService.transcribe(blob);
    };
    aiPipelineService.onTranscription = (text) => {
      const entry: TranscriptEntry = {
        id: crypto.randomUUID(),
        text,
        sentAt: Date.now(),
      };
      setTranscripts((previous) =>
        [...previous, entry].slice(-MAX_TRANSCRIPTS),
      );
      if (AUTO_TRIGGER_RE.test(text)) {
        void runAnalysis("auto");
      }
    };
    return () => {
      audioCaptureService.onAudioChunk = null;
      aiPipelineService.onTranscription = null;
    };
  }, [runAnalysis]);

  useEffect(() => {
    aiAssistant.setListening(audioState.listening);
  }, [audioState.listening]);

  const toggleListening = async (): Promise<void> => {
    if (audioState.listening) {
      audioCaptureService.stopListening();
      return;
    }
    setAudioError(null);
    try {
      await audioCaptureService.startListening();
      setAudioError(null);
    } catch (error) {
      audioCaptureService.stopListening();
      setAudioError(
        describeError(error, "No se pudo iniciar la captura de audio del sistema."),
      );
    }
  };

  const indicatorClass = !audioState.listening
    ? "ai-status-dot ai-status-dot--idle"
    : audioState.recording
      ? "ai-status-dot ai-status-dot--recording"
      : "ai-status-dot ai-status-dot--waiting";

  const indicatorLabel = !audioState.listening
    ? "Escucha IA desactivada"
    : audioState.recording
      ? "Grabando audio del sistema"
      : "Esperando voz";

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const insight: AiInsight = {
      id: crypto.randomUUID(),
      text,
      source: "manual",
      sentAt: Date.now(),
      own: true,
    };
    aiAssistant.addInsight(insight);
    chat.sendAiInsight(text);
    setDraft("");
  };

  return (
    <section className="card card--grow ai-panel">
      <div className="card__head">
        <h2>Asistente IA</h2>
        <div className="ai-listen">
          <span
            className={indicatorClass}
            role="status"
            aria-label={indicatorLabel}
            title={indicatorLabel}
          />
          <button
            type="button"
            className={`button button--small ${audioState.listening ? "button--primary" : ""}`}
            onClick={() => {
              void toggleListening();
            }}
            aria-pressed={audioState.listening}
          >
            {audioState.listening ? "Escucha IA: ON" : "Escucha IA: OFF"}
          </button>
          <button
            type="button"
            className="button button--small"
            disabled={analyzing || !audioState.listening}
            onClick={() => {
              void runAnalysis("manual");
            }}
          >
            {analyzing ? "Analizando..." : "Analizar ahora"}
          </button>
        </div>
      </div>

      {audioError && (
        <p className="alert alert--error" role="alert">
          {audioError}
        </p>
      )}
      {analysisError && (
        <p className="alert alert--error" role="alert">
          {analysisError}
        </p>
      )}

      <div className="ai-transcript" aria-label="Transcripción en vivo">
        <div className="ai-section-title">Transcripción en vivo</div>
        {transcripts.length === 0 ? (
          <p className="ai-transcript__text">{SAMPLE_TRANSCRIPT}</p>
        ) : (
          transcripts.map((entry) => (
            <p key={entry.id} className="ai-transcript__text">
              <span className="ai-transcript__time">
                {formatTime(entry.sentAt)}
              </span>{" "}
              {entry.text}
            </p>
          ))
        )}
      </div>

      <div className="ai-feed" role="log" aria-label="Respuestas del asistente IA">
        <div className="ai-section-title">Respuestas</div>
        {analyzing && <p className="text-muted">Analizando...</p>}
        {snapshot.insights.length === 0 ? (
          <p className="text-muted">Las respuestas de la IA aparecerán acá.</p>
        ) : (
          snapshot.insights.map((insight) => (
            <article key={insight.id} className="ai-insight">
                <div className="ai-insight__meta">
                  <span>{insight.own ? "Vos" : "Recibido del Peer"}</span>
                  <span>
                    {insight.source === "manual" ? "Manual" : "Auto"} ·{" "}
                    {formatTime(insight.sentAt)}
                  </span>
                </div>
                <pre className="ai-insight__text">{insight.text}</pre>
              </article>
          ))
        )}
      </div>

      <form className="composer ai-composer" onSubmit={submit}>
        <input
          aria-label="Pregunta para el asistente IA"
          placeholder={chatState.canSend ? "Preguntale algo a la IA…" : "Esperando al otro participante…"}
          value={draft}
          disabled={!chatState.canSend}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className="button button--small" disabled={!chatState.canSend || !draft.trim()}>
          Enviar
        </button>
      </form>
    </section>
  );
}
