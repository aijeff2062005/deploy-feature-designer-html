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


def test_ensure_confirmation_choice_card_catches_artifact_confirmation_questions() -> None:
    from agents.sub_graph.shared.choices_prompt import ensure_confirmation_choice_card

    msg = (
        "Tôi đã rà soát lại các bước và actor.\n\n"
        "Bạn có muốn tôi lưu ngay bản cập nhật WORKFLOW ở trên và cập nhật FEATURE DEFINITION để nhất quán Actor không?"
    )
    out = ensure_confirmation_choice_card(msg)
    assert "<!-- AGENT_CHOICES_JSON:" in out
    assert "Đồng ý: Lưu ngay bản cập nhật WORKFLOW ở trên và cập nhật FEATURE DEFINITION để nhất quán Actor" in out
    assert "Chưa áp dụng" in out

    # Forbidden topics must NOT get an auto choice card
    for forbidden in (
        "Bạn có muốn chốt OQ-001 không?",
        "Bạn có muốn chạy Validate ngay không?",
        "Bạn có muốn Export tài liệu không?",
        "Bạn có muốn tiếp tục không?",
    ):
        assert ensure_confirmation_choice_card(forbidden) == forbidden

    # Existing choice tag must not be duplicated
    already = msg + '\n\n<!-- AGENT_CHOICES_JSON:{"question":"Q","multi":false,"options":[{"label":"A","value":"A"},{"label":"B","value":"B"}]} -->'
    assert ensure_confirmation_choice_card(already) == already


def test_wf_discussion_inject_ignores_stale_package_review_from_earlier_turn() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_discussion_inject

    ctx = SimpleNamespace(
        state={
            "current_turn": 17,
            "artifacts": {"workflow": {"workflow_md_content": "## Main Flow\n"}, "feature_definition": {}, "business_rules": []},
            "flags": {"wf": {"WF-F7": {"status": "PASS", "detail": None}}},
            "_ba_change_review": {
                "edited_section": "workflow",
                "turn": 16,
                "failed_checks": [{"check_id": "WF-F7", "detail": "STALE_ERROR_FROM_TURN_16"}],
            },
        }
    )
    req = SimpleNamespace(
        contents=[types.Content(role="user", parts=[types.Part(text="ok")])],
        config=types.GenerateContentConfig(),
    )
    asyncio.run(wf_discussion_inject(ctx, req))
    injected_text = "\n".join(p.text for c in req.contents for p in (c.parts or []) if p.text)
    assert "STALE_ERROR_FROM_TURN_16" not in injected_text


def test_wf_change_review_after_replaces_hallucinated_wf_f7_when_pass() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_change_review_after

    ctx = SimpleNamespace(
        state={
            "current_turn": 18,
            "flags": {"wf": {"WF-F7": {"status": "PASS", "detail": None}}},
            "_ba_change_review": {
                "edited_section": "workflow",
                "turn": 16,
                "failed_checks": [{"check_id": "WF-F7", "detail": "AF-01 has no explicit source Step."}],
            },
        }
    )
    hallucinated = (
        "**Kết quả kiểm tra Workflow:**\n"
        "Còn các lỗi bắt buộc cần xử lý trước khi hoàn tất/Validate:\n"
        "- **WF-F7 Kết nối luồng BPMN (chưa thể sinh BPMN):**\n"
        "  - AF-01 has no explicit source Step."
    )
    resp = SimpleNamespace(
        content=types.Content(role="model", parts=[types.Part(text=hallucinated)])
    )
    asyncio.run(wf_change_review_after(ctx, resp))
    out = resp.content.parts[0].text
    assert "has no explicit source Step" not in out
    assert "SEC-04 (User Stories)" in out


