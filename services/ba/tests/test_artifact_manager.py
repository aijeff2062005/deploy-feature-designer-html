from agents.sub_graph.feature_definition.schemas import FeatureDefinitionData
from managers.artifact.artifact_manager import (
    ArtifactManager,
    FeatureDefinitionFlags,
    FlagStatus,
    evaluate_feature_definition_flags,
    merge_feature_definition_data,
)


def test_merge_feature_definition_data() -> None:
    current = FeatureDefinitionData(
        goal="Tối ưu trải nghiệm thanh toán",
        actors=["Customer"],
        scope_in=["Thanh toán QR"],
        scope_out=["Thanh toán tiền mặt"],
    )

    delta = FeatureDefinitionData(
        goal="",  # Rỗng -> không đè goal cũ
        actors=["Customer", "Payment Gateway"],  # Full danh sách mới
        scope_in=["Thanh toán QR", "Thanh toán Ví điện tử"],  # Full danh sách mới
        scope_out=[],
    )

    merged = merge_feature_definition_data(current, delta)

    assert merged.goal == "Tối ưu trải nghiệm thanh toán"
    assert merged.actors == [
        "ACT-CUSTOMER: Customer",
        "ACT-PAYMENT-GATEWAY: Payment Gateway",
    ]
    assert merged.scope_in == ["Thanh toán QR", "Thanh toán Ví điện tử"]
    assert merged.scope_out == []

    # Omitted lists preserve current values; supplied lists replace them.
    partial = merge_feature_definition_data(
        merged,
        FeatureDefinitionData(goal=None, actors=["ACT-ADMIN: Admin"], scope_in=None),
    )
    assert partial.actors == ["ACT-ADMIN: Admin"]
    assert partial.scope_in == merged.scope_in


def test_canonicalize_actor_accepts_common_act_formats() -> None:
    from managers.artifact.artifact_manager import canonicalize_actor

    assert canonicalize_actor("ACT-KHACH (Người mua)") == "ACT-KHACH: Người mua"
    assert canonicalize_actor("ACT-ADMIN - Quản trị viên") == "ACT-ADMIN: Quản trị viên"
    assert canonicalize_actor("Quản lý đơn") == "ACT-QUAN-LY-DON: Quản lý đơn"
    assert (
        canonicalize_actor("ACT-ACT-KHACH-NGUOI-MUA: ACT-KHACH (Người mua)")
        == "ACT-KHACH: Người mua"
    )


def test_legacy_actor_id_is_repaired_for_projection() -> None:
    from managers.service.state_helpers import _artifact_for_section

    state = {
        "artifacts": {
            "feature_definition": {
                "actors": ["ACT-ACT-KHACH-NGUOI-MUA: ACT-KHACH (người mua)"]
            }
        }
    }
    assert _artifact_for_section(state, "feature_definition")["actors"] == [
        "ACT-KHACH: người mua"
    ]


def test_evaluate_feature_definition_flags() -> None:
    # Kịch bản 1: Đủ thông tin -> PASS tất cả Blocker Flags
    valid_data = FeatureDefinitionData(
        goal="Tăng tỷ lệ chuyển đổi đơn hàng qua QR",
        actors=["Customer", "Payment System"],
        scope_in=["Tạo mã QR động"],
        scope_out=["Thực hiện hoàn tiền thủ công"],
    )

    flags, is_completable = evaluate_feature_definition_flags(valid_data)

    assert flags.FD_F1 == FlagStatus.PASS
    assert flags.FD_F2 == FlagStatus.PASS
    assert flags.FD_F3 == FlagStatus.PASS
    assert flags.FD_F4 == FlagStatus.PASS
    assert is_completable is True

    # Kịch bản 2: Thiếu Actors & Scope In -> FAIL
    incomplete_data = FeatureDefinitionData(
        goal="Cần tính năng mới",
        actors=["Customer"],  # Mới có 1 actor -> FD_F2 FAIL
        scope_in=[],  # Rỗng -> FD_F3 FAIL
        scope_out=[],
    )

    flags_inc, is_completable_inc = evaluate_feature_definition_flags(incomplete_data)
    assert flags_inc.FD_F2 == FlagStatus.FAIL
    assert flags_inc.FD_F3 == FlagStatus.FAIL
    assert is_completable_inc is False


