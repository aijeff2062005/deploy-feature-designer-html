"""Domain-agnostic BA Package compliance guard for manual visual edits and AI targeted edits."""

from __future__ import annotations

from html.parser import HTMLParser
import re
from typing import Any

_WHITESPACE_RE = re.compile(r"\s+")
_PAREN_NOTE_RE = re.compile(r"\([^)]*\)")
_PUNCT_STRIP_RE = re.compile(r"^[\s:*•\-–—]+|[\s:*•\-–—]+$")
_DESCRIPTOR_PREFIX_RE = re.compile(
    r"^(?:nhấn|bấm|chọn|click|tap|nút|thông tin|hiển thị|danh sách|trường|mục)\s+",
    re.I,
)


def _norm(value: str) -> str:
    """Normalize text for case-insensitive, whitespace-collapsed matching."""
    return _WHITESPACE_RE.sub(" ", (value or "").casefold()).strip()


def _clean_label(value: str) -> str:
    """Strip bullet prefixes, parenthetical hints, and trailing colons from a label."""
    text = _PAREN_NOTE_RE.sub(" ", value or "")
    text = _PUNCT_STRIP_RE.sub("", text)
    return _WHITESPACE_RE.sub(" ", text).strip()


def _unique_items(items: list[dict[str, str]]) -> list[dict[str, str]]:
    seen: set[str] = set()
    result: list[dict[str, str]] = []
    for item in items:
        label = item.get("label", "").strip()
        key = _norm(label)
        if not label or key in seen:
            continue
        seen.add(key)
        result.append(item)
    return result


def _coerce_items(
    raw: Any,
    *,
    default_rule: str,
    max_label_len: int = 72,
) -> list[dict[str, str]]:
    """Convert heterogeneous strings or dicts into uniform {label, rule} entries."""
    if not isinstance(raw, list):
        return []
    out: list[dict[str, str]] = []
    for entry in raw:
        if isinstance(entry, dict):
            label = str(
                entry.get("label")
                or entry.get("name")
                or entry.get("title")
                or entry.get("text")
                or ""
            ).strip()
            rule = str(entry.get("rule") or entry.get("id") or default_rule).strip()
        elif isinstance(entry, (str, int, float)):
            raw_text = str(entry).strip()
            # If entry starts with "Field: description", use the label before ":" when concise.
            label = raw_text.split(":", 1)[0].strip() if ":" in raw_text else raw_text
            rule = default_rule
        else:
            continue
        cleaned = _clean_label(label)
        if not cleaned or len(cleaned) > max_label_len:
            continue
        out.append({"label": cleaned, "rule": rule})
    return out


