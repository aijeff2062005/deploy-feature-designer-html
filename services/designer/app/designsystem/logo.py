"""Brand logo validation, auto-cropping, SVG sanitization, and asset helpers."""

from __future__ import annotations

import base64
import hashlib
import io
import re
import xml.etree.ElementTree as ET
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from PIL import Image, ImageChops

from ..core.errors import AppError
from ..storage.assets import save_asset

ALLOWED_LOGO_EXT_MIME: dict[str, str] = {
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
}
MIME_TO_LOGO_EXT: dict[str, str] = {
    "image/png": ".png",
    "image/svg+xml": ".svg",
    "image/webp": ".webp",
}
MAX_LOGO_UPLOAD_BYTES = 5 * 1024 * 1024
LOGO_MAX_WIDTH = 640
LOGO_MAX_HEIGHT = 320
LOGO_SQUARE_SIZE = 512
LOGO_MIN_ASPECT = 0.65
LOGO_MAX_ASPECT = 3.0
LOGO_SAFE_PADDING_RATIO = 0.08
MARGIN_TRIM_THRESHOLD = 0.02
UNIFORM_BG_TOLERANCE = 18
BG_REMOVE_TOLERANCE = 32
BG_FEATHER_BAND = 18
BG_CORNER_ALPHA_MIN = 200
BG_MIN_REMOVED_RATIO = 0.02
BG_FLOODFILL_MAX_DIM = 1024
MIN_MANUAL_CROP_FRACTION = 0.02
DEFAULT_SVG_WIDTH = 240
DEFAULT_SVG_HEIGHT = 80
FORBIDDEN_SVG_TAGS = frozenset({"script", "foreignobject", "iframe", "object", "embed"})
SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"

ET.register_namespace("", SVG_NS)
ET.register_namespace("xlink", XLINK_NS)


@dataclass(frozen=True)
class ProcessedLogo:
    """Result of validating and fitting an uploaded or generated brand logo."""

    data: bytes
    ext: Literal["png", "svg", "webp"]
    mime_type: str
    width: int
    height: int
    original_width: int
    original_height: int
    auto_cropped: bool
    crop_note: str
    background_removed: bool = False


def _local_tag(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1].lower()
    return tag.lower()


def _parse_svg_number(raw: str | None) -> float | None:
    if not raw:
        return None
    match = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)", str(raw))
    if not match:
        return None
    try:
        value = float(match.group(1))
        return value if value > 0 else None
    except ValueError:
        return None


def _parse_clean_svg_root(raw_svg: str) -> tuple[ET.Element, float, float, float, float]:
    cleaned = str(raw_svg or "").strip()
    if "<svg" not in cleaned.lower():
        raise AppError(
            "LOGO_INVALID_SVG",
            "Tệp SVG không hợp lệ",
            "Không tìm thấy phần tử gốc <svg> trong nội dung tải lên.",
            422,
        )
    start = cleaned.lower().find("<svg")
    end = cleaned.lower().rfind("</svg>")
    if end > start:
        cleaned = cleaned[start : end + len("</svg>")]

    try:
        root = ET.fromstring(cleaned)
    except ET.ParseError as exc:
        raise AppError(
            "LOGO_INVALID_SVG",
            "Không thể đọc tệp SVG",
            f"Cấu trúc XML của SVG không hợp lệ: {exc}",
            422,
        ) from exc

    if _local_tag(root.tag) != "svg":
        raise AppError(
            "LOGO_INVALID_SVG",
            "Tệp SVG không hợp lệ",
            "Phần tử gốc phải là <svg>.",
            422,
        )

    def strip_unsafe(node: ET.Element) -> None:
        for child in list(node):
            if _local_tag(child.tag) in FORBIDDEN_SVG_TAGS:
                node.remove(child)
                continue
            strip_unsafe(child)
        for attr_name in list(node.attrib):
            local_attr = _local_tag(attr_name)
            val = str(node.attrib.get(attr_name) or "").strip()
            if local_attr.startswith("on") or (
                local_attr in {"href", "src"} and val.lower().startswith("javascript:")
            ):
                del node.attrib[attr_name]

    strip_unsafe(root)
    if not root.tag.startswith("{"):
        root.tag = f"{{{SVG_NS}}}svg"
    root.set("preserveAspectRatio", "xMidYMid meet")

    vb_raw = root.get("viewBox") or root.get("viewbox")
    vb_parts: list[float] = []
    if vb_raw:
        for token in re.split(r"[\s,]+", vb_raw.strip()):
            if token:
                try:
                    vb_parts.append(float(token))
                except ValueError:
                    vb_parts = []
                    break

    attr_w = _parse_svg_number(root.get("width"))
    attr_h = _parse_svg_number(root.get("height"))
    if len(vb_parts) == 4 and vb_parts[2] > 0 and vb_parts[3] > 0:
        vx, vy, vw, vh = vb_parts
    else:
        vx, vy = 0.0, 0.0
        vw = attr_w or float(DEFAULT_SVG_WIDTH)
        vh = attr_h or float(DEFAULT_SVG_HEIGHT)
    return root, vx, vy, vw, vh


