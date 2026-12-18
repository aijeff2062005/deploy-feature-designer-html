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
    assert "Passed checks:" not in passed_report["agent_response"]
    assert "Các kiểm tra đã đạt:" in passed_report["agent_response"]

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


def test_ensure_structured_choice_card_extracts_and_guards(monkeypatch) -> None:
    import asyncio
    import json
    from types import SimpleNamespace
    import litellm
    from agents.sub_graph.shared.choices_prompt import (
        ChoiceOptionSchema,
        ChoiceQuestionSchema,
        StructuredChoicesOutput,
        ensure_structured_choice_card,
    )

    calls = {"count": 0}

    async def _fake_ok(**kwargs):
        calls["count"] += 1
        structured = StructuredChoicesOutput(
            should_show=True,
            kind="clarify_field",
            questions=[
                ChoiceQuestionSchema(
                    question="Chốt Goal?",
                    multi=False,
                    options=[
                        ChoiceOptionSchema(
                            label="Dùng đề xuất ở trên",
                            value="Dùng Goal đề xuất ở trên.",
                            recommended=True,
                        ),
                        ChoiceOptionSchema(
                            label="Chỉ làm một phần",
                            value="Thu hẹp Goal chỉ tập trung một luồng.",
                        ),
                    ],
                ),
                ChoiceQuestionSchema(
                    question="Xác nhận Actors?",
                    multi=True,
                    options=[
                        ChoiceOptionSchema(label="Cư dân", value="Thêm actor Cư dân", recommended=True),
                        ChoiceOptionSchema(label="Hệ thống cổng", value="Thêm actor Hệ thống cổng"),
                    ],
                ),
            ],
        )
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=structured.model_dump_json()))]
        )

    monkeypatch.setattr(litellm, "acompletion", _fake_ok)

    # 0. Can be explicitly disabled via BA_ENABLE_STRUCTURED_CHOICE_FALLBACK=false
    monkeypatch.setenv("BA_ENABLE_STRUCTURED_CHOICE_FALLBACK", "false")
    prose = "1. Goal\nVí dụ: ...\nCâu hỏi 1: Chốt Goal?\n2. Actors\nCâu hỏi 2: Xác nhận Actors?"
    assert asyncio.run(ensure_structured_choice_card(prose, active_section="feature_definition")) == prose
    assert calls["count"] == 0

    # Default (unset) keeps structured-choice extraction enabled
    monkeypatch.delenv("BA_ENABLE_STRUCTURED_CHOICE_FALLBACK", raising=False)

    # 1. Skips LLM call when no question mark or when card already exists
    assert asyncio.run(ensure_structured_choice_card("Đã xong thông tin.", active_section="feature_definition")) == "Đã xong thông tin."
    with_tag = 'Hỏi gì?\n\n<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","question":"Hỏi gì?","multi":false,"options":[{"label":"A","value":"A"},{"label":"B","value":"B"}]} -->'
    assert asyncio.run(ensure_structured_choice_card(with_tag, active_section="feature_definition")) == with_tag
    assert calls["count"] == 0

    # 1b. Business questions on a section marked completed STILL extract choice cards (not dropped)
    completed_out = asyncio.run(ensure_structured_choice_card(prose, active_section="feature_definition", section_completed=True))
    assert "<!-- AGENT_CHOICES_JSON:" in completed_out
    assert calls["count"] == 1
    calls["count"] = 0

    # 2. Extracts multi-question card when discussion missed inline tag and fallback is enabled
    out = asyncio.run(ensure_structured_choice_card(prose, active_section="feature_definition"))
    assert calls["count"] == 1
    assert "<!-- AGENT_CHOICES_JSON:" in out
    payload = json.loads(out.split("<!-- AGENT_CHOICES_JSON:", 1)[1].rsplit("-->", 1)[0])
    assert payload["section"] == "feature_definition"
    assert len(payload["questions"]) == 2

    # 3. Strips forbidden topic even if returned by structured output
    async def _fake_forbidden(**kwargs):
        structured = StructuredChoicesOutput(
            should_show=True,
            kind="clarify_field",
            questions=[
                ChoiceQuestionSchema(
                    question="Bạn có muốn chạy Validate ngay không?",
                    multi=False,
                    options=[
                        ChoiceOptionSchema(label="Có", value="Chạy Validate"),
                        ChoiceOptionSchema(label="Không", value="Chưa chạy"),
                    ],
                )
            ],
        )
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=structured.model_dump_json()))]
        )

    monkeypatch.setattr(litellm, "acompletion", _fake_forbidden)
    out_forbidden = asyncio.run(ensure_structured_choice_card("Bạn muốn kiểm tra chưa?", active_section="feature_definition"))
    assert "<!-- AGENT_CHOICES_JSON:" not in out_forbidden

    # 4. Graceful fallback on error
    async def _fake_fail(**kwargs):
        raise RuntimeError("llm unavailable")

    monkeypatch.setattr(litellm, "acompletion", _fake_fail)
    assert asyncio.run(ensure_structured_choice_card("Hỏi mẫu?", active_section="feature_definition")) == "Hỏi mẫu?"


