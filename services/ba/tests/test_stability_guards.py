"""Regression tests for BA stability guards (use cases, workflow sanitizer, BPMN parser)."""

from __future__ import annotations

from types import SimpleNamespace

from agents.sub_graph.use_cases.merge import check_uc_flags_logic, merge_use_cases
from agents.sub_graph.use_cases.schemas import AcceptanceCriterion, UseCaseItem, UseCasesData
from agents.sub_graph.workflow.agent import _sanitize_workflow_markdown
from managers.control.bpmn import parse_workflow_steps


def test_merge_use_cases_drops_obsolete_split_parent() -> None:
    current = [
        {
            "id": "US-03",
            "actor_id": "ACT-GUEST",
            "statement": "Là một ACT-GUEST, tôi muốn đăng ký và đăng xuất.",
            "rule_ids": [],
            "bpmn_node_ids": [],
            "acceptance_criteria": [{"id": "AC-01", "given": "G", "when": "W", "then": "T"}],
        }
    ]
    delta = UseCasesData(
        use_cases=[
            UseCaseItem(
                id="US-03a",
                actor_id="ACT-GUEST",
                statement="Là một ACT-GUEST, tôi muốn đăng ký để dùng dịch vụ.",
                acceptance_criteria=[AcceptanceCriterion(id="AC-01", given="G", when="W", then="T")],
            ),
            UseCaseItem(
                id="US-03b",
                actor_id="ACT-GUEST",
                statement="Là một ACT-GUEST, tôi muốn đăng xuất để bảo mật.",
                acceptance_criteria=[AcceptanceCriterion(id="AC-01", given="G", when="W", then="T")],
            ),
        ]
    )
    merged, _ = merge_use_cases(current, delta)
    ids = [c["id"] for c in merged]
    assert "US-03" not in ids
    assert ids == ["US-03a", "US-03b"]


def test_uc_flags_accepts_nham_and_system_actor_in_ac() -> None:
    ctx = SimpleNamespace(
        state={
            "artifacts": {
                "feature_definition": {"actors": ["ACT-GUEST: Guest", "ACT-AUTH-SYSTEM: System"]},
                "business_rules": [{"id": "BR-01"}],
                "use_cases": [
                    {
                        "id": "US-01",
                        "actor_id": "ACT-GUEST",
                        "statement": "Là một ACT-GUEST, tôi muốn đăng nhập nhằm truy cập hệ thống.",
                        "rule_ids": ["BR-01"],
                        "acceptance_criteria": [
                            {
                                "id": "AC-01",
                                "given": "ACT-GUEST mở màn hình",
                                "when": "ACT-AUTH-SYSTEM xác thực",
                                "then": "Đăng nhập thành công",
                            }
                        ],
                    }
                ],
            },
            "flags": {"uc": {}},
        }
    )
    flags = check_uc_flags_logic(ctx)
    assert flags["UC-F2"]["status"] == "PASS"
    assert flags["UC-F6"]["status"] == "PASS"


def test_workflow_sanitizer_and_bpmn_fallback() -> None:
    raw = (
        "=== FEATURE DEFINITION ===\n"
        '{"goal":"leaked"}\n\n'
        "### WF-F6: Quy trình chính\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "| :--- | :--- | :--- | :--- | :--- |\n"
        "| **Step 1** | `ACT-USER` | Mở màn hình | `BR-01` | `None` |\n"
        "| **Step 2** | `ACT-SYS` | Xử lý | `BR-01` | `None -> ES-01` |\n"
    )
    cleaned = _sanitize_workflow_markdown(raw)
    assert "=== FEATURE DEFINITION ===" not in cleaned
    assert "## Main Flow" in cleaned
    steps = parse_workflow_steps(cleaned)
    assert len(steps) >= 2


