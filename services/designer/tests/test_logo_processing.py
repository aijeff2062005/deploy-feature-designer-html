"""Unit tests for brand logo validation, SVG sanitization, and auto-cropping."""

from __future__ import annotations

import io

import pytest
from PIL import Image, ImageDraw

from app.core.errors import AppError
from app.designsystem.logo import (
    LOGO_MAX_ASPECT,
    LOGO_MIN_ASPECT,
    crop_logo_manual,
    process_uploaded_logo,
    sanitize_svg_logo,
)


def _encode_png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _encode_webp(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="WEBP")
    return buf.getvalue()


def test_png_with_excess_transparent_margins_is_auto_trimmed() -> None:
    canvas = Image.new("RGBA", (400, 400), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([150, 160, 250, 240], fill=(37, 99, 235, 255))

    result = process_uploaded_logo(_encode_png(canvas), "brand.png", "image/png")

    assert result.ext == "png"
    assert result.mime_type == "image/png"
    assert result.auto_cropped is True
    assert result.original_width == 400
    assert result.original_height == 400
    assert result.width < 200
    assert result.height < 200


def test_webp_extreme_wide_aspect_is_cropped_to_frame_bounds() -> None:
    banner = Image.new("RGBA", (1000, 100), (15, 23, 42, 255))
    draw = ImageDraw.Draw(banner)
    draw.ellipse([460, 20, 540, 80], fill=(249, 115, 22, 255))

    result = process_uploaded_logo(_encode_webp(banner), "wide-logo.webp", "image/webp")

    assert result.ext == "webp"
    assert result.mime_type == "image/webp"
    assert result.auto_cropped is True
    aspect = result.width / result.height
    assert LOGO_MIN_ASPECT <= aspect <= LOGO_MAX_ASPECT + 0.05


def test_svg_sanitization_strips_scripts_and_crops_extreme_viewbox() -> None:
    unsafe_svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 100" onload="alert(1)">'
        "<script>alert(1)</script>"
        '<rect x="500" y="10" width="200" height="80" fill="#2563eb" onclick="hack()"/>'
        "</svg>"
    )
    cleaned, width, height, _, _, auto_cropped, _ = sanitize_svg_logo(unsafe_svg)

    assert "<script" not in cleaned.lower()
    assert "onload" not in cleaned.lower()
    assert "onclick" not in cleaned.lower()
    assert 'preserveAspectRatio="xMidYMid meet"' in cleaned
    assert auto_cropped is True
    assert width / height <= LOGO_MAX_ASPECT + 0.01


def test_unsupported_logo_format_raises_422() -> None:
    with pytest.raises(AppError) as exc_info:
        process_uploaded_logo(b"\xff\xd8\xff\xe0dummy", "photo.jpg", "image/jpeg")

    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "LOGO_FORMAT_UNSUPPORTED"


def test_manual_crop_png_crops_exact_region() -> None:
    canvas = Image.new("RGBA", (400, 200), (255, 255, 255, 255))
    result = crop_logo_manual(
        _encode_png(canvas),
        "manual.png",
        "image/png",
        x=0.25,
        y=0.25,
        width=0.5,
        height=0.5,
        remove_background=False,
    )
    assert result.ext == "png"
    assert result.auto_cropped is False
    assert result.original_width == 400
    assert result.original_height == 200
    assert result.width == 200
    assert result.height == 100
    assert "thủ công" in result.crop_note


def test_manual_crop_svg_updates_viewbox_preserving_vector() -> None:
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">'
        '<rect x="100" y="50" width="200" height="100" fill="#10b981"/>'
        "</svg>"
    ).encode("utf-8")
    result = crop_logo_manual(
        svg,
        "manual.svg",
        "image/svg+xml",
        x=0.25,
        y=0.25,
        width=0.5,
        height=0.5,
    )
    decoded = result.data.decode("utf-8")
    assert result.ext == "svg"
    assert result.width == 200
    assert result.height == 100
    assert 'viewBox="100 50 200 100"' in decoded


def test_png_solid_white_background_is_removed_preserving_inner_white() -> None:
    # White outer background + orange ring + enclosed white center.
    canvas = Image.new("RGBA", (240, 240), (255, 255, 255, 255))
    draw = ImageDraw.Draw(canvas)
    draw.ellipse([50, 50, 190, 190], fill=(234, 88, 12, 255))
    draw.ellipse([90, 90, 150, 150], fill=(255, 255, 255, 255))

    result = process_uploaded_logo(_encode_png(canvas), "ring-logo.png", "image/png", remove_background=True)

    assert result.background_removed is True
    assert "xóa nền" in result.crop_note
    with Image.open(io.BytesIO(result.data)) as out_img:
        rgba = out_img.convert("RGBA")
        # Outer corner is transparent, enclosed inner white remains opaque.
        assert rgba.getpixel((0, 0))[3] == 0
        assert rgba.getpixel((rgba.width // 2, rgba.height // 2))[3] == 255


def test_png_remove_background_false_keeps_solid_background() -> None:
    canvas = Image.new("RGBA", (200, 200), (255, 255, 255, 255))
    draw = ImageDraw.Draw(canvas)
    draw.ellipse([2, 2, 198, 198], fill=(37, 99, 235, 255))

    result = process_uploaded_logo(_encode_png(canvas), "boxed.png", "image/png", remove_background=False)

    assert result.background_removed is False
    with Image.open(io.BytesIO(result.data)) as out_img:
        assert out_img.convert("RGBA").getpixel((0, 0))[3] == 255