def test_sanitize_strips_standalone_oq_and_section_switch_mixed_with_neutral_option() -> None:
    from agents.sub_graph.shared.choices_prompt import sanitize_agent_choice_cards

    mixed_oq = (
        "Bạn muốn tiếp tục thế nào?\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"workflow","question":"Cập nhật rồi chuyển sang SEC-04 và làm rõ OQ?","multi":false,"options":[{"label":"Phương án 1: Cập nhật và chuyển sang SEC-04 (User Stories), đồng thời làm rõ OQ","value":"Cập nhật và chuyển sang SEC-04, làm rõ OQ","recommended":true},{"label":"Phương án 2: Không, giữ nguyên","value":"Giữ nguyên"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" not in sanitize_agent_choice_cards(
        mixed_oq, active_section="workflow", section_completed=False
    )

    mixed_oq_option_only = (
        "Chọn bước tiếp theo?\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"use_cases","question":"Bạn muốn làm gì tiếp theo?","multi":false,"options":[{"label":"Làm rõ OQ còn tồn đọng","value":"Chốt các OQ trong Open Questions"},{"label":"Không, giữ nguyên","value":"Giữ nguyên User Stories hiện tại"}]} -->'
    )
    assert "<!-- AGENT_CHOICES_JSON:" not in sanitize_agent_choice_cards(
        mixed_oq_option_only, active_section="use_cases", section_completed=False
    )


def test_open_questions_reply_no_unbound_local_when_all_resolved() -> None:
    from agents.ba_agent.open_questions import format_open_questions_reply

    state = {
        "open_questions": [{"id": "OQ-001", "status": "resolved", "question": "Done?"}],
        "sections_status": {"feature_definition": "completed"},
    }
    reply = format_open_questions_reply(state)
    assert isinstance(reply, str) and reply.strip()


def test_semantic_flags_invalidate_pass_when_artifact_changes() -> None:
    from types import SimpleNamespace
    from agents.sub_graph.feature_definition.nodes.flags_checker.logic import check_fd_flags_logic
    from agents.sub_graph.use_cases.merge import check_uc_flags_logic

    # 1. FD-F5: empty scope_out passes on turn 1, but adding scope_out on turn 2 triggers PENDING_SEMANTIC
    ctx_fd = SimpleNamespace(
        state={
            "artifacts": {
                "feature_definition": {
                    "goal": "G",
                    "actors": ["ACT-A", "ACT-B"],
                    "scope_in": ["Tính năng A"],
                    "scope_out": [],
                }
            },
            "flags": {},
        }
    )
    flags1 = check_fd_flags_logic(ctx_fd)
    assert flags1["FD-F5"]["status"] == "PASS"

    ctx_fd.state["artifacts"]["feature_definition"]["scope_out"] = ["Tính năng A nâng cao"]
    flags2 = check_fd_flags_logic(ctx_fd)
    assert flags2["FD-F5"]["status"] == "PENDING_SEMANTIC"

    # 2. UC-F5: 1 story passes on turn 1, adding 2nd story triggers PENDING_SEMANTIC
    ctx_uc = SimpleNamespace(
        state={
            "artifacts": {
                "feature_definition": {"actors": ["ACT-USER"]},
                "business_rules": [{"id": "BR-01"}],
                "use_cases": [
                    {
                        "id": "US-01",
                        "actor_id": "ACT-USER",
                        "statement": "Là user, tôi muốn A để B",
                        "rule_ids": ["BR-01"],
                        "acceptance_criteria": [{"given": "G", "when": "W", "then": "T"}],
                    }
                ],
            },
            "flags": {},
        }
    )
    uc1 = check_uc_flags_logic(ctx_uc)
    assert uc1["UC-F5"]["status"] == "PASS"

    ctx_uc.state["artifacts"]["use_cases"].append(
        {
            "id": "US-02",
            "actor_id": "ACT-USER",
            "statement": "Là user, tôi muốn A lần 2 để B",
            "rule_ids": ["BR-01"],
            "acceptance_criteria": [{"given": "G", "when": "W", "then": "T"}],
        }
    )
    uc2 = check_uc_flags_logic(ctx_uc)
    assert uc2["UC-F5"]["status"] == "PENDING_SEMANTIC"


def test_v02_word_boundary_and_vwiki01_topic_overlap() -> None:
    from agents.sub_graph.validation_agent.checks import run_cross_section_checks
    from agents.sub_graph.validation_agent.wiki_checks import wiki_contradicts_br

    # BR-01 must NOT be considered present just because BR-010 exists in workflow
    state = {
        "artifacts": {
            "feature_definition": {"goal": "G", "actors": ["ACT-USER"], "scope_in": ["A"]},
            "business_rules": [{"id": "BR-01", "statement": "R1"}, {"id": "BR-010", "statement": "R10"}],
            "workflow": {"workflow_md_content": "| Step 1 | ACT-USER | Làm việc | BR-010 | None |"},
            "use_cases": [],
        }
    }
    failed, _warnings, _passed = run_cross_section_checks(state)
    v02 = [f for f in failed if f["check_id"] == "V-02"]
    assert len(v02) == 1 and "BR-01" in v02[0]["detail"]

    # Unrelated approved wiki page with bare numbers / approval word must not false-positive
    unrelated_wiki = "## 1. Quy trình báo cáo sự cố\nNăm 2026 cần phê duyệt của ban quản trị."
    br_text = "Hệ thống khóa thanh toán 30 phút nếu sai PIN 3 lần."
    assert wiki_contradicts_br(unrelated_wiki, br_text) is False


def test_build_designer_handoff_preserves_screen_specs_and_continuity() -> None:
    from managers.integrations.designer.mapper import MAX_HANDOFF_ASSETS, build_designer_handoff

    assets = [
        {"id": f"a{i}", "filename": f"img{i}.png", "uri": f"data:image/png;base64,AAA{i}"}
        for i in range(MAX_HANDOFF_ASSETS + 2)
    ]
    envelope = {
        "correlation_id": "PRJ-1",
        "feature_id": "F-01",
        "payload": {
            "feature_title": "Feature A",
            "reference_assets": assets,
            "artifacts": {
                "feature_definition": {
                    "screen_specs": [{"screen_id": "scr-1", "platform": "mobile"}],
                    "continuity": {
                        "has_predecessor": False,
                        "has_successor": True,
                        "handoffs": [{"exit_state_id": "ES-01", "successor_feature_id": "F-02"}],
                        "incoming_handoffs": [],
                    },
                }
            },
        },
    }
    handoff = build_designer_handoff(envelope)
    assert handoff["platform"] == "mobile"
    assert len(handoff["screen_specs"]) == 1
    assert handoff["continuity"]["has_successor"] is True
    assert len(handoff["continuity"]["handoffs"]) == 1
    assert len(handoff["assets"]) == MAX_HANDOFF_ASSETS
    assert set(handoff["asset_data_urls"].keys()) == {a["id"] for a in handoff["assets"]}


def test_router_redirects_explicit_cross_section_fix_comment() -> None:
    from types import SimpleNamespace
    from google.genai import types
    from agents.ba_agent.constants import (
        ROUTE_WF,
        SECTION_FEATURE_DEFINITION,
        SECTION_BUSINESS_RULES,
        SECTION_WORKFLOW,
        SECTION_USE_CASES,
        STATE_ACTIVE_SECTION,
        STATE_TICKET_TYPE,
        TICKET_NEW_FEATURE,
    )
    from agents.ba_agent.router import route_ba_turn

    ctx = SimpleNamespace(
        state={
            STATE_TICKET_TYPE: TICKET_NEW_FEATURE,
            STATE_ACTIVE_SECTION: SECTION_USE_CASES,
            "sections_status": {
                SECTION_FEATURE_DEFINITION: "completed",
                SECTION_BUSINESS_RULES: "completed",
                SECTION_WORKFLOW: "needs_review",
                SECTION_USE_CASES: "in_progress",
            },
            "flags": {
                "fd": {"FD-F1": {"status": "PASS"}, "FD-F2": {"status": "PASS"}, "FD-F3": {"status": "PASS"}, "FD-F5": {"status": "PASS"}, "FD-F6": {"status": "PASS"}, "FD-F7": {"status": "PASS"}},
                "br": {"BR-F1": {"status": "PASS"}, "BR-F3": {"status": "PASS"}, "BR-F4": {"status": "PASS"}},
                "wf": {"WF-F1": {"status": "PASS"}, "WF-F2": {"status": "PASS"}, "WF-F4": {"status": "PASS"}, "WF-F5": {"status": "PASS"}, "WF-F6": {"status": "PASS"}, "WF-F7": {"status": "PASS"}},
            },
        },
        user_content=types.Content(
            role="user",
            parts=[types.Part(text="Mở lại artifact workflow: Sửa Step 4 thêm mã BR-TRANS-001.")],
        ),
        route=None,
    )
    route_ba_turn(ctx)
    assert ctx.route == ROUTE_WF
    assert ctx.state[STATE_ACTIVE_SECTION] == SECTION_WORKFLOW


def test_oq_asm_detector_skips_short_confirmation_and_keeps_signals() -> None:
    import asyncio
    from types import SimpleNamespace
    from google.genai import types
    from agents.sub_graph.feature_definition.nodes.oq_asm_detector.callback import (
        oq_asm_inject_context_callback,
        oq_asm_merge_callback,
    )

    def _make_ctx(text: str, *, active_section: str = "feature_definition", oqs: list | None = None):
        return SimpleNamespace(
            state={
                "active_section": active_section,
                "current_turn": 2,
                "artifacts": {"feature_definition": {"goal": "Test"}},
                "open_questions": oqs if oqs is not None else [],
                "assumptions": [],
            },
            user_content=types.Content(role="user", parts=[types.Part(text=text)]),
        )

    def _make_req(text: str):
        return SimpleNamespace(
            contents=[types.Content(role="user", parts=[types.Part(text=text)])],
            config=types.GenerateContentConfig(),
        )

    # 1. Short confirmation with no unresolved OQs -> short-circuit LLM
    ctx_confirm = _make_ctx("Đồng ý, tiếp tục đi")
    resp = asyncio.run(oq_asm_inject_context_callback(ctx_confirm, _make_req("Đồng ý, tiếp tục đi")))
    assert resp is not None
    assert resp.content.parts[0].text == '{"open_questions":[],"assumptions":[],"resolved_questions":[]}'
    asyncio.run(oq_asm_merge_callback(ctx_confirm, resp))
    assert ctx_confirm.state["open_questions"] == []
    assert ctx_confirm.state["assumptions"] == []

    # 2. Questions, assumption signals, OQ IDs, unresolved OQs, or OQ section must NOT skip
    must_run_cases = [
        ("Đồng ý, nhưng có cần OTP không?", "feature_definition", []),
        ("Giả sử user đã đăng nhập sẵn", "feature_definition", []),
        ("OQ-001: Dùng email doanh nghiệp.", "feature_definition", []),
        ("Đồng ý, tiếp tục đi", "feature_definition", [{"id": "OQ-001", "status": "open", "question": "Q?"}]),
        ("Đồng ý, tiếp tục đi", "open_questions", []),
    ]
    for msg, sec, oqs in must_run_cases:
        ctx = _make_ctx(msg, active_section=sec, oqs=oqs)
        result = asyncio.run(oq_asm_inject_context_callback(ctx, _make_req(msg)))
        assert result is None, f"Expected LLM call not skipped for {msg!r} in {sec}"


def test_open_questions_route_applies_resolutions_once_in_dispatch() -> None:
    from types import SimpleNamespace
    from google.genai import types
    from agents.ba_agent.constants import (
        ROUTE_OPEN_QUESTIONS,
        SECTION_OPEN_QUESTIONS,
        STATE_ACTIVE_SECTION,
        STATE_TICKET_TYPE,
        TICKET_NEW_FEATURE,
    )
    from agents.ba_agent.open_questions import ROUTE_SYNC, open_questions_dispatch_node
    from agents.ba_agent.router import route_ba_turn

    ctx = SimpleNamespace(
        state={
            STATE_TICKET_TYPE: TICKET_NEW_FEATURE,
            STATE_ACTIVE_SECTION: SECTION_OPEN_QUESTIONS,
            "open_questions": [
                {"id": "OQ-001", "question": "Dùng SSO nào?", "status": "open"},
            ],
            "artifacts": {},
        },
        user_content=types.Content(
            role="user",
            parts=[types.Part(text="OQ-001: Dùng SSO nội bộ.")],
        ),
        route=None,
    )
    route_ba_turn(ctx)
    assert ctx.route == ROUTE_OPEN_QUESTIONS
    assert ctx.state["open_questions"][0]["status"] == "open"

    open_questions_dispatch_node._unwrapped_func(ctx)
    assert ctx.route == ROUTE_SYNC
    assert ctx.state["open_questions"][0]["status"] == "resolved"
    assert ctx.state["open_questions"][0]["answer"] == "Dùng SSO nội bộ."
    assert ctx.state["_oq_user_explicit_answer_ids"] == ["OQ-001"]


def test_internal_start_skips_auto_extraction_and_oq_detection() -> None:
    import asyncio
    from types import SimpleNamespace
    from google.genai import types
    from agents.ba_agent.constants import INTERNAL_START_TOKEN
    from agents.sub_graph.feature_definition.nodes.extractor.callback import (
        fd_extractor_inject_callback,
        fd_merge_callback,
    )
    from agents.sub_graph.feature_definition.nodes.oq_asm_detector.callback import (
        oq_asm_inject_context_callback,
    )

    msg = f"{INTERNAL_START_TOKEN}\nBegin Feature Definition analysis..."
    ctx = SimpleNamespace(
        state={
            "active_section": "feature_definition",
            "feature_description": "Cho phép cư dân đăng nhập và xem hóa đơn.",
            "artifacts": {"feature_definition": {}},
            "open_questions": [],
            "assumptions": [],
        },
        user_content=types.Content(role="user", parts=[types.Part(text=msg)]),
    )
    req = SimpleNamespace(
        contents=[types.Content(role="user", parts=[types.Part(text=msg)])],
        config=types.GenerateContentConfig(),
    )

    fd_resp = asyncio.run(fd_extractor_inject_callback(ctx, req))
    assert fd_resp is not None
    asyncio.run(fd_merge_callback(ctx, fd_resp))
    fd_art = ctx.state["artifacts"]["feature_definition"]
    assert fd_art["goal"] == ""
    assert fd_art["actors"] == []
    assert fd_art["scope_in"] == []
    assert fd_art["scope_out"] == []

    oq_resp = asyncio.run(oq_asm_inject_context_callback(ctx, req))
    assert oq_resp is not None


def test_ensure_confirmation_choice_card_ignores_open_edit_invitation() -> None:
    from agents.sub_graph.shared.choices_prompt import ensure_confirmation_choice_card

    text = (
        "Hoặc bạn có muốn điều chỉnh bất kỳ chi tiết nào trong 4 màn hình trên "
        "(ví dụ: thêm/bớt trường nhập liệu, sửa logic lỗi, hoặc thay đổi luồng điều hướng) trước khi chốt?"
    )
    out = ensure_confirmation_choice_card(text, active_section="feature_definition")
    assert "AGENT_CHOICES_JSON" not in out
    assert "Đồng ý: Hoặc bạn có muốn" not in out

    from agents.sub_graph.shared.choices_prompt import sanitize_agent_choice_cards
    stale_saved = (
        f"{text}\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"feature_definition",'
        f'"question":"{text}","multi":false,'
        f'"options":[{{"label":"Đồng ý: {text}","value":"x"}},{{"label":"Chưa áp dụng","value":"y"}}]}} -->'
    )
    assert "AGENT_CHOICES_JSON" not in sanitize_agent_choice_cards(
        stale_saved, active_section="feature_definition"
    )


def test_should_skip_extractor_for_suggestion_requests() -> None:
    from agents.sub_graph.shared.context_trim import should_skip_extractor_for_question

    assert should_skip_extractor_for_question(
        "gợi ý các br cho tôi từ các dữ kiện có sẵn, thiếu gì thì hỏi tôi"
    ) is True
    assert should_skip_extractor_for_question("đề xuất giúp tôi vài business rules") is True
    assert should_skip_extractor_for_question("suggest some rules") is True

    assert should_skip_extractor_for_question("đồng ý với các gợi ý trên, thêm vào danh sách") is False
    assert should_skip_extractor_for_question("Tôi chọn các phương án sau:\n- Bổ sung BR 1") is False
    assert should_skip_extractor_for_question("Bổ sung quy tắc: OTP hết hạn sau 5 phút") is False


def test_br_callbacks_inject_workflow_context_when_present() -> None:
    import asyncio
    from types import SimpleNamespace
    from google.genai import types
    from agents.sub_graph.business_rules.nodes.discussion.callback import br_discussion_inject_callback
    from agents.sub_graph.business_rules.nodes.extractor.callback import br_extractor_inject_callback

    ctx = SimpleNamespace(
        state={
            "artifacts": {
                "feature_definition": {"goal": "Auth", "actors": ["User", "System"], "scope_in": ["Login"]},
                "business_rules": [{"id": "BR-01", "statement": "OTP 5 phút", "source": "User"}],
                "workflow": {
                    "artifact_id": "SEC-03",
                    "version": 1,
                    "workflow_md_content": "## SEC-03: WORKFLOW\n| Step 1 | User | Login | BR-01 |",
                },
            },
            "flags": {"br": {}},
            "open_questions": [],
            "assumptions": [],
        },
        user_content=types.Content(
            role="user",
            parts=[types.Part(text="Hãy đồng bộ lại SEC-02 cho khớp hoàn toàn với SEC-03 mới.")],
        ),
    )

    ext_req = SimpleNamespace(
        contents=[ctx.user_content],
        config=types.GenerateContentConfig(),
    )
    ext_resp = asyncio.run(br_extractor_inject_callback(ctx, ext_req))
    assert ext_resp is None
    ext_injected = "\n".join(getattr(p, "text", "") or "" for c in ext_req.contents for p in (c.parts or []))
    assert "=== WORKFLOW (context) ===" in ext_injected
    assert "SEC-03: WORKFLOW" in ext_injected

    disc_req = SimpleNamespace(
        contents=[ctx.user_content],
        config=types.GenerateContentConfig(),
    )
    asyncio.run(br_discussion_inject_callback(ctx, disc_req))
    disc_injected = "\n".join(getattr(p, "text", "") or "" for c in disc_req.contents for p in (c.parts or []))
    assert "=== WORKFLOW (context) ===" in disc_injected
    assert "SEC-03: WORKFLOW" in disc_injected


def test_apply_oq_artifact_update_allows_continuity_on_feature_definition() -> None:
    import json
    from types import SimpleNamespace
    from agents.sub_graph.feature_definition.nodes.oq_asm_detector.callback import (
        _apply_oq_artifact_update,
    )

    artifacts = {
        "feature_definition": {
            "goal": "Auth",
            "actors": ["User", "System"],
            "scope_in": ["Sign Up", "Sign In"],
            "continuity": {"has_successor": True, "handoffs": []},
        }
    }
    update = SimpleNamespace(
        artifact_type="feature_definition",
        artifact_id="feature_definition",
        updated_value=json.dumps(
            {
                "continuity": {
                    "has_successor": True,
                    "handoffs": [
                        {"branch_condition": "Sign Up", "workflow_end_state_id": "ES-01"},
                        {"branch_condition": "Sign In", "workflow_end_state_id": "ES-02"},
                    ],
                }
            },
            ensure_ascii=False,
        ),
    )
    assert _apply_oq_artifact_update(artifacts, update) is True
    assert len(artifacts["feature_definition"]["continuity"]["handoffs"]) == 2


def test_fd_callbacks_inject_workflow_context_when_present() -> None:
    import asyncio
    from types import SimpleNamespace
    from google.genai import types
    from agents.sub_graph.feature_definition.nodes.discussion.callback import fd_discussion_inject_callback
    from agents.sub_graph.feature_definition.nodes.extractor.callback import fd_extractor_inject_callback

    ctx = SimpleNamespace(
        state={
            "feature_description": "Auth feature",
            "artifacts": {
                "feature_definition": {"goal": "Auth", "actors": ["User", "System"], "scope_in": ["Login"]},
                "workflow": {
                    "artifact_id": "SEC-03",
                    "version": 1,
                    "workflow_md_content": "## SEC-03: WORKFLOW\n| ES-01 | Sign Up |",
                },
            },
            "flags": {"fd": {}},
            "open_questions": [],
            "assumptions": [],
        },
        user_content=types.Content(
            role="user",
            parts=[types.Part(text="Đồng bộ continuity từ SEC-03.")],
        ),
    )

    ext_req = SimpleNamespace(
        contents=[ctx.user_content],
        config=types.GenerateContentConfig(),
    )
    ext_resp = asyncio.run(fd_extractor_inject_callback(ctx, ext_req))
    assert ext_resp is None
    ext_injected = "\n".join(getattr(p, "text", "") or "" for c in ext_req.contents for p in (c.parts or []))
    assert "=== WORKFLOW (context) ===" in ext_injected
    assert "ES-01" in ext_injected

    disc_req = SimpleNamespace(
        contents=[ctx.user_content],
        config=types.GenerateContentConfig(),
    )
    asyncio.run(fd_discussion_inject_callback(ctx, disc_req))
    disc_injected = "\n".join(getattr(p, "text", "") or "" for c in disc_req.contents for p in (c.parts or []))
    assert "=== WORKFLOW (context) ===" in disc_injected
    assert "ES-01" in disc_injected


def test_oq_sync_report_after_deduplicates_per_turn() -> None:
    import asyncio
    from types import SimpleNamespace
    from google.genai import types
    from agents.sub_graph.feature_definition.nodes.discussion.callback import oq_sync_report_after

    ctx = SimpleNamespace(
        agent_name="fd_discussion",
        state={
            "current_turn": 7,
            "active_section": "feature_definition",
            "sections_status": {"feature_definition": "completed"},
            "_oq_sync_result": {
                "turn": 7,
                "errors": [],
                "pending_oq_ids": [],
                "updated_artifacts": [],
                "review": {"failed_checks": [], "warnings": []},
            },
        },
    )
    resp = SimpleNamespace(
        content=types.Content(
            role="model",
            parts=[
                types.Part(
                    text="Đã cập nhật xong.\n\n**Đồng bộ sau khi chốt Open Question:**\nBản cũ bị LLM lặp lại."
                )
            ],
        )
    )
    asyncio.run(oq_sync_report_after(ctx, resp))
    asyncio.run(oq_sync_report_after(ctx, resp))
    out = resp.content.parts[0].text
    assert out.count("**Đồng bộ sau khi chốt Open Question:**") == 1
    assert "Bản cũ bị LLM lặp lại." not in out


def test_parse_workflow_steps_supports_level4_headings_and_wf_f6() -> None:
    from types import SimpleNamespace
    from agents.sub_graph.workflow.nodes.flags_checker.logic import check_wf_flags_logic
    from managers.control.bpmn import parse_workflow_steps

    md = (
        "## SEC-03: WORKFLOW\n\n"
        "### WF-AUTH: Auth Flow\n\n"
        "#### Main Flow\n"
        "| Step | Actor | Action | BR | Gateway | Task Type |\n"
        "|---|---|---|---|---|---|\n"
        "| Step 1 | User | Sign Up | BR-01 | | userTask |\n"
        "| Step 2 | System | Send OTP | BR-01 | | serviceTask |\n"
        "| Step 3 | User | Verify OTP | BR-01 | | userTask |\n\n"
        "#### End States\n"
        "| ID | Source Step | Branch Condition | End State |\n"
        "|---|---|---|---|\n"
        "| ES-01 | Step 3 | Sign Up OK | Registered |\n"
        "| ES-02 | Step 3 | Sign In OK | Logged in |\n"
    )
    parsed = parse_workflow_steps(md)
    assert parsed["end_state_ids"] == ["ES-01", "ES-02"]
    assert len(parsed["end_states"]) == 2

    ctx = SimpleNamespace(
        state={
            "artifacts": {
                "feature_definition": {
                    "actors": ["User", "System"],
                    "continuity": {
                        "has_successor": True,
                        "handoffs": [
                            {"branch_condition": "Sign Up OK", "workflow_end_state_id": "ES-01"},
                            {"branch_condition": "Sign In OK", "workflow_end_state_id": "ES-02"},
                        ],
                    },
                },
                "business_rules": [{"id": "BR-01", "statement": "OTP 5m", "source": "User"}],
                "workflow": {"workflow_md_content": md},
            },
            "flags": {"wf": {}},
        }
    )
    flags = check_wf_flags_logic(ctx)
    assert flags["WF-F6"]["status"] == "PASS"


def test_loop_guard_detects_loop_reconciles_stale_flags_and_isolates_history() -> None:
    from types import SimpleNamespace
    from google.genai import types
    from agents.sub_graph.shared.flag_helpers import content_hash
    from agents.sub_graph.shared.loop_guard import (
        check_and_reconcile_loop,
        inject_reconcile_context_if_needed,
    )

    md = (
        "## SEC-03: WORKFLOW\n\n"
        "#### Main Flow\n"
        "| Step | Actor | Action | BR | Gateway | Task Type |\n"
        "|---|---|---|---|---|---|\n"
        "| Step 1 | ACT-U | Sign Up | BR-01, BR-02 | | userTask |\n"
        "| Step 2 | ACT-S | Send OTP | BR-01 | | serviceTask |\n"
        "| Step 3 | ACT-U | Verify | BR-01 | | userTask |\n\n"
        "#### Exception Flows\n"
        "| ID | Source Step | Branch Condition | Handling | Target | BR |\n"
        "|---|---|---|---|---|---|\n"
        "| E-01 | Step 3 | Invalid | Retry | Step 1 | BR-02 |\n\n"
        "#### End States\n"
        "| ID | Source Step | Branch Condition | End State |\n"
        "|---|---|---|---|\n"
        "| ES-01 | Step 3 | OK | Done |\n"
    )
    rules = [
        {"id": "BR-01", "statement": "OTP 5m", "source": "User"},
        {"id": "BR-02", "statement": "Lock 30m", "source": "User"},
    ]
    fd = {
        "goal": "Auth",
        "actors": ["ACT-U", "ACT-S"],
        "scope_in": ["Sign Up"],
        "scope_out": ["Social"],
        "continuity": {
            "has_successor": True,
            "handoffs": [{"branch_condition": "OK", "workflow_end_state_id": "ES-01"}],
        },
    }
    state = {
        "current_turn": 1,
        "active_section": "workflow",
        "artifacts": {
            "feature_definition": fd,
            "business_rules": rules,
            "workflow": {"workflow_md_content": md},
        },
        "flags": {
            "fd": {
                "FD-F1": {"status": "PASS", "_hash": content_hash(fd["goal"])},
                "FD-F2": {"status": "PASS"},
                "FD-F3": {"status": "PASS"},
                "FD-F5": {"status": "PASS", "_hash": content_hash({"in": fd["scope_in"], "out": fd["scope_out"]})},
                "FD-F6": {"status": "PASS"},
                "FD-F7": {"status": "PASS"},
            },
            "br": {
                "BR-F1": {"status": "PASS"},
                "BR-F3": {"status": "PASS", "_hash": content_hash(rules)},
                "BR-F4": {"status": "PASS", "_hash": content_hash({"rules": rules, "scope_in": fd["scope_in"]})},
            },
            "wf": {
                "WF-F1": {"status": "PASS"},
                "WF-F2": {"status": "PASS", "_hash": content_hash({"wf": md, "scope_in": fd["scope_in"]})},
                "WF-F4": {"status": "PASS", "_hash": content_hash({"wf": md, "actors": fd["actors"]})},
                "WF-F5": {"status": "PASS"},
                # Stale blocker from before FD handoffs were fixed
                "WF-F6": {"status": "MISSING_VALUE"},
                "WF-F7": {"status": "PASS"},
            },
        },
        "sections_status": {},
        "open_questions": [],
    }

    # Turn 1-2: build same_error_streak, Turn 3 triggers loop_detected & auto-reconcile
    r1 = check_and_reconcile_loop(state, "workflow", "đồng ý cập nhật")
    assert r1["active"] is False
    state["current_turn"] = 2
    r2 = check_and_reconcile_loop(state, "workflow", "xác nhận lưu")
    assert r2["active"] is False
    state["current_turn"] = 3
    r3 = check_and_reconcile_loop(state, "workflow", "đồng bộ lại giúp tôi")
    assert r3["active"] is True
    assert r3["resolved_by_reconcile"] is True
    assert state["flags"]["wf"]["WF-F6"]["status"] == "PASS"

    ctx = SimpleNamespace(state=state)
    req = SimpleNamespace(
        contents=[
            types.Content(role="model", parts=[types.Part(text="Lỗi kỹ thuật cũ lặp lại")]),
            types.Content(role="user", parts=[types.Part(text="đồng bộ lại giúp tôi")]),
        ],
        config=types.GenerateContentConfig(),
    )
    assert inject_reconcile_context_if_needed(ctx, req) is True
    joined = "\n".join(getattr(p, "text", "") or "" for c in req.contents for p in (c.parts or []))
    assert "AUTO-RECONCILE MODE (LOOP BREAKER)" in joined
    assert "đồng bộ lại giúp tôi" in joined
    assert "Lỗi kỹ thuật cũ lặp lại" not in joined


def test_wf_merge_keeps_wf_f7_fixing_rewrite_even_if_br_dropped() -> None:
    import asyncio
    import json
    from google.genai import types
    from agents.sub_graph.workflow.agent import wf_merge_callback

    broken_prev_md = (
        "## Main Flow\n\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "| :--- | :--- | :--- | :--- | :--- |\n"
        "| Step 1 | ACT-GUEST | Open login | BR-01 | None |\n"
        "| Step 2 | ACT-GUEST | Submit | BR-02 | None |\n"
        "| Step 3 | ACT-SYS | Complete | BR-01 | None -> ES-01 |\n\n"
        "## Alternative Flows\n\n"
        "| ID | Source Step | Branch Condition | Target |\n"
        "| :--- | :--- | :--- | :--- |\n"
        "| AF-01 | | Forgot password | Step 1 |\n\n"
        "## End States\n\n"
        "| ID | Source Step | Branch Condition | End State |\n"
        "| :--- | :--- | :--- | :--- |\n"
        "| ES-01 | Step 3 | Success | Logged in |\n"
    )
    fixed_md = broken_prev_md.replace("| AF-01 | | Forgot password | Step 1 |", "| AF-01 | Step 1 | Forgot password | Step 1 |").replace("| BR-02 |", "| BR-01 |")
    payload = json.dumps({"workflow_md_content": fixed_md})
    ctx = SimpleNamespace(
        state={
            "current_turn": 7,
            "artifacts": {
                "business_rules": [{"id": "BR-01"}, {"id": "BR-02"}],
                "workflow": {"workflow_md_content": broken_prev_md},
            },
            "sections_status": {"workflow": "in_progress"},
        }
    )
    resp = SimpleNamespace(content=types.Content(role="model", parts=[types.Part(text=payload)]))
    asyncio.run(wf_merge_callback(ctx, resp))
    saved = ctx.state["artifacts"]["workflow"]["workflow_md_content"]
    assert "| AF-01 | Step 1 | Forgot password | Step 1 |" in saved
    assert ctx.state["_ba_wf_dropped_brs"] == ["BR-02"]


def test_wf_post_extract_router_runs_single_repair_pass_per_turn() -> None:
    from google.genai import types
    from agents.sub_graph.workflow.agent import (
        ROUTE_WF_FLAGS,
        ROUTE_WF_REPAIR,
        route_wf_post_extract,
    )

    broken_md = (
        "## Main Flow\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "|---|---|---|---|---|\n"
        "| Step 1 | ACT-U | Start | BR-01 | None |\n"
        "| Step 2 | ACT-S | Check | BR-01 | XOR |\n"
        "| Step 3 | ACT-S | End | BR-01 | None -> ES-01 |\n\n"
        "## Alternative Flows\n"
        "| ID | Source Step | Branch Condition | Target |\n"
        "|---|---|---|---|\n"
        "| AF-01 | | Branch | Step 1 |\n\n"
        "## End States\n"
        "| ID | Source Step | Branch Condition | End State |\n"
        "|---|---|---|---|\n"
        "| ES-01 | Step 3 | Done | Done |\n"
    )
    ctx = SimpleNamespace(
        state={
            "current_turn": 9,
            "_ba_workflow_changed_turn": 9,
            "artifacts": {"workflow": {"workflow_md_content": broken_md}},
        },
        user_content=types.Content(role="user", parts=[types.Part(text="lưu workflow")]),
        route=None,
    )
    route_wf_post_extract(ctx)
    assert ctx.route == ROUTE_WF_REPAIR
    assert ctx.state["_ba_wf_repair_turn"] == 9
    assert ctx.state["_ba_wf_repair_issues"]

    # Second call in the same turn must not loop; it routes to flags.
    ctx.route = None
    route_wf_post_extract(ctx)
    assert ctx.route == ROUTE_WF_FLAGS


def test_record_package_change_review_deduplicates_wf_f7() -> None:
    from agents.ba_agent.section_gate import record_package_change_review

    broken_md = (
        "## Main Flow\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "|---|---|---|---|---|\n"
        "| Step 1 | ACT-U | Start | | None |\n"
        "| Step 2 | ACT-S | Mid | | None |\n"
        "| Step 3 | ACT-S | End | | None -> ES-01 |\n\n"
        "## Alternative Flows\n"
        "| ID | Source Step | Branch Condition | Target |\n"
        "|---|---|---|---|\n"
        "| AF-01 | | Branch | Step 1 |\n\n"
        "## End States\n"
        "| ID | Source Step | Branch Condition | End State |\n"
        "|---|---|---|---|\n"
        "| ES-01 | Step 3 | Done | Done |\n"
    )
    state = {
        "current_turn": 4,
        "ticket_type": "NEW_FEATURE",
        "artifacts": {
            "feature_definition": {"goal": "g", "actors": ["ACT-U", "ACT-S"], "scope_in": ["x"]},
            "business_rules": [],
            "workflow": {"workflow_md_content": broken_md},
        },
        "flags": {
            "wf": {
                "WF-F1": {"status": "PASS"},
                "WF-F2": {"status": "PASS"},
                "WF-F4": {"status": "PASS"},
                "WF-F5": {"status": "PASS"},
                "WF-F6": {"status": "PASS"},
                "WF-F7": {"status": "FAIL", "detail": "AF-01 has no explicit source Step."},
            }
        },
        "sections_status": {"workflow": "in_progress"},
        "open_questions": [],
    }
    record_package_change_review(state, "workflow")
    failed = state["_ba_change_review"]["failed_checks"]
    wf_f7_entries = [item for item in failed if item.get("check_id") == "WF-F7"]
    assert len(wf_f7_entries) == 1


def test_uc_discussion_after_replaces_stale_echo_when_sec04_completed() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.use_cases.agent import uc_discussion_after

    stale_text = (
        "Tôi cần xử lý cảnh báo trong CHECKLIST:\n"
        "* UC-F6 (WARNING): Actor chưa được gán cho bất kỳ User Story nào.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"use_cases","question":"Chọn?","multi":false,"options":[{"label":"Phương án 1: A","value":"A"},{"label":"Phương án 2: B","value":"B"}]} -->'
    )
    ctx = SimpleNamespace(
        state={
            "active_section": "use_cases",
            "sections_status": {"use_cases": "completed"},
            "flags": {
                "uc": {
                    "UC-F1": {"status": "PASS"},
                    "UC-F3": {"status": "PASS"},
                    "UC-F6": {"status": "PASS"},
                }
            },
            "artifacts": {
                "use_cases": [{"id": "UC-01"}, {"id": "UC-02"}],
            },
        }
    )
    resp = SimpleNamespace(
        content=types.Content(role="model", parts=[types.Part(text=stale_text)])
    )
    asyncio.run(uc_discussion_after(ctx, resp))
    out = resp.content.parts[0].text
    assert "UC-F6 (WARNING)" not in out
    assert "SEC-04 (User Stories)" in out
    assert "SEC-05 (BPMN Reference)" in out
    assert "AGENT_CHOICES_JSON" not in out

    # Clean workflow in a new turn routes straight to flags.
    ctx.state["current_turn"] = 10
    ctx.state["_ba_workflow_changed_turn"] = 10
    ctx.state["artifacts"]["workflow"]["workflow_md_content"] = broken_md.replace(
        "| AF-01 | | Branch | Step 1 |", "| AF-01 | Step 2 | Branch | Step 1 |"
    )
    ctx.route = None
    route_wf_post_extract(ctx)
    assert ctx.route == ROUTE_WF_FLAGS


def test_record_package_change_review_deduplicates_wf_f7() -> None:
    from agents.ba_agent.section_gate import record_package_change_review

    broken_md = (
        "## Main Flow\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "|---|---|---|---|---|\n"
        "| Step 1 | ACT-U | Start | | None |\n"
        "| Step 2 | ACT-S | Mid | | None |\n"
        "| Step 3 | ACT-S | End | | None -> ES-01 |\n\n"
        "## Alternative Flows\n"
        "| ID | Source Step | Branch Condition | Target |\n"
        "|---|---|---|---|\n"
        "| AF-01 | | Branch | Step 1 |\n\n"
        "## End States\n"
        "| ID | Source Step | Branch Condition | End State |\n"
        "|---|---|---|---|\n"
        "| ES-01 | Step 3 | Done | Done |\n"
    )
    state = {
        "current_turn": 4,
        "ticket_type": "NEW_FEATURE",
        "artifacts": {
            "feature_definition": {"goal": "g", "actors": ["ACT-U", "ACT-S"], "scope_in": ["x"]},
            "business_rules": [],
            "workflow": {"workflow_md_content": broken_md},
        },
        "flags": {
            "wf": {
                "WF-F1": {"status": "PASS"},
                "WF-F2": {"status": "PASS"},
                "WF-F4": {"status": "PASS"},
                "WF-F5": {"status": "PASS"},
                "WF-F6": {"status": "PASS"},
                "WF-F7": {"status": "FAIL", "detail": "AF-01 has no explicit source Step."},
            }
        },
        "sections_status": {"workflow": "in_progress"},
        "open_questions": [],
    }
    record_package_change_review(state, "workflow")
    failed = state["_ba_change_review"]["failed_checks"]
    wf_f7_entries = [item for item in failed if item.get("check_id") == "WF-F7"]
    assert len(wf_f7_entries) == 1


def test_uc_discussion_after_replaces_stale_echo_when_sec04_completed() -> None:
    import asyncio
    from google.genai import types
    from agents.sub_graph.use_cases.agent import uc_discussion_after

    stale_text = (
        "Tôi cần xử lý cảnh báo trong CHECKLIST:\n"
        "* UC-F6 (WARNING): Actor chưa được gán cho bất kỳ User Story nào.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"use_cases","question":"Chọn?","multi":false,"options":[{"label":"Phương án 1: A","value":"A"},{"label":"Phương án 2: B","value":"B"}]} -->'
    )
    ctx = SimpleNamespace(
        state={
            "active_section": "use_cases",
            "sections_status": {"use_cases": "completed"},
            "flags": {
                "uc": {
                    "UC-F1": {"status": "PASS"},
                    "UC-F3": {"status": "PASS"},
                    "UC-F6": {"status": "PASS"},
                }
            },
            "artifacts": {
                "use_cases": [{"id": "UC-01"}, {"id": "UC-02"}],
            },
        }
    )
    resp = SimpleNamespace(
        content=types.Content(role="model", parts=[types.Part(text=stale_text)])
    )
    asyncio.run(uc_discussion_after(ctx, resp))
    out = resp.content.parts[0].text
    assert "UC-F6 (WARNING)" not in out
    assert "SEC-04 (User Stories)" in out
    assert "SEC-05 (BPMN Reference)" in out
    assert "AGENT_CHOICES_JSON" not in out


def test_completed_section_suppresses_redundant_save_confirmation() -> None:
    from agents.sub_graph.shared.choices_prompt import (
        ensure_confirmation_choice_card,
        sanitize_agent_choice_cards,
    )

    redundant_msg = (
        "Tôi đã tóm tắt lại Feature Definition đã ghi nhận.\n\n"
        "**Bạn có muốn tôi lưu ngay bản Feature Definition này vào hệ thống không?**"
    )
    assert "AGENT_CHOICES_JSON" not in ensure_confirmation_choice_card(
        redundant_msg, active_section="feature_definition", section_completed=True
    )

    redundant_with_tag = (
        f"{redundant_msg}\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"feature_definition",'
        '"question":"Bạn có muốn tôi lưu ngay bản Feature Definition này vào hệ thống không?","multi":false,'
        '"options":[{"label":"Đồng ý: Lưu ngay","value":"Lưu ngay"},{"label":"Chưa","value":"Chưa"}]} -->'
    )
    assert "AGENT_CHOICES_JSON" not in sanitize_agent_choice_cards(
        redundant_with_tag, active_section="feature_definition", section_completed=True
    )

    concrete_update_tag = (
        "Mình đã bổ sung 1 rule mới.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"business_rules",'
        '"question":"Lưu bản cập nhật?","multi":false,'
        '"options":[{"label":"Đồng ý: Lưu ngay","value":"Lưu ngay"},{"label":"Chưa lưu","value":"Chưa lưu"}]} -->'
    )
    assert "AGENT_CHOICES_JSON" in sanitize_agent_choice_cards(
        concrete_update_tag, active_section="business_rules", section_completed=True
    )


def test_mark_completed_section_questions_optional() -> None:
    from agents.sub_graph.shared.choices_prompt import mark_completed_section_questions_optional

    oq_msg = (
        "### Các câu hỏi mở cần làm rõ\n"
        "1. **OQ-001:** Giữ suất hết hạn có xử lý async không?\n"
        "2. **OQ-002:** Thanh toán lỗi thì xử lý thế nào?"
    )
    assert mark_completed_section_questions_optional(oq_msg, section_completed=False) == oq_msg

    marked_oq = mark_completed_section_questions_optional(oq_msg, section_completed=True)
    assert "### Các câu hỏi mở cần làm rõ (Optional)" in marked_oq
    assert "1. (Optional) **OQ-001:** Giữ suất hết hạn có xử lý async không?" in marked_oq
    assert "2. (Optional) **OQ-002:** Thanh toán lỗi thì xử lý thế nào?" in marked_oq
    assert mark_completed_section_questions_optional(marked_oq, section_completed=True) == marked_oq

    closing_msg = (
        "Feature Definition đã hoàn tất.\n\n"
        "**Bạn có muốn điều chỉnh thêm gì không?**\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"feature_definition","question":"Lưu bản cập nhật?","multi":false,"options":[{"label":"A","value":"A"},{"label":"B","value":"B"}]} -->'
    )
    marked_closing = mark_completed_section_questions_optional(closing_msg, section_completed=True)
    assert "**(Optional) Bạn có muốn điều chỉnh thêm gì không?**" in marked_closing
    assert '"question":"Lưu bản cập nhật?"' in marked_closing


def test_internal_start_validation_and_prompts_for_all_tier1_sections() -> None:
    import pytest
    from fastapi import HTTPException
    from agents.ba_agent.constants import (
        INTERNAL_START_TOKEN,
        SECTION_BUSINESS_RULES,
        SECTION_FEATURE_DEFINITION,
        SECTION_OPEN_QUESTIONS,
        SECTION_USE_CASES,
        SECTION_WORKFLOW,
        TIER1_SECTIONS,
    )
    from managers.service.api import (
        INTERNAL_START_GUIDED_PROMPTS,
        INTERNAL_START_PROMPTS,
        _internal_start_message,
        _validate_chat_input,
    )
    from managers.service.schema import AgentChatRequest, TicketType

    prompts = set()
    guided_prompts = set()
    for section in TIER1_SECTIONS:
        req = AgentChatRequest(
            user_id="user-1",
            ticket_type=TicketType.NEW_FEATURE,
            user_message=INTERNAL_START_TOKEN,
            active_section=section,
            internal_start=True,
        )
        assert req.internal_start_mode == "proposal"
        _validate_chat_input("session-1", req)
        msg = _internal_start_message(section)
        assert msg.startswith(f"{INTERNAL_START_TOKEN}\n")
        prompt_body = msg.split("\n", 1)[1]
        assert prompt_body == INTERNAL_START_PROMPTS[section]
        prompts.add(prompt_body)

        req_guided = AgentChatRequest(
            user_id="user-1",
            ticket_type=TicketType.NEW_FEATURE,
            user_message=INTERNAL_START_TOKEN,
            active_section=section,
            internal_start=True,
            internal_start_mode="guided",
        )
        _validate_chat_input("session-1", req_guided)
        guided_msg = _internal_start_message(section, "guided")
        assert guided_msg.startswith(f"{INTERNAL_START_TOKEN}\n")
        guided_body = guided_msg.split("\n", 1)[1]
        assert guided_body == INTERNAL_START_GUIDED_PROMPTS[section]
        assert guided_body != prompt_body
        guided_prompts.add(guided_body)

    assert len(prompts) == 4
    assert len(guided_prompts) == 4
    assert "Feature Definition" in INTERNAL_START_PROMPTS[SECTION_FEATURE_DEFINITION]
    assert "Screen Specs" in INTERNAL_START_PROMPTS[SECTION_FEATURE_DEFINITION]
    assert "Business Rules" in INTERNAL_START_PROMPTS[SECTION_BUSINESS_RULES]
    assert "Workflow" in INTERNAL_START_PROMPTS[SECTION_WORKFLOW]
    assert "User Stories" in INTERNAL_START_PROMPTS[SECTION_USE_CASES]

    req_oq = AgentChatRequest(
        user_id="user-1",
        ticket_type=TicketType.NEW_FEATURE,
        user_message=INTERNAL_START_TOKEN,
        active_section=SECTION_OPEN_QUESTIONS,
        internal_start=True,
    )
    with pytest.raises(HTTPException) as exc_info:
        _validate_chat_input("session-1", req_oq)
    assert exc_info.value.status_code == 400


def test_internal_start_skips_auto_extraction_for_br_wf_and_uc() -> None:
    import asyncio
    import json
    from types import SimpleNamespace
    from google.genai import types
    from agents.ba_agent.constants import INTERNAL_START_TOKEN
    from agents.sub_graph.business_rules.nodes.extractor.callback import (
        br_extractor_inject_callback,
    )
    from agents.sub_graph.use_cases.agent import uc_extractor_inject
    from agents.sub_graph.workflow.agent import wf_extractor_inject

    msg = f"{INTERNAL_START_TOKEN}\nPropose initial draft."
    ctx = SimpleNamespace(
        state={
            "artifacts": {
                "feature_definition": {"goal": "G", "actors": ["A", "B"], "scope_in": ["S1"]},
                "business_rules": [],
                "workflow": {},
                "use_cases": [],
            },
            "flags": {},
            "active_user_story_id": None,
        },
        user_content=types.Content(role="user", parts=[types.Part(text=msg)]),
    )
    req = SimpleNamespace(
        contents=[types.Content(role="user", parts=[types.Part(text=msg)])],
        config=types.GenerateContentConfig(),
    )

    br_resp = asyncio.run(br_extractor_inject_callback(ctx, req))
    assert br_resp is not None
    assert not json.loads(br_resp.content.parts[0].text)["business_rules"]

    wf_resp = asyncio.run(wf_extractor_inject(ctx, req))
    assert wf_resp is not None
    wf_payload = json.loads(wf_resp.content.parts[0].text)
    assert not wf_payload.get("workflow_md_content")

    uc_resp = asyncio.run(uc_extractor_inject(ctx, req))
    assert uc_resp is not None
    assert not json.loads(uc_resp.content.parts[0].text)["use_cases"]


def test_build_section_guidance_block_splits_required_and_optional_warnings() -> None:
    from agents.sub_graph.shared.choices_prompt import build_section_guidance_block

    completed_state = {
        "sections_status": {"business_rules": "completed"},
        "last_validation": {"status": "passed"},
    }
    warning_only_checklist = [
        {"priority": 1, "field": "source", "required": False, "message": "Nên ghi nguồn."}
    ]
    completed_block = build_section_guidance_block(
        completed_state, "business_rules", warning_only_checklist
    )
    assert "status: completed | required_open: 0 | optional_warnings: 1" in completed_block
    assert "KHÔNG hỏi lại xác nhận lưu" in completed_block
    assert "(Optional)" in completed_block
    assert "SEC-07" in completed_block

    in_progress_state = {"sections_status": {"workflow": "in_progress"}}
    required_checklist = [
        {"priority": 1, "flag_id": "WF-F2", "required": True, "message": "Thiếu bước."},
        {"priority": 2, "flag_id": "WF-F3", "required": False, "message": "Thiếu exception."},
    ]
    in_progress_block = build_section_guidance_block(
        in_progress_state, "workflow", required_checklist
    )
    assert "status: in_progress | required_open: 1 | optional_warnings: 1" in in_progress_block
    assert "required=true" in in_progress_block


def test_sanitize_multiple_choice_blocks_and_vague_options() -> None:
    from agents.sub_graph.shared.choices_prompt import sanitize_agent_choice_cards

    two_blocks = (
        "Chốt quy tắc và nhắc nhẹ.\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","question":"Chọn ngưỡng OTP?","multi":false,"options":[{"label":"Tối đa 3 lần sai","value":"Khóa sau 3 lần nhập sai OTP."},{"label":"Tối đa 5 lần sai","value":"Khóa sau 5 lần nhập sai OTP."}]} -->\n\n'
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","question":"Chốt OQ-001?","multi":false,"options":[{"label":"Phương án A: Async","value":"Chốt OQ-001 async"},{"label":"Phương án B: Sync","value":"Chốt OQ-001 sync"}]} -->'
    )
    sanitized = sanitize_agent_choice_cards(two_blocks, active_section="business_rules")
    assert "Chọn ngưỡng OTP?" in sanitized
    assert "Chốt OQ-001?" not in sanitized

    bare_generic = (
        "Chọn đi?\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","question":"Áp dụng quy tắc mới?","multi":false,"options":[{"label":"Có","value":"Có"},{"label":"Không","value":"Không"}]} -->'
    )
    assert "AGENT_CHOICES_JSON" not in sanitize_agent_choice_cards(
        bare_generic, active_section="business_rules"
    )


