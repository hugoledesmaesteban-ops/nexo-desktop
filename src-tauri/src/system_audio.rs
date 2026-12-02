use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

const SYSTEM_AUDIO_EVENT: &str = "system-audio-chunk";
const SYSTEM_AUDIO_ERROR_EVENT: &str = "system-audio-error";
const SAMPLE_RATE: u32 = 48_000;
const CHANNELS: u16 = 2;

#[derive(Clone, Serialize)]
pub struct SystemAudioInfo {
    #[serde(rename = "sampleRate")]
    pub sample_rate: u32,
    pub channels: u16,
    #[serde(rename = "bitsPerSample")]
    pub bits_per_sample: u16,
}

#[derive(Clone, Serialize)]
struct SystemAudioChunk {
    data: String,
    #[serde(rename = "sampleRate")]
    sample_rate: u32,
    channels: u16,
}

pub struct SystemAudioState {
    running: Arc<AtomicBool>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Default for SystemAudioState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            worker: Mutex::new(None),
        }
    }
}

fn default_info() -> SystemAudioInfo {
    SystemAudioInfo {
        sample_rate: SAMPLE_RATE,
        channels: CHANNELS,
        bits_per_sample: 16,
    }
}

fn audio_error(context: &str, error: impl std::fmt::Display) -> String {
    format!("{}: {}", context, error)
}

#[tauri::command]
pub fn start_system_audio_capture(
    app: AppHandle,
    state: State<'_, SystemAudioState>,
) -> Result<SystemAudioInfo, String> {
    if state.running.load(Ordering::SeqCst) {
        return Ok(default_info());
    }

    let mut worker = state
        .worker
        .lock()
        .map_err(|_| "El estado de captura de audio está bloqueado.".to_string())?;

    if let Some(handle) = worker.take() {
        let _ = handle.join();
    }

    let running = state.running.clone();
    running.store(true, Ordering::SeqCst);

    let (ready_tx, ready_rx) = mpsc::channel::<Result<SystemAudioInfo, String>>();
    let running_for_thread = running.clone();
    let app_for_thread = app.clone();

    let handle = thread::spawn(move || {
        let result = capture_loop(&app_for_thread, &running_for_thread, &ready_tx);
        running_for_thread.store(false, Ordering::SeqCst);
        if let Err(error) = result {
            let _ = app_for_thread.emit(SYSTEM_AUDIO_ERROR_EVENT, error);
        }
    });

    match ready_rx.recv_timeout(Duration::from_secs(3)) {
        Ok(Ok(info)) => {
            *worker = Some(handle);
            Ok(info)
        }
        Ok(Err(error)) => {
            running.store(false, Ordering::SeqCst);
            let _ = handle.join();
            Err(error)
        }
        Err(_) => {
            running.store(false, Ordering::SeqCst);
            let _ = handle.join();
            Err("La captura de audio del sistema no respondió a tiempo.".to_string())
        }
    }
}

#[tauri::command]
pub fn stop_system_audio_capture(state: State<'_, SystemAudioState>) -> Result<(), String> {
    state.running.store(false, Ordering::SeqCst);
    let mut worker = state
        .worker
        .lock()
        .map_err(|_| "El estado de captura de audio está bloqueado.".to_string())?;
    if let Some(handle) = worker.take() {
        let _ = handle.join();
    }
    Ok(())
}

fn capture_loop(
    app: &AppHandle,
    running: &AtomicBool,
    ready: &Sender<Result<SystemAudioInfo, String>>,
) -> Result<(), String> {
    let initialized = unsafe {
        windows::Win32::System::Com::CoInitializeEx(
            None,
            windows::Win32::System::Com::COINIT_MULTITHREADED,
        )
    };
    if initialized.is_err() {
        let message = audio_error("No se pudo inicializar COM para WASAPI", initialized);
        let _ = ready.send(Err(message.clone()));
        return Err(message);
    }

    let result = capture_inner(app, running, ready);
    unsafe {
        windows::Win32::System::Com::CoUninitialize();
    }
    result
}

