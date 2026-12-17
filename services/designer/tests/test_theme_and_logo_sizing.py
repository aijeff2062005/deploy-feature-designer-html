"""Unit tests for art direction font normalization, heading typography CSS, and brand logo sizing."""

from __future__ import annotations

from app.designsystem.direction import direction_theme
from app.designsystem.importer import font_urls
from app.render.document import build_document
from app.workflow.designer import (
    _LOGO_SIZE_CLASS_BALANCED,
    _LOGO_SIZE_CLASS_SQUARE,
    _LOGO_SIZE_CLASS_WIDE,
    _brand_logo_size_classes,
)


def test_direction_theme_normalizes_fonts_and_google_urls() -> None:
    theme = direction_theme({
        "heading_font": "Tinos, serif",
        "body_font": "Inter, sans-serif",
        "radius": "lg",
    })
    assert theme is not None
    css = theme["css"]
    assert '--font-sans: "Inter", ui-sans-serif, system-ui, sans-serif;' in css
    assert '--font-heading: "Tinos", Georgia, ui-serif, serif;' in css
    assert '--font-serif: "Tinos", Georgia, ui-serif, serif;' in css
    assert '"Tinos, serif"' not in css
    assert '"Inter, sans-serif"' not in css

    urls = theme["fonts"]
    assert any("family=Inter:" in url for url in urls)
    assert any("family=Tinos:" in url for url in urls)
    assert all("%2C" not in url and "," not in url for url in urls)


def test_font_urls_strips_fallbacks_filters_system_fonts_and_dedupes() -> None:
    urls = font_urls([
        "Inter, sans-serif",
        "Times New Roman, serif",
        "Playfair Display",
        "Arial",
        "playfair display",
    ])
    assert len(urls) == 2
    assert urls[0].startswith("https://fonts.googleapis.com/css2?family=Inter:")
    assert urls[1].startswith("https://fonts.googleapis.com/css2?family=Playfair+Display:")


def test_build_document_applies_heading_font_variable_to_headings() -> None:
    doc = build_document("<h1>Foodie</h1>", vendor_base="http://localhost:8081/designer/vendor/")
    assert "h1, h2, h3 { font-family: var(--font-heading, var(--font-sans)); }" in doc


def test_brand_logo_size_classes_scales_by_aspect_ratio() -> None:
    assert _brand_logo_size_classes(512, 491) == _LOGO_SIZE_CLASS_SQUARE
    assert _brand_logo_size_classes(0, 0) == _LOGO_SIZE_CLASS_SQUARE
    assert _brand_logo_size_classes(400, 200) == _LOGO_SIZE_CLASS_BALANCED
    assert _brand_logo_size_classes(600, 150) == _LOGO_SIZE_CLASS_WIDE