def test_redundant_save_variants_and_cross_section_comparison_guard() -> None:
    import json
    from agents.sub_graph.shared.choices_prompt import (
        ensure_confirmation_choice_card,
        sanitize_agent_choice_cards,
    )

    for variant in (
        "Bạn có muốn tôi lưu vào artifact không?",
        "Xác nhận ghi nhận bản hiện tại vào hệ thống chứ?",
    ):
        assert "AGENT_CHOICES_JSON" not in ensure_confirmation_choice_card(
            variant, active_section="feature_definition", section_completed=True
        )
        tagged = (
            f"{variant}\n\n"
            f'<!-- AGENT_CHOICES_JSON:{{"kind":"confirm_update","section":"feature_definition","question":"{variant}","multi":false,"options":[{{"label":"Đồng ý: Lưu","value":"Lưu"}},{{"label":"Chưa","value":"Chưa"}}]}} -->'
        )
        assert "AGENT_CHOICES_JSON" not in sanitize_agent_choice_cards(
            tagged, active_section="feature_definition", section_completed=True
        )

    comparison_msg = "Bạn có muốn tôi sửa bước 2 cho khớp với Actor ở Feature Definition không?"
    out_comp = ensure_confirmation_choice_card(
        comparison_msg, active_section="workflow", section_completed=False
    )
    payload_comp = json.loads(
        out_comp.split("<!-- AGENT_CHOICES_JSON:", 1)[1].rsplit("-->", 1)[0]
    )
    assert "target_section" not in payload_comp["options"][0]
    assert "Không, để tôi tự chỉnh sửa" in payload_comp["options"][1]["value"]