def test_wf_merge_prefers_full_content_over_partial_heading_patch() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_merge_callback

    prev_md = (
        "## Main Flow\n\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "| :--- | :--- | :--- | :--- | :--- |\n"
        "| **Step 1** | `ACT-GUEST` | Open login | `BR-01` | `None` |\n"
        "| **Step 2** | `ACT-GUEST` | Click login | `BR-01` | `None` |\n"
        "| **Step 3** | `ACT-SYS` | Verify | `BR-01` | `None -> ES-01` |\n\n"
        "### 2. Alternative Flows (Old)\n\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "| :--- | :--- | :--- | :--- | :--- |\n"
        "| `AF-01` | `ACT-GUEST` | Register | `BR-02` | `None` |\n"
    )
    full_md = prev_md.replace("### 2. Alternative Flows (Old)", "### 2. Alternative Flows (New)") + (
        "| `AF-10` | `ACT-SYS` | Redirect on expiry | `BR-VELO-AUTH-002` | `None` |\n"
    )
    payload = (
        '{"workflow_md_content": '
        + __import__("json").dumps(full_md)
        + ', "workflow_patches": [{"find": "### 2. Alternative Flows (Old)", '
        '"replace": "### 2. Alternative Flows (New)", '
        '"append_to_section": "### 2. Alternative Flows (New)\\n| `AF-10` | `ACT-SYS` | Redirect on expiry | `BR-VELO-AUTH-002` | `None` |"}]}'
    )
    ctx = SimpleNamespace(
        state={
            "current_turn": 5,
            "artifacts": {"workflow": {"workflow_md_content": prev_md}},
            "sections_status": {"workflow": "completed"},
        }
    )
    resp = SimpleNamespace(content=types.Content(role="model", parts=[types.Part(text=payload)]))
    asyncio.run(wf_merge_callback(ctx, resp))
    saved = ctx.state["artifacts"]["workflow"]["workflow_md_content"]
    assert "BR-VELO-AUTH-002" in saved
    assert "`AF-10`" in saved


def test_merge_business_rules_removes_ids() -> None:
    from agents.sub_graph.business_rules.merge import merge_business_rules
    from agents.sub_graph.business_rules.schemas import BusinessRuleItem, BusinessRulesData

    current = [
        {"id": "BR-01", "statement": "Keep me", "source": "PO"},
        {"id": "BR-VELO-AUTH-002", "statement": "Delete me", "source": "PO"},
        {"id": "BR-VELO-AUTH-003", "statement": "Delete me too", "source": "PO"},
    ]
    delta = BusinessRulesData(
        business_rules=[BusinessRuleItem(id="BR-04", statement="New rule", source="System")],
        remove_ids=["br-velo-auth-002", "BR-VELO-AUTH-003"],
    )
    merged = merge_business_rules(current, delta)
    ids = [r["id"] for r in merged]
    assert ids == ["BR-01", "BR-04"]


def test_wf_merge_preserves_active_br_refs_on_rewrite() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_merge_callback

    prev_md = (
        "## Main Flow\n\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "| :--- | :--- | :--- | :--- | :--- |\n"
        "| **Step 1** | `ACT-GUEST` | Open login | `BR-01` | `None` |\n"
        "| **Step 2** | `ACT-GUEST` | Click login | `BR-01` | `None` |\n"
        "| **Step 3** | `ACT-SYS` | Verify | `BR-01` | `None -> ES-01` |\n\n"
        "### 2. Alternative Flows\n\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "| :--- | :--- | :--- | :--- | :--- |\n"
        "| `AF-10` | `ACT-SYS` | Redirect on expiry | `BR-VELO-AUTH-002` | `None` |\n"
        "| `AF-11` | `ACT-SYS` | Restore context | `BR-VELO-AUTH-003` | `None` |\n"
    )
    truncated_md = prev_md.replace(
        "| `AF-11` | `ACT-SYS` | Restore context | `BR-VELO-AUTH-003` | `None` |\n", ""
    )
    payload = '{"workflow_md_content": ' + __import__("json").dumps(truncated_md) + "}"
    ctx = SimpleNamespace(
        state={
            "current_turn": 6,
            "artifacts": {
                "business_rules": [
                    {"id": "BR-01"},
                    {"id": "BR-VELO-AUTH-002"},
                    {"id": "BR-VELO-AUTH-003"},
                ],
                "workflow": {"workflow_md_content": prev_md},
            },
            "sections_status": {"workflow": "completed"},
        }
    )
    resp = SimpleNamespace(content=types.Content(role="model", parts=[types.Part(text=payload)]))
    asyncio.run(wf_merge_callback(ctx, resp))
    saved = ctx.state["artifacts"]["workflow"]["workflow_md_content"]
    assert "BR-VELO-AUTH-002" in saved
    assert "BR-VELO-AUTH-003" in saved


def test_wf_extractor_inject_does_not_short_circuit_duplicate_handoffs() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_extractor_inject

    md = (
        "## Main Flow\n\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "| :--- | :--- | :--- | :--- | :--- |\n"
        "| **Step 1** | `ACT-GUEST` | Open | `BR-01` | `None` |\n"
        "| **Step 2** | `ACT-GUEST` | Click | `BR-01` | `None` |\n"
        "| **Step 3** | `ACT-SYS` | Finish | `BR-01` | `None -> ES-01` |\n\n"
        "## End States\n\n"
        "| ID | Description | Branch Condition |\n"
        "| :--- | :--- | :--- |\n"
        "| **`ES-01`** | Checked In | Branch 1 |\n"
        "| **`ES-04`** | Cancelled | Branch 2 |\n"
    )
    ctx = SimpleNamespace(
        state={
            "current_turn": 2,
            "artifacts": {
                "feature_definition": {
                    "continuity": {
                        "has_successor": True,
                        "handoffs": [
                            {"exit_state_id": "SEC-01-EXIT-01", "workflow_end_state_id": "ES-01"},
                            {"exit_state_id": "SEC-01-EXIT-01", "workflow_end_state_id": "ES-01"},
                        ],
                    }
                },
                "workflow": {},
            },
            "sections_status": {"workflow": "in_progress"},
        }
    )
    req = SimpleNamespace(
        contents=[types.Content(role="user", parts=[types.Part(text=md)])],
        config=types.GenerateContentConfig(),
    )
    result = asyncio.run(wf_extractor_inject(ctx, req))
    assert result is None
    assert "ES-04" in ctx.state["artifacts"]["workflow"]["workflow_md_content"]