def sanitize_svg_keep_viewbox(raw_svg: str) -> bytes:
    """Sanitize an SVG while preserving its original viewBox for manual re-cropping."""
    root, vx, vy, vw, vh = _parse_clean_svg_root(raw_svg)
    root.set("viewBox", f"{vx:g} {vy:g} {vw:g} {vh:g}")
    root.attrib.pop("width", None)
    root.attrib.pop("height", None)
    return ET.tostring(root, encoding="unicode").encode("utf-8")


def sanitize_svg_logo(raw_svg: str) -> tuple[str, int, int, int, int, bool, str]:
    """Sanitize an SVG logo and normalize its viewBox to fit the logo frame."""
    root, vx, vy, vw, vh = _parse_clean_svg_root(raw_svg)

    orig_w = max(1, round(vw))
    orig_h = max(1, round(vh))
    aspect = vw / vh
    auto_cropped = False
    notes: list[str] = []

    if aspect > LOGO_MAX_ASPECT:
        target_w = vh * LOGO_MAX_ASPECT
        vx += (vw - target_w) / 2.0
        vw = target_w
        auto_cropped = True
        notes.append(f"tự cắt chiều ngang theo tỷ lệ {LOGO_MAX_ASPECT}:1")
    elif aspect < LOGO_MIN_ASPECT:
        target_h = vw / LOGO_MIN_ASPECT
        vy += (vh - target_h) / 2.0
        vh = target_h
        auto_cropped = True
        notes.append(f"tự cắt chiều dọc theo tỷ lệ {LOGO_MIN_ASPECT}:1")

    root.set("viewBox", f"{vx:g} {vy:g} {vw:g} {vh:g}")
    final_w = max(1, round(vw))
    final_h = max(1, round(vh))
    root.attrib.pop("width", None)
    root.attrib.pop("height", None)

    serialized = ET.tostring(root, encoding="unicode")
    note = (
        f"SVG gốc {orig_w}×{orig_h} đã " + ", ".join(notes) + f" → khung {final_w}×{final_h}."
        if auto_cropped
        else f"SVG vừa khung ({final_w}×{final_h}), giữ nguyên vector sắc nét."
    )
    return serialized, final_w, final_h, orig_w, orig_h, auto_cropped, note


def _detect_uniform_bg_bbox(rgb_img: Image.Image) -> tuple[int, int, int, int] | None:
    w, h = rgb_img.size
    if w < 8 or h < 8:
        return None
    corners = [
        rgb_img.getpixel((0, 0)),
        rgb_img.getpixel((w - 1, 0)),
        rgb_img.getpixel((0, h - 1)),
        rgb_img.getpixel((w - 1, h - 1)),
    ]
    ref = corners[0]
    matching = sum(
        1 for c in corners if all(abs(c[i] - ref[i]) <= UNIFORM_BG_TOLERANCE for i in range(3))
    )
    if matching < 3:
        return None
    bg = Image.new("RGB", (w, h), ref)
    diff = ImageChops.difference(rgb_img, bg)
    gray = diff.convert("L")
    mask = gray.point(lambda p: 255 if p > UNIFORM_BG_TOLERANCE else 0)
    return mask.getbbox()