def test_structured_choice_skips_llm_on_completed_open_invitation(monkeypatch) -> None:
    import asyncio
    from types import SimpleNamespace
    import litellm
    from agents.sub_graph.shared.choices_prompt import ensure_structured_choice_card

    calls = {"count": 0}

    async def _fail_if_called(**kwargs):
        calls["count"] += 1
        return SimpleNamespace(choices=[])

    monkeypatch.setattr(litellm, "acompletion", _fail_if_called)

    open_inv = (
        "Đã hoàn tất Business Rules.\n\n"
        "Bạn có muốn điều chỉnh thêm quy tắc nào trước khi chuyển tiếp không?"
    )
    out = asyncio.run(
        ensure_structured_choice_card(
            open_inv, active_section="business_rules", section_completed=True
        )
    )
    assert out == open_inv
    assert calls["count"] == 0


def test_mark_completed_section_questions_optional_partial_and_multi_line() -> None:
    from agents.sub_graph.shared.choices_prompt import mark_completed_section_questions_optional

    partial_msg = (
        "Các mục chính đã lưu tự động (phần dưới đây là optional).\n"
        "1. (Optional) Câu 1 đã đánh dấu?\n"
        "2. Câu 2 chưa đánh dấu?"
    )
    out_partial = mark_completed_section_questions_optional(
        partial_msg, section_completed=True
    )
    assert "2. (Optional) Câu 2 chưa đánh dấu?" in out_partial

    two_prose_questions = (
        "Đã hoàn thành.\n"
        "Bạn có muốn thêm ngoại lệ nào khác không?\n"
        "**Bạn có muốn điều chỉnh bước kiểm tra cuối không?**"
    )
    out_two = mark_completed_section_questions_optional(
        two_prose_questions, section_completed=True
    )
    assert "(Optional) Bạn có muốn thêm ngoại lệ nào khác không?" in out_two
    assert "**(Optional) Bạn có muốn điều chỉnh bước kiểm tra cuối không?**" in out_two


