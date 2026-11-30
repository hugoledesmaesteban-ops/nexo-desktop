import { getGeminiApiKey, getGroqApiKey } from "./preferences";

const GROQ_TRANSCRIPTION_URL =
  "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_TRANSCRIPTION_MODEL = "whisper-large-v3";
const GROQ_TRANSCRIPTION_LANGUAGE = "es";
const GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent";

export type TranscriptionHandler = (text: string) => void;

interface GroqTranscriptionResponse {
  text?: unknown;
}

interface GeminiPart {
  text?: unknown;
}

interface GeminiCandidate {
  content?: { parts?: GeminiPart[] };
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("No se pudo convertir la imagen a Base64."));
        return;
      }
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("No se pudo leer la imagen."));
    reader.readAsDataURL(blob);
  });
}

export async function transcribeAudio(
  blob: Blob,
  apiKey: string,
): Promise<string> {
  const key = apiKey.trim();
  if (!key) {
    console.error(
      "Groq: falta la API key. Configurala en Ajustes (GROQ_API_KEY).",
    );
    return "";
  }

  try {
    const form = new FormData();
    form.append("file", blob, "audio.webm");
    form.append("model", GROQ_TRANSCRIPTION_MODEL);
    form.append("language", GROQ_TRANSCRIPTION_LANGUAGE);
    form.append("response_format", "json");

    const response = await fetch(GROQ_TRANSCRIPTION_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error(
        `Groq: error de transcripción (${response.status}).`,
        detail,
      );
      return "";
    }

    const data = (await response.json()) as GroqTranscriptionResponse;
    return typeof data.text === "string" ? data.text.trim() : "";
  } catch (error) {
    console.error("Groq: fallo de red al transcribir audio.", error);
    return "";
  }
}

export async function analyzeWithGemini(
  imageBlob: Blob,
  contextText: string,
  apiKey: string,
): Promise<string> {
  const key = apiKey.trim();
  if (!key) {
    console.error(
      "Gemini: falta la API key. Configurala en Ajustes (GEMINI_API_KEY).",
    );
    return "";
  }

  try {
    const imageData = await blobToBase64(imageBlob);
    const prompt =
      `Contexto de la transcripción reciente:\n${contextText || "(sin contexto)"}\n\n` +
      "Responde con base en la imagen y ese contexto.";

    const response = await fetch(`${GEMINI_URL}?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text:
                "Eres un asistente experto en programación. Basándote en la imagen de la pantalla y el contexto de la transcripción, responde de forma directa a la pregunta o explica qué hace el código visible. Usa Markdown.",
            },
          ],
        },
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: imageBlob.type || "image/jpeg",
                  data: imageData,
                },
              },
            ],
          },
        ],
      }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error(`Gemini: error de análisis (${response.status}).`, detail);
      return "";
    }

    const data = (await response.json()) as GeminiResponse;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
    return text;
  } catch (error) {
    console.error("Gemini: fallo al analizar la pantalla.", error);
    return "";
  }
}

class AiPipelineService {
  onTranscription: TranscriptionHandler | null = null;

  transcribe = async (blob: Blob): Promise<string> => {
    const text = await transcribeAudio(blob, getGroqApiKey());
    if (text) this.onTranscription?.(text);
    return text;
  };

  analyze = async (imageBlob: Blob, contextText: string): Promise<string> => {
    return analyzeWithGemini(imageBlob, contextText, getGeminiApiKey());
  };
}

export const aiPipelineService = new AiPipelineService();