def _trim_raster_margins(img: Image.Image) -> tuple[Image.Image, bool]:
    w, h = img.size
    alpha_bbox = img.getchannel("A").getbbox()
    bbox: tuple[int, int, int, int] | None = None
    if alpha_bbox and alpha_bbox != (0, 0, w, h):
        bw = alpha_bbox[2] - alpha_bbox[0]
        bh = alpha_bbox[3] - alpha_bbox[1]
        if (w - bw) / w >= MARGIN_TRIM_THRESHOLD or (h - bh) / h >= MARGIN_TRIM_THRESHOLD:
            bbox = alpha_bbox
    if bbox is None:
        # Only inspect solid background margins when image has an opaque bounding box.
        bg_bbox = _detect_uniform_bg_bbox(img.convert("RGB"))
        if bg_bbox and bg_bbox != (0, 0, w, h):
            bw = bg_bbox[2] - bg_bbox[0]
            bh = bg_bbox[3] - bg_bbox[1]
            if (w - bw) / w >= MARGIN_TRIM_THRESHOLD or (h - bh) / h >= MARGIN_TRIM_THRESHOLD:
                bbox = bg_bbox
    if bbox is None:
        return img, False
    return img.crop(bbox), True


def _crop_to_aspect_bounds(img: Image.Image) -> tuple[Image.Image, bool]:
    w, h = img.size
    if w <= 0 or h <= 0:
        return img, False
    aspect = w / h
    if aspect > LOGO_MAX_ASPECT:
        target_w = max(1, round(h * LOGO_MAX_ASPECT))
        left = (w - target_w) // 2
        return img.crop((left, 0, left + target_w, h)), True
    if aspect < LOGO_MIN_ASPECT:
        target_h = max(1, round(w / LOGO_MIN_ASPECT))
        top = (h - target_h) // 2
        return img.crop((0, top, w, top + target_h)), True
    return img, False


def _fit_and_pad_raster(img: Image.Image, *, add_padding: bool) -> tuple[Image.Image, bool]:
    w, h = img.size
    aspect = w / max(1, h)
    max_w = LOGO_SQUARE_SIZE if 0.75 <= aspect <= 1.35 else LOGO_MAX_WIDTH
    max_h = LOGO_SQUARE_SIZE if 0.75 <= aspect <= 1.35 else LOGO_MAX_HEIGHT
    resized = False
    if w > max_w or h > max_h:
        scale = min(max_w / w, max_h / h)
        new_w = max(1, round(w * scale))
        new_h = max(1, round(h * scale))
        img = img.resize((new_w, new_h), Image.Resampling.LANCZOS)
        resized = True
    if add_padding:
        cw, ch = img.size
        pad_x = max(4, round(cw * LOGO_SAFE_PADDING_RATIO))
        pad_y = max(4, round(ch * LOGO_SAFE_PADDING_RATIO))
        canvas = Image.new("RGBA", (cw + pad_x * 2, ch + pad_y * 2), (0, 0, 0, 0))
        canvas.paste(img, (pad_x, pad_y), img)
        img = canvas
    return img, resized