def test_wf_change_review_after_marks_optional_when_completed(monkeypatch) -> None:
    import asyncio
    from types import SimpleNamespace
    from google.genai import types
    from agents.sub_graph.workflow import agent as wf_agent

    monkeypatch.setenv("BA_ENABLE_STRUCTURED_CHOICE_FALLBACK", "false")

    ctx = SimpleNamespace(
        state={
            "current_turn": 3,
            "sections_status": {"workflow": "completed"},
            "last_validation": {"status": "passed"},
            "_ba_change_review": {
                "edited_section": "workflow",
                "turn": 3,
                "failed_checks": [],
            },
            "flags": {"wf": {"WF-F7": {"status": "PASS"}}},
        }
    )
    resp = SimpleNamespace(
        content=types.Content(
            role="model",
            parts=[
                types.Part(
                    text=(
                        "Đã cập nhật Workflow.\n\n"
                        "Bạn có muốn bổ sung thêm luồng ngoại lệ nào không?\n\n"
                        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"workflow","question":"Bạn có muốn tôi lưu bản Workflow này vào hệ thống không?","multi":false,"options":[{"label":"Đồng ý: Lưu ngay","value":"Lưu ngay"},{"label":"Chưa","value":"Chưa"}]} -->'
                    )
                )
            ],
        )
    )
    asyncio.run(wf_agent.wf_change_review_after(ctx, resp))
    out = resp.content.parts[0].text
    assert "AGENT_CHOICES_JSON" not in out
    assert "(Optional) Bạn có muốn bổ sung thêm luồng ngoại lệ nào không?" in out