def test_artifact_manager_in_memory_session_isolation() -> None:
    manager = ArtifactManager()
    session_1 = "sess_001"
    session_2 = "sess_002"

    delta_1 = FeatureDefinitionData(
        goal="Feature Session 1",
        actors=["User", "System"],
        scope_in=["Scope 1"],
    )

    delta_2 = FeatureDefinitionData(
        goal="Feature Session 2",
        actors=["Admin", "System"],
        scope_in=["Scope 2"],
    )

    merged_1, flags_1, completable_1 = manager.update_feature_definition(
        session_1, delta_1
    )
    merged_2, flags_2, completable_2 = manager.update_feature_definition(
        session_2, delta_2
    )

    assert manager.get_feature_definition(session_1).goal == "Feature Session 1"
    assert manager.get_feature_definition(session_2).goal == "Feature Session 2"


def test_canonicalize_actor_strips_vietnamese_diacritics_in_act_id() -> None:
    from managers.artifact.artifact_manager import canonicalize_actor, resolve_canonical_actor_id

    assert (
        canonicalize_actor("ACT-HE-THỐNG-EMAIL-SMS: Hệ thống Email/SMS")
        == "ACT-HE-THONG-EMAIL-SMS: Hệ thống Email/SMS"
    )
    assert (
        canonicalize_actor("ACT-NGƯỜI-DÙNG (Người dùng cuối)")
        == "ACT-NGUOI-DUNG: Người dùng cuối"
    )
    fd_actors = [
        "ACT-NGUOI-DUNG-CUOI: Người dùng cuối",
        "ACT-HE-THONG-EMAIL-SMS: Hệ thống Email/SMS",
    ]
    assert (
        resolve_canonical_actor_id("ACT-HE-THỐNG-EMAIL-SMS", fd_actors)
        == "ACT-HE-THONG-EMAIL-SMS"
    )
    assert (
        resolve_canonical_actor_id("Hệ thống Email/SMS", fd_actors)
        == "ACT-HE-THONG-EMAIL-SMS"
    )
    assert resolve_canonical_actor_id("ACT-STRANGER", fd_actors) == "ACT-STRANGER"


def test_uc_merge_and_flags_self_heal_diacritic_actor_id() -> None:
    from types import SimpleNamespace
    from agents.sub_graph.use_cases.merge import check_uc_flags_logic, merge_use_cases
    from agents.sub_graph.use_cases.schemas import AcceptanceCriterion, UseCaseItem, UseCasesData

    fd_actors = [
        "ACT-NGUOI-DUNG: Người dùng",
        "ACT-HE-THONG-EMAIL-SMS: Hệ thống Email/SMS",
    ]
    delta = UseCasesData(
        use_cases=[
            UseCaseItem(
                id="UC-01",
                actor_id="ACT-HE-THỐNG-EMAIL-SMS",
                statement="Là Hệ thống Email/SMS, tôi muốn gửi OTP để xác thực tài khoản.",
                rule_ids=["BR-01"],
                acceptance_criteria=[
                    AcceptanceCriterion(given="Có yêu cầu OTP", when="Gửi OTP", then="Gửi thành công")
                ],
            )
        ]
    )
    merged, _ = merge_use_cases([], delta, fd_actors=fd_actors)
    assert merged[0]["actor_id"] == "ACT-HE-THONG-EMAIL-SMS"

    # Also verify check_uc_flags_logic self-heals a legacy typo already stored in state.
    ctx = SimpleNamespace(
        state={
            "artifacts": {
                "feature_definition": {"actors": fd_actors},
                "business_rules": [{"id": "BR-01"}],
                "use_cases": [
                    {
                        "id": "UC-01",
                        "actor_id": "ACT-NGUOI-DUNG",
                        "statement": "Là người dùng, tôi muốn đăng nhập để dùng hệ thống.",
                        "rule_ids": ["BR-01"],
                        "acceptance_criteria": [
                            {"id": "AC-01", "given": "Có tài khoản", "when": "Đăng nhập", "then": "Thành công"}
                        ],
                    },
                    {
                        "id": "UC-02",
                        "actor_id": "ACT-HE-THỐNG-EMAIL-SMS",
                        "statement": "Là hệ thống, tôi muốn gửi OTP để xác thực.",
                        "rule_ids": ["BR-01"],
                        "acceptance_criteria": [
                            {"id": "AC-02", "given": "Có yêu cầu", "when": "Gửi", "then": "Đã gửi"}
                        ],
                    },
                ],
            },
            "flags": {},
            "sections_status": {},
            "active_section": "use_cases",
        }
    )
    flags = check_uc_flags_logic(ctx)
    assert flags["UC-F3"]["status"] == "PASS"
    assert flags["UC-F6"]["status"] == "PASS"
    assert ctx.state["artifacts"]["use_cases"][1]["actor_id"] == "ACT-HE-THONG-EMAIL-SMS"