def _detect_format(data: bytes, filename: str, content_type: str) -> tuple[Literal["png", "svg", "webp"], str]:
    ext = Path(filename or "").suffix.lower()
    mime = content_type.split(";", 1)[0].strip().lower()
    if ext not in ALLOWED_LOGO_EXT_MIME and mime in MIME_TO_LOGO_EXT:
        ext = MIME_TO_LOGO_EXT[mime]
    if ext not in ALLOWED_LOGO_EXT_MIME:
        raise AppError(
            "LOGO_FORMAT_UNSUPPORTED",
            "Định dạng logo không được hỗ trợ",
            "Chỉ chấp nhận 3 định dạng logo: PNG, SVG hoặc WebP.",
            422,
        )
    canonical_mime = ALLOWED_LOGO_EXT_MIME[ext]
    if ext == ".png" and not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise AppError("LOGO_INVALID_FILE", "Tệp PNG không hợp lệ", "Nội dung tệp không đúng chuẩn PNG.", 422)
    if ext == ".webp" and not (data[:4] == b"RIFF" and data[8:12] == b"WEBP"):
        raise AppError("LOGO_INVALID_FILE", "Tệp WebP không hợp lệ", "Nội dung tệp không đúng chuẩn WebP.", 422)
    ext_key: Literal["png", "svg", "webp"] = ext.lstrip(".")  # type: ignore[assignment]
    return ext_key, canonical_mime


def _decode_svg_text(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("latin-1")


def _open_rgba_logo(data: bytes, ext_key: Literal["png", "svg", "webp"]) -> Image.Image:
    try:
        with Image.open(io.BytesIO(data)) as opened:
            return opened.convert("RGBA")
    except Exception as exc:
        raise AppError(
            "LOGO_INVALID_FILE",
            "Không thể đọc ảnh logo",
            f"Tệp ảnh {ext_key.upper()} bị lỗi hoặc không hợp lệ: {exc}",
            422,
        ) from exc


def _encode_raster_logo(img: Image.Image, ext_key: Literal["png", "svg", "webp"]) -> bytes:
    out = io.BytesIO()
    if ext_key == "webp":
        img.save(out, format="WEBP", quality=92, method=4)
    else:
        img.save(out, format="PNG", optimize=True)
    return out.getvalue()


def _remove_edge_background(img: Image.Image) -> tuple[Image.Image, bool]:
    """Remove a uniform outer background via edge-seeded BFS flood-fill with 1px feathering."""
    work = img
    w, h = work.size
    if w < 8 or h < 8:
        return img, False
    if max(w, h) > BG_FLOODFILL_MAX_DIM:
        scale = BG_FLOODFILL_MAX_DIM / max(w, h)
        work = work.resize(
            (max(1, round(w * scale)), max(1, round(h * scale))),
            Image.Resampling.LANCZOS,
        )
        w, h = work.size

    raw_pixels = list(work.getdata())
    corner_coords = ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1))
    opaque_corners = [
        raw_pixels[cy * w + cx]
        for cx, cy in corner_coords
        if raw_pixels[cy * w + cx][3] >= BG_CORNER_ALPHA_MIN
    ]
    if len(opaque_corners) < 3:
        return img, False

    ref = opaque_corners[0]
    matching_corners = [
        c for c in opaque_corners if max(abs(c[i] - ref[i]) for i in range(3)) <= UNIFORM_BG_TOLERANCE
    ]
    if len(matching_corners) < 3:
        return img, False

    bg_r = round(sum(c[0] for c in matching_corners) / len(matching_corners))
    bg_g = round(sum(c[1] for c in matching_corners) / len(matching_corners))
    bg_b = round(sum(c[2] for c in matching_corners) / len(matching_corners))

    def color_dist(px: tuple[int, int, int, int]) -> int:
        return max(abs(px[0] - bg_r), abs(px[1] - bg_g), abs(px[2] - bg_b))

    total = w * h
    removed = bytearray(total)
    visited = bytearray(total)
    queue: deque[int] = deque()

    def try_seed(idx: int) -> None:
        if visited[idx]:
            return
        visited[idx] = 1
        px = raw_pixels[idx]
        if px[3] == 0 or color_dist(px) <= BG_REMOVE_TOLERANCE:
            removed[idx] = 1
            queue.append(idx)

    for bx in range(w):
        try_seed(bx)
        try_seed((h - 1) * w + bx)
    for by in range(1, h - 1):
        try_seed(by * w)
        try_seed(by * w + (w - 1))

    while queue:
        cur = queue.popleft()
        cx = cur % w
        cy = cur // w
        if cx > 0:
            try_seed(cur - 1)
        if cx + 1 < w:
            try_seed(cur + 1)
        if cy > 0:
            try_seed(cur - w)
        if cy + 1 < h:
            try_seed(cur + w)

    removed_count = sum(1 for i, flag in enumerate(removed) if flag and raw_pixels[i][3] > 0)
    if removed_count / total < BG_MIN_REMOVED_RATIO or removed_count >= total:
        return img, False

    out_pixels = list(raw_pixels)
    for idx in range(total):
        r, g, b, a = raw_pixels[idx]
        if removed[idx]:
            out_pixels[idx] = (r, g, b, 0)
            continue
        if a == 0:
            continue
        cx = idx % w
        cy = idx // w
        touches_bg = (
            (cx > 0 and removed[idx - 1])
            or (cx + 1 < w and removed[idx + 1])
            or (cy > 0 and removed[idx - w])
            or (cy + 1 < h and removed[idx + w])
        )
        if not touches_bg:
            continue
        dist = color_dist((r, g, b, a))
        if dist <= BG_REMOVE_TOLERANCE + BG_FEATHER_BAND:
            factor = max(0.0, min(1.0, (dist - BG_REMOVE_TOLERANCE) / BG_FEATHER_BAND))
            out_pixels[idx] = (r, g, b, round(a * factor))

    result = Image.new("RGBA", (w, h))
    result.putdata(out_pixels)
    return result, True