def test_fd_f7_navigation_hint_for_out_of_feature_destination() -> None:
    from agents.sub_graph.feature_definition.nodes.flags_checker.logic import (
        validate_screen_specs_contract,
    )

    specs = [
        {"screen_id": "scr-a", "name": "A", "navigation": ["scr-b"]},
        {"screen_id": "scr-b", "name": "B", "navigation": ["scr-a", "ext-screen"]},
    ]
    continuity = {
        "has_successor": True,
        "handoffs": [
            {
                "branch_condition": "Hoàn tất",
                "successor_feature_title": "Feature 2",
                "exit_state": "Payload chuyển giao sang màn hình ext-screen",
            }
        ],
    }

    status, detail = validate_screen_specs_contract(specs, continuity)
    assert status == "FAIL"
    assert "scr-b → ext-screen" in detail
    assert "màn hình ngoài feature" in detail
    assert "continuity.handoffs" in detail

    status_generic, detail_generic = validate_screen_specs_contract(specs)
    assert status_generic == "FAIL"
    assert "scr-b → ext-screen" in detail_generic
    assert "continuity.handoffs" in detail_generic
    assert "có vẻ là màn hình ngoài feature" not in detail_generic

    fixed = [
        {"screen_id": "scr-a", "name": "A", "navigation": ["scr-b"]},
        {"screen_id": "scr-b", "name": "B", "navigation": ["scr-a"]},
    ]
    assert validate_screen_specs_contract(fixed, continuity)[0] == "PASS"


