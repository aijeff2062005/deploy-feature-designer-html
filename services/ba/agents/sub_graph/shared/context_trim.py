"""Compact upstream artifacts for LLM inject — avoid dumping full FD into BR/WF/UC."""

from __future__ import annotations

import re
from typing import Any

from google.adk.models.llm_response import LlmResponse
from google.genai import types

from agents.sub_graph.shared.constants import (
    WORKFLOW_DEFAULT_MAX_CHARS,
    WORKFLOW_FULL_MAX_CHARS,
)

EXTRACTOR_SKIP_MAX_QUESTION_CHARS = 200
_LEADING_EXPLAIN_QUESTION_RE = re.compile(
    r"^(?:tại sao|vì sao|giải thích|cho hỏi|cho mình hỏi|cho tôi hỏi|vì lý do gì|why|what is|explain)\b",
    re.IGNORECASE,
)
_PURE_INFO_QUESTION_RE = re.compile(
    r"(?:\?|\b(?:tại sao|vì sao|giải thích|nghĩa là gì|là gì|cho hỏi|khác nhau thế nào|why|what is|explain)\b)",
    re.IGNORECASE,
)
_EXPLICIT_ACTION_COMMAND_RE = re.compile(
    r"(?:\b(?:đồng ý|xác nhận|ok|oke|okay|duyệt|chốt|lưu|cập nhật|áp dụng|confirm|approve|save|oq-\d+)\b|"
    r"\b(?:hãy|vui lòng|giúp\s+(?:tôi|mình)|muốn)\s+(?:thêm|bổ sung|sửa|chỉnh|xóa|bỏ|tách|gộp|đổi|chuyển|đặt lại|thay thế)\b)",
    re.IGNORECASE,
)
_SUGGESTION_REQUEST_RE = re.compile(
    r"\b(?:gợi ý|đề xuất|tham khảo|tư vấn|cho\s+(?:tôi|mình)\s+gợi ý|suggest|propose|brainstorm|recommend)\b",
    re.IGNORECASE,
)
_EXTRACTOR_MUTATION_OR_CONFIRM_RE = re.compile(
    r"(?:\b(?:đồng ý|xác nhận|ok|oke|okay|duyệt|chốt|lưu|cập nhật|thêm|bổ sung|sửa|chỉnh|xóa|bỏ|"
    r"áp dụng|tách|gộp|đổi|chuyển|đặt lại|thay thế|confirm|approve|save|add|update|remove|delete|oq-\d+)\b)",
    re.IGNORECASE,
)
_STRUCTURED_BODY_RE = re.compile(r"(?:^\s*\|.+\||^\s*[-*•]\s+|\n\s*\d+\.\s+)", re.MULTILINE)


def extract_latest_user_text(callback_context: Any, llm_request: Any = None) -> str:
    """Read the current turn's user message from ADK callback context or request."""
    content = getattr(callback_context, "user_content", None)
    parts = getattr(content, "parts", None) or []
    text = "\n".join(str(getattr(part, "text", "") or "") for part in parts if getattr(part, "text", None)).strip()
    if text:
        return text
    if llm_request is not None:
        for req_content in reversed(getattr(llm_request, "contents", None) or []):
            if getattr(req_content, "role", None) == "user":
                req_parts = getattr(req_content, "parts", None) or []
                req_text = "\n".join(
                    str(getattr(part, "text", "") or "") for part in req_parts if getattr(part, "text", None)
                ).strip()
                if req_text:
                    return req_text
    return ""


def should_skip_extractor_for_question(user_text: str) -> bool:
    """Return True when the message is a short pure informational question without artifact edits."""
    text = (user_text or "").strip()
    if not text or len(text) > EXTRACTOR_SKIP_MAX_QUESTION_CHARS:
        return False
    if "\n" in text or _STRUCTURED_BODY_RE.search(text):
        return False
    if _LEADING_EXPLAIN_QUESTION_RE.search(text) and ("?" in text or len(text) <= 120):
        return not bool(_EXPLICIT_ACTION_COMMAND_RE.search(text))
    if _SUGGESTION_REQUEST_RE.search(text):
        return not bool(_EXPLICIT_ACTION_COMMAND_RE.search(text))
    if not _PURE_INFO_QUESTION_RE.search(text):
        return False
    return not bool(_EXTRACTOR_MUTATION_OR_CONFIRM_RE.search(text))


def empty_extractor_response(payload_json: str) -> LlmResponse:
    """Synthesize an empty extractor LlmResponse to bypass redundant LLM extraction."""
    return LlmResponse(
        content=types.Content(
            role="model",
            parts=[types.Part(text=payload_json)],
        )
    )


def trim_feature_definition(fd: Any, *, max_items: int = 12) -> dict[str, Any]:
    """Keep only fields BR/WF/UC need from Feature Definition."""
    if not isinstance(fd, dict):
        return {}
    return {
        "goal": _clip(fd.get("goal"), 400),
        "actors": _take_list(fd.get("actors"), max_items),
        "scope_in": _take_list(fd.get("scope_in"), max_items),
        "scope_out": _take_list(fd.get("scope_out"), max_items),
        "continuity": fd.get("continuity") or {},
    }


def trim_open_items(items: Any, *, max_items: int = 8) -> list[Any]:
    if not isinstance(items, list):
        return []
    return items[-max_items:]


def trim_business_rules(rules: Any, *, max_rules: int = 20) -> list[dict[str, Any]]:
    """Compact BR list for WF/UC inject — id + clipped statement only."""
    if not isinstance(rules, list):
        return []
    out: list[dict[str, Any]] = []
    for rule in rules[:max_rules]:
        if not isinstance(rule, dict):
            continue
        out.append(
            {
                "id": rule.get("id"),
                "statement": _clip(rule.get("statement"), 200),
                "source": rule.get("source"),
            }
        )
    return out


def trim_workflow(wf: Any, *, max_md_chars: int = WORKFLOW_DEFAULT_MAX_CHARS) -> dict[str, Any]:
    """Shrink workflow artifact for inject; keep full md only when short."""
    if not isinstance(wf, dict):
        return {}
    md = str(wf.get("workflow_md_content") or "")
    if len(md) > max_md_chars:
        md = md[: max_md_chars - 1] + "…"
    return {
        "artifact_id": wf.get("artifact_id"),
        "version": wf.get("version"),
        "workflow_md_content": md or None,
    }

def _take_list(value: Any, max_items: int) -> list[Any]:
    if not isinstance(value, list):
        return []
    out = []
    for item in value[:max_items]:
        if isinstance(item, str):
            out.append(_clip(item, 120))
        else:
            out.append(item)
    return out


def _clip(value: Any, limit: int) -> Any:
    if not isinstance(value, str):
        return value
    text = value.strip()
    if len(text) <= limit:
        return text
    return text[: limit - 1] + "…"
