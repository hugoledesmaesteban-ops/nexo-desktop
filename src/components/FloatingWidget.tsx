import { useRef, type MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../lib/env";
import { restoreMainWindow } from "../lib/tauri";

const DRAG_THRESHOLD = 4;

export function FloatingWidget() {
  const dragOrigin = useRef<{ x: number; y: number } | null>(null);
  const isDragging = useRef(false);

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    dragOrigin.current = { x: event.clientX, y: event.clientY };
    isDragging.current = false;
  };

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.buttons !== 1 || !dragOrigin.current || isDragging.current) return;
    const dx = event.clientX - dragOrigin.current.x;
    const dy = event.clientY - dragOrigin.current.y;
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    isDragging.current = true;
    if (isTauri()) {
      void getCurrentWindow().startDragging();
    }
  };

  const handleMouseUp = (): void => {
    dragOrigin.current = null;
  };

  const handleClick = (): void => {
    if (isDragging.current) {
      isDragging.current = false;
      return;
    }
    void restoreMainWindow();
  };

  return (
    <div
      className="floating"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      <button
        type="button"
        className="floating__button"
        aria-label="Restaurar Nexo"
        onClick={handleClick}
      />
    </div>
  );
}
