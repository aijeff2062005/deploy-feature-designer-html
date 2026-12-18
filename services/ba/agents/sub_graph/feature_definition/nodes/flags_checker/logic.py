"""Evaluation logic for Feature Definition completion flags.

Pure logic functions that compute flag statuses from artifact data.
Used by both the before_model_callback (LlmAgent) and tests.
"""

from __future__ import annotations

from typing import Any

from agents.sub_graph.feature_definition.constants import (
    FAIL,
    MISSING_VALUE,
    NOT_YET_REASONABLE,
    PASS,
    PENDING_SEMANTIC,
    WARNING,
)
from agents.sub_graph.shared.flag_helpers import (
    content_hash,
    flag_dict as _flag,
    was_passed as _was_passed,
)
from utils import logging

logger = logging()

FD_SCREEN_SPECS_FLAG_ID = "FD-F7"
FD_SCREEN_SPECS_FLAG_LABEL = "Danh sách màn hình & điều hướng (Screen Specs)"


def _continuity_destination_text(continuity: Any) -> str:
    """Lower-cased text of outgoing handoff destinations, used to spot out-of-feature targets."""
    if not isinstance(continuity, dict):
        return ""
    records = [continuity, *[h for h in (continuity.get("handoffs") or []) if isinstance(h, dict)]]
    parts: list[str] = []
    for record in records:
        for key in (
            "successor_feature_id",
            "successor_feature_title",
            "branch_condition",
            "exit_state",
            "deferred_scope",
        ):
            value = record.get(key)
            if isinstance(value, (list, tuple)):
                parts.extend(str(item) for item in value)
            elif value:
                parts.append(str(value))
    return " ".join(parts).casefold()


def _external_target_hint(invalid_targets: list[tuple[str, str]], continuity: Any) -> str:
    """Explain how to fix navigation targets that do not belong to this feature."""
    destination_text = _continuity_destination_text(continuity)
    external = [
        target for _, target in invalid_targets
        if destination_text and str(target).strip().casefold() in destination_text
    ]
    if external:
        return (
            " Đích " + ", ".join(sorted(set(external)))
            + " có vẻ là màn hình ngoài feature (đã xuất hiện trong phần bàn giao). "
            "Hãy bỏ đích này khỏi navigation và chỉ ghi nó trong continuity.handoffs."
        )
    return (
        " Nếu đích này thuộc feature khác (ngoài feature), hãy bỏ khỏi navigation và ghi vào "
        "continuity.handoffs; nếu là màn hình của feature này, hãy khai báo screen_id tương ứng."
    )


def validate_screen_specs_contract(
    raw_specs: Any, continuity: Any = None
) -> tuple[str, str]:
    """Validate feature_definition.screen_specs against Designer's navigation contract.

    Returns ``(status, detail)`` where ``status`` is one of ``PASS``,
    ``MISSING_VALUE``, or ``FAIL``. ``continuity`` is optional and only used to
    produce a clearer hint when a navigation target is an out-of-feature destination.
    """
    if not isinstance(raw_specs, list) or not raw_specs:
        return (
            MISSING_VALUE,
            "Chưa khai báo danh sách màn hình (screen_specs) cho Designer. "
            "Cần ít nhất 1 màn hình kèm mã screen_id và danh sách điều hướng (navigation).",
        )
    if any(not isinstance(item, dict) for item in raw_specs):
        return (
            FAIL,
            "Mỗi mục trong screen_specs phải là một đối tượng hợp lệ gồm screen_id và navigation.",
        )

    screen_ids: set[str] = set()
    missing_id_indexes: list[str] = []
    for idx, item in enumerate(raw_specs, start=1):
        sid = str(item.get("screen_id") or item.get("id") or "").strip()
        if not sid:
            missing_id_indexes.append(f"#{idx}")
        else:
            screen_ids.add(sid)
    if missing_id_indexes:
        return (
            FAIL,
            "Các màn hình trong screen_specs thiếu mã screen_id: "
            + ", ".join(missing_id_indexes)
            + ".",
        )

    unreviewed = [
        str(item.get("screen_id") or item.get("id") or item.get("name") or "unnamed")
        for item in raw_specs
        if not isinstance(item.get("navigation"), list)
    ]
    if unreviewed:
        return (
            FAIL,
            "Chưa rà soát điều hướng (navigation) cho các màn hình: "
            + ", ".join(unreviewed)
            + " (dùng [] nếu màn hình không có điều hướng nội bộ).",
        )

    invalid_pairs = [
        (str(item.get("screen_id") or item.get("id")), str(target).strip())
        for item in raw_specs
        for target in item.get("navigation", [])
        if str(target).strip() not in screen_ids
    ]
    if invalid_pairs:
        return (
            FAIL,
            "Đích điều hướng trong screen_specs không khớp screen_id nào của feature: "
            + ", ".join(f"{src} → {dst}" for src, dst in invalid_pairs)
            + "."
            + _external_target_hint(invalid_pairs, continuity),
        )

    return PASS, ""


