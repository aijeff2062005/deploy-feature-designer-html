import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Check, Crop, LoaderCircle, RotateCcw, X } from "lucide-react";

export type CropRect = { x: number; y: number; width: number; height: number };

const MIN_CROP_FRACTION = 0.08;
const DEFAULT_CROP_RECT: CropRect = { x: 0.08, y: 0.08, width: 0.84, height: 0.84 };
const CROP_ASPECT_PRESETS: Array<{ id: string; label: string; ratio: number | null }> = [
  { id: "free", label: "Tự do", ratio: null },
  { id: "square", label: "Vuông 1:1", ratio: 1 },
  { id: "wide2", label: "Ngang 2:1", ratio: 2 },
  { id: "wide3", label: "Ngang 3:1", ratio: 3 },
];
const CORNER_HANDLES = ["nw", "ne", "sw", "se"] as const;
type HandleKind = "move" | (typeof CORNER_HANDLES)[number];

function clampRect(rect: CropRect): CropRect {
  const width = Math.max(MIN_CROP_FRACTION, Math.min(1, rect.width));
  const height = Math.max(MIN_CROP_FRACTION, Math.min(1, rect.height));
  const x = Math.max(0, Math.min(1 - width, rect.x));
  const y = Math.max(0, Math.min(1 - height, rect.y));
  return { x, y, width, height };
}

function fitRectWithAspect(rect: CropRect, ratio: number | null, nat: { w: number; h: number }): CropRect {
  if (!ratio || nat.w <= 0 || nat.h <= 0) return clampRect(rect);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  let nw = Math.max(MIN_CROP_FRACTION, Math.min(1, rect.width));
  let nh = (nw * nat.w) / (ratio * nat.h);
  if (nh > 1) {
    nh = 1;
    nw = (nh * ratio * nat.h) / nat.w;
  }
  if (nh < MIN_CROP_FRACTION) {
    nh = MIN_CROP_FRACTION;
    nw = Math.min(1, (nh * ratio * nat.h) / nat.w);
  }
  return clampRect({ x: cx - nw / 2, y: cy - nh / 2, width: nw, height: nh });
}

