export type AudioChunkHandler = (blob: Blob) => void;

export interface AudioCaptureSnapshot {
  listening: boolean;
  recording: boolean;
}

const VOLUME_THRESHOLD = 0.02;
const SILENCE_DURATION_MS = 1500;
const MONITOR_INTERVAL_MS = 100;

const INITIAL: AudioCaptureSnapshot = {
  listening: false,
  recording: false,
};

class AudioCaptureService {
  private readonly listeners = new Set<() => void>();
  private state: AudioCaptureSnapshot = INITIAL;

  private stream: MediaStream | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Float32Array<ArrayBuffer> = new Float32Array(0);

  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];

  private monitorTimer: number | null = null;
  private lastSoundAt = 0;
  private running = false;

  onAudioChunk: AudioChunkHandler | null = null;

  getSnapshot = (): AudioCaptureSnapshot => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  startListening = async (): Promise<void> => {
    if (this.running) return;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
    } catch (error) {
      this.setState({ listening: false, recording: false });
      const name = (error as { name?: string } | null)?.name;
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        throw new Error(
          "Captura cancelada. Para usar la IA, debés seleccionar una ventana y hacer clic en 'Compartir'.",
        );
      }
      throw error;
    }

    const audioTracks = stream.getAudioTracks();
    const videoTrack = stream.getVideoTracks()[0] ?? null;

    if (audioTracks.length === 0) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error(
        "No se capturó audio del sistema. Elegí una pestaña o ventana y activá Compartir audio.",
      );
    }

    this.stream = stream;
    this.videoTrack = videoTrack;
    for (const track of audioTracks) {
      track.addEventListener("ended", this.handleTrackEnded);
    }

    const audioContext = new AudioContext();
    void audioContext.resume().catch(() => {});
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    const source = audioContext.createMediaStreamSource(
      new MediaStream(audioTracks),
    );
    source.connect(analyser);

    this.audioContext = audioContext;
    this.analyser = analyser;
    this.samples = new Float32Array(analyser.fftSize);
    this.lastSoundAt = Date.now();
    this.running = true;
    this.setState({ listening: true, recording: false });
    this.monitorTimer = window.setInterval(this.monitor, MONITOR_INTERVAL_MS);
  };

  stopListening = (): void => {
    if (!this.running) return;
    this.running = false;

    if (this.monitorTimer !== null) {
      window.clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }

    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop();
      } catch {}
    }
    this.mediaRecorder = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.removeEventListener("ended", this.handleTrackEnded);
        track.stop();
      }
      this.stream = null;
    }
    this.videoTrack = null;

    if (this.audioContext) {
      void this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }

    this.analyser = null;
    this.chunks = [];
    this.setState({ listening: false, recording: false });
  };

  private handleTrackEnded = (): void => {
    this.stopListening();
  };

  private monitor = (): void => {
    if (!this.analyser) return;
    const now = Date.now();
    const level = this.readLevel();

    if (level >= VOLUME_THRESHOLD) {
      this.lastSoundAt = now;
      if (!this.mediaRecorder) this.startRecording();
      return;
    }

    if (
      this.mediaRecorder &&
      this.mediaRecorder.state !== "inactive" &&
      now - this.lastSoundAt >= SILENCE_DURATION_MS
    ) {
      this.stopRecording();
    }
  };

  private readLevel(): number {
    if (!this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (let i = 0; i < this.samples.length; i += 1) {
      sum += this.samples[i] * this.samples[i];
    }
    return Math.sqrt(sum / this.samples.length);
  }

  private startRecording(): void {
    if (!this.stream || this.mediaRecorder) return;

    const mimeType = MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : "";
    let recorder: MediaRecorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(new MediaStream(this.stream.getAudioTracks()), {
            mimeType,
          })
        : new MediaRecorder(new MediaStream(this.stream.getAudioTracks()));
    } catch (error) {
      console.error("No se pudo iniciar la grabación de audio:", error);
      return;
    }

    this.chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    recorder.onstop = () => {
      const chunks = this.chunks;
      this.chunks = [];
      this.mediaRecorder = null;
      this.setState({ recording: false });
      if (chunks.length === 0) return;
      const blob = new Blob(chunks, {
        type: recorder.mimeType || "audio/webm",
      });
      if (blob.size > 0) this.onAudioChunk?.(blob);
    };

    this.mediaRecorder = recorder;
    this.lastSoundAt = Date.now();
    this.setState({ recording: true });
    recorder.start(250);
  }

  private stopRecording(): void {
    if (!this.mediaRecorder || this.mediaRecorder.state === "inactive") return;
    try {
      this.mediaRecorder.stop();
    } catch (error) {
      console.error("No se pudo detener la grabación de audio:", error);
    }
  }

  captureFrame = async (): Promise<Blob> => {
    const track = this.videoTrack;
    if (!track || track.readyState !== "live") {
      throw new Error("No hay video del sistema disponible para capturar.");
    }

    const imageCapture = (window as Window & {
      ImageCapture?: new (t: MediaStreamTrack) => {
        grabFrame: () => Promise<ImageBitmap>;
      };
    }).ImageCapture;
    let source: CanvasImageSource;
    let width = track.getSettings().width ?? 0;
    let height = track.getSettings().height ?? 0;

    if (imageCapture) {
      const capture = new imageCapture(track);
      source = await capture.grabFrame();
      width = source.width;
      height = source.height;
    } else {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = new MediaStream([track]);
      await video.play().catch(() => {});
      width = video.videoWidth || width;
      height = video.videoHeight || height;
      source = video;
    }

    if (!width || !height) {
      throw new Error("No se pudo obtener el tamaño del frame de pantalla.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No se pudo crear el canvas de captura.");
    ctx.drawImage(source, 0, 0, width, height);
    if ("close" in source && typeof source.close === "function") source.close();

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("No se pudo exportar el frame capturado."));
            return;
          }
          resolve(blob);
        },
        "image/jpeg",
        0.8,
      );
    });
  };

  private setState(patch: Partial<AudioCaptureSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }
}

export const audioCaptureService = new AudioCaptureService();
