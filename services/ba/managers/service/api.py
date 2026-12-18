"""FastAPI Router and endpoint handlers for API V1 Chat.

Routes:
- POST /{session_id}/message — Sync JSON response
- POST /{session_id}/stream  — SSE streaming response
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from google.genai import types

from agents.ba_agent.constants import (
    DEFAULT_SECTION,
    INTERNAL_START_TOKEN,
    SECTION_BUSINESS_RULES,
    SECTION_FEATURE_DEFINITION,
    SECTION_OPEN_QUESTIONS,
    SECTION_USE_CASES,
    SECTION_WORKFLOW,
    STATE_ACTIVE_SECTION,
    STATE_TICKET_TYPE,
    TIER1_SECTIONS,
)
from agents.ba_agent.open_questions import format_open_questions_reply
from managers.runner_context import APP_NAME, get_runner, get_session_service, sse_event
from managers.service.schema import AgentChatRequest, AgentChatResponse, ChatAction
from managers.control.session import load_control_state, persist_control_delta
from managers.control.status import is_chat_frozen, package_was_exported
from managers.service.state_helpers import (
    apply_request_to_session_state,
    build_section_status,
    build_state_update_payload,
    is_user_facing_author,
    persist_session_artifacts,
    request_state_delta,
)
from utils import logging

logger = logging()
INTERNAL_START_PROMPT = (
    "Read the user-provided feature brief and any injected approved Project Wiki or project-memory sources, "
    "then present a clear, structured suggestion/proposal for Feature Definition (Goal, Actors, Scope In, Scope Out, Screen Specs with screen list and in-feature navigation destinations, and Continuity if applicable) for the user to review. "
    "Do NOT assume or claim that these suggested fields have already been saved into CURRENT ARTIFACT DATA — ask the user to confirm (e.g. apply the proposal) or adjust them, and ask only focused questions for any unclear or missing details. "
    "Do not mention that no context was found and do not invent applicability."
)
INTERNAL_START_PROMPTS: dict[str, str] = {
    SECTION_FEATURE_DEFINITION: INTERNAL_START_PROMPT,
    SECTION_BUSINESS_RULES: (
        "Read the completed Feature Definition (Goal, Actors, Scope In, Scope Out, Continuity) and any injected approved Project Wiki or project-memory sources, "
        "then present a clear, structured initial proposal of Business Rules (at least 2 measurable condition -> outcome rules consistent with Scope In, noting the source when known) for the user to review. "
        "Do NOT assume or claim that these suggested rules have already been saved into BUSINESS RULES — ask the user to confirm (e.g. apply the proposal) or adjust them, and ask only focused questions for any unclear or missing policy details. "
        "Do not mention that no context was found and do not invent applicability."
    ),
    SECTION_WORKFLOW: (
        "Read the completed Feature Definition (Actors, Scope In, Continuity handoffs), Business Rules, and any injected approved Project Wiki or project-memory sources, "
        "then present a clear, structured initial proposal of the Workflow (Main Flow >= 3 steps covering Scope In using Feature Definition actors and referencing relevant Business Rules, plus suggested Alternative/Exception Flows and End States matching any continuity handoffs) for the user to review. "
        "Do NOT assume or claim that this suggested workflow has already been saved into CURRENT WORKFLOW — ask the user to confirm (e.g. apply the proposal) or adjust the steps and branches, and ask only focused questions for any unclear flow details. "
        "Do not mention that no context was found and do not invent applicability."
    ),
    SECTION_USE_CASES: (
        "Read the completed Feature Definition, Business Rules, Workflow, and any injected approved Project Wiki or project-memory sources, "
        "then present a clear, structured initial proposal of User Stories ('Là …, tôi muốn … để …') with Given/When/Then Acceptance Criteria covering the main Feature Definition actors and Scope In (and referencing relevant Business Rules) for the user to review. "
        "Do NOT assume or claim that these suggested stories have already been saved into USER STORIES — ask the user to confirm (e.g. apply the proposal) or adjust them, and ask only focused questions for any unclear acceptance details. "
        "Do not mention that no context was found and do not invent applicability."
    ),
}

INTERNAL_START_GUIDED_PROMPTS: dict[str, str] = {
    SECTION_FEATURE_DEFINITION: (
        "Read the user-provided feature brief and any injected approved Project Wiki or project-memory sources. "
        "Do NOT write a full Feature Definition draft yet and do NOT assume or claim anything has been saved into CURRENT ARTIFACT DATA. "
        "Instead, start a step-by-step guided interview: briefly acknowledge any context you see, then ask only 1-2 concise, focused questions to align on the first step — Goal and Actors (offering brief suggested options when helpful), and note that Scope In/Out, Screen Specs, and Continuity will follow next."
    ),
    SECTION_BUSINESS_RULES: (
        "Read the completed Feature Definition and any injected approved Project Wiki or project-memory sources. "
        "Do NOT list a full draft of Business Rules yet and do NOT assume or claim anything has been saved into BUSINESS RULES. "
        "Instead, start a step-by-step guided interview: ask only 1-2 concise, focused questions about the most important policy, validation, or constraint area (measurable condition -> outcome rules) to build the Business Rules step by step."
    ),
    SECTION_WORKFLOW: (
        "Read the completed Feature Definition, Business Rules, and any injected approved Project Wiki or project-memory sources. "
        "Do NOT write a full Workflow draft yet and do NOT assume or claim anything has been saved into CURRENT WORKFLOW. "
        "Instead, start a step-by-step guided interview: ask only 1-2 concise, focused questions to clarify the Main Flow first, noting that Alternative/Exception Flows and End States will follow once the Main Flow is aligned."
    ),
    SECTION_USE_CASES: (
        "Read the completed Feature Definition, Business Rules, Workflow, and any injected approved Project Wiki or project-memory sources. "
        "Do NOT write a full set of User Stories yet and do NOT assume or claim anything has been saved into USER STORIES. "
        "Instead, start a step-by-step guided interview: ask only 1-2 concise, focused questions to align on the highest-priority User Story ('Là …, tôi muốn … để …') and its key Acceptance Criteria before expanding to the remaining stories."
    ),
}


def _internal_start_message(active_section: str | None, mode: str = "proposal") -> str:
    """Build the hidden internal-start prompt for the given Tier-1 section and mode."""
    section_key = (active_section or DEFAULT_SECTION).strip() or DEFAULT_SECTION
    if mode == "guided":
        prompt = INTERNAL_START_GUIDED_PROMPTS.get(
            section_key, INTERNAL_START_GUIDED_PROMPTS[SECTION_FEATURE_DEFINITION]
        )
    else:
        prompt = INTERNAL_START_PROMPTS.get(section_key, INTERNAL_START_PROMPT)
    return f"{INTERNAL_START_TOKEN}\n{prompt}"

router = APIRouter(prefix="/api/v1/chat", tags=["Unify AI Agent - V1"])
TURN_TIMEOUT_SECONDS = 300
OQ_TURN_TIMEOUT_SECONDS = 900


def _progress_label_for_event(event) -> tuple[str, str] | None:
    """Map an ADK runner event (tool call or node author) to a concise Vietnamese progress label."""
    try:
        calls = event.get_function_calls() if hasattr(event, "get_function_calls") else None
    except Exception:  # noqa: BLE001
        calls = None
    if calls:
        for call in calls:
            name = str(getattr(call, "name", "") or "").lower()
            if "wiki" in name:
                return ("tool_wiki", "Đang tra cứu Project Wiki...")
            if "bpmn" in name:
                return ("tool_bpmn", "Đang dựng sơ đồ BPMN...")
            if "web_search" in name or "search" in name:
                return ("tool_search", "Đang tìm kiếm thông tin...")
            if name:
                return (f"tool_{name}", f"Đang chạy công cụ {name}...")

    author = str(getattr(event, "author", "") or "").lower()
    if not author or author == "user":
        return None
    if author.endswith("_extractor"):
        return ("extract", "Đang trích xuất & cập nhật nội dung...")
    if author.endswith("_flags_checker"):
        return ("flags", "Đang kiểm tra tính đầy đủ...")
    if "oq_asm" in author or "oq_artifact" in author:
        return ("oq", "Đang rà soát câu hỏi tồn đọng...")
    if author.endswith("_discussion"):
        return ("discuss", "Đang soạn phản hồi...")
    if "validation" in author or author.startswith("va_"):
        return ("validate", "Đang chạy kiểm tra tổng thể (Validate)...")
    return None


def _validate_chat_input(session_id: str, req: AgentChatRequest) -> None:
    """Validate request inputs before processing."""
    if not session_id or not session_id.strip():
        raise HTTPException(status_code=400, detail="session_id không được để trống")

    if not req.user_message or not req.user_message.strip():
        raise HTTPException(status_code=400, detail="user_message không được để trống")
    if req.internal_start and (req.active_section or DEFAULT_SECTION) not in TIER1_SECTIONS:
        raise HTTPException(status_code=400, detail="Internal start is only valid for Tier-1 BA sections")


async def _reject_if_chat_frozen(
    session_id: str,
    user_id: str,
    req: AgentChatRequest,
) -> None:
    """First Export freezes chat send. Validate (and later Export) may still refresh."""
    try:
        state = await load_control_state(session_id, user_id)
    except HTTPException as exc:
        if exc.status_code == 503:
            raise
        return
    if req.action == ChatAction.VALIDATE:
        return
    if (req.active_section or "").strip().lower() == "validation":
        return
    if is_chat_frozen(state.get("feature_status"), package_was_exported(state)):
        raise HTTPException(
            status_code=409,
            detail="Feature chat is frozen after Export. Validate and Export can still refresh against wiki.",
        )


async def _persist_latest_state(session_service, user_id: str, session_id: str) -> dict:
    """Reconcile completed ADK node state to BA package rows, even after failure."""
    updated = await session_service.get_session(
        app_name=APP_NAME,
        user_id=user_id,
        session_id=session_id,
    )
    state = updated.state if updated else {}
    from managers.control.bpmn import ensure_bpmn_artifact
    from managers.control.session import persist_control_delta
    from managers.control.status import is_readonly
    from managers.control.touchpoints import ensure_touchpoints_artifact

    if state and not is_readonly(state.get("feature_status")):
        if isinstance((state.get("artifacts") or {}).get("use_cases"), list):
            try:
                from agents.sub_graph.use_cases.merge import check_uc_flags_logic

                check_uc_flags_logic(SimpleNamespace(state=state))
            except Exception as e:  # noqa: BLE001
                logger.warning(f"Failed to reconcile use-case flags before persistence: {e}")
        artifacts = state.get("artifacts") or {}
        had_bpmn = bool((artifacts.get("bpmn_reference") or {}).get("bpmn_xml_content"))
        existing_tp = artifacts.get("ui_touchpoints")
        if isinstance(existing_tp, dict):
            existing_tp = existing_tp.get("ui_touchpoints") or []
        had_tp = bool(existing_tp)
        bpmn = ensure_bpmn_artifact(state)
        tps = ensure_touchpoints_artifact(state)
        if (bpmn and not had_bpmn) or (tps and not had_tp):
            try:
                await persist_control_delta(
                    session_id,
                    {"artifacts": state.get("artifacts") or {}},
                    user_id=user_id,
                )
            except Exception as e:  # noqa: BLE001
                logger.warning(f"Failed to persist Group 2 artifacts: {e}")
    persist_session_artifacts(state, session_id)
    return state


@router.post("/{session_id}/message", response_model=AgentChatResponse)
async def chat_message_sync(session_id: str, req: AgentChatRequest):
    """Send a message to the BA Agent graph and receive a single JSON response object."""

    _validate_chat_input(session_id, req)

    ticket_type = req.ticket_type.value
    user_id = req.user_id or "default-user"
    user_message = req.user_message

    runner = get_runner(ticket_type)
    await _reject_if_chat_frozen(session_id, user_id, req)
    session_service = get_session_service()

    session = await session_service.get_session(
        app_name=APP_NAME,
        user_id=user_id,
        session_id=session_id,
    )
    if not session:
        session = await session_service.create_session(
            app_name=APP_NAME,
            user_id=user_id,
            session_id=session_id,
            state={
                "session_id": session_id,
                STATE_TICKET_TYPE: ticket_type,
                STATE_ACTIVE_SECTION: DEFAULT_SECTION,
            },
        )
    else:
        session.state[STATE_TICKET_TYPE] = ticket_type
        session.state.setdefault(STATE_ACTIVE_SECTION, DEFAULT_SECTION)
        session.state.setdefault("session_id", session_id)

    apply_request_to_session_state(session.state, req)
    state_delta = request_state_delta(req)

    content = types.Content(
        role="user",
        parts=[types.Part.from_text(text=(_internal_start_message(req.active_section, req.internal_start_mode) if req.internal_start else user_message))],
    )

    agent_text = ""
    state: dict = {}
    try:
        turn_timeout = (
            OQ_TURN_TIMEOUT_SECONDS
            if req.active_section == SECTION_OPEN_QUESTIONS
            else TURN_TIMEOUT_SECONDS
        )
        async with asyncio.timeout(turn_timeout):
            async for event in runner.run_async(
                user_id=user_id,
                session_id=session_id,
                new_message=content,
                state_delta=state_delta or None,
            ):
                if (
                    event.content
                    and event.content.parts
                    and is_user_facing_author(getattr(event, "author", None))
                ):
                    agent_text = "\n\n".join(
                        p.text for p in event.content.parts if p.text
                    )

    except TimeoutError:
        logger.error(f"V1 Sync Agent graph exceeded {turn_timeout}s")
        raise HTTPException(status_code=504, detail="BA workflow timed out")
    except Exception as e:  # noqa: BLE001
        logger.error(f"V1 Sync Agent graph pipeline error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        try:
            state = await asyncio.shield(
                _persist_latest_state(session_service, user_id, session_id)
            )
        except Exception as e:  # noqa: BLE001
            logger.warning(f"Failed to persist session artifacts: {e}")

    section_status, extra_data = build_section_status(state)
    if not agent_text:
        last = state.get("last_validation") or state.get("_va_result") or {}
        agent_text = str(last.get("agent_response") or "")

    return AgentChatResponse(
        session_id=session_id,
        user_id=user_id,
        ticket_type=req.ticket_type,
        agent_response=agent_text,
        section_status=section_status,
        extra_data=extra_data,
    )


@router.post("/{session_id}/stream")
async def chat_message_stream(session_id: str, req: AgentChatRequest):
    """Send a message to the BA Agent graph and stream response events via SSE."""
    _validate_chat_input(session_id, req)

    user_id = req.user_id or "default-user"
    runner = get_runner(req.ticket_type.value)
    await _reject_if_chat_frozen(session_id, user_id, req)
    session_service = get_session_service()

    session = await session_service.get_session(
        app_name=APP_NAME,
        user_id=user_id,
        session_id=session_id,
    )
    if not session:
        session = await session_service.create_session(
            app_name=APP_NAME,
            user_id=user_id,
            session_id=session_id,
            state={
                "session_id": session_id,
                STATE_TICKET_TYPE: req.ticket_type.value,
                STATE_ACTIVE_SECTION: DEFAULT_SECTION,
            },
        )
    else:
        session.state[STATE_TICKET_TYPE] = req.ticket_type.value
        session.state.setdefault(STATE_ACTIVE_SECTION, DEFAULT_SECTION)
        session.state.setdefault("session_id", session_id)

    apply_request_to_session_state(session.state, req)
    state_delta = request_state_delta(req)
    active_section_key = (req.active_section or DEFAULT_SECTION).strip() or DEFAULT_SECTION
    active_started_at = datetime.now(timezone.utc).isoformat()
    start_delta: dict = {
        "_chat_last_error": None,
        "_chat_active_turn": {
            "section": active_section_key,
            "started_at": active_started_at,
        },
    }
    if req.active_section == SECTION_OPEN_QUESTIONS:
        expected_turn = int(session.state.get("current_turn", 0)) + 1
        # Persist before returning the stream so history polling knows this turn
        # is active and does not synthesize a premature completion message.
        start_delta["_oq_stream_active_turn"] = expected_turn
        start_delta["_oq_stream_completed_turn"] = None
    await persist_control_delta(session_id, start_delta, user_id=user_id)

    content = types.Content(
        role="user",
        parts=[types.Part.from_text(text=(_internal_start_message(req.active_section, req.internal_start_mode) if req.internal_start else req.user_message))],
    )

    async def event_generator():
        state: dict = {}
        error_message: str | None = None
        cancelled = False
        emitted_text = False
        stream_ended = False
        last_progress_label: str | None = "Đang phân tích yêu cầu..."
        yield sse_event("chat.progress", {"stage": "start", "label": last_progress_label})
        try:
            turn_timeout = (
                OQ_TURN_TIMEOUT_SECONDS
                if req.active_section == SECTION_OPEN_QUESTIONS
                else TURN_TIMEOUT_SECONDS
            )
            async with asyncio.timeout(turn_timeout):
                async for event in runner.run_async(
                    user_id=user_id,
                    session_id=session_id,
                    new_message=content,
                    state_delta=state_delta or None,
                ):
                    progress = _progress_label_for_event(event)
                    if progress and progress[1] != last_progress_label:
                        last_progress_label = progress[1]
                        yield sse_event(
                            "chat.progress",
                            {"stage": progress[0], "label": progress[1]},
                        )
                    if (
                        event.content
                        and event.content.parts
                        and is_user_facing_author(getattr(event, "author", None))
                    ):
                        for part in event.content.parts:
                            if part.text:
                                emitted_text = True
                                yield sse_event(
                                    "chat.message",
                                    {"sender": "agent", "text": part.text},
                                )
            stream_ended = True
        except TimeoutError:
            error_message = f"BA workflow exceeded {turn_timeout} seconds"
            stream_ended = True
            logger.error("V1 Stream Agent graph timed out")
        except asyncio.CancelledError:
            logger.warning("V1 Stream client disconnected; preserving partial state")
            cancelled = True
            stream_ended = True
            raise
        except Exception as e:  # noqa: BLE001
            error_message = str(e)
            stream_ended = True
            logger.error(f"V1 Stream Agent graph pipeline error: {e}")
        finally:
            try:
                state = await asyncio.shield(
                    _persist_latest_state(session_service, user_id, session_id)
                )
                if req.active_section == SECTION_OPEN_QUESTIONS and stream_ended:
                    state = await persist_control_delta(
                        session_id,
                        {
                            "_oq_stream_completed_turn": state.get("current_turn"),
                            "_oq_stream_active_turn": None,
                        },
                        user_id=user_id,
                    )
                if error_message and req.active_section == SECTION_OPEN_QUESTIONS:
                    questions = list(state.get("open_questions") or [])
                    current_oq_id = str(state.get("_oq_sync_current_id") or "").upper()
                    for question in questions:
                        if (
                            str(question.get("id") or "").upper() == current_oq_id
                            and current_oq_id
                            and question.get("status") == "resolved"
                            and question.get("sync_status") == "pending"
                        ):
                            question["sync_status"] = "failed"
                    pending_ids = [
                        str(question.get("id") or "OQ")
                        for question in questions
                        if question.get("status") == "resolved"
                        and question.get("sync_status") in {"pending", "failed"}
                    ]
                    if pending_ids:
                        state["open_questions"] = questions
                        prior_result = state.get("_oq_sync_result") or {}
                        if prior_result.get("turn") != state.get("current_turn"):
                            prior_result = {}
                        errors = list(prior_result.get("errors") or [])
                        if error_message not in errors:
                            errors.append(error_message)
                        state["_oq_sync_result"] = {
                            "turn": state.get("current_turn"),
                            "pending_oq_ids": pending_ids,
                            "errors": errors,
                            "updated_artifacts": list(prior_result.get("updated_artifacts") or []),
                            "review": prior_result.get("review") or state.get("_ba_change_review") or {},
                        }
                        try:
                            state = await persist_control_delta(
                                session_id,
                                {
                                    "open_questions": questions,
                                    "_oq_sync_queue": state.get("_oq_sync_queue") or [],
                                    "_oq_sync_result": state["_oq_sync_result"],
                                },
                                user_id=user_id,
                            )
                        except Exception as persist_error:  # noqa: BLE001
                            logger.warning(
                                f"Failed to persist OQ sync failure state: {persist_error}"
                            )
                finish_delta: dict = {"_chat_active_turn": None}
                if error_message:
                    finish_delta["_chat_last_error"] = {
                        "section": active_section_key,
                        "message": str(error_message)[:500],
                        "cancelled": False,
                        "turn": state.get("current_turn"),
                    }
                elif cancelled and not emitted_text:
                    finish_delta["_chat_last_error"] = {
                        "section": active_section_key,
                        "message": "Lượt chat đã dừng hoặc mất kết nối.",
                        "cancelled": True,
                        "turn": state.get("current_turn"),
                    }
                state = await asyncio.shield(
                    persist_control_delta(
                        session_id,
                        finish_delta,
                        user_id=user_id,
                    )
                )
            except Exception as e:  # noqa: BLE001
                logger.warning(f"Failed to persist session artifacts: {e}")

        if not emitted_text:
            if req.active_section == SECTION_OPEN_QUESTIONS:
                report = format_open_questions_reply(state or {})
            else:
                last = (state or {}).get("last_validation") or (state or {}).get("_va_result") or {}
                report = str(last.get("agent_response") or "")
            if report:
                yield sse_event("chat.message", {"sender": "agent", "text": report})
            else:
                logger.warning(
                    f"V1 Stream completed without a user-facing reply: "
                    f"session={session_id} section={req.active_section}"
                )
        if state:
            yield sse_event("state.update", build_state_update_payload(state))
        if error_message:
            yield sse_event("chat.error", {"error": error_message})
        else:
            yield sse_event("chat.done", {})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