def test_interrogative_open_questions_and_completed_section_skip_confirm_synthesis() -> None:
    from agents.sub_graph.shared.choices_prompt import (
        ensure_confirmation_choice_card,
        sanitize_agent_choice_cards,
    )

    for polite_q in (
        "(Optional) Bạn có muốn tôi hỗ trợ gì thêm cho SEC-04 không?",
        "Bạn có muốn thêm phần nào khác trước khi kết thúc không?",
    ):
        assert "AGENT_CHOICES_JSON" not in ensure_confirmation_choice_card(
            polite_q, active_section="use_cases", section_completed=False
        )
        assert "AGENT_CHOICES_JSON" not in ensure_confirmation_choice_card(
            polite_q, active_section="use_cases", section_completed=True
        )

    stale_interrogative_card = (
        "(Optional) Bạn có muốn tôi hỗ trợ gì thêm cho SEC-04 không?\n\n"
        '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"use_cases","question":"(Optional) Bạn có muốn tôi hỗ trợ gì thêm cho SEC-04 không?","multi":false,"options":[{"label":"Đồng ý: Hỗ trợ gì thêm cho SEC-04","value":"Đồng ý, hãy hỗ trợ gì thêm cho SEC-04."},{"label":"Chưa áp dụng","value":"Không, để tôi tự chỉnh sửa thêm trước khi áp dụng."}]} -->'
    )
    assert "AGENT_CHOICES_JSON" not in sanitize_agent_choice_cards(
        stale_interrogative_card, active_section="use_cases", section_completed=True
    )

    completed_prose_proposal = (
        "Bạn thấy bản đề xuất trên đã ổn chưa? Hãy xác nhận để tôi lưu vào artifact."
    )
    assert "AGENT_CHOICES_JSON" not in ensure_confirmation_choice_card(
        completed_prose_proposal, active_section="use_cases", section_completed=True
    )