def test_build_validation_report_omits_optional_warnings() -> None:
    from agents.sub_graph.validation_agent.logic import build_validation_report

    warnings = [
        {"name": "Actor completeness", "detail": "Actor ACT-SYS chưa có Use Case nào"},
        {"name": "Wiki coverage gap", "detail": "Wiki im lặng về User Story US-01"},
        {"name": "Open Question tham khảo", "detail": "OQ-001: chưa được trả lời."},
    ]
    passed_checks = [{"check_id": "V-02", "name": "Actor check"}]

    passed_report = build_validation_report(
        state={"feature_title": "Test Feature", "artifacts": {}},
        failed=[],
        warnings=warnings,
        evidence=[],
        passed_checks=passed_checks,
    )
    assert "Warnings (optional" not in passed_report["agent_response"]
    assert "Actor completeness" not in passed_report["agent_response"]
    assert "Wiki coverage gap" not in passed_report["agent_response"]
    assert "Open Question tham khảo" not in passed_report["agent_response"]
    assert "Passed checks:" in passed_report["agent_response"]

    failed_report = build_validation_report(
        state={"feature_title": "Test Feature", "artifacts": {}},
        failed=[{"check_id": "V-01", "name": "Missing flow", "detail": "Flow empty"}],
        warnings=warnings,
        evidence=[],
        passed_checks=passed_checks,
    )
    assert "**Warnings:**" not in failed_report["agent_response"]
    assert "Actor completeness" not in failed_report["agent_response"]
    assert "Missing flow" in failed_report["agent_response"]


def test_wf_change_review_after_preserves_prose_and_choices_on_wf_f7_fail() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_change_review_after

    ctx = SimpleNamespace(
        state={
            "current_turn": 3,
            "_ba_change_review": {
                "edited_section": "workflow",
                "turn": 3,
                "failed_checks": [
                    {
                        "check_id": "WF-F7",
                        "name": "Workflow BPMN connections",
                        "detail": "Step 4 references missing AF-11. AF-01 has no explicit source Step.",
                    }
                ],
            },
            "flags": {
                "wf": {
                    "WF-F7": {
                        "status": "FAIL",
                        "detail": "Step 4 references missing AF-11. AF-01 has no explicit source Step.",
                    }
                }
            },
        }
    )
    original_prose = "Tôi đã cập nhật xong các bước xử lý chính cho workflow."
    resp = SimpleNamespace(
        content=types.Content(role="model", parts=[types.Part(text=original_prose)])
    )

    asyncio.run(wf_change_review_after(ctx, resp))
    out = resp.content.parts[0].text
    assert original_prose in out
    assert "Kết quả kiểm tra Workflow:" in out
    assert "AF-01 chưa có Source Step" in out
    assert "Step 4 đang trỏ tới AF-11 không tồn tại" in out
    assert "Lưu ý lỗi kết nối Workflow" not in out
    assert out.rstrip().endswith("-->")
    assert "<!-- AGENT_CHOICES_JSON:" in out


def test_wf_change_review_after_strips_parroted_english_wf_f7_dump() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_change_review_after

    ctx = SimpleNamespace(
        state={
            "current_turn": 4,
            "flags": {
                "wf": {
                    "WF-F7": {
                        "status": "FAIL",
                        "detail": "AF-01 has no explicit source Step.",
                    }
                }
            },
        }
    )
    parroted = (
        "Workflow đã lưu còn lỗi kết nối, chưa thể hoàn tất hoặc sinh BPMN.\n\n"
        "AF-01 has no explicit source Step."
    )
    resp = SimpleNamespace(
        content=types.Content(role="model", parts=[types.Part(text=parroted)])
    )

    asyncio.run(wf_change_review_after(ctx, resp))
    out = resp.content.parts[0].text
    assert "has no explicit source Step" not in out
    assert "AF-01 chưa có Source Step" in out
    assert "<!-- AGENT_CHOICES_JSON:" in out
