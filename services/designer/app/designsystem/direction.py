"""Art direction of a session → Tailwind ``@theme`` overrides and Google Fonts links.

Used when the session has no imported design system: the spec's palette, font pair and
radius become the theme every screen renders with (iframe, checks and exports alike).
"""

from __future__ import annotations

from typing import Any

from .importer import font_urls

RADIUS = {"none": 0, "sm": 4, "md": 6, "lg": 8, "xl": 12, "2xl": 16}

KNOWN_SERIF_FAMILIES = frozenset({
    "playfair display",
    "lora",
    "merriweather",
    "tinos",
    "cormorant garamond",
    "cormorant",
    "eb garamond",
    "libre baskerville",
    "crimson pro",
    "pt serif",
    "noto serif",
    "source serif 4",
    "fraunces",
    "spectral",
    "bodoni moda",
    "dm serif display",
})


def _parse_font_spec(spec: str) -> tuple[str, str]:
    """Extract primary font family name and generic CSS fallback category from a font spec."""
    tokens = [part.strip(" '\"\t\r\n") for part in str(spec or "").split(",")]
    tokens = [t for t in tokens if t]
    if not tokens:
        return "", "sans-serif"
    primary = tokens[0]
    lower_tokens = {t.lower() for t in tokens[1:]}
    if "monospace" in lower_tokens or "ui-monospace" in lower_tokens:
        generic = "monospace"
    elif ({"serif", "ui-serif"} & lower_tokens and "sans-serif" not in lower_tokens) or (
        primary.lower() in KNOWN_SERIF_FAMILIES
    ):
        generic = "serif"
    else:
        generic = "sans-serif"
    return primary, generic


def direction_theme(direction: dict[str, Any]) -> dict[str, Any] | None:
    """{"css": "@theme {...}", "fonts": [urls]} or None when there is nothing to apply."""
    palette = direction.get("palette") or {}
    heading_primary, heading_generic = _parse_font_spec(direction.get("heading_font") or "")
    body_primary, _ = _parse_font_spec(direction.get("body_font") or "")
    lines = []
    if palette:
        p = palette.get
        tokens = {
            "primary": p("primary"), "primary-foreground": p("primary_foreground"),
            "background": p("background"), "foreground": p("foreground"),
            "card": p("surface"), "card-foreground": p("foreground"),
            "secondary": p("muted"), "secondary-foreground": p("foreground"),
            "muted": p("muted"), "muted-foreground": p("muted_foreground"),
            "accent": p("accent"), "accent-foreground": p("foreground"),
            "border": p("border"), "input": p("border"), "ring": p("primary"),
            "success": p("success"), "warning": p("warning"), "destructive": p("destructive"),
        }
        lines += [f"  --color-{k}: {v};" for k, v in tokens.items() if v]
    if body_primary:
        lines.append(f'  --font-sans: "{body_primary}", ui-sans-serif, system-ui, sans-serif;')
    if heading_primary:
        if heading_generic == "serif":
            lines.append(f'  --font-heading: "{heading_primary}", Georgia, ui-serif, serif;')
            lines.append(f'  --font-serif: "{heading_primary}", Georgia, ui-serif, serif;')
        elif heading_generic == "monospace":
            lines.append(f'  --font-heading: "{heading_primary}", ui-monospace, monospace;')
        else:
            fallback_body = (
                f'"{body_primary}", '
                if body_primary and body_primary.lower() != heading_primary.lower()
                else ""
            )
            lines.append(f'  --font-heading: "{heading_primary}", {fallback_body}ui-sans-serif, system-ui, sans-serif;')
    base = RADIUS.get(direction.get("radius") or "lg", 8)
    lines += [f"  --radius-sm: {max(base // 2, 0)}px;", f"  --radius-md: {round(base * 0.75)}px;",
              f"  --radius-lg: {base}px;", f"  --radius-xl: {round(base * 1.5)}px;", f"  --radius-2xl: {base * 2}px;"]
    if not lines:
        return None
    families = list(dict.fromkeys(f for f in (body_primary, heading_primary) if f))
    return {"css": "\n/* Art direction */\n@theme {\n" + "\n".join(lines) + "\n}\n", "fonts": font_urls(families)}