def check_fd_flags_logic(ctx) -> dict[str, Any]:
    """Evaluate 7 completion flags for Feature Definition artifacts."""
    fd = ctx.state.get("artifacts", {}).get("feature_definition", {})
    logger.info(f"check_fd_flags_logic: [ARTIFACT STATE] FD Artifact = {fd}")

    existing_flags = dict(ctx.state.get("flags", {}).get("fd", {}))
    flags: dict[str, dict[str, Any]] = {}

    # P1: FD-F1 Goal — semantic flag
    goal = fd.get("goal", "")
    goal_hash = content_hash(goal)
    if not goal or not str(goal).strip():
        flags["FD-F1"] = _flag(
            1,
            "Mục tiêu tính năng (Goal)",
            MISSING_VALUE,
            "Mục tiêu & lý do tồn tại của tính năng (WHY) chưa được khai báo.",
        )
    elif _was_passed(existing_flags, "FD-F1", current_hash=goal_hash):
        flags["FD-F1"] = _flag(
            1, "Mục tiêu tính năng (Goal)", PASS, content_hash_val=goal_hash
        )
    else:
        flags["FD-F1"] = _flag(
            1,
            "Mục tiêu tính năng (Goal)",
            PENDING_SEMANTIC,
            "Cần xác nhận mục tiêu & giá trị của tính năng.",
            content_hash_val=goal_hash,
        )

    # P2: FD-F2 Actors >= 2 — logic flag
    actors = fd.get("actors", [])
    actors_len = len(actors) if isinstance(actors, list) else 0
    if actors_len == 0:
        flags["FD-F2"] = _flag(
            2,
            "Đối tượng sử dụng & Hệ thống (Actors)",
            MISSING_VALUE,
            "Chưa khai báo đối tượng sử dụng hoặc hệ thống liên quan.",
        )
    elif actors_len >= 2:
        flags["FD-F2"] = _flag(2, "Đối tượng sử dụng & Hệ thống (Actors)", PASS)
    else:
        flags["FD-F2"] = _flag(
            2,
            "Đối tượng sử dụng & Hệ thống (Actors)",
            FAIL,
            f"Cần ít nhất 2 đối tượng/hệ thống, hiện có {actors_len}.",
        )

    # P3: FD-F3 Scope In >= 1 — logic flag
    scope_in = fd.get("scope_in", [])
    scope_in_len = len(scope_in) if isinstance(scope_in, list) else 0
    if scope_in_len == 0:
        flags["FD-F3"] = _flag(
            3,
            "Phạm vi thực hiện (Scope In)",
            MISSING_VALUE,
            "Chưa khai báo tính năng trong phạm vi.",
        )
    else:
        flags["FD-F3"] = _flag(3, "Phạm vi thực hiện (Scope In)", PASS)

    # P4: FD-F5 Scope Conflict — semantic flag
    scope_out = fd.get("scope_out", [])
    has_both_scopes = (
        isinstance(scope_in, list)
        and scope_in
        and isinstance(scope_out, list)
        and scope_out
    )
    scope_hash = content_hash({"scope_in": scope_in, "scope_out": scope_out})
    if not has_both_scopes:
        flags["FD-F5"] = _flag(
            4,
            "Kiểm tra mâu thuẫn phạm vi",
            PASS,
            "Chưa đủ dữ liệu để mâu thuẫn.",
            content_hash_val=scope_hash,
        )
    elif _was_passed(existing_flags, "FD-F5", current_hash=scope_hash):
        flags["FD-F5"] = _flag(
            4, "Kiểm tra mâu thuẫn phạm vi", PASS, content_hash_val=scope_hash
        )
    else:
        flags["FD-F5"] = _flag(
            4,
            "Kiểm tra mâu thuẫn phạm vi",
            PENDING_SEMANTIC,
            "Cần kiểm tra mâu thuẫn giữa Scope In và Scope Out.",
            content_hash_val=scope_hash,
        )

    # P5: FD-F4 Scope Out >= 1 — warning flag (non-blocking)
    scope_out_len = len(scope_out) if isinstance(scope_out, list) else 0
    if scope_out_len >= 1:
        flags["FD-F4"] = _flag(5, "Phạm vi loại trừ (Scope Out)", PASS)
    else:
        flags["FD-F4"] = _flag(
            5,
            "Phạm vi loại trừ (Scope Out)",
            WARNING,
            "Khuyến nghị khai báo để tránh scope creep.",
        )

    # Auto-reset NOT_YET_REASONABLE → PENDING_SEMANTIC
    for f_id, f_info in flags.items():
        old = existing_flags.get(f_id, {})
        if (
            old.get("status") == NOT_YET_REASONABLE
            and f_info["status"] == PENDING_SEMANTIC
        ):
            logger.info(
                f"check_fd_flags_logic: Reset {f_id} from NOT_YET_REASONABLE → PENDING_SEMANTIC"
            )

    continuity = fd.get("continuity") or {}
    missing = []
    if not isinstance(continuity, dict):
        continuity = {}
    if continuity.get("has_successor") not in (True, False):
        missing.append("xác định có điểm bàn giao/đích ngoài feature hay không")
    if continuity.get("has_successor") is True:
        handoffs = continuity.get("handoffs") or []
        if not handoffs and continuity.get("exit_state"):
            handoffs = [{
                "branch_condition": continuity.get("exit_state"),
                "successor_feature_id": continuity.get("successor_feature_id"),
                "successor_feature_title": continuity.get("successor_feature_title"),
                "exit_state": continuity.get("exit_state"),
                "deferred_scope": continuity.get("deferred_scope") or [],
            }]
        if not handoffs:
            missing.append("ít nhất một nhánh bàn giao")
        for index, handoff in enumerate(handoffs, start=1):
            branch_missing = []
            if not handoff.get("branch_condition"):
                branch_missing.append("điều kiện nhánh")
            if not (handoff.get("successor_feature_id") or handoff.get("successor_feature_title")):
                branch_missing.append("tên feature hoặc màn hình đích")
            if not handoff.get("exit_state"):
                branch_missing.append("kết quả/trạng thái bàn giao (mô tả bằng ngôn ngữ thường)")
            deferred_scope = handoff.get("deferred_scope") or []
            if isinstance(deferred_scope, str):
                deferred_scope = [deferred_scope]
            if not any(str(item).strip() for item in deferred_scope):
                branch_missing.append("chưa ghi nhận phạm vi nghiệp vụ thuộc feature tiếp nối (deferred_scope)")
            if branch_missing:
                missing.append(f"nhánh đi {index}: " + ", ".join(branch_missing))

    if continuity.get("has_predecessor") is True:
        incoming = continuity.get("incoming_handoffs") or []
        if not incoming and continuity.get("predecessor_feature_id"):
            incoming = [{
                "predecessor_feature_id": continuity.get("predecessor_feature_id"),
                "predecessor_feature_title": continuity.get("predecessor_feature_title"),
                "predecessor_version": continuity.get("predecessor_version"),
                "predecessor_end_state_id": continuity.get("predecessor_end_state_id"),
                "entry_state": continuity.get("entry_state"),
            }]
        if not incoming:
            missing.append("ít nhất một nhánh kế thừa từ Wiki đã duyệt")
        for index, handoff in enumerate(incoming, start=1):
            branch_missing = []
            if not (handoff.get("predecessor_feature_id") or handoff.get("predecessor_feature_title")):
                branch_missing.append("feature nguồn")
            if not handoff.get("predecessor_version"):
                branch_missing.append("version đã duyệt")
            if not handoff.get("predecessor_end_state_id"):
                branch_missing.append("mã End State nguồn")
            if not handoff.get("entry_state"):
                branch_missing.append("điều kiện đầu vào kiểm chứng được")
            if branch_missing:
                missing.append(f"nhánh vào {index}: " + ", ".join(branch_missing))

    if missing:
        flags["FD-F6"] = _flag(
            6,
            "Liên kết giữa các feature",
            MISSING_VALUE,
            "Cần hoàn tất " + "; ".join(missing) + ".",
        )
    else:
        flags["FD-F6"] = _flag(6, "Liên kết giữa các feature", PASS)

    # P7: FD-F7 Screen Specs & in-feature navigation contract — logic blocker flag
    specs_status, specs_detail = validate_screen_specs_contract(
        fd.get("screen_specs"), fd.get("continuity")
    )
    flags[FD_SCREEN_SPECS_FLAG_ID] = _flag(
        7,
        FD_SCREEN_SPECS_FLAG_LABEL,
        specs_status,
        specs_detail,
    )

    all_flags = dict(ctx.state.get("flags", {}))
    all_flags["fd"] = flags
    ctx.state["flags"] = all_flags

    from agents.ba_agent.section_gate import sync_sections_status_from_flags

    sync_sections_status_from_flags(ctx.state)
    logger.info(f"fd_flags_checker_node: Evaluated flags={flags}")
    return flags
