"""WF nodes — extractor, flags, discussion."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any

from google.adk import Context
from google.adk.agents import LlmAgent
from google.adk.agents.callback_context import CallbackContext
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse
from google.genai import types

from agents.ba_agent.constants import INTERNAL_START_TOKEN
from agents.sub_graph.shared.constants import (
    PENDING_SEMANTIC,
    WF_DISCUSSION_HISTORY_TURNS,
    WF_EXTRACTOR_HISTORY_TURNS,
    WF_F7_MAX_ISSUES_DETAIL,
)
from agents.sub_graph.shared.context_trim import (
    WORKFLOW_FULL_MAX_CHARS,
    empty_extractor_response,
    extract_latest_user_text,
    should_skip_extractor_for_question,
    trim_business_rules,
    trim_feature_definition,
    trim_open_items,
    trim_workflow,
)
from agents.sub_graph.shared.semantic_flags import (
    SemanticFlagsEvaluation,
    empty_evaluation_response,
)
from agents.sub_graph.shared.discussion_tools import discussion_tools
from agents.sub_graph.shared.response_sanitize import strip_internal_package_change_review
from agents.sub_graph.shared.wiki_context import format_approved_wiki_context
from agents.sub_graph.shared.choices_prompt import (
    USER_CHOICES_INSTRUCTION,
    build_section_guidance_block,
    ensure_choice_card_after_model,
    ensure_structured_choice_card,
    mark_completed_section_questions_optional,
    sanitize_agent_choice_cards,
)
from agents.sub_graph.workflow.schemas import WorkflowData, WorkflowPatch
from callbacks.filter_history import create_history_filter
from callbacks.inject_context import insert_context
from config.model_config import base_model, fast_model
from utils.utils import parse_str_to_dict

from google.adk.workflow import Workflow, node

from agents.sub_graph.workflow.nodes.flags_checker.logic import check_wf_flags_logic
from agents.ba_agent.section_gate import (
    REQUIRED_BLOCKERS,
    mark_downstream_needs_review,
    record_package_change_review,
)
from managers.control.bpmn import (
    format_workflow_connection_issue_vi,
    normalize_workflow_markdown,
    parse_workflow_steps,
    workflow_connection_issues,
)

logger = logging.getLogger(__name__)


def _preserve_omitted_workflows(previous: str, updated: str) -> tuple[str, list[str]]:
    """Keep existing WF blocks if a model-generated replacement accidentally omits them."""
    heading = re.compile(r"(?im)^#{1,3}[^\n]*\b(WF-[A-Z0-9]+(?:-[A-Z0-9]+)*-\d+)\b[^\n]*(?:\n|$)")

    def blocks(text: str) -> dict[str, str]:
        matches = list(heading.finditer(text))
        result: dict[str, str] = {}
        for index, match in enumerate(matches):
            end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
            result[match.group(1).upper()] = text[match.start():end].strip()
        return result

    old_blocks = blocks(previous)
    new_blocks = blocks(updated)
    omitted = [workflow_id for workflow_id in old_blocks if workflow_id not in new_blocks]
    if omitted:
        updated = updated.rstrip() + "\n\n" + "\n\n".join(
            old_blocks[workflow_id] for workflow_id in omitted
        )
    return updated, omitted


def _sanitize_workflow_markdown(text: str) -> str:
    """Normalize LaTeX arrow artifacts, strip leaked FD context headers, and ensure Main Flow heading."""
    cleaned = re.sub(r"\$\s*(?:\\rightarrow|[\r\s]*ightarrow)\s*\$", "→", text)
    cleaned = re.sub(r"(?:\\rightarrow|\bightarrow\b)", "→", cleaned)
    # Strip accidentally copied Feature Definition prompt block at top of workflow markdown.
    cleaned = re.sub(
        r"(?is)^\s*===\s*FEATURE DEFINITION\s*===.*?(?=\n#{1,3}\s+|\Z)",
        "",
        cleaned,
    ).lstrip()
    # If there is a Step|Actor|Action table without a Main Flow heading, insert ## Main Flow above it.
    if not re.search(r"(?im)^#{1,3}\s+.*main\s+flow", cleaned):
        table_match = re.search(
            r"(?im)^(\|\s*Step\s*\|\s*Actor\s*\|[^\n]*\n)", cleaned
        )
        if table_match:
            before = cleaned[: table_match.start()]
            # Replace an adjacent non-standard heading (e.g. ### WF-F6: ...) if right above the table.
            before = re.sub(r"(?im)^#{1,3}\s+[^\n]+\n\s*\Z", "", before)
            cleaned = f"{before}## Main Flow\n\n{cleaned[table_match.start():]}".lstrip()
    return cleaned


def _infer_section_for_rows(rows_text: str) -> str:
    """Infer target workflow heading when a patch places table rows inside append_to_section."""
    if re.search(r"\bAF-\d+", rows_text, re.IGNORECASE):
        return "Alternative Flows"
    if re.search(r"\b(?:EX|E)-(?:SYS-)?\d+", rows_text, re.IGNORECASE):
        return "Exception Flows"
    if re.search(r"\bES-\d+", rows_text, re.IGNORECASE):
        return "End States"
    return "Main Flow"


def _append_rows_to_section(updated: str, section_name: str, addition: str) -> tuple[str, bool]:
    """Append unique markdown rows/lines to the matching workflow heading."""
    if not addition.strip():
        return updated, False
    heading_re = re.compile(rf"(?im)^(#{{1,3}}\s+[^\n]*{re.escape(section_name.strip())}[^\n]*\n)")
    match = heading_re.search(updated)
    if not match:
        return updated, False
    next_heading = re.search(r"(?m)^#{1,3}\s+", updated[match.end() :])
    insert_at = match.end() + next_heading.start() if next_heading else len(updated)
    section_body = updated[match.end() : insert_at]
    # Filter out table header/separator rows if the target section already has a table, and skip duplicate lines.
    existing_lines = {line.strip() for line in section_body.splitlines() if line.strip()}
    new_lines: list[str] = []
    for line in addition.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped in existing_lines:
            continue
        if section_body.strip() and (
            re.match(r"^\|\s*(?:Step|ID)\s*\|", stripped, re.IGNORECASE)
            or re.match(r"^\|\s*:?---", stripped)
        ):
            continue
        new_lines.append(line)
    if not new_lines:
        return updated, False
    before = updated[:insert_at].rstrip()
    after = updated[insert_at:].lstrip("\n")
    joined = "\n".join(new_lines)
    next_text = f"{before}\n{joined}\n\n{after}" if after else f"{before}\n{joined}\n"
    return next_text, next_text != updated


def _replace_normalized_block(text: str, target: str, replacement: str) -> tuple[str, bool]:
    """Fallback find/replace using line-level whitespace normalization when exact match misses."""
    target_lines = [" ".join(ln.split()) for ln in target.splitlines() if ln.strip()]
    if not target_lines:
        return text, False
    lines = text.splitlines(keepends=True)
    non_empty_indices = [i for i, ln in enumerate(lines) if ln.strip()]
    norm_non_empty = [" ".join(lines[i].split()) for i in non_empty_indices]
    span = len(target_lines)
    matches = [
        pos
        for pos in range(0, len(norm_non_empty) - span + 1)
        if norm_non_empty[pos : pos + span] == target_lines
    ]
    if len(matches) != 1:
        return text, False
    start_line = non_empty_indices[matches[0]]
    end_line = non_empty_indices[matches[0] + span - 1]
    rep = replacement
    if rep and not rep.endswith("\n") and lines[end_line].endswith("\n"):
        rep = rep + "\n"
    updated = "".join(lines[:start_line]) + rep + "".join(lines[end_line + 1 :])
    return updated, updated != text


def _apply_workflow_patches(
    previous: str, patches: list[WorkflowPatch]
) -> tuple[str, bool]:
    """Apply incremental find/replace or section-append patches onto existing workflow markdown."""
    updated = previous
    changed = False
    for patch in patches:
        replacement = _sanitize_workflow_markdown(patch.replace or "")
        matched_find = False
        if patch.find:
            target = patch.find
            if target in updated:
                next_text = updated.replace(target, replacement, 1)
                if next_text != updated:
                    updated = next_text
                    changed = True
                matched_find = True
            else:
                next_text, block_changed = _replace_normalized_block(updated, target, replacement)
                if block_changed:
                    updated = next_text
                    changed = True
                    matched_find = True
                else:
                    logger.warning("wf_merge_callback: patch.find did not match current workflow")
        if patch.append_to_section:
            raw_append = patch.append_to_section.strip()
            # Handle malformed patches where the model put a heading + table rows inside append_to_section.
            if "\n" in raw_append or "|" in raw_append:
                lines = [ln for ln in raw_append.splitlines() if ln.strip()]
                heading_line = next((ln for ln in lines if re.match(r"^#{1,3}\s+", ln.strip())), "")
                row_lines = "\n".join(ln for ln in lines if not re.match(r"^#{1,3}\s+", ln.strip()))
                sec_name = (
                    re.sub(r"^#{1,3}\s+(?:\d+\.\s*)?", "", heading_line).split("(")[0].strip()
                    if heading_line
                    else _infer_section_for_rows(row_lines)
                )
                updated, appended = _append_rows_to_section(updated, sec_name, row_lines)
                if appended:
                    changed = True
            elif not matched_find and replacement.strip():
                updated, appended = _append_rows_to_section(updated, raw_append, replacement)
                if appended:
                    changed = True
    return updated, changed


_BR_ID_RE = re.compile(r"\bBR-[A-Z0-9-]+\b", re.IGNORECASE)


def _preserve_dropped_active_br_rows(
    previous: str, updated: str, active_br_ids: set[str]
) -> tuple[str, list[str]]:
    """Guard against accidental BR drops, but never revert a rewrite that fixes WF-F7."""
    if not previous.strip() or not updated.strip() or not active_br_ids:
        return updated, []
    old_refs = {m.upper() for m in _BR_ID_RE.findall(previous)} & active_br_ids
    new_refs = {m.upper() for m in _BR_ID_RE.findall(updated)}
    dropped = sorted(old_refs - new_refs)
    if not dropped:
        return updated, []

    old_issues = workflow_connection_issues(previous)
    new_issues = workflow_connection_issues(updated)
    if old_issues and not new_issues:
        logger.warning(
            "wf_merge_callback: keeping WF-F7-fixing rewrite despite dropped BRs %s",
            dropped,
        )
        return updated, dropped

    # Keep the previous complete document when a rewrite dropped active BRs
    # without improving BPMN connectivity.
    logger.warning(
        "wf_merge_callback: reverted rewrite that dropped active BRs %s without fixing WF-F7",
        dropped,
    )
    return previous, dropped


async def wf_merge_callback(
    callback_context: CallbackContext, llm_response: LlmResponse
) -> None:
    response_text = "\n".join(
        str(part.text or "")
        for part in (llm_response.content.parts if llm_response.content else [])
        if getattr(part, "text", None)
    )
    parsed_dict = parse_str_to_dict(response_text)
    if not parsed_dict:
        if response_text.strip():
            logger.warning("wf_merge_callback: could not parse JSON from extractor output")
        return
    try:
        parsed = WorkflowData.model_validate(parsed_dict)
    except Exception as exc:
        logger.warning("wf_merge_callback: WorkflowData validation failed: %s", exc)
        return
    state = callback_context.state
    artifacts = dict(state.get("artifacts", {}))
    wf = dict(artifacts.get("workflow", {}))
    previous_content = str(wf.get("workflow_md_content") or "")
    preserved: list[str] = []
    dropped_brs: list[str] = []
    content_changed = False
    full_candidate = ""
    full_changed = False
    if parsed.workflow_md_content and parsed.workflow_md_content.strip():
        from managers.control.bpmn import _heading_section

        sanitized_md = normalize_workflow_markdown(
            _sanitize_workflow_markdown(parsed.workflow_md_content.strip())
        )
        updated_content, preserved = _preserve_omitted_workflows(
            previous_content, sanitized_md
        )
        old_parsed = parse_workflow_steps(previous_content)
        new_parsed = parse_workflow_steps(updated_content)
        if len(old_parsed.get("steps") or []) >= 3 and len(new_parsed.get("steps") or []) == 0:
            # Guard against destructive full-content overwrites that lose Main Flow steps.
            updated_content = previous_content
        else:
            prev_exc = _heading_section(previous_content, "Exception Flows")
            if prev_exc and prev_exc.strip() and "exception" not in updated_content.lower():
                exc_block = f"## Exception Flows\n{prev_exc.strip()}"
                end_match = re.search(r"(?im)^#{1,3}\s+.*end\s+states", updated_content)
                if end_match:
                    updated_content = (
                        updated_content[: end_match.start()].rstrip()
                        + f"\n\n{exc_block}\n\n"
                        + updated_content[end_match.start() :]
                    )
                else:
                    updated_content = updated_content.rstrip() + f"\n\n{exc_block}\n"
        active_br_ids = {
            str(item.get("id") or "").strip().upper()
            for item in (artifacts.get("business_rules") or [])
            if isinstance(item, dict) and str(item.get("id") or "").strip()
        }
        updated_content, dropped_brs = _preserve_dropped_active_br_rows(
            previous_content, updated_content, active_br_ids
        )
        full_candidate = updated_content
        full_changed = updated_content != previous_content

    patched_content = ""
    patch_changed = False
    if parsed.workflow_patches and previous_content.strip():
        patched_content, patch_changed = _apply_workflow_patches(
            previous_content, parsed.workflow_patches
        )
        if patch_changed:
            patched_content = normalize_workflow_markdown(patched_content)

    if full_changed and patch_changed:
        full_rows = full_candidate.count("\n|")
        patch_rows = patched_content.count("\n|")
        if full_rows > patch_rows or len(full_candidate) >= len(patched_content):
            wf["workflow_md_content"] = full_candidate
            content_changed = True
        else:
            wf["workflow_md_content"] = patched_content
            content_changed = True
    elif full_changed:
        wf["workflow_md_content"] = full_candidate
        content_changed = True
    elif patch_changed:
        wf["workflow_md_content"] = patched_content
        content_changed = True
    if content_changed and dropped_brs:
        state["_ba_wf_dropped_brs"] = dropped_brs
    elif content_changed:
        state["_ba_wf_dropped_brs"] = []
    if parsed.artifact_id:
        aid = parsed.artifact_id.strip()
        if 1 <= len(aid) <= 64 and "{" not in aid and "}" not in aid and "\n" not in aid:
            wf["artifact_id"] = aid
    if parsed.version:
        ver = parsed.version.strip()
        if len(ver) <= 24 and re.fullmatch(r"[vV]?\d+(?:\.\d+){0,2}(?:-[A-Za-z0-9._-]+)?", ver):
            wf["version"] = ver.lstrip("vV") or "1.0"
    if parsed.workflow_md_path:
        wpath = parsed.workflow_md_path.strip()
        if len(wpath) <= 200 and "{" not in wpath and "\n" not in wpath:
            wf["workflow_md_path"] = wpath
    artifacts["workflow"] = wf
    mapping_changed = False
    if parsed.handoff_mappings:
        fd = dict(artifacts.get("feature_definition") or {})
        continuity = dict(fd.get("continuity") or {})
        handoffs = [dict(item) for item in continuity.get("handoffs") or []]
        parsed_ids = parse_workflow_steps(wf.get("workflow_md_content") or "").get(
            "end_state_ids", []
        )
        mappings = list(parsed.handoff_mappings)
        indexes = [mapping.handoff_index for mapping in mappings]
        requested_ids = [mapping.workflow_end_state_id.strip().casefold() for mapping in mappings]
        mappings_are_complete_and_unique = (
            len(mappings) == len(handoffs)
            and sorted(indexes) == list(range(1, len(handoffs) + 1))
            and len(requested_ids) == len(set(requested_ids))
        )
        resolved_mappings = []
        if mappings_are_complete_and_unique:
            for mapping in mappings:
                index = mapping.handoff_index - 1
                requested_id = mapping.workflow_end_state_id.strip()
                matches = [
                    state_id for state_id in parsed_ids
                    if str(state_id).strip().casefold() == requested_id.casefold()
                ]
                if index >= len(handoffs) or len(matches) != 1:
                    resolved_mappings = []
                    break
                resolved_mappings.append((index, str(matches[0]).strip()))

        # Persist mappings atomically only when they cover every handoff and
        # resolve one-to-one to unique End State IDs in the saved Markdown.
        if len(resolved_mappings) == len(handoffs) and handoffs:
            for index, canonical_id in resolved_mappings:
                if handoffs[index].get("workflow_end_state_id") != canonical_id:
                    handoffs[index]["workflow_end_state_id"] = canonical_id
                    mapping_changed = True

        if mapping_changed:
            continuity["handoffs"] = handoffs
            if len(handoffs) == 1:
                continuity["workflow_end_state_id"] = handoffs[0]["workflow_end_state_id"]
            fd["continuity"] = continuity
            artifacts["feature_definition"] = fd

    state["artifacts"] = artifacts
    if content_changed or mapping_changed:
        mark_downstream_needs_review(state, "workflow")
        state["_ba_workflow_changed_turn"] = state.get("current_turn")
        if preserved:
            state["_ba_preserved_workflows"] = preserved


async def wf_extractor_inject(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> LlmResponse | None:
    user_text = extract_latest_user_text(callback_context, llm_request)
    if user_text.lstrip().startswith(INTERNAL_START_TOKEN):
        return empty_extractor_response(WorkflowData().model_dump_json())
    if should_skip_extractor_for_question(user_text):
        return empty_extractor_response(WorkflowData().model_dump_json())
    # Fast-path direct ingest when user pastes a complete structured Markdown workflow table.
    if user_text and re.search(r"(?im)^\|\s*Step\s*\|\s*Actor\s*\|", user_text):
        sanitized = normalize_workflow_markdown(_sanitize_workflow_markdown(user_text))
        parsed_steps = parse_workflow_steps(sanitized)
        if len(parsed_steps.get("steps") or []) >= 3:
            id_match = re.search(
                r"(?im)^#{1,3}[^\n]*\b(WF-[A-Z0-9]+(?:-[A-Z0-9]+)*)\b", sanitized
            )
            artifact_id = id_match.group(1).upper() if id_match else None
            payload = WorkflowData(
                artifact_id=artifact_id,
                workflow_md_content=sanitized,
            ).model_dump_json()
            resp = LlmResponse(
                content=types.Content(
                    role="model",
                    parts=[types.Part(text=payload)],
                )
            )
            await wf_merge_callback(callback_context, resp)
            handoffs = (
                ((callback_context.state.get("artifacts") or {}).get("feature_definition") or {})
                .get("continuity", {})
                .get("handoffs")
                or []
            )
            end_state_ids = {
                str(e).strip().casefold()
                for e in (parsed_steps.get("end_state_ids") or [])
                if str(e).strip()
            }
            mapped_ids = [
                str(h.get("workflow_end_state_id") or "").strip().casefold()
                for h in handoffs
                if isinstance(h, dict)
            ]
            handoffs_ready = not handoffs or (
                len(mapped_ids) == len(handoffs)
                and all(mid and mid in end_state_ids for mid in mapped_ids)
                and len(set(mapped_ids)) == len(mapped_ids)
            )
            if handoffs_ready:
                return resp

    state = callback_context.state
    raw_wf = state.get("artifacts", {}).get("workflow", {}) or {}
    wf_flags = {
        fid: info
        for fid, info in (state.get("flags", {}).get("wf", {}) or {}).items()
        if isinstance(info, dict) and str(info.get("status") or "").upper() != "PASS"
    }
    wf_f7_failed = str((wf_flags.get("WF-F7") or {}).get("status") or "").upper() == "FAIL"
    wf = trim_workflow(raw_wf, max_md_chars=WORKFLOW_FULL_MAX_CHARS)
    br = trim_business_rules(state.get("artifacts", {}).get("business_rules", []))
    fd = trim_feature_definition(state.get("artifacts", {}).get("feature_definition", {}))
    change_review = state.get("_ba_change_review") or {}
    last_val = state.get("last_validation") or {}
    review_checks = [
        item
        for item in (change_review.get("failed_checks") or last_val.get("failed_checks") or last_val.get("errors") or [])
        if isinstance(item, dict)
        and (
            "workflow" in (item.get("affected_sections") or [])
            or str(item.get("section") or "").lower() in {"workflow", "sec-03", ""}
        )
    ]
    has_wf_f7_review = any(
        str(item.get("check_id") or "").upper() == "WF-F7" for item in review_checks
    )
    valid_main_flow_steps: list[str] = []
    valid_af_ids: list[str] = []
    valid_exception_ids: list[str] = []
    valid_end_state_ids: list[str] = []
    if (
        (wf_f7_failed or has_wf_f7_review)
        and isinstance(raw_wf.get("workflow_md_content"), str)
        and raw_wf["workflow_md_content"].strip()
    ):
        parsed_wf = parse_workflow_steps(raw_wf["workflow_md_content"])
        valid_main_flow_steps = [
            str(s.get("step") or "").strip()
            for s in (parsed_wf.get("steps") or [])
            if str(s.get("step") or "").strip()
        ]
        valid_af_ids = list(dict.fromkeys(
            str(a.get("id") or "").strip()
            for a in (parsed_wf.get("alternatives") or [])
            if str(a.get("id") or "").strip()
        ))
        valid_exception_ids = list(dict.fromkeys(
            str(e.get("id") or "").strip()
            for e in (parsed_wf.get("exceptions") or [])
            if str(e.get("id") or "").strip()
        ))
        valid_end_state_ids = list(dict.fromkeys(
            str(es or "").strip()
            for es in (parsed_wf.get("end_state_ids") or [])
            if str(es or "").strip()
        ))
    failed_block = ""
    if wf_flags or review_checks:
        failed_payload: dict[str, Any] = {
            "wf_flags": wf_flags,
            "package_checks": review_checks,
        }
        if valid_main_flow_steps:
            failed_payload["valid_main_flow_steps"] = valid_main_flow_steps
        if valid_af_ids:
            failed_payload["valid_af_ids"] = valid_af_ids
        if valid_exception_ids:
            failed_payload["valid_exception_ids"] = valid_exception_ids
        if valid_end_state_ids:
            failed_payload["valid_end_state_ids"] = valid_end_state_ids
        failed_block = (
            "\n\n=== FAILED / ACTIONABLE FLAGS & PACKAGE CHECKS ===\n"
            + json.dumps(failed_payload, ensure_ascii=False)
        )
    insert_context(
        llm_request,
        f"=== FEATURE DEFINITION ===\n{json.dumps(fd, ensure_ascii=False)}\n\n"
        f"=== BUSINESS RULES ===\n{json.dumps(br, ensure_ascii=False)}\n\n"
        f"=== CURRENT WORKFLOW ===\n{json.dumps(wf, ensure_ascii=False)}"
        f"{failed_block}",
    )
    return None


async def wf_flags_before(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> LlmResponse | None:
    flags = check_wf_flags_logic(callback_context)
    pending = {k: v for k, v in flags.items() if v.get("status") == PENDING_SEMANTIC}
    if not pending:
        return empty_evaluation_response()
    wf = trim_workflow(
        callback_context.state.get("artifacts", {}).get("workflow", {}),
        max_md_chars=WORKFLOW_FULL_MAX_CHARS,
    )
    fd = trim_feature_definition(
        callback_context.state.get("artifacts", {}).get("feature_definition", {})
    )
    insert_context(
        llm_request,
        f"=== FEATURE DEFINITION ===\n{json.dumps(fd, ensure_ascii=False)}\n\n"
        f"=== WORKFLOW ===\n{json.dumps(wf, ensure_ascii=False)}\n\n"
        f"=== PENDING ===\n{json.dumps(pending, ensure_ascii=False)}",
    )
    return None


async def wf_flags_after(
    callback_context: CallbackContext, llm_response: LlmResponse
) -> None:
    from agents.sub_graph.shared.semantic_flags import apply_semantic_flag_evaluations

    text = "\n".join(
        str(part.text or "")
        for part in (llm_response.content.parts if llm_response.content else [])
        if getattr(part, "text", None)
    )
    apply_semantic_flag_evaluations(callback_context.state, "wf", text)


async def wf_discussion_inject(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> None:
    from agents.sub_graph.shared.constants import (
        FAIL,
        MISSING_VALUE,
        NOT_YET_REASONABLE,
        PENDING_SEMANTIC,
        WARNING,
    )


    wf = trim_workflow(
        callback_context.state.get("artifacts", {}).get("workflow", {}),
        max_md_chars=WORKFLOW_FULL_MAX_CHARS,
    )
    fd = trim_feature_definition(
        callback_context.state.get("artifacts", {}).get("feature_definition", {})
    )
    br = trim_business_rules(
        callback_context.state.get("artifacts", {}).get("business_rules", [])
    )
    state = callback_context.state
    if state.get("_ba_workflow_changed_turn") == state.get("current_turn"):
        if (state.get("sections_status") or {}).get("bpmn_reference") == "needs_review":
            from managers.control.bpmn import ensure_bpmn_artifact

            ensure_bpmn_artifact(state, force=True)
        record_package_change_review(state, "workflow")
        if state.get("_ba_preserved_workflows"):
            review = dict(state.get("_ba_change_review") or {})
            review["preserved_workflows"] = state["_ba_preserved_workflows"]
            state["_ba_change_review"] = review
    flags = callback_context.state.get("flags", {}).get("wf", {})
    actionable = {MISSING_VALUE, FAIL, PENDING_SEMANTIC, NOT_YET_REASONABLE, WARNING}
    checklist = [
        {
            "priority": i + 1,
            "flag_id": fid,
            "status": info.get("status"),
            "required": fid in REQUIRED_BLOCKERS["wf"],
            "message": info.get("detail") or info.get("name"),
        }
        for i, (fid, info) in enumerate(flags.items())
        if str(info.get("status", "")).upper() in actionable
    ]
    raw_review = callback_context.state.get("_ba_change_review") or {}
    current_review = (
        raw_review
        if (
            raw_review.get("edited_section") == "workflow"
            and raw_review.get("turn") == callback_context.state.get("current_turn")
        )
        else {}
    )
    wiki_block = format_approved_wiki_context(callback_context.state)
    insert_context(
        llm_request,
        f"{wiki_block}\n"
        f"=== FEATURE DEFINITION ===\n{json.dumps(fd, ensure_ascii=False, indent=2)}\n\n"
        f"=== BUSINESS RULES ===\n{json.dumps(br, ensure_ascii=False, indent=2)}\n\n"
        f"=== WORKFLOW ===\n{json.dumps(wf, ensure_ascii=False, indent=2)}\n\n"
        f"=== CHECKLIST ===\n{json.dumps(checklist, ensure_ascii=False, indent=2)}\n\n"
        f"{build_section_guidance_block(callback_context.state, 'workflow', checklist)}\n\n"
        f"=== PACKAGE CHANGE REVIEW (deterministic checks; source of truth) ===\n{json.dumps(current_review, ensure_ascii=False, indent=2)}\n\n"
        f"=== OPEN QUESTIONS (tham khảo — chốt ở SEC-07, KHÔNG tạo Choice Card) ===\n{json.dumps(trim_open_items(callback_context.state.get('open_questions', [])), ensure_ascii=False)}\n\n"
        f"=== ASSUMPTIONS ===\n{json.dumps(trim_open_items(callback_context.state.get('assumptions', [])), ensure_ascii=False)}\n\n"
        f"=== OQ SYNC RESULT ===\n{json.dumps(callback_context.state.get('_oq_sync_result') or {}, ensure_ascii=False)}\n"
        f"=== EXPLICIT OQ ANSWER IDS THIS TURN ===\n{json.dumps(callback_context.state.get('_oq_user_explicit_answer_ids') or [], ensure_ascii=False)}",
    )
    from agents.sub_graph.shared.loop_guard import inject_reconcile_context_if_needed

    inject_reconcile_context_if_needed(callback_context, llm_request)


_format_wf_connection_issue_vi = format_workflow_connection_issue_vi


def _format_wf_f7_detail_vi(detail: str, limit: int = WF_F7_MAX_ISSUES_DETAIL) -> list[str]:
    raw_detail = str(detail or "Cần sửa nguồn/đích của các nhánh.").strip()
    parts = [p.strip() for p in raw_detail.split(". ") if p.strip()]
    if not parts:
        return [raw_detail]
    bullets = [_format_wf_connection_issue_vi(part) for part in parts[:limit]]
    if len(parts) > limit:
        bullets.append(f"... và còn {len(parts) - limit} lỗi tương tự")
    return bullets


async def wf_change_review_after(
    callback_context: CallbackContext, llm_response: LlmResponse
) -> None:
    """Append authoritative package and explicit OQ synchronization status."""
    state = callback_context.state
    review = state.get("_ba_change_review") or {}
    review_is_current = (
        review.get("edited_section") == "workflow"
        and review.get("turn") == state.get("current_turn")
    )
    oq_result = state.get("_oq_sync_result") or {}
    explicit_oq_ids = state.get("_oq_user_explicit_answer_ids") or []
    oq_sync_is_current = bool(explicit_oq_ids) and oq_result.get("turn") == state.get("current_turn")
    if not llm_response.content or not llm_response.content.parts:
        return
    for part in llm_response.content.parts:
        if part.text:
            part.text = strip_internal_package_change_review(part.text)

    lines: list[str] = []
    wf_f7_already_listed = False
    if review_is_current:
        failed = review.get("failed_checks") or []
        lines.append("\n\n**Kết quả kiểm tra Workflow:**")
        if failed:
            lines.append("Còn các lỗi bắt buộc cần xử lý trước khi hoàn tất/Validate:")
            for finding in failed:
                check_id = str(finding.get("check_id") or "")
                if check_id == "WF-F7":
                    if wf_f7_already_listed:
                        continue
                    wf_f7_already_listed = True
                    lines.append("- **WF-F7 Kết nối luồng BPMN (chưa thể sinh BPMN):**")
                    for item in _format_wf_f7_detail_vi(str(finding.get("detail") or "")):
                        lines.append(f"  - {item}")
                    lines.append(
                        "  Gợi ý: Cần sửa lại bước nguồn (Source Step) và điểm đích (Target) của các nhánh trong Workflow trước khi sinh sơ đồ BPMN."
                    )
                    continue
                else:
                    lines.append(
                        f"- **{check_id} {finding.get('name', '')}:** "
                        f"{finding.get('detail', '')}"
                    )
                if finding.get("suggestion"):
                    lines.append(f"  Gợi ý: {finding['suggestion']}")
        else:
            lines.append("Không phát hiện lỗi chặn nào trong gói Workflow hiện tại (lưu ý: đây chưa phải kết quả chạy Validate).")
        preserved = review.get("preserved_workflows") or []
        if preserved:
            lines.append("Các khối workflow khác được giữ nguyên: " + ", ".join(f"`{item}`" for item in preserved) + ".")

    if oq_sync_is_current:
        questions = {
            str(item.get("id") or "").upper(): item
            for item in (state.get("open_questions") or [])
            if isinstance(item, dict)
        }
        lines.append("\n\n**Trạng thái đồng bộ Open Question:**")
        for oq_id in explicit_oq_ids:
            item = questions.get(str(oq_id).upper(), {})
            status = str(item.get("status") or "open").lower()
            sync_status = str(item.get("sync_status") or "").lower()
            label = (
                "đã chốt và đồng bộ"
                if status == "resolved" and sync_status == "verified"
                else f"trạng thái={status}, đồng bộ={sync_status or 'chưa xác nhận'}"
            )
            lines.append(f"- {oq_id}: {label}")

    structural = (state.get("flags", {}).get("wf") or {}).get("WF-F7") or {}
    wf_f7_status = str(structural.get("status") or "").upper()
    wf_f7_failed = wf_f7_status == "FAIL"
    has_current_failures = wf_f7_failed or (review_is_current and bool(review.get("failed_checks") or []))
    if wf_f7_failed and not wf_f7_already_listed:
        lines.append("\n\n**Lưu ý lỗi kết nối Workflow (`WF-F7` — chưa thể sinh BPMN):**")
        for item in _format_wf_f7_detail_vi(str(structural.get("detail") or "")):
            lines.append(f"- {item}")
    if not lines:
        raw_text = llm_response.content.parts[0].text or ""
        if (
            not has_current_failures
            and wf_f7_status == "PASS"
            and "WF-F7" in raw_text
            and any(
                marker in raw_text
                for marker in (
                    "has no explicit source Step",
                    "chưa có Source Step",
                    "Còn các lỗi bắt buộc",
                    "chưa thể sinh BPMN",
                )
            )
        ):
            llm_response.content.parts[0].text = (
                "Workflow **SEC-03** hiện đã vượt qua toàn bộ kiểm tra kết nối và sẵn sàng cho bước tiếp theo.\n\n"
                "- Bạn có thể chuyển sang **SEC-04 (User Stories)** để tiếp tục hoàn thiện 4 phần bắt buộc.\n"
                "- Sau khi hoàn thành **SEC-04**, sơ đồ **SEC-05 (BPMN Reference)** sẽ được mở khóa và sinh tự động đầy đủ."
            )
        await ensure_choice_card_after_model(callback_context, llm_response)
        return

    base_text = llm_response.content.parts[0].text or ""
    if base_text.lstrip().startswith("Workflow đã lưu còn lỗi kết nối, chưa thể hoàn tất hoặc sinh BPMN."):
        choice_marker = "<!-- AGENT_CHOICES_JSON:"
        choice_idx = base_text.find(choice_marker)
        choice_tail = f"\n\n{base_text[choice_idx:]}" if choice_idx != -1 else ""
        base_text = (
            "Tôi đã kiểm tra lại Workflow hiện tại; vẫn còn một số nhánh chưa có bước nguồn (`Source Step`) "
            "hoặc điểm đích (`Target`) tường minh nên chưa thể sinh sơ đồ BPMN."
            + choice_tail
        )
    sections_status = state.get("sections_status") or {}
    last_validation = state.get("last_validation") or {}
    has_failed_val = str(last_validation.get("status") or "").lower() == "failed"
    wf_completed = (
        str(sections_status.get("workflow") or "").lower() == "completed"
        and not has_failed_val
    )
    base_text = sanitize_agent_choice_cards(
        base_text,
        active_section="workflow",
        section_completed=wf_completed,
    )
    extra_block = "\n".join(lines)
    choice_marker = "<!-- AGENT_CHOICES_JSON:"
    marker_idx = base_text.find(choice_marker)
    if marker_idx != -1:
        prose = base_text[:marker_idx].rstrip()
        choice_tail = base_text[marker_idx:]
        updated_text = f"{prose}{extra_block}\n\n{choice_tail}"
    else:
        updated_text = f"{base_text}{extra_block}"
        if wf_f7_failed:
            wf_f7_choice = json.dumps(
                {
                    "kind": "confirm_update",
                    "section": "workflow",
                    "question": "Bạn muốn xử lý lỗi kết nối các nhánh Workflow (WF-F7) như thế nào?",
                    "multi": False,
                    "options": [
                        {
                            "label": "Phương án 1: Để agent tự bổ sung Source Step và điểm đích cho các nhánh bị thiếu",
                            "value": "Hãy tự động rà soát và bổ sung đầy đủ Source Step, Target và End State còn thiếu cho các nhánh bị lỗi kết nối WF-F7 trong workflow.",
                            "recommended": True,
                        },
                        {
                            "label": "Phương án 2: Tôi sẽ tự mô tả lại nguồn và đích cho từng nhánh",
                            "value": "Không, để tôi tự mô tả lại Source Step và điểm đích cho từng nhánh.",
                        },
                    ],
                },
                ensure_ascii=False,
            )
            updated_text = f"{updated_text}\n\n<!-- AGENT_CHOICES_JSON:{wf_f7_choice} -->"
    enriched = await ensure_structured_choice_card(
        updated_text,
        active_section="workflow",
        section_completed=wf_completed,
    )
    llm_response.content.parts[0].text = mark_completed_section_questions_optional(
        enriched,
        section_completed=wf_completed,
    )


_wf_prompt = (
    Path(__file__).resolve().parent / "nodes/flags_checker/prompt.md"
)
_wf_flags_instruction = (
    _wf_prompt.read_text(encoding="utf-8")
    if _wf_prompt.exists()
    else "Đánh giá WF-F2/WF-F4. Trả SemanticFlagsEvaluation JSON. KHÔNG gọi tool."
)

_wf_extractor = LlmAgent(
    name="wf_extractor",
    model=fast_model,
    instruction=(
        "Trích xuất/cập nhật workflow markdown NGẮN GỌN cho **một** luồng/story tại một thời điểm. "
        "Nếu user chỉ xác nhận handoff, chỉ trả `handoff_mappings`, không viết lại workflow. "
        "CHỈ TRẢ PHẦN THAY ĐỔI (DELTA): Nếu tin nhắn user KHÔNG thêm/sửa bước, BR ref, exception hay end state nào (chỉ hỏi, xác nhận, hoặc yêu cầu xem preview), trả `{}` (để trống `workflow_md_content` và `workflow_patches`). "
        "Khi user yêu cầu sửa lỗi Validation/Review hoặc chọn phương án `Sửa ...` / `Bổ sung ...` (hoặc có mục trong `FAILED / ACTIONABLE FLAGS & PACKAGE CHECKS` như thiếu tham chiếu BR trong workflow `V-02` hoặc thiếu End State `WF-F6`), BẮT BUỘC phải tổng hợp và chèn đầy đủ các bước/nhánh/BR Ref/End State còn thiếu từ `BUSINESS RULES` và `FEATURE DEFINITION` vào workflow ngay trong lượt này. "
        "Chỉ dùng MỘT trong hai cách: hoặc `workflow_patches` (chỉ khi sửa 1-2 dòng đơn lẻ không đụng cấu trúc nhánh), hoặc `workflow_md_content` — KHÔNG trả đồng thời cả hai. Nếu dùng `workflow_patches`, `append_to_section` CHỈ chứa tên tiêu đề ngắn (vd `'Alternative Flows'`, `'End States'`), còn các dòng bảng mới đặt trong `replace`. Khi tạo mới, thay đổi nhiều nơi, thêm nhánh mới hoặc sửa lỗi `WF-F7`, BẮT BUỘC trả toàn bộ `workflow_md_content` đầy đủ. "
        "Artifact workflow có thể chứa NHIỀU workflow. Khi sửa một WF-ID bằng `workflow_md_content`, phải giữ nguyên đầy đủ mọi WF-ID khác và mọi bước/BR Ref hiện có; không được thay toàn bộ artifact bằng riêng luồng đang sửa. "
        "Khi sửa lỗi kết nối `WF-F7` (đặc biệt các lỗi `missing Step`, `starts from missing`, `references missing`), BẮT BUỘC trả toàn bộ `workflow_md_content` đã cập nhật đầy đủ (KHÔNG trả `{}` và KHÔNG dùng `workflow_patches` rời rạc), đồng thời đối chiếu lại toàn bộ `Source Step` và `Target` trong `Alternative Flows`, `Exception Flows`, `End States` để khớp 100% với `valid_main_flow_steps`, `valid_af_ids`, `valid_exception_ids`, `valid_end_state_ids` (hoặc khôi phục các `Step` bị thiếu nếu luồng nghiệp vụ cần). "
        "LUÔN chuẩn hóa workflow theo đúng 1 chuẩn 4 bảng kết nối tường minh thống nhất gồm: "
        "`## Main Flow` (`| Step | Actor | Action | BR | Gateway | Task Type |`, chỉ giữ bảng 5 cột `Step | Actor | Action | BR | Gateway` nếu chỉ vá một phần bảng 5 cột sẵn có; dùng `userTask` cho thao tác người dùng, `serviceTask` cho xử lý hệ thống, để trống nếu chưa rõ), "
        "`## Alternative Flows` (`| ID | Source Step | Branch Condition | Target |`), "
        "`## Exception Flows` (`| ID | Source Step | Branch Condition | Handling | Target | BR |`), "
        "và `## End States` (`| ID | Source Step | Branch Condition | End State |`). "
        "TUYỆT ĐỐI KHÔNG sao chép block `=== FEATURE DEFINITION ===`, KHÔNG dùng mã flag như `WF-F6` làm tiêu đề bảng Main Flow, không ghi nhầm tiêu đề thành `## SEC-01: WORKFLOW` (nếu có tiêu đề đầu hãy dùng `## SEC-03: WORKFLOW`), và KHÔNG viết Alternative/Exception Flows dưới dạng tiêu đề con #### + gạch đầu dòng. "
        "Actors phải khớp FD actors (sẽ thành lanes). "
        "Main Flow BẮT BUỘC có ≥3 dòng (Step), mỗi dòng chỉ là 1 hành động nguyên tử của ĐÚNG 1 Actor — TUYỆT ĐỐI KHÔNG gộp thao tác của User (nhập/bấm CTA) và xử lý của System (xác thực/cấp token/điều hướng/bàn giao) vào chung 1 Step; nếu user mô tả gộp, phải tự tách thành từng Step riêng theo Actor để có ≥3 bước rõ ràng cho BPMN swimlanes. "
        "Dùng ID Step dạng số, duy nhất và tăng dần (`Step 1`, `Step 2`... hoặc `Step 01`... giữ thống nhất trong toàn bài). Trong mọi Action và cột `Source Step` / `Target` phải ghi đúng ID `Step ...`, `AF-...`, `E-...`/`EX-...` hoặc `ES-...`; không dùng dạng mơ hồ `Tên nhánh (NN)` hoặc chỉ ghi số. "
        "Giữ nguyên prefix mã ngoại lệ (`E-xx` hoặc `EX-xx`) đúng theo đầu vào của người dùng / workflow hiện có trên toàn bộ `Main Flow`, `Exception Flows` và `End States`; TUYỆT ĐỐI KHÔNG tự ý đổi `E-xx` thành `EX-xx` hoặc ngược lại. "
        "Đặt `XOR`/`AND` chỉ tại điểm quyết định/phân luồng. Mỗi Gateway phải có ít nhất hai đường ra tường minh tới `Step ...`, `AF-xx`, `E-xx`/`EX-xx` hoặc `ES-xx`; không để nhánh chỉ nằm trong tiêu đề hay văn xuôi. "
        "Mọi nhánh trong `Alternative Flows` và `Exception Flows` phải khai báo rõ `Source Step` và `Target` (bước quay lại `Step ...` hoặc kết thúc tại `ES-xx`); mọi `End State` (`ES-xx`) phải ghi rõ `Source Step` và `Branch Condition` nối từ bước/nhánh kết thúc tương ứng. "
        "Khi người dùng mô tả luồng tự nhiên mà chưa viết sẵn cột `Source Step`, `Target` hay `Task Type`, BẮT BUỘC bạn phải chủ động suy luận từ ngữ cảnh SEC-01 (`actors`, `continuity/handoffs`), SEC-02 (`business_rules`) và `Main Flow` của SEC-03 để điền đầy đủ ngay từ lượt trích xuất đầu tiên thay vì bỏ trống và bắt người dùng tự điền mã kỹ thuật. Chỉ để discussion hỏi lại phần nghiệp vụ nếu thực sự không thể xác định được nhánh đó rẽ từ bước nào hay kết thúc ra sao. "
        "LUÔN dùng ký tự mũi tên Unicode `→` trong văn bản thường; TUYỆT ĐỐI KHÔNG dùng LaTeX (`$\\rightarrow$`, `\\rightarrow`). "
        "Bao gồm đủ Exception Flows và End States. "
        "Không lặp lại toàn bộ BR — chỉ tham chiếu BR-XX. "
        "Với mỗi handoff đã xác nhận trong Feature Definition (`continuity.handoffs`), trả đúng 1 phần tử `handoff_mappings` gồm `handoff_index` (bắt đầu từ 1) và đúng mã End State trong Workflow (`workflow_end_state_id`). Ánh xạ phải đầy đủ và 1-1: không được để hai handoff dùng chung một End State ID. "
        "Nếu nhiều nhánh đã xác nhận đang dùng chung một End State tổng quát, tự tách thành các dòng End State riêng theo từng nhánh với ID chưa dùng, cập nhật lại đầy đủ `workflow_md_content` và map 1-1 ngay mà không bắt người dùng tự đặt mã kỹ thuật. "
        "Không bao giờ copy `exit_state_id` sang `workflow_end_state_id` nếu mã đó chưa tồn tại trong bảng End States của Workflow."
    ),
    output_schema=WorkflowData,
    before_model_callback=[
        create_history_filter(
            visible_authors=["wf_discussion"],
            max_turns=WF_EXTRACTOR_HISTORY_TURNS,
        ),
        wf_extractor_inject,
    ],
    after_model_callback=wf_merge_callback,
)

_wf_flags = LlmAgent(
    name="wf_flags_checker",
    model=fast_model,
    instruction=_wf_flags_instruction,
    output_schema=SemanticFlagsEvaluation,
    before_model_callback=wf_flags_before,
    after_model_callback=wf_flags_after,
)

_wf_discussion = LlmAgent(
    name="wf_discussion",
    model=base_model,
    instruction=(
        "Bạn là BA Agent section Workflow. Luôn trả lời hoàn toàn bằng tiếng Việt tự nhiên, không chêm câu tiếng Anh. "
        "Xác nhận Main Flow / Alternative / Exception / End States cho **một** luồng tại một thời điểm. "
        "Thống nhất dùng chuẩn bảng kết nối tường minh: "
        "`## Main Flow` (`| Step | Actor | Action | BR | Gateway | Task Type |`; chỉ giữ bảng 5 cột nếu vá một phần bảng cũ; dùng `userTask` cho thao tác người dùng, `serviceTask` cho xử lý tự động, để trống nếu chưa rõ), "
        "`## Alternative Flows` (`| ID | Source Step | Branch Condition | Target |`), "
        "`## Exception Flows` (`| ID | Source Step | Branch Condition | Handling | Target | BR |`), "
        "và `## End States` (`| ID | Source Step | Branch Condition | End State |`). "
        "Giữ nguyên prefix mã ngoại lệ (`E-xx` hoặc `EX-xx`) theo đúng input của người dùng trên toàn bộ `Main Flow`, `Exception Flows` và `End States`, không tự đổi `E-xx` sang `EX-xx` hoặc ngược lại. "
        "Dùng ID Step số duy nhất; tham chiếu đích bằng đúng ID `Step ...`, `AF-...`, `E-...`/`EX-...` hoặc `ES-...`, không ghi `Tên nhánh (NN)` hay chỉ ghi số. Mọi gateway XOR/AND phải có ít nhất hai đường ra tường minh tới `Step ...`, `AF-xx`, `E-xx`/`EX-xx` hoặc `ES-xx`; không để nhánh chỉ xuất hiện trong tiêu đề. Nếu nguồn/đích chưa rõ, hỏi nghĩa nghiệp vụ thay vì tự đoán. Luôn dùng mũi tên Unicode `→`, không dùng LaTeX `\\rightarrow`. "
        "Khi cờ `WF-F7` báo tham chiếu thiếu/sai, gateway thiếu nhánh, hoặc tác vụ không tới được từ Start, nêu đúng Step/AF/E/EX/ES bị ảnh hưởng và sửa liên kết từ dữ liệu nghiệp vụ; không đánh dấu BPMN đã sẵn sàng chỉ vì XML sinh được. "
        "Ngược lại, khi `=== CHECKLIST ===` không có mục `FAIL` và `=== PACKAGE CHANGE REVIEW ===` rỗng (`{}`), TUYỆT ĐỐI KHÔNG nhắc lại hay sao chép các lỗi `WF-F7` cũ từ lịch sử chat trước đó. "
        "Main Flow phải có ≥3 bước nguyên tử (tách riêng bước thao tác của User và bước xử lý/phản hồi của System thành từng dòng theo Actor, không gộp 2 Actor vào 1 Step). "
        "Actors phải khớp Feature Definition (không tự bịa Actor ngoài FD). "
        "Hỏi làm rõ theo CHECKLIST (ưu tiên required=true). "
        "Không dùng mã flag kỹ thuật (WF-F1…) trong câu trả lời User. "
        "After every Workflow change, read PACKAGE CHANGE REVIEW (deterministic checks) and review all existing workflows, BR references, User Stories, BPMN, and UI Touchpoints. Treat current artifact data and deterministic checks as the source of truth; prior assistant prose is not proof that a change was saved. Report concrete findings and affected sections. If failed_checks is non-empty, do not claim the package is okay and do not ask the user to Validate; guide them to fix the listed findings. Only when failed_checks is empty may you say the package is ready for the user to move to User Stories (or Validate after all 4 sections are complete). Never claim that Validate has already run. "
        "PACKAGE CHANGE REVIEW is internal context for reasoning. Never reproduce its marker or raw JSON in a user-facing reply; summarize only the relevant result in natural Vietnamese. "
        "TUYỆT ĐỐI KHÔNG đưa lựa chọn dạng 'Chạy Validate' / 'Validate ngay' hoặc 'Xem Preview BPMN' vào `AGENT_CHOICES_JSON` vì tin nhắn chat không thể kích hoạt các nút đó (sơ đồ BPMN chỉ được mở sau khi hoàn thành cả 4 section ở SEC-05, và nút Validate nằm ở thanh công cụ). Khi `PACKAGE CHANGE REVIEW.failed_checks` còn lỗi, TUYỆT ĐỐI KHÔNG phát `AGENT_CHOICES_JSON` gợi ý 'Chuyển sang User Stories (SEC-04)'. Chỉ khi `failed_checks` rỗng mới gợi ý chuyển sang **User Stories (SEC-04)**. "
        "When FEATURE DEFINITION.continuity.has_successor is true, include an explicit End States table with IDs and describe each distinct terminal branch separately. The validator requires a one-to-one mapping: every continuity.handoffs record must map to one End State, and each End State ID may map to only one handoff. If several roles or conditions share a broad success outcome, split it into separate End State rows with unique IDs. Generate unused technical IDs from the workflow itself; do not ask the user to provide IDs when branch conditions/destinations are clear. Keep successor detailed screens outside this feature's scope. "
        "Keep continuity `exit_state_id` (handoff outcome identity) separate from `workflow_end_state_id` (the referenced ID in the Workflow End States). Preserve user-provided End State IDs; never rename them or overwrite `exit_state_id` to force a match. The extractor must return the full one-to-one `handoff_mappings` list; mappings are saved atomically only if every index is present, every target ID is unique, and each exact ID exists once in the saved Markdown. Only report WF-F6 from the deterministic package review. "
        "When the existing workflow lacks distinct End States for clearly distinct handoff branches, update the workflow and mapping together; do not leave a many-to-one mapping or tell the user to enter codes. If a destination or branch condition is genuinely ambiguous, ask about that business meaning, not a technical ID. Never claim a mapping or BR reference was saved unless it appears in CURRENT WORKFLOW and the deterministic review confirms the result. "
        "Before finalizing, ensure every Business Rule ID in BUSINESS RULES appears in the saved workflow markdown, including cross-cutting rules such as security. Reference each rule in the relevant step's BR column; WF-F5 passing for some BR references does not prove V-02 traceability passed for all rules."
        "You have tools: wiki first (`wiki.search_pages` / `wiki.fetch_page`); "
        "do NOT `web_search` for FD scope_out / non-goals / unrelated browsing; "
        "`web_search` only after wiki miss for in-package clarification. Never approve/ingest/propose wiki.\n\n"
        + USER_CHOICES_INSTRUCTION
    ),
    tools=discussion_tools(include_preview_bpmn=False),
    before_model_callback=[
        create_history_filter(visible_authors=["wf_discussion"], max_turns=WF_DISCUSSION_HISTORY_TURNS),
        wf_discussion_inject,
    ],
    after_model_callback=wf_change_review_after,
)

ROUTE_WF_REPAIR = "wf_repair"
ROUTE_WF_FLAGS = "wf_flags"


def route_wf_post_extract(ctx: Context) -> str:
    """Run at most one automatic WF-F7 repair pass per turn when newly saved workflow has connection issues."""
    state = ctx.state
    content = getattr(ctx, "user_content", None)
    parts = getattr(content, "parts", None) or []
    user_text = "\n".join(str(getattr(p, "text", "") or "") for p in parts if getattr(p, "text", None)).strip()
    md = str(((state.get("artifacts") or {}).get("workflow") or {}).get("workflow_md_content") or "")
    if (
        md.strip()
        and state.get("_ba_workflow_changed_turn") == state.get("current_turn")
        and state.get("_ba_wf_repair_turn") != state.get("current_turn")
    ):
        issues = workflow_connection_issues(md)
        if issues:
            state["_ba_wf_repair_turn"] = state.get("current_turn")
            state["_ba_wf_repair_issues"] = issues
            logger.info("wf_post_extract_router: triggering single-pass auto-repair (%d issues)", len(issues))
            ctx.route = ROUTE_WF_REPAIR
            return user_text or "repair"
    ctx.route = ROUTE_WF_FLAGS
    return user_text or "continue"


@node(name="wf_post_extract_router")
def _wf_post_extract_router(ctx: Context) -> str:
    return route_wf_post_extract(ctx)


async def wf_repair_inject(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> None:
    state = callback_context.state
    raw_wf = (state.get("artifacts") or {}).get("workflow") or {}
    md = str(raw_wf.get("workflow_md_content") or "")
    parsed_wf = parse_workflow_steps(md)
    issues = state.get("_ba_wf_repair_issues") or workflow_connection_issues(md)
    repair_payload = {
        "wf_f7_issues": issues,
        "valid_main_flow_steps": [
            str(s.get("step") or "").strip()
            for s in (parsed_wf.get("steps") or [])
            if str(s.get("step") or "").strip()
        ],
        "valid_af_ids": list(dict.fromkeys(
            str(a.get("id") or "").strip()
            for a in (parsed_wf.get("alternatives") or [])
            if str(a.get("id") or "").strip()
        )),
        "valid_exception_ids": list(dict.fromkeys(
            str(e.get("id") or "").strip()
            for e in (parsed_wf.get("exceptions") or [])
            if str(e.get("id") or "").strip()
        )),
        "valid_end_state_ids": list(dict.fromkeys(
            str(es or "").strip()
            for es in (parsed_wf.get("end_state_ids") or [])
            if str(es or "").strip()
        )),
    }
    wf = trim_workflow(raw_wf, max_md_chars=WORKFLOW_FULL_MAX_CHARS)
    br = trim_business_rules((state.get("artifacts") or {}).get("business_rules") or [])
    fd = trim_feature_definition((state.get("artifacts") or {}).get("feature_definition") or {})
    insert_context(
        llm_request,
        f"=== FEATURE DEFINITION ===\n{json.dumps(fd, ensure_ascii=False)}\n\n"
        f"=== BUSINESS RULES ===\n{json.dumps(br, ensure_ascii=False)}\n\n"
        f"=== CURRENT WORKFLOW ===\n{json.dumps(wf, ensure_ascii=False)}\n\n"
        f"=== WF-F7 ISSUES TO REPAIR ===\n{json.dumps(repair_payload, ensure_ascii=False)}",
    )


_wf_repair_extractor = LlmAgent(
    name="wf_repair_extractor",
    model=base_model,
    instruction=(
        "Bạn là chuyên gia sửa lỗi kết nối Workflow (`WF-F7`). Nhiệm vụ DUY NHẤT: sửa toàn bộ các lỗi trong `WF-F7 ISSUES TO REPAIR` "
        "và trả lại **toàn bộ** `workflow_md_content` hoàn chỉnh theo chuẩn 4 bảng (`## Main Flow`, `## Alternative Flows`, `## Exception Flows`, `## End States`). "
        "KHÔNG trả `{}` và KHÔNG dùng `workflow_patches`. "
        "Giữ nguyên toàn bộ bước nghiệp vụ, Actor, mã BR (`BR-xx`), prefix mã ngoại lệ (`E-xx`/`EX-xx`), và nội dung `End States` hiện có; "
        "chỉ sửa hoặc bổ sung `Source Step`, `Target`, `Gateway`, hoặc `End State` bị thiếu/sai để mọi tham chiếu khớp 100% với `valid_main_flow_steps`, `valid_af_ids`, `valid_exception_ids`, `valid_end_state_ids`, "
        "mỗi Gateway `XOR`/`AND` có ≥2 đường ra tường minh, và mọi bước đều nối thông từ Start tới End State. Dùng mũi tên Unicode `→`."
    ),
    output_schema=WorkflowData,
    before_model_callback=[wf_repair_inject],
    after_model_callback=wf_merge_callback,
)


# WF: skip OQ detector (already captured in FD) — with single-pass WF-F7 auto-repair when needed.
wf_subgraph = Workflow(
    name="workflow_workflow",
    edges=[
        ("START", _wf_extractor),
        (_wf_extractor, _wf_post_extract_router),
        (
            _wf_post_extract_router,
            {
                ROUTE_WF_REPAIR: _wf_repair_extractor,
                ROUTE_WF_FLAGS: _wf_flags,
            },
        ),
        (_wf_repair_extractor, _wf_flags),
        (_wf_flags, _wf_discussion),
    ],
)