def test_ensure_confirmation_choice_card_strips_forbidden_llm_emitted_choices() -> None:
    from agents.sub_graph.shared.choices_prompt import ensure_confirmation_choice_card

    validate_msg = (
        "SEC-04 đã hoàn thành.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"question":"Bạn có muốn tôi chạy Validate toàn bộ SEC-04 để xác nhận không còn lỗi nào không?","multi":false,"options":[{"label":"Phương án 1: Có, chạy Validate toàn bộ SEC-04","value":"Chạy Validate toàn bộ SEC-04","recommended":true},{"label":"Phương án 2: Không, chuyển sang section tiếp theo","value":"Chuyển sang section tiếp theo"}]} -->'
    )
    cleaned_validate = ensure_confirmation_choice_card(validate_msg)
    assert "<!-- AGENT_CHOICES_JSON:" not in cleaned_validate
    assert "SEC-04 đã hoàn thành." in cleaned_validate

    oq_msg = (
        "Mình ghi nhận thêm câu hỏi.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"question":"Chốt OQ-001 như thế nào?","multi":false,"options":[{"label":"Phương án 1: Cách A","value":"Chọn cách A"},{"label":"Phương án 2: Cách B","value":"Chọn cách B"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" not in ensure_confirmation_choice_card(oq_msg)

    valid_msg = (
        "Chọn quy tắc khóa.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"question":"Khóa tài khoản bao lâu sau 5 lần sai?","multi":false,"options":[{"label":"Phương án 1: Khóa 15 phút","value":"Khóa tài khoản 15 phút sau 5 lần nhập sai mật khẩu.","recommended":true},{"label":"Phương án 2: Khóa 30 phút","value":"Khóa tài khoản 30 phút sau 5 lần nhập sai mật khẩu."}]} -->'
    )
    assert ensure_confirmation_choice_card(valid_msg) == valid_msg


def test_sanitize_agent_choice_cards_read_time_filter() -> None:
    from agents.sub_graph.shared.choices_prompt import sanitize_agent_choice_cards

    plain_question = "Bạn có muốn tôi lưu ngay bản cập nhật này không?"
    assert sanitize_agent_choice_cards(plain_question) == plain_question

    stale_validate = (
        "Đã xong.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"question":"Bạn có muốn chạy Validate ngay không?","multi":false,"options":[{"label":"Có","value":"Chạy Validate"},{"label":"Không","value":"Bỏ qua"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" not in sanitize_agent_choice_cards(stale_validate)

    valid_card = (
        "Chọn cách xử lý.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"question":"Hết hạn OTP xử lý thế nào?","multi":false,"options":[{"label":"Gửi lại OTP mới","value":"Cho phép gửi lại OTP mới sau 60 giây."},{"label":"Khóa tạm thời","value":"Khóa yêu cầu OTP 15 phút."}]} -->'
    )
    assert sanitize_agent_choice_cards(valid_card) == valid_card


def test_canonicalize_actor_preserves_short_id_and_bounds_slug() -> None:
    from managers.artifact.artifact_manager import canonicalize_actor

    assert canonicalize_actor("Cư dân (ACT-RESIDENT)") == "ACT-RESIDENT: Cư dân"
    assert (
        canonicalize_actor("ACT-RESIDENT: Cư dân sinh sống tại khu đô thị")
        == "ACT-RESIDENT: Cư dân sinh sống tại khu đô thị"
    )
    long_desc = canonicalize_actor("Cư dân sinh sống tại khu đô thị sử dụng ứng dụng UrbanLife")
    id_part = long_desc.split(":", 1)[0]
    assert id_part.startswith("ACT-")
    assert len(id_part) <= 28


def test_choice_card_state_completion_and_schema_scope_gates() -> None:
    from agents.sub_graph.shared.choices_prompt import sanitize_agent_choice_cards

    # Rule 1: Completed section hides untyped / clarify_field cards (e.g. "tiếp tục sang phần tiếp theo")
    next_sec_card = (
        "Xong rồi.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","question":"Bạn có muốn tiếp tục sang phần tiếp theo (User Stories/Workflow) không?","multi":false,"options":[{"label":"Phương án 1: Tạo User Stories","value":"Tạo User Stories"},{"label":"Phương án 2: Vẽ Workflow","value":"Vẽ Workflow"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" not in sanitize_agent_choice_cards(
        next_sec_card, active_section="business_rules", section_completed=True
    )

    # Confirm update IS allowed even when section is completed
    confirm_card = (
        "Mình đã chuẩn bị bản cập nhật.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"business_rules","question":"Lưu bản cập nhật?","multi":false,"options":[{"label":"Đồng ý: Lưu ngay","value":"Lưu ngay"},{"label":"Chưa lưu","value":"Chưa lưu"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" in sanitize_agent_choice_cards(
        confirm_card, active_section="business_rules", section_completed=True
    )

    # Rule 2: Wrong section or disallowed kind is stripped
    wrong_section = (
        "Gợi ý.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"use_cases","question":"Chọn actor cho story?","multi":false,"options":[{"label":"ACT-USER","value":"Chọn ACT-USER"},{"label":"ACT-ADMIN","value":"Chọn ACT-ADMIN"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" not in sanitize_agent_choice_cards(
        wrong_section, active_section="business_rules", section_completed=False
    )

    wrong_kind = (
        "Chọn.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"navigation","section":"business_rules","question":"Đi đâu?","multi":false,"options":[{"label":"A","value":"Đi A"},{"label":"B","value":"Đi B"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" not in sanitize_agent_choice_cards(
        wrong_kind, active_section="business_rules", section_completed=False
    )

    # Matching section + allowed kind when section in_progress is preserved
    valid_scoped = (
        "Cần chốt rule.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","question":"Timeout PIN bao lâu?","multi":false,"options":[{"label":"3 phút","value":"Timeout 3 phút"},{"label":"5 phút","value":"Timeout 5 phút"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" in sanitize_agent_choice_cards(
        valid_scoped, active_section="business_rules", section_completed=False
    )


def test_cross_section_confirmation_attaches_target_section() -> None:
    import json
    from agents.sub_graph.shared.choices_prompt import ensure_confirmation_choice_card

    msg = "Bạn có muốn tôi lưu bản cập nhật WORKFLOW và đồng bộ Actor ở FEATURE DEFINITION không?"
    out = ensure_confirmation_choice_card(msg, active_section="workflow", section_completed=False)
    payload_str = out.split("<!-- AGENT_CHOICES_JSON:", 1)[1].rsplit("-->", 1)[0]
    payload = json.loads(payload_str)
    assert payload["options"][0].get("target_section") == "feature_definition"