fn capture_inner(
    app: &AppHandle,
    running: &AtomicBool,
    ready: &Sender<Result<SystemAudioInfo, String>>,
) -> Result<(), String> {
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
        AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
        AUDCLNT_BUFFERFLAGS_SILENT, WAVEFORMATEX, WAVE_FORMAT_PCM,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};

    let info = default_info();

    let setup = (|| -> Result<(IAudioClient, IAudioCaptureClient), String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None::<&windows::core::IUnknown>, CLSCTX_ALL)
                    .map_err(|error| audio_error("No se pudo crear el enumerador WASAPI", error))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|error| {
                    audio_error("No se encontró un dispositivo de salida de audio", error)
                })?;
            let client: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|error| audio_error("No se pudo activar WASAPI", error))?;

            let format = WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_PCM as u16,
                nChannels: CHANNELS,
                nSamplesPerSec: SAMPLE_RATE,
                nAvgBytesPerSec: SAMPLE_RATE * u32::from(CHANNELS) * 2,
                nBlockAlign: CHANNELS * 2,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            let flags = AUDCLNT_STREAMFLAGS_LOOPBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            client
                .Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    flags,
                    1_000_000,
                    0,
                    &format,
                    None,
                )
                .map_err(|error| {
                    audio_error(
                        "No se pudo inicializar la captura loopback (PCM 16-bit 48 kHz estéreo)",
                        error,
                    )
                })?;

            let capture: IAudioCaptureClient = client
                .GetService()
                .map_err(|error| audio_error("No se pudo obtener el cliente de captura", error))?;
            Ok((client, capture))
        }
    })();

    let (client, capture) = match setup {
        Ok(value) => value,
        Err(error) => {
            let _ = ready.send(Err(error.clone()));
            return Err(error);
        }
    };

    if let Err(error) = unsafe { client.Start() } {
        let message = audio_error("No se pudo iniciar la captura de audio del sistema", error);
        let _ = ready.send(Err(message.clone()));
        return Err(message);
    }

    let _ = ready.send(Ok(info.clone()));

    let mut buffer = Vec::<u8>::new();
    let mut loop_error: Option<String> = None;

    while running.load(Ordering::SeqCst) {
        let next = match unsafe { capture.GetNextPacketSize() } {
            Ok(value) => value,
            Err(error) => {
                loop_error = Some(audio_error("Falló la consulta de paquetes WASAPI", error));
                break;
            }
        };

        if next == 0 {
            thread::sleep(Duration::from_millis(5));
            continue;
        }

        let mut data = std::ptr::null_mut();
        let mut frames = 0u32;
        let mut flags = 0u32;

        if let Err(error) =
            unsafe { capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None) }
        {
            loop_error = Some(audio_error("No se pudo leer el audio del sistema", error));
            break;
        }

        let expected_bytes = frames as usize * usize::from(CHANNELS) * 2;
        if frames > 0 {
            buffer.clear();
            let silent = flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0;
            if silent || data.is_null() {
                buffer.resize(expected_bytes, 0);
            } else {
                let slice = unsafe { std::slice::from_raw_parts(data, expected_bytes) };
                buffer.extend_from_slice(slice);
            }

            let payload = SystemAudioChunk {
                data: base64::engine::general_purpose::STANDARD.encode(&buffer),
                sample_rate: info.sample_rate,
                channels: info.channels,
            };
            if let Err(error) = app.emit(SYSTEM_AUDIO_EVENT, payload) {
                loop_error = Some(audio_error("No se pudo enviar el audio al frontend", error));
                let _ = unsafe { capture.ReleaseBuffer(frames) };
                break;
            }
        }

        if let Err(error) = unsafe { capture.ReleaseBuffer(frames) } {
            loop_error = Some(audio_error("No se pudo liberar el buffer WASAPI", error));
            break;
        }
    }

    let _ = unsafe { client.Stop() };

    match loop_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
}
