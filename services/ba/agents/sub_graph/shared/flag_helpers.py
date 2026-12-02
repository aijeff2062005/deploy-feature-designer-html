"""Shared helpers for section flag evaluation."""

from __future__ import annotations

import hashlib
import json
from typing import Any

from agents.sub_graph.shared.constants import NOT_YET_REASONABLE, PASS, PENDING_SEMANTIC


def content_hash(value: Any) -> str:
    """Short stable SHA-256 digest of evaluated artifact slice for invalidating stale PASS."""
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:16]


def flag_dict(
    priority: int,
    name: str,
    status: str,
    detail: str | None = None,
    *,
    content_hash_val: str | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {"priority": priority, "name": name, "status": status, "detail": detail}
    if content_hash_val is not None:
        out["_hash"] = content_hash_val
    return out


def was_passed(
    existing: dict,
    flag_id: str,
    *,
    current_hash: str | None = None,
) -> bool:
    entry = existing.get(flag_id, {})
    if not isinstance(entry, dict) or entry.get("status") != PASS:
        return False
    if current_hash is not None:
        prev_hash = entry.get("_hash")
        if prev_hash is not None and prev_hash != current_hash:
            return False
    return True


def apply_not_yet_reset(flags: dict[str, Any], existing: dict[str, Any]) -> None:
    """NOT_YET_REASONABLE → PENDING_SEMANTIC on next evaluation cycle."""
    for f_id, f_info in flags.items():
        old = existing.get(f_id, {})
        if (
            old.get("status") == NOT_YET_REASONABLE
            and f_info.get("status") == PENDING_SEMANTIC
        ):
            # Keep PENDING — already set; detail may refresh
            pass