class _HtmlInspector(HTMLParser):
    """Lightweight single-pass HTML inspector collecting text, form cues, and data-goto."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self.text_chunks: list[str] = []
        self.attr_cues: list[str] = []
        self.goto_targets: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if lower in {"script", "style"}:
            self._skip_depth += 1
            return
        for key, value in attrs:
            if not value:
                continue
            k = key.lower()
            if k == "data-goto":
                target = value.strip()
                if target and target != "#":
                    self.goto_targets.append(target)
            elif k in {"placeholder", "aria-label", "title", "alt", "name"}:
                self.attr_cues.append(value)
            elif k == "value" and lower in {"input", "button"}:
                self.attr_cues.append(value)

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in {"script", "style"} and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0 and data.strip():
            self.text_chunks.append(data)


def extract_screen_ba_constraints(
    approved_screen: dict[str, Any] | None,
    screen_spec: dict[str, Any] | None,
    allowed_screen_ids: list[str] | None = None,
    ba_package: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build domain-agnostic BA constraints for a single screen from approved specs and BA handoff."""
    approved = approved_screen if isinstance(approved_screen, dict) else {}
    spec = screen_spec if isinstance(screen_spec, dict) else {}

    field_candidates: list[dict[str, str]] = []
    for key, rule in (
        ("must_show", "Nội dung bắt buộc (UI Spec)"),
        ("visible_copy", "Nội dung hiển thị đã duyệt"),
        ("required_fields", "Trường dữ liệu bắt buộc (BA)"),
        ("fields", "Trường dữ liệu (UI Spec)"),
        ("inputs", "Trường nhập liệu (UI Spec)"),
        ("data", "Dữ liệu hiển thị (UI Spec)"),
        ("data_elements", "Thành phần dữ liệu (BA)"),
    ):
        field_candidates.extend(_coerce_items(spec.get(key), default_rule=rule))
        field_candidates.extend(_coerce_items(approved.get(key), default_rule=rule))

    action_candidates: list[dict[str, str]] = []
    for key, rule in (
        ("default_actions", "Hành động chính đã duyệt"),
        ("actions", "Hành động người dùng (BA)"),
        ("primary_actions", "Hành động chính (BA)"),
        ("ctas", "Nút thao tác chính (BA)"),
    ):
        action_candidates.extend(_coerce_items(approved.get(key), default_rule=rule, max_label_len=56))
        action_candidates.extend(_coerce_items(spec.get(key), default_rule=rule, max_label_len=56))

    rules: list[dict[str, str]] = []
    for key in ("rules", "business_rules", "constraints", "validation_rules"):
        raw_rules = spec.get(key) or approved.get(key)
        if isinstance(raw_rules, list):
            for idx, entry in enumerate(raw_rules, start=1):
                if isinstance(entry, dict):
                    rid = str(entry.get("id") or entry.get("code") or f"Rule {idx}").strip()
                    desc = str(entry.get("description") or entry.get("rule") or entry.get("title") or "").strip()
                else:
                    rid = f"Rule {idx}"
                    desc = str(entry).strip()
                if desc:
                    rules.append({"id": rid, "description": desc[:220]})

    # Extract concise business rules from the BA package artifact when present.
    pkg = ba_package if isinstance(ba_package, dict) else {}
    payload = pkg.get("payload") if isinstance(pkg.get("payload"), dict) else pkg
    artifacts = payload.get("artifacts") if isinstance(payload.get("artifacts"), dict) else {}
    ba_rules = artifacts.get("business_rules")
    if isinstance(ba_rules, list):
        for idx, br in enumerate(ba_rules[:12], start=1):
            if not isinstance(br, dict):
                continue
            rid = str(br.get("id") or br.get("rule_id") or f"BR-{idx:02d}").strip()
            desc = str(br.get("rule") or br.get("description") or br.get("title") or "").strip()
            if desc:
                rules.append({"id": rid, "description": desc[:220]})

    # Deduplicate rules by description.
    seen_rules: set[str] = set()
    deduped_rules: list[dict[str, str]] = []
    for rule_item in rules:
        key = _norm(rule_item["description"])
        if key and key not in seen_rules:
            seen_rules.add(key)
            deduped_rules.append(rule_item)

    screen_ids = [str(sid).strip() for sid in (allowed_screen_ids or []) if str(sid).strip()]
    allowed_ids = set(screen_ids)
    navigation_targets: list[str] = []
    for source in (approved, spec):
        raw_navigation = source.get("navigation")
        if not isinstance(raw_navigation, list):
            continue
        for target in raw_navigation:
            normalized = str(target or "").strip()
            if normalized and normalized in allowed_ids and normalized not in navigation_targets:
                navigation_targets.append(normalized)

    return {
        "required_fields": _unique_items(field_candidates)[:16],
        "required_actions": _unique_items(action_candidates)[:10],
        "required_navigation_targets": navigation_targets,
        "business_rules": deduped_rules[:12],
        "allowed_screen_ids": list(dict.fromkeys(screen_ids)),
    }


def _extract_searchable(html: str) -> tuple[str, list[str]]:
    """Extract normalized searchable text/attributes and data-goto targets from HTML."""
    inspector = _HtmlInspector()
    inspector.feed(html or "")
    inspector.close()
    searchable = _norm(" ".join([*inspector.text_chunks, *inspector.attr_cues]))
    return searchable, inspector.goto_targets


def _matches_label(label: str, searchable: str) -> bool:
    """Match a constraint label against rendered HTML, allowing generic descriptor prefixes."""
    norm_label = _norm(label)
    if not norm_label:
        return True
    if norm_label in searchable:
        return True
    core = norm_label
    for _ in range(2):
        stripped = _DESCRIPTOR_PREFIX_RE.sub("", core).strip()
        if stripped == core:
            break
        core = stripped
    return len(core) >= 2 and core in searchable


