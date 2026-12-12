"""Remove internal review payloads accidentally copied into agent prose."""

from __future__ import annotations

import json
import re


def strip_internal_package_change_review(text: str) -> str:
    """Remove a copied internal review header and JSON object from user-facing prose."""
    marker = re.search(
        r"(?im)^[ \t]*={2,}[ \t]*PACKAGE[ \t]+CHANGE[ \t]+REVIEW\b[^\r\n]*(?:\r?\n|$)",
        text,
    )
    if not marker:
        return text

    payload_start = text.find("{", marker.end())
    if payload_start == -1:
        return text[: marker.start()] + text[marker.end() :]
    try:
        _payload, payload_end = json.JSONDecoder().raw_decode(text, payload_start)
    except json.JSONDecodeError:
        return text[: marker.start()] + text[marker.end() :]

    suffix = text[payload_end:].lstrip("\r\n")
    return f"{text[: marker.start()]}{suffix}"
