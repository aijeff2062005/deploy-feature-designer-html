"""One screen = an HTML body fragment; this wraps it into the document that the design
iframe and headless Chromium both load: theme tokens, Tailwind (browser build), Alpine,
the designer runtime and a CSP that blocks network access except vendor files, fonts
and images.
"""

from __future__ import annotations

import html
import re
from pathlib import Path
from urllib.parse import quote_plus, unquote_plus, urlsplit

HERE = Path(__file__).resolve().parent
VENDOR_DIR = HERE / "vendor"
DEFAULT_THEME = (HERE / "default_theme.css").read_text(encoding="utf-8")
RUNTIME_JS = (HERE / "runtime.js").read_text(encoding="utf-8")
FONTS_URL = "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
DEFAULT_FONTS = (FONTS_URL,)
MOBILE_VIEWPORT_MAX_PX = 520
MIN_MOBILE_TAP_PX = 44

_BODY = re.compile(r"<body[^>]*>(.*?)</body>", re.S | re.I)
_HEAD_STYLES = re.compile(r"<head[^>]*>.*?</head>", re.S | re.I)
_STYLE = re.compile(r"<style[^>]*>.*?</style>", re.S | re.I)
_INLINE_FONT_RE = re.compile(r"font-family\s*:\s*([^;}<>\n]+)", re.I)
_FONT_PARAM_RE = re.compile(r"family=([^&:]+)", re.I)
_VALID_FONT_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 \-]{0,60}$")
SYSTEM_FONTS = {
    "system-ui",
    "ui-sans-serif",
    "ui-serif",
    "ui-monospace",
    "sans-serif",
    "serif",
    "monospace",
    "cursive",
    "fantasy",
    "georgia",
    "cambria",
    "arial",
    "helvetica",
    "times",
    "times new roman",
    "courier new",
    "verdana",
    "tahoma",
    "trebuchet ms",
}
_SYSTEM_FONTS = SYSTEM_FONTS


def _extract_extra_font_urls(fragment: str, existing_urls: list[str] | tuple[str, ...]) -> list[str]:
    """Return Google Fonts stylesheet URLs for inline font-family values not yet loaded."""
    if not fragment:
        return []
    known: set[str] = set()
    for url in existing_urls:
        for fam in _FONT_PARAM_RE.findall(url or ""):
            known.add(unquote_plus(fam).strip().lower())
    extra: list[str] = []
    for match in _INLINE_FONT_RE.finditer(fragment):
        primary = match.group(1).split(",")[0].strip(" '\"\t\r\n")
        if not primary or primary.lower().startswith("var("):
            continue
        key = primary.lower()
        if key in _SYSTEM_FONTS or key in known or not _VALID_FONT_NAME_RE.match(primary):
            continue
        known.add(key)
        extra.append(f"https://fonts.googleapis.com/css2?family={quote_plus(primary)}:wght@400;500;600;700&display=swap")
    return extra


def fragment_of(markup: str) -> str:
    """Accept a body fragment or a whole document (keeps <style> blocks from its head)."""
    body = _BODY.search(markup)
    if not body:
        return markup.strip()
    head = _HEAD_STYLES.search(markup)
    styles = "\n".join(_STYLE.findall(head.group(0))) if head else ""
    return (styles + "\n" + body.group(1)).strip()


def build_document(
    fragment: str,
    *,
    vendor_base: str,
    theme_css: str | None = None,
    title: str = "Screen",
    fonts: list[str] | tuple[str, ...] | None = DEFAULT_FONTS,
    axe: bool = False,
) -> str:
    """``vendor_base``: absolute URL ending in ``/`` where ``vendor/*.js`` are served;
    ``fonts``: stylesheet URLs (one per family, so one unknown family cannot fail the rest)."""
    origin = "{0.scheme}://{0.netloc}".format(urlsplit(vendor_base))
    csp = "; ".join(
        [
            "default-src 'none'",
            # Alpine evaluates its expressions with new Function.
            f"script-src {origin} 'unsafe-inline' 'unsafe-eval'",
            "style-src 'unsafe-inline' https://fonts.googleapis.com",
            "font-src https://fonts.gstatic.com data:",
            "img-src data: blob: https:",
            "media-src data: blob: https:",
        ]
    )
    scripts = [f'<script src="{vendor_base}tailwindcss-browser.js"></script>']
    if axe:
        scripts.append(f'<script src="{vendor_base}axe.min.js"></script>')
    base_fonts = list(fonts or ())
    all_fonts = base_fonts + _extract_extra_font_urls(fragment, base_fonts)
    links = "".join(f'<link rel="stylesheet" href="{html.escape(url)}">' for url in all_fonts)
    return f"""<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="{csp}">
<title>{html.escape(title)}</title>
{links}
<style type="text/tailwindcss">
{theme_css or DEFAULT_THEME}
@layer base {{
  *, *::before, *::after {{ box-sizing: border-box; }}
  html, body {{ background: var(--color-background); color: var(--color-foreground); font-family: var(--font-sans); overflow-x: hidden; }}
  h1, h2, h3 {{ font-family: var(--font-heading, var(--font-sans)); }}
  input, select, textarea, button, img {{ max-width: 100%; }}
  @media (max-width: {MOBILE_VIEWPORT_MAX_PX}px) {{
    button, select, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), [role="button"] {{ min-height: {MIN_MOBILE_TAP_PX}px; }}
  }}
  [x-cloak] {{ display: none !important; }}
}}
</style>
{"".join(scripts)}
<script src="{vendor_base}lucide.min.js"></script>
<script defer src="{vendor_base}alpine.min.js"></script>
<script>{RUNTIME_JS}</script>
</head>
<body class="antialiased">
{fragment_of(fragment)}
</body>
</html>
"""