def validate_html_against_ba(
    html: str,
    constraints: dict[str, Any] | None,
    *,
    baseline_html: str | None = None,
) -> dict[str, Any]:
    """Validate screen HTML against extracted BA constraints and navigation targets."""
    spec = constraints if isinstance(constraints, dict) else {}
    searchable, goto_targets = _extract_searchable(html or "")
    if baseline_html and baseline_html.strip():
        baseline_searchable, baseline_gotos = _extract_searchable(baseline_html)
        baseline_goto_set = set(baseline_gotos)
    else:
        baseline_searchable = None
        baseline_goto_set = set()

    violations: list[dict[str, str]] = []

    for target in spec.get("required_navigation_targets", []):
        destination = str(target or "").strip()
        if destination and destination not in goto_targets:
            violations.append({
                "code": "MISSING_NAVIGATION_TARGET",
                "rule": "Điều hướng theo contract BA",
                "message": (
                    f"Thiếu data-goto=“{destination}” cho một đích điều hướng đã được xác nhận trong contract BA."
                ),
                "severity": "error",
            })

    allowed_ids = {str(sid).strip() for sid in spec.get("allowed_screen_ids", []) if str(sid).strip()}
    if allowed_ids:
        seen_invalid: set[str] = set()
        for target in goto_targets:
            if target in allowed_ids or target in seen_invalid:
                continue
            if baseline_searchable is not None and target in baseline_goto_set:
                continue
            seen_invalid.add(target)
            violations.append({
                "code": "INVALID_NAVIGATION",
                "rule": "Điều hướng màn hình (data-goto)",
                "message": (
                    f"Đích điều hướng data-goto='{target}' không thuộc danh sách màn hình hợp lệ "
                    f"({', '.join(sorted(allowed_ids))})."
                ),
                "severity": "warning",
            })

    for item in spec.get("required_fields", []):
        label = str(item.get("label") or "").strip()
        if not label:
            continue
        if baseline_searchable is not None and not _matches_label(label, baseline_searchable):
            continue
        if not _matches_label(label, searchable):
            violations.append({
                "code": "MISSING_REQUIRED_FIELD",
                "rule": str(item.get("rule") or "Trường bắt buộc theo BA"),
                "message": f"Thiếu nội dung hoặc trường bắt buộc theo BA Package: \"{label}\".",
                "severity": "warning",
            })

    for item in spec.get("required_actions", []):
        label = str(item.get("label") or "").strip()
        if not label:
            continue
        if baseline_searchable is not None and not _matches_label(label, baseline_searchable):
            continue
        if not _matches_label(label, searchable):
            violations.append({
                "code": "MISSING_REQUIRED_ACTION",
                "rule": str(item.get("rule") or "Hành động bắt buộc theo BA"),
                "message": f"Thiếu nút hoặc hành động bắt buộc theo BA Package: \"{label}\".",
                "severity": "warning",
            })

    return {
        "valid": len(violations) == 0,
        "violations": violations,
    }


def format_ba_guard_prompt_snippet(constraints: dict[str, Any] | None) -> str:
    """Format a compact BA constraint summary for targeted AI screen edit prompts."""
    spec = constraints if isinstance(constraints, dict) else {}
    parts: list[str] = []
    fields = [str(item.get("label", "")).strip() for item in spec.get("required_fields", []) if item.get("label")]
    actions = [str(item.get("label", "")).strip() for item in spec.get("required_actions", []) if item.get("label")]
    rules = [
        f"{item.get('id', 'BR')}: {item.get('description', '')}"
        for item in spec.get("business_rules", [])
        if item.get("description")
    ]
    allowed = [str(sid) for sid in spec.get("allowed_screen_ids", []) if sid]
    if fields:
        parts.append("Required fields/copy to preserve: " + "; ".join(fields[:10]))
    if actions:
        parts.append("Required actions/buttons to preserve: " + "; ".join(actions[:8]))
    navigation_targets = [
        str(target).strip()
        for target in spec.get("required_navigation_targets", [])
        if str(target).strip()
    ]
    if navigation_targets:
        parts.append(
            "Required BA navigation destination IDs (each must appear on an interactive data-goto control): "
            + ", ".join(navigation_targets[:12])
        )
    if rules:
        parts.append("Business rules: " + " | ".join(rules[:6]))
    if allowed:
        parts.append("Valid data-goto screen IDs: " + ", ".join(allowed))
    if not parts:
        return "{}"
    return "\n".join(parts)[:1400]
