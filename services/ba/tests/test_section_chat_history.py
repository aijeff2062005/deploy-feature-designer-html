from __future__ import annotations

import asyncio
from types import SimpleNamespace

from agents.ba_agent.constants import (
    AUTHOR_BA_LOCKED,
    AUTHOR_BA_NOT_READY,
    AUTHOR_WF_DISCUSSION,
    SECTION_BUSINESS_RULES,
    SECTION_WORKFLOW,
    STATE_ACTIVE_SECTION,
)
from managers.service import features


def _event(author=None, text=None, *, role="model", state_delta=None):
    content = None
    if text is not None:
        content = SimpleNamespace(
            role=role,
            parts=[SimpleNamespace(text=text)],
        )
    return SimpleNamespace(
        author=author,
        content=content,
        actions=SimpleNamespace(state_delta=state_delta or {}),
    )


class _SessionService:
    def __init__(self, session):
        self.session = session

    async def get_session(self, **_kwargs):
        return self.session


def test_history_is_scoped_to_turn_section_and_keeps_gate_replies(monkeypatch):
    events = [
        _event(state_delta={STATE_ACTIVE_SECTION: SECTION_BUSINESS_RULES}),
        _event(text="Add password rule", role="user"),
        _event(AUTHOR_BA_NOT_READY, "Please clarify the rule"),
        _event(state_delta={STATE_ACTIVE_SECTION: SECTION_WORKFLOW}),
        _event(text="Describe the workflow", role="user"),
        _event(AUTHOR_WF_DISCUSSION, "Workflow response"),
    ]
    session = SimpleNamespace(
        state={STATE_ACTIVE_SECTION: SECTION_WORKFLOW},
        events=events,
    )
    monkeypatch.setattr(features, "get_session_service", lambda: _SessionService(session))

    business_rules = asyncio.run(features.get_chat_history("session", section=SECTION_BUSINESS_RULES))
    workflow = asyncio.run(features.get_chat_history("session", section=SECTION_WORKFLOW))

    assert [(m.sender, m.text) for m in business_rules.messages] == [
        ("user", "Add password rule"),
        ("agent", "Please clarify the rule"),
    ]
    assert [(m.sender, m.text) for m in workflow.messages] == [
        ("user", "Describe the workflow"),
        ("agent", "Workflow response"),
    ]


def test_locked_reply_is_kept_for_the_turn_active_section(monkeypatch):
    session = SimpleNamespace(
        state={STATE_ACTIVE_SECTION: SECTION_BUSINESS_RULES},
        events=[
            _event(state_delta={STATE_ACTIVE_SECTION: SECTION_BUSINESS_RULES}),
            _event(text="Go to business rules", role="user"),
            _event(AUTHOR_BA_LOCKED, "This section is locked"),
        ],
    )
    monkeypatch.setattr(features, "get_session_service", lambda: _SessionService(session))

    history = asyncio.run(features.get_chat_history("session", section=SECTION_BUSINESS_RULES))

    assert [(m.sender, m.text) for m in history.messages] == [
        ("user", "Go to business rules"),
        ("agent", "This section is locked"),
    ]


def test_validation_turns_stay_visible_in_origin_section_and_validation_tab(monkeypatch):
    from agents.ba_agent.constants import SECTION_USE_CASES, SECTION_VALIDATION, VA_CHAT_AUTHORS

    va_author = next(iter(VA_CHAT_AUTHORS))
    session = SimpleNamespace(
        state={STATE_ACTIVE_SECTION: SECTION_USE_CASES},
        events=[
            _event(state_delta={STATE_ACTIVE_SECTION: SECTION_USE_CASES}),
            _event(text="[VALIDATE] Validate BA package", role="user"),
            _event(va_author, "Kết quả Validate: ĐẠT"),
        ],
    )
    monkeypatch.setattr(features, "get_session_service", lambda: _SessionService(session))

    uc_hist = asyncio.run(features.get_chat_history("session", section=SECTION_USE_CASES))
    va_hist = asyncio.run(features.get_chat_history("session", section=SECTION_VALIDATION))

    expected = [
        ("user", "[VALIDATE] Validate BA package"),
        ("agent", "Kết quả Validate: ĐẠT"),
    ]
    assert [(m.sender, m.text) for m in uc_hist.messages] == expected
    assert [(m.sender, m.text) for m in va_hist.messages] == expected
