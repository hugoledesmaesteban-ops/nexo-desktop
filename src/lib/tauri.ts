import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./env";

export interface AppStateDto {
  version: string;
  shortcut: string;
  roomId: string | null;
}

const WEB_STATE: AppStateDto = {
  version: "web",
  shortcut: "Ctrl+Shift+H",
  roomId: null,
};

export function getState(): Promise<AppStateDto> {
  if (!isTauri()) return Promise.resolve(WEB_STATE);
  return invoke<AppStateDto>("get_state");
}

export function hideWindow(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("hide_window");
}

export function minimizeWindow(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("minimize_window");
}

export function toggleCaptureVisibility(hide: boolean): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("toggle_capture_visibility", { hide });
}

export function restoreMainWindow(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("restore_main_window");
}