def process_uploaded_logo(
    data: bytes,
    filename: str,
    content_type: str = "",
    *,
    remove_background: bool = True,
) -> ProcessedLogo:
    """Validate an uploaded PNG/SVG/WebP logo and auto-crop/fit it into the logo frame."""
    if not data:
        raise AppError("LOGO_EMPTY_FILE", "Tệp logo rỗng", "Vui lòng chọn một tệp ảnh PNG, SVG hoặc WebP.", 422)
    if len(data) > MAX_LOGO_UPLOAD_BYTES:
        raise AppError(
            "LOGO_TOO_LARGE",
            "Tệp logo quá lớn",
            "Kích thước logo tối đa là 5 MB.",
            422,
        )

    ext_key, mime_type = _detect_format(data, filename, content_type)
    if ext_key == "svg":
        svg_clean, width, height, orig_w, orig_h, auto_cropped, note = sanitize_svg_logo(_decode_svg_text(data))
        return ProcessedLogo(
            data=svg_clean.encode("utf-8"),
            ext="svg",
            mime_type=mime_type,
            width=width,
            height=height,
            original_width=orig_w,
            original_height=orig_h,
            auto_cropped=auto_cropped,
            crop_note=note,
        )

    rgba = _open_rgba_logo(data, ext_key)
    orig_w, orig_h = rgba.size
    bg_removed = False
    if remove_background:
        rgba, bg_removed = _remove_edge_background(rgba)
    trimmed_img, trimmed = _trim_raster_margins(rgba)
    cropped_img, aspect_cropped = _crop_to_aspect_bounds(trimmed_img)
    fitted_img, resized = _fit_and_pad_raster(cropped_img, add_padding=trimmed)
    final_w, final_h = fitted_img.size

    auto_cropped = trimmed or aspect_cropped or resized
    actions: list[str] = []
    if bg_removed:
        actions.append("xóa nền đồng màu")
    if trimmed:
        actions.append("cắt viền thừa")
    if aspect_cropped:
        actions.append("căn lại tỷ lệ khung")
    if resized:
        actions.append("thu gọn độ phân giải")

    note = (
        f"Ảnh gốc {orig_w}×{orig_h} đã tự động {', '.join(actions)} → {final_w}×{final_h}."
        if actions
        else f"Ảnh {final_w}×{final_h} đã vừa khung chuẩn, giữ nguyên chất lượng."
    )
    return ProcessedLogo(
        data=_encode_raster_logo(fitted_img, ext_key),
        ext=ext_key,
        mime_type=mime_type,
        width=final_w,
        height=final_h,
        original_width=orig_w,
        original_height=orig_h,
        auto_cropped=auto_cropped,
        crop_note=note,
        background_removed=bg_removed,
    )


