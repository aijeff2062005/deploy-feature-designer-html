"""Unit tests for the domain-agnostic BA Package Guard module."""

from __future__ import annotations

from app.workflow.ba_guard import (
    extract_screen_ba_constraints,
    format_ba_guard_prompt_snippet,
    validate_html_against_ba,
)


def test_extract_screen_ba_constraints_collects_fields_actions_and_rules() -> None:
    approved = {
        "visible_copy": ["Số điện thoại", "Mật khẩu"],
        "default_actions": ["Đăng nhập"],
    }
    screen_spec = {
        "fields": [{"label": "Mã căn hộ", "rule": "BR-01"}],
        "actions": ["Quên mật khẩu"],
        "rules": [{"id": "BR-02", "description": "Mật khẩu tối thiểu 8 ký tự"}],
    }
    ba_package = {
        "payload": {
            "artifacts": {
                "business_rules": [
                    {"id": "BR-03", "rule": "Khóa tài khoản sau 5 lần nhập sai"},
                ]
            }
        }
    }

    constraints = extract_screen_ba_constraints(
        approved,
        screen_spec,
        allowed_screen_ids=["login", "central-hub"],
        ba_package=ba_package,
    )

    field_labels = [item["label"] for item in constraints["required_fields"]]
    action_labels = [item["label"] for item in constraints["required_actions"]]
    rule_ids = [item["id"] for item in constraints["business_rules"]]

    assert "Số điện thoại" in field_labels
    assert "Mật khẩu" in field_labels
    assert "Mã căn hộ" in field_labels
    assert "Đăng nhập" in action_labels
    assert "Quên mật khẩu" in action_labels
    assert "BR-02" in rule_ids
    assert "BR-03" in rule_ids
    assert constraints["allowed_screen_ids"] == ["login", "central-hub"]


def test_validate_html_against_ba_passes_valid_html() -> None:
    constraints = extract_screen_ba_constraints(
        {"visible_copy": ["Email", "Mật khẩu"], "default_actions": ["Đăng nhập"]},
        {},
        allowed_screen_ids=["login", "home"],
    )
    html = """
    <main>
      <label>Email</label><input type="email" />
      <label>Mật khẩu</label><input type="password" />
      <button data-goto="home">Đăng nhập</button>
    </main>
    """

    result = validate_html_against_ba(html, constraints)

    assert result["valid"] is True
    assert result["violations"] == []


def test_validate_html_against_ba_detects_missing_field_action_and_bad_goto() -> None:
    constraints = extract_screen_ba_constraints(
        {"visible_copy": ["Mật khẩu"], "default_actions": ["Đăng nhập"]},
        {},
        allowed_screen_ids=["login", "home"],
    )
    html = """
    <main>
      <label>Số điện thoại</label><input type="tel" />
      <button data-goto="unknown-screen">Tiếp tục</button>
    </main>
    """

    result = validate_html_against_ba(html, constraints)

    assert result["valid"] is False
    codes = {item["code"] for item in result["violations"]}
    assert "MISSING_REQUIRED_FIELD" in codes
    assert "MISSING_REQUIRED_ACTION" in codes
    assert "INVALID_NAVIGATION" in codes


def test_validate_html_against_ba_empty_constraints_passes() -> None:
    result = validate_html_against_ba("<div>Hello</div>", extract_screen_ba_constraints({}, {}))
    assert result["valid"] is True
    assert result["violations"] == []


def test_format_ba_guard_prompt_snippet_is_compact() -> None:
    constraints = extract_screen_ba_constraints(
        {"visible_copy": ["Họ tên"], "default_actions": ["Gửi"]},
        {"rules": ["Kiểm tra hợp lệ trước khi gửi"]},
        allowed_screen_ids=["form", "done"],
    )
    snippet = format_ba_guard_prompt_snippet(constraints)
    assert "Họ tên" in snippet
    assert "Gửi" in snippet
    assert "form, done" in snippet


def test_validate_html_against_ba_skips_preexisting_mismatches_with_baseline() -> None:
    constraints = extract_screen_ba_constraints(
        {"visible_copy": ["Thông tin mô tả chung"], "default_actions": ["Nhấn Tiếp tục"]},
        {},
        allowed_screen_ids=["step1", "step2"],
    )
    baseline_html = "<main><h1>Tiêu đề</h1><button>Tiếp tục</button></main>"
    edited_html = '<main><h1 style="color: #7c3aed;">Tiêu đề</h1><button>Tiếp tục</button></main>'

    result = validate_html_against_ba(edited_html, constraints, baseline_html=baseline_html)

    assert result["valid"] is True
    assert result["violations"] == []


def test_validate_html_against_ba_catches_removed_button_with_prefix() -> None:
    constraints = extract_screen_ba_constraints(
        {"visible_copy": ["Thông tin mô tả chung"], "default_actions": ["Nhấn Tiếp tục"]},
        {},
        allowed_screen_ids=["step1", "step2"],
    )
    baseline_html = "<main><h1>Tiêu đề</h1><button>Tiếp tục</button></main>"
    edited_html = '<main><h1 style="color: #7c3aed;">Tiêu đề</h1></main>'

    result = validate_html_against_ba(edited_html, constraints, baseline_html=baseline_html)

    assert result["valid"] is False
    assert [item["code"] for item in result["violations"]] == ["MISSING_REQUIRED_ACTION"]
