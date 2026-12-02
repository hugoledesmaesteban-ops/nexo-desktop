import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "../lib/env";

interface SystemAudioInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

interface SystemAudioChunk {
  data: string;
  sampleRate: number;
  channels: number;
}

const SYSTEM_AUDIO_EVENT = "system-audio-chunk";
const SYSTEM_AUDIO_ERROR_EVENT = "system-audio-error";

let audioContext: AudioContext | null = null;
let processor: ScriptProcessorNode | null = null;
let silentSource: ConstantSourceNode | null = null;
let destination: MediaStreamAudioDestinationNode | null = null;
let track: MediaStreamTrack | null = null;
let unlistenChunk: UnlistenFn | null = null;
let unlistenError: UnlistenFn | null = null;
let queue: Float32Array[] = [];
let queuedFrames = 0;
let currentChunk: Float32Array | null = null;
let currentFrame = 0;
let channels = 2;
let sampleRate = 48_000;
let starting: Promise<MediaStreamTrack> | null = null;

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function enqueue(payload: SystemAudioChunk): void {
  if (!payload?.data) return;
  const payloadChannels = payload.channels > 0 ? payload.channels : channels;
  const bytes = base64ToBytes(payload.data);
  const bytesPerFrame = payloadChannels * 2;
  const frameCount = Math.floor(bytes.byteLength / bytesPerFrame);
  if (frameCount <= 0) return;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Float32Array(frameCount * payloadChannels);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const sourceBase = frame * bytesPerFrame;
    const targetBase = frame * payloadChannels;
    for (let channel = 0; channel < payloadChannels; channel += 1) {
      samples[targetBase + channel] =
        view.getInt16(sourceBase + channel * 2, true) / 32768;
    }
  }

  queue.push(samples);
  queuedFrames += frameCount;

  const maxQueuedFrames = sampleRate;
  while (queuedFrames > maxQueuedFrames && queue.length > 0) {
    const dropped = queue.shift();
    if (!dropped) break;
    queuedFrames -= Math.floor(dropped.length / payloadChannels);
  }
}

function writeOutput(output: AudioBuffer): void {
  const outputChannels: Float32Array[] = [];
  for (let channel = 0; channel < output.numberOfChannels; channel += 1) {
    outputChannels.push(output.getChannelData(channel));
  }

  let frame = 0;
  while (frame < output.length) {
    if (!currentChunk) {
      if (queue.length === 0) break;
      currentChunk = queue.shift() ?? null;
      if (!currentChunk) break;
      queuedFrames = Math.max(
        0,
        queuedFrames - Math.floor(currentChunk.length / channels),
      );
      currentFrame = 0;
    }

    const totalFrames = Math.floor(currentChunk.length / channels);
    const available = Math.min(totalFrames - currentFrame, output.length - frame);
    if (available <= 0) {
      currentChunk = null;
      currentFrame = 0;
      continue;
    }

    for (let offset = 0; offset < available; offset += 1) {
      const sourceBase = (currentFrame + offset) * channels;
      const target = frame + offset;
      for (let channel = 0; channel < outputChannels.length; channel += 1) {
        const sourceChannel = Math.min(channel, channels - 1);
        outputChannels[channel]![target] =
          currentChunk[sourceBase + sourceChannel] ?? 0;
      }
    }

    frame += available;
    currentFrame += available;
    if (currentFrame >= totalFrames) {
      currentChunk = null;
      currentFrame = 0;
    }
  }

  for (; frame < output.length; frame += 1) {
    for (const channel of outputChannels) channel[frame] = 0;
  }
}

function createPipeline(info: SystemAudioInfo): MediaStreamTrack {
  const AudioContextClass =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioContextClass) {
    throw new Error("Este WebView no soporta AudioContext.");
  }

  const context = new AudioContextClass({
    sampleRate: info.sampleRate || 48_000,
    latencyHint: "interactive",
  });
  const output = context.createMediaStreamDestination();
  const node = context.createScriptProcessor(
    2048,
    info.channels || 2,
    info.channels || 2,
  );
  const silence = context.createConstantSource();
  silence.offset.value = 0;
  silence.connect(node);
  node.connect(output);
  silence.start();
  node.onaudioprocess = (event) => writeOutput(event.outputBuffer);

  const nextTrack = output.stream.getAudioTracks()[0];
  if (!nextTrack) {
    node.disconnect();
    silence.disconnect();
    void context.close();
    throw new Error("No se pudo crear la pista de audio del sistema.");
  }

  audioContext = context;
  processor = node;
  silentSource = silence;
  destination = output;
  track = nextTrack;
  return nextTrack;
}

async function startInternal(): Promise<MediaStreamTrack> {
  await stopSystemAudio();
  if (!isTauri()) {
    throw new Error(
      "La captura nativa de audio solo está disponible en la app de escritorio.",
    );
  }

  unlistenError = await listen<string>(SYSTEM_AUDIO_ERROR_EVENT, (event) => {
    console.error("Error de captura de audio del sistema:", event.payload);
  });
  unlistenChunk = await listen<SystemAudioChunk>(SYSTEM_AUDIO_EVENT, (event) => {
    enqueue(event.payload);
  });

  let info: SystemAudioInfo;
  try {
    info = await invoke<SystemAudioInfo>("start_system_audio_capture");
  } catch (error) {
    await stopSystemAudio();
    throw error;
  }

  sampleRate = info.sampleRate || 48_000;
  channels = info.channels || 2;
  queue = [];
  queuedFrames = 0;
  currentChunk = null;
  currentFrame = 0;

  const nextTrack = createPipeline(info);
  try {
    await audioContext?.resume();
  } catch {}
  return nextTrack;
}

export function startSystemAudio(): Promise<MediaStreamTrack> {
  if (track && track.readyState === "live") return Promise.resolve(track);
  if (starting) return starting;
  starting = startInternal().finally(() => {
    starting = null;
  });
  return starting;
}

export async function stopSystemAudio(): Promise<void> {
  unlistenChunk?.();
  unlistenChunk = null;
  unlistenError?.();
  unlistenError = null;

  if (processor) {
    processor.onaudioprocess = null;
    processor.disconnect();
    processor = null;
  }
  if (silentSource) {
    try {
      silentSource.stop();
    } catch {}
    silentSource.disconnect();
    silentSource = null;
  }
  if (destination) {
    for (const item of destination.stream.getTracks()) item.stop();
    destination.disconnect();
    destination = null;
  }
  if (track) {
    if (track.readyState !== "ended") track.stop();
    track = null;
  }
  if (audioContext) {
    const context = audioContext;
    audioContext = null;
    try {
      await context.close();
    } catch {}
  }

  queue = [];
  queuedFrames = 0;
  currentChunk = null;
  currentFrame = 0;

  if (isTauri()) {
    try {
      await invoke("stop_system_audio_capture");
    } catch (error) {
      console.warn("No se pudo detener la captura de audio del sistema:", error);
    }
  }
}