def crop_logo_manual(
    data: bytes,
    filename: str,
    content_type: str = "",
    *,
    x: float,
    y: float,
    width: float,
    height: float,
    remove_background: bool = True,
) -> ProcessedLogo:
    """Apply a user-selected normalized crop rectangle [0..1] to a PNG, SVG, or WebP logo."""
    if not data:
        raise AppError("LOGO_EMPTY_FILE", "Chưa có dữ liệu logo gốc", "Vui lòng tải lại tệp logo.", 422)
    nx = max(0.0, min(1.0 - MIN_MANUAL_CROP_FRACTION, float(x)))
    ny = max(0.0, min(1.0 - MIN_MANUAL_CROP_FRACTION, float(y)))
    nw = max(MIN_MANUAL_CROP_FRACTION, min(1.0 - nx, float(width)))
    nh = max(MIN_MANUAL_CROP_FRACTION, min(1.0 - ny, float(height)))

    ext_key, mime_type = _detect_format(data, filename, content_type)
    if ext_key == "svg":
        root, vx, vy, vw, vh = _parse_clean_svg_root(_decode_svg_text(data))
        orig_w = max(1, round(vw))
        orig_h = max(1, round(vh))
        crop_vx = vx + nx * vw
        crop_vy = vy + ny * vh
        crop_vw = max(1e-3, nw * vw)
        crop_vh = max(1e-3, nh * vh)
        root.set("viewBox", f"{crop_vx:g} {crop_vy:g} {crop_vw:g} {crop_vh:g}")
        root.attrib.pop("width", None)
        root.attrib.pop("height", None)
        final_w = max(1, round(crop_vw))
        final_h = max(1, round(crop_vh))
        return ProcessedLogo(
            data=ET.tostring(root, encoding="unicode").encode("utf-8"),
            ext="svg",
            mime_type=mime_type,
            width=final_w,
            height=final_h,
            original_width=orig_w,
            original_height=orig_h,
            auto_cropped=False,
            crop_note=f"Đã cắt khung thủ công từ {orig_w}×{orig_h} → {final_w}×{final_h}.",
        )

    rgba = _open_rgba_logo(data, ext_key)
    orig_w, orig_h = rgba.size
    left = max(0, min(orig_w - 1, round(nx * orig_w)))
    top = max(0, min(orig_h - 1, round(ny * orig_h)))
    right = max(left + 1, min(orig_w, round((nx + nw) * orig_w)))
    bottom = max(top + 1, min(orig_h, round((ny + nh) * orig_h)))
    cropped = rgba.crop((left, top, right, bottom))
    bg_removed = False
    if remove_background:
        cropped, bg_removed = _remove_edge_background(cropped)
    fitted, _ = _fit_and_pad_raster(cropped, add_padding=False)
    final_w, final_h = fitted.size
    suffix = " và xóa nền đồng màu" if bg_removed else ""
    return ProcessedLogo(
        data=_encode_raster_logo(fitted, ext_key),
        ext=ext_key,
        mime_type=mime_type,
        width=final_w,
        height=final_h,
        original_width=orig_w,
        original_height=orig_h,
        auto_cropped=False,
        crop_note=f"Đã cắt khung thủ công{suffix} từ {orig_w}×{orig_h} → {final_w}×{final_h}.",
        background_removed=bg_removed,
    )


def save_brand_logo_asset(project_id: str | None, data: bytes, ext: str) -> str:
    """Persist logo bytes under content-addressed asset storage and return the asset_id."""
    digest = hashlib.sha256(data).hexdigest()[:12]
    asset_id = f"logo-{ext}-{digest}"
    save_asset(project_id, asset_id, data)
    return asset_id


def logo_data_url(data: bytes, mime_type: str) -> str:
    """Encode logo bytes as an inline data URL for previews and rendered HTML."""
    encoded = base64.b64encode(data).decode("ascii")
    return f"data:{mime_type};base64,{encoded}"