export function LogoCropModal({
  imageUrl,
  logoName,
  originalWidth,
  originalHeight,
  busy,
  onClose,
  onApply,
}: {
  imageUrl: string;
  logoName: string;
  originalWidth: number;
  originalHeight: number;
  busy: boolean;
  onClose: () => void;
  onApply: (rect: CropRect) => void;
}) {
  const [rect, setRect] = useState<CropRect>(DEFAULT_CROP_RECT);
  const [aspectId, setAspectId] = useState<string>("free");
  const [nat, setNat] = useState<{ w: number; h: number }>({
    w: Math.max(1, originalWidth),
    h: Math.max(1, originalHeight),
  });
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    kind: HandleKind;
    startX: number;
    startY: number;
    startRect: CropRect;
    boxW: number;
    boxH: number;
  } | null>(null);

  const activeRatio = CROP_ASPECT_PRESETS.find((p) => p.id === aspectId)?.ratio ?? null;

  const beginDrag = (kind: HandleKind, event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const canvas = canvasRef.current;
    if (!canvas || busy) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      kind,
      startX: event.clientX,
      startY: event.clientY,
      startRect: rect,
      boxW: bounds.width,
      boxH: bounds.height,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / drag.boxW;
    const dy = (event.clientY - drag.startY) / drag.boxH;
    const sr = drag.startRect;

    if (drag.kind === "move") {
      setRect(clampRect({ ...sr, x: sr.x + dx, y: sr.y + dy }));
      return;
    }

    let left = sr.x;
    let top = sr.y;
    let right = sr.x + sr.width;
    let bottom = sr.y + sr.height;

    if (drag.kind === "nw" || drag.kind === "sw") {
      left = Math.max(0, Math.min(right - MIN_CROP_FRACTION, sr.x + dx));
    }
    if (drag.kind === "ne" || drag.kind === "se") {
      right = Math.min(1, Math.max(left + MIN_CROP_FRACTION, sr.x + sr.width + dx));
    }
    if (drag.kind === "nw" || drag.kind === "ne") {
      top = Math.max(0, Math.min(bottom - MIN_CROP_FRACTION, sr.y + dy));
    }
    if (drag.kind === "sw" || drag.kind === "se") {
      bottom = Math.min(1, Math.max(top + MIN_CROP_FRACTION, sr.y + sr.height + dy));
    }

    let next: CropRect = { x: left, y: top, width: right - left, height: bottom - top };
    if (activeRatio && nat.w > 0 && nat.h > 0) {
      let nw = next.width;
      let nh = (nw * nat.w) / (activeRatio * nat.h);
      if (nh < MIN_CROP_FRACTION) {
        nh = MIN_CROP_FRACTION;
        nw = Math.min(1, (nh * activeRatio * nat.h) / nat.w);
      }
      const anchorX = drag.kind === "nw" || drag.kind === "sw" ? right : left;
      const anchorY = drag.kind === "nw" || drag.kind === "ne" ? bottom : top;
      const nx = drag.kind === "nw" || drag.kind === "sw" ? anchorX - nw : anchorX;
      const ny = drag.kind === "nw" || drag.kind === "ne" ? anchorY - nh : anchorY;
      if (nx < 0 || nx + nw > 1 || ny < 0 || ny + nh > 1) {
        const maxW = drag.kind === "nw" || drag.kind === "sw" ? anchorX : 1 - anchorX;
        const maxH = drag.kind === "nw" || drag.kind === "ne" ? anchorY : 1 - anchorY;
        const cappedW = Math.min(nw, maxW, (maxH * activeRatio * nat.h) / nat.w);
        const cappedH = (cappedW * nat.w) / (activeRatio * nat.h);
        next = clampRect({
          x: drag.kind === "nw" || drag.kind === "sw" ? anchorX - cappedW : anchorX,
          y: drag.kind === "nw" || drag.kind === "ne" ? anchorY - cappedH : anchorY,
          width: cappedW,
          height: cappedH,
        });
      } else {
        next = clampRect({ x: nx, y: ny, width: nw, height: nh });
      }
    }
    setRect(next);
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const selectPreset = (preset: (typeof CROP_ASPECT_PRESETS)[number]) => {
    setAspectId(preset.id);
    setRect((current) => fitRectWithAspect(current, preset.ratio, nat));
  };

  const selectedPxW = Math.max(1, Math.round(rect.width * nat.w));
  const selectedPxH = Math.max(1, Math.round(rect.height * nat.h));

  return (
    <div className="project-ds-zoom-overlay" role="dialog" aria-modal="true" aria-label="Tự cắt khung logo" onClick={() => !busy && onClose()}>
      <div className="logo-crop-modal" onClick={(event) => event.stopPropagation()}>
        <header className="project-ds-zoom-head">
          <div>
            <strong>Tự cắt khung logo · {logoName}</strong>
            <small>Kéo khung chọn vùng muốn giữ lại hoặc chọn tỷ lệ khung gợi ý</small>
          </div>
          <button type="button" className="icon-btn" aria-label="Đóng" disabled={busy} onClick={onClose}>
            <X size={17} />
          </button>
        </header>

        <div className="logo-crop-toolbar">
          <div className="logo-crop-presets" role="group" aria-label="Tỷ lệ khung cắt">
            {CROP_ASPECT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`logo-crop-preset-btn${aspectId === preset.id ? " is-active" : ""}`}
                disabled={busy}
                onClick={() => selectPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn ghost sm"
            disabled={busy}
            onClick={() => {
              setAspectId("free");
              setRect({ x: 0, y: 0, width: 1, height: 1 });
            }}
          >
            <RotateCcw size={13} /> Toàn bộ ảnh
          </button>
        </div>

        <div className="logo-crop-stage">
          <div className="logo-crop-canvas" ref={canvasRef}>
            <img
              src={imageUrl}
              alt={logoName}
              draggable={false}
              onLoad={(event) => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setNat({ w: img.naturalWidth, h: img.naturalHeight });
                }
              }}
            />
            <div
              className="logo-crop-box"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`,
              }}
              onPointerDown={(event) => beginDrag("move", event)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              <span className="logo-crop-grid-v" />
              <span className="logo-crop-grid-h" />
              {CORNER_HANDLES.map((corner) => (
                <span
                  key={corner}
                  className={`logo-crop-handle is-${corner}`}
                  onPointerDown={(event) => beginDrag(corner, event)}
                  onPointerMove={onPointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                />
              ))}
            </div>
          </div>
        </div>

        <footer className="logo-crop-footer">
          <span className="logo-crop-dims">
            <Crop size={13} /> Vùng chọn: {selectedPxW} × {selectedPxH} px (ảnh gốc {nat.w} × {nat.h} px)
          </span>
          <div className="logo-crop-actions">
            <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
              Hủy
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => onApply(rect)}>
              {busy ? <><LoaderCircle className="spin" size={14} /> Đang cắt…</> : <><Check size={14} /> Áp dụng vùng cắt</>}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