def test_resolve_active_chat_turn_respects_section_pending_user_and_stale_timeout() -> None:
    from datetime import datetime, timedelta, timezone
    from managers.service.features import _resolve_active_chat_turn
    from managers.service.schema import ChatHistoryResponse

    recent_ts = (datetime.now(timezone.utc) - timedelta(seconds=12)).isoformat()
    stale_ts = (datetime.now(timezone.utc) - timedelta(seconds=1200)).isoformat()

    assert _resolve_active_chat_turn(
        {"section": "workflow", "started_at": recent_ts},
        section="workflow",
        has_pending_user=True,
    ) == (True, recent_ts)

    assert _resolve_active_chat_turn(
        {"section": "workflow", "started_at": recent_ts},
        section="workflow",
        has_pending_user=False,
    ) == (False, None)

    assert _resolve_active_chat_turn(
        {"section": "workflow", "started_at": recent_ts},
        section="business_rules",
        has_pending_user=True,
    ) == (False, None)

    assert _resolve_active_chat_turn(
        {"section": "workflow", "started_at": stale_ts},
        section="workflow",
        has_pending_user=True,
    ) == (False, None)

    assert _resolve_active_chat_turn(
        None,
        section="workflow",
        has_pending_user=True,
    ) == (False, None)

    resp = ChatHistoryResponse(session_id="s1", messages=[])
    assert resp.is_running is False
    assert resp.active_started_at is None
