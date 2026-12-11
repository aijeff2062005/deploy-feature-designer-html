"""Regression coverage for explicit Workflow tables and boundary attachments."""

from managers.control.bpmn import assemble_flow_graph, parse_workflow_steps, workflow_connection_issues
from managers.control.bpmn_elk import build_elk_bpmn_json


WORKFLOW = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 01 | User | Submit. | — | — |
| Step 02 | System | Evaluate. | — | XOR |
| Step 03 | System | Complete. | — | — |

## Sequence Flows
| Source Step | Target |
|---|---|
| Step 01 | Step 02 |

## Alternative Flows
| ID | Source Step | Branch Condition | Target |
|---|---|---|---|
| AF-01 | Step 02 | Accepted | Step 03 |
| AF-02 | Step 02 | Retry | Step 01 |

## Exception Flows
| ID | Source Step | Branch Condition | Handling | Target | BR |
|---|---|---|---|---|---|
| EX-SYS-01 | Step 03 | Service error | Recover safely | Step 01 | — |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 03 | Completed | Done |
"""


def test_explicit_routes_do_not_gain_row_order_edges():
    assert workflow_connection_issues(WORKFLOW) == []
    graph = assemble_flow_graph(feature_title="Example", workflow_md=WORKFLOW)
    edges = {(e["source"], e["target"]) for e in graph["edges"]}
    assert ("Gateway_2", "Task_1") in edges
    assert ("Gateway_2", "Task_3") in edges
    assert ("Task_1", "Task_2") in edges
    assert ("Task_3", "Task_1") not in edges
    elk = build_elk_bpmn_json(graph)
    children = elk["children"][0]["children"][0]["children"]
    host = next(node for lane in children for node in lane["children"] if node["id"] == "Task_3")
    assert host["boundaryEvents"][0]["attachedToRef"] == "Task_3"
    assert host["boundaryEvents"][0]["bpmn"]["eventDefinitionType"] == "error"


def test_missing_target_and_duplicate_step_block_generation():
    broken = WORKFLOW.replace("| Step 03 | System", "| Step 02 | System")
    issues = workflow_connection_issues(broken)
    assert any("Duplicate Workflow ID" in issue for issue in issues)
    assert any("Unresolved connection" in issue for issue in issues)


def test_non_step_rows_never_become_main_tasks():
    markdown = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| 01 | User | Submit | — | — |
| EX-01 | Step 01 | Error | Handle | Step 01 | BR-X |
| BR-X | Step 01 |
"""
    assert len(parse_workflow_steps(markdown)["steps"]) == 1


def test_natural_legacy_workflow_infers_sources_and_end_state_af_refs():
    natural_md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Mở trang đăng nhập hoặc chọn kích hoạt (`AF-01`). | BR-01 | XOR |
| Step 2 | ACT-USER | Nhấn nút Đăng nhập. | BR-01 | None |
| Step 3 | ACT-SYS | Xác thực thông tin (lỗi chuyển `E-01`) và điều hướng trang chủ. | BR-01 | XOR → ES-01 |

## Alternative Flows
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| AF-01 | ACT-USER | Nhập mã kích hoạt tài khoản. | BR-02 | None |

## Exception Flows
| ID | Scenario | System Handling | BR |
|---|---|---|---|
| E-01 | Sai mật khẩu | Báo lỗi và khóa tạm thời. | BR-01 |

## End States
| ID | Description | Branch Condition |
|---|---|---|
| ES-01 | Đăng nhập thành công | Kết thúc `Step 3`. |
| ES-02 | Kích hoạt thành công | Hoàn tất `AF-01`. |
| ES-03 | Đăng nhập thất bại | Phát sinh `E-01`. |
"""
    assert workflow_connection_issues(natural_md) == []
    graph = assemble_flow_graph(feature_title="Auth", workflow_md=natural_md)
    assert graph["nodes"] and graph["edges"]


def test_explicit_source_step_and_target_columns_without_sequence_flows_section():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
| :--- | :--- | :--- | :--- | :--- |
| **Step 1** | `ACT-USER` | Nhập thông tin đăng nhập. | `BR-01` | `XOR` |
| **Step 2** | `ACT-SYS` | Kiểm tra mật khẩu (lỗi `E-01`) và điều hướng. | `BR-01` | `XOR -> ES-01` |
| **Step 3** | `ACT-USER` | Xác nhận phiên. | `BR-01` | `None` |

## Alternative Flows
| ID | Source Step | Branch Condition | Target |
| :--- | :--- | :--- | :--- |
| **AF-01** | Step 1 | Nhấn kích hoạt | AF-02 |
| **AF-02** | AF-01 | Hoàn tất kích hoạt (lỗi `E-02`) | Step 1 |

## Exception Flows
| ID | Source Step | Branch Condition | Handling | Target | BR |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **E-01** | Step 2 | Sai mật khẩu | Báo lỗi nhập lại | Step 1 | `BR-01` |
| **E-02** | AF-02 | Mã kích hoạt sai | Báo lỗi nhập lại | AF-01 | `BR-02` |

## End States
| ID | Source Step | Branch Condition | End State |
| :--- | :--- | :--- | :--- |
| **ES-01** | Step 2 | Thành công | `Trang chủ` |
"""
    assert workflow_connection_issues(md) == []
    graph = assemble_flow_graph(feature_title="Auth Explicit", workflow_md=md)
    assert graph["nodes"] and graph["edges"]


def test_slug_transliterates_vietnamese_cleanly_and_bounds_length():
    from managers.control.bpmn import _slug

    slug = _slug("XÁC THỰC CƯ DÂN, KHÔI PHỤC MẬT KHẨU & ĐĂNG XUẤT", "FEATURE", max_len=28)
    assert slug.startswith("XAC_THUC_CU_DAN")
    assert "_C_TH_C_" not in slug
    assert len(slug) <= 28
    assert not slug.endswith("_")


def test_compact_task_label_and_bpmn_documentation():
    from managers.control.bpmn import _compact_task_label, build_bpmn_xml

    long_action = (
        "Kiểm tra dữ liệu nhập, trạng thái khóa `15 phút` và đối khớp mật khẩu "
        "(nếu vi phạm rẽ sang `E-01`). Khi hợp lệ, cấp phát `session_token` (`24 giờ` hoặc `30 ngày`) "
        "và điều hướng vào Màn hình chính `trang-chu-cu-dan`."
    )
    compact = _compact_task_label(long_action)
    assert len(compact) <= 56
    assert "E-01" not in compact

    md = (
        "## Main Flow\n"
        "| Step | Actor | Action | BR | Gateway |\n"
        "|---|---|---|---|---|\n"
        "| Step 1 | User | Mở màn hình đăng nhập. | BR-01 | None |\n"
        f"| Step 2 | System | {long_action} | BR-01 | None |\n"
        "| Step 3 | System | Hoàn tất phiên. | BR-01 | None -> ES-01 |\n\n"
        "## End States\n"
        "| ID | Source Step | Branch Condition | End State |\n"
        "|---|---|---|---|\n"
        "| ES-01 | Step 3 | Thành công | Trang chủ |\n"
    )
    xml = build_bpmn_xml(feature_title="Auth", workflow_md=md, prefer_elk=False)
    assert "<bpmn:documentation>" in xml
    assert "trang-chu-cu-dan" in xml
    assert "BR: BR-01" in xml


def test_exception_source_inferred_from_alternative_flow():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Xem hóa đơn (hoặc nhập mã tại `AF-02`) rồi xác nhận. | BR-01 | XOR |
| Step 2 | ACT-SYS | Kiểm tra và xử lý thanh toán. | BR-01 | None |
| Step 3 | ACT-SYS | Xuất biên lai và hoàn tất. | BR-01 | None -> ES-01 |

## Alternative Flows
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| `AF-02` | ACT-USER | Nhập mã giảm giá; `ACT-SYS` kiểm tra (nếu lỗi rẽ sang `E-03`, ngược lại `→ quay lại Step 1`). | BR-01 | XOR |

## Exception Flows
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| `E-03` | ACT-SYS | Báo lỗi mã giảm giá không hợp lệ (`→ quay lại Step 1`). | BR-01 | XOR |

## End States
| ID | Description | Branch Condition |
|---|---|---|
| ES-01 | Thành công | Hoàn tất `Step 1` → `Step 3`. |
"""
    assert workflow_connection_issues(md) == []
    graph = assemble_flow_graph(feature_title="Billing", workflow_md=md)
    edge_pairs = {(e["source"], e["target"]) for e in graph["edges"]}
    assert ("Task_Alternative_1", "Task_Exception_1") in edge_pairs


def test_chained_alternative_flows_via_source_step_have_valid_destinations():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-GUEST | Nhập SĐT và mật khẩu. | BR-01 | XOR |
| Step 2 | ACT-SYS | Xác thực và hoàn tất. | BR-01 | None -> ES-01 |

## Alternative Flows
| ID | Source Step | Branch Condition | Target |
|---|---|---|---|
| AF-01 | Step 1 | Nhấn liên kết Đăng ký hội viên | Mở màn hình đăng ký |
| AF-02 | AF-01 | Nhấn nút Tạo tài khoản | Hệ thống xử lý đăng ký |
| AF-03 | AF-02 | Hoàn tất tạo tài khoản hợp lệ | Quay về đăng nhập |

## Exception Flows
| ID | Source Step | Branch Condition | Handling | Target | BR |
|---|---|---|---|---|---|
| E-01 | Step 2 | Sai mật khẩu | Báo lỗi | Step 1 | BR-01 |
| E-02 | AF-02 | SĐT đã tồn tại | Báo lỗi | AF-01 | BR-02 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 2 | Thành công | Đăng nhập thành công |
| ES-02 | AF-03 | Hoàn tất tạo tài khoản hợp lệ | Quay về đăng nhập |
"""
    assert workflow_connection_issues(md) == []


def test_single_outgoing_xor_gateway_on_final_step_is_collapsed():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-MEMBER | Mở màn hình chính. | BR-01 | None |
| Step 2 | ACT-SYS | Xác nhận hoàn tất và bàn giao. | BR-01 | XOR |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 2 | Hoàn tất quy trình | Bàn giao thành công |
"""
    assert workflow_connection_issues(md) == []
    graph = assemble_flow_graph(feature_title="Single Outgoing Gateway", workflow_md=md)
    assert not any(node.get("kind") == "gateway" for node in graph["nodes"])


def test_parenthetical_business_numbers_do_not_trigger_wf_f7():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Nhập mã OTP (6) chữ số với hạn mức (30) giây. | BR-01 | None |
| Step 2 | ACT-SYS | Kiểm tra trạng thái HTTP (200) từ dịch vụ xác thực. | BR-01 | None |
| Step 3 | ACT-SYS | Hoàn tất xác thực và mở màn hình chính. | BR-01 | None -> ES-01 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 3 | Xác thực thành công | Vào trang chủ |
"""
    assert workflow_connection_issues(md) == []


def test_mid_flow_xor_mentioning_end_state_preserves_sequential_step():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Gửi yêu cầu thanh toán. | BR-01 | None |
| Step 2 | ACT-SYS | Kiểm tra số dư; nếu không đủ thì kết thúc tại ES-02. | BR-01 | XOR |
| Step 3 | ACT-SYS | Ghi nhận giao dịch thành công. | BR-02 | None -> ES-01 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 3 | Thanh toán thành công | Hoàn tất |
| ES-02 | Step 2 | Số dư không đủ | Thất bại |
"""
    assert workflow_connection_issues(md) == []


def test_multisource_vietnamese_and_bare_end_state_sources_pass_wf_f7():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Nhập thông tin. | BR-01 | None |
| Step 2 | ACT-SYS | Kiểm tra điều kiện sơ bộ. | BR-01 | XOR |
| Step 3 | ACT-SYS | Xác thực chi tiết. | BR-01 | XOR |
| Step 4 | ACT-SYS | Lưu hồ sơ và hoàn tất. | BR-01 | None |

## Alternative Flows
| ID | Source Step | Branch Condition | Target |
|---|---|---|---|
| AF-01 | Step 2, Step 3 | Bổ sung giấy tờ | Step 1 |

## Exception Flows
| ID | Source Step | Branch Condition | Handling | Destination | BR |
|---|---|---|---|---|---|
| E-01 | Bước 2 (Xác thực) | Quá thời gian | Thông báo thử lại | Step 1 | BR-01 |
| EX-SYS-01 | Step 3 | Lỗi hệ thống | Khôi phục và báo lỗi | ES-02 | BR-01 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | 4 | Hoàn tất | Đã lưu hồ sơ |
| ES-02 | EX-SYS-01 | Lỗi hệ thống | Hủy giao dịch |
"""
    assert workflow_connection_issues(md) == []


def test_exception_destination_column_and_zero_padding_canonical_match():
    md = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 01 | ACT-USER | Mở biểu mẫu và nhập dữ liệu. | BR-01 | None |
| Step 02 | ACT-SYS | Kiểm tra hợp lệ (lỗi chuyển E-1). | BR-01 | XOR |
| Step 03 | ACT-SYS | Lưu và hoàn tất. | BR-01 | None -> ES-1 |

## Exception Flows
| ID | Source Step | Branch Condition | Handling | Next Step | BR |
|---|---|---|---|---|---|
| E-01 | Step 02 | Dữ liệu không hợp lệ | Báo lỗi nhập lại | Step 01 | BR-01 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 03 | Lưu thành công | Hoàn tất |
"""
    assert workflow_connection_issues(md) == []


def test_header_driven_main_flow_parses_custom_columns_and_skips_non_steps():
    md = """## Main Flow
| Step | Actor | Action | Type |
|---|---|---|---|
| Bước 1 | ACT-USER | Mở form | userTask |
| S-02 | ACT-SYS | Xử lý | serviceTask |
| 3. | ACT-SYS | Kết thúc | serviceTask |
| EX-01 | ACT-SYS | Lỗi hệ thống | serviceTask |
| BR-X | ACT-SYS | Quy tắc | |
"""
    parsed = parse_workflow_steps(md)
    assert [s["step"] for s in parsed["steps"]] == ["Bước 1", "S-02", "3."]
    assert [s["task_type"] for s in parsed["steps"]] == ["userTask", "serviceTask", "serviceTask"]


def test_normalize_workflow_markdown_cleans_steps_arrows_and_id_padding():
    from managers.control.bpmn import normalize_workflow_markdown

    raw = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Bước 1 | ACT-USER | Mở màn hình | BR-01 | None |
| Bước 2 | ACT-SYS | Kiểm tra (lỗi E-1) | BR-01 | XOR |
| Bước 3 | ACT-SYS | Hoàn tất -> ES-1 | BR-01 | None -> ES-1 |

## Exception Flows
| ID | Source Step | Branch Condition | Handling | Target | BR |
|---|---|---|---|---|---|
| E-01 | 2 | Sai dữ liệu | Báo lỗi | Step 1 | BR-01 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | 3 | Thành công | Xong |
"""
    normalized = normalize_workflow_markdown(raw)
    assert "|---|---|---|---|---|" in normalized
    assert "| Step 1 |" in normalized
    assert "| Step 2 |" in normalized
    assert "E-01" in normalized
    assert "→ ES-01" in normalized
    assert "| E-01 | Step 2 |" in normalized
    assert "| ES-01 | Step 3 |" in normalized
    assert workflow_connection_issues(normalized) == []


def test_multi_workflow_blocks_isolated_parse_and_structured_findings():
    from managers.control.bpmn import workflow_connection_findings

    valid_multi = """## WF-AUTH-001 — Đăng nhập
### Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Mở màn hình đăng nhập. | BR-01 | None |
| Step 2 | ACT-SYS | Xác thực thông tin (lỗi E-01). | BR-01 | XOR |
| Step 3 | ACT-SYS | Tạo phiên đăng nhập. | BR-01 | None -> ES-01 |

### Exception Flows
| ID | Source Step | Branch Condition | Handling | Target | BR |
|---|---|---|---|---|---|
| E-01 | Step 2 | Sai mật khẩu | Báo lỗi | Step 1 | BR-01 |

### End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 3 | Thành công | Trang chủ |

## WF-AUTH-002 — Đăng xuất
### Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Nhấn Đăng xuất. | BR-02 | None |
| Step 2 | ACT-SYS | Hủy phiên hiện tại. | BR-02 | None |
| Step 3 | ACT-SYS | Chuyển về màn hình đăng nhập. | BR-02 | None -> ES-01 |

### End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 3 | Đăng xuất xong | Màn hình đăng nhập |
"""
    assert workflow_connection_issues(valid_multi) == []
    parsed = parse_workflow_steps(valid_multi)
    assert len(parsed["steps"]) == 6
    assert {s["workflow_id"] for s in parsed["steps"]} == {"WF-AUTH-001", "WF-AUTH-002"}
    assert parsed["end_state_ids"] == ["ES-01", "ES-01"]

    broken_multi = valid_multi.replace(
        "### Main Flow\n| Step | Actor | Action | BR | Gateway |\n|---|---|---|---|---|\n| Step 1 | ACT-USER | Nhấn Đăng xuất.",
        "### Main Flow\n| Step | Actor | Action | BR | Gateway |\n|---|---|---|---|---|\n| Step 1 | ACT-USER | Nhấn Đăng xuất.",
    ).replace(
        "| ES-01 | Step 3 | Đăng xuất xong | Màn hình đăng nhập |",
        "| ES-01 | | Đăng xuất xong | Màn hình đăng nhập |",
    )
    # Also add an Alternative Flow with missing Source Step in WF-AUTH-002
    broken_multi += "\n### Alternative Flows\n| ID | Source Step | Branch Condition | Target |\n|---|---|---|---|\n| AF-01 | | Đổi tài khoản | Step 1 |\n"
    findings = workflow_connection_findings(broken_multi)
    assert findings
    assert all(f["workflow_id"] == "WF-AUTH-002" for f in findings)
    assert any(f["code"] == "WF_MISSING_SOURCE" and "[WF-AUTH-002]" in f["message_vi"] for f in findings)


def test_structured_workflow_connection_findings_cover_codes_and_vietnamese():
    from managers.control.bpmn import workflow_connection_findings

    broken = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 1 | ACT-USER | Mở form. | BR-01 | None |
| Step 1 | ACT-SYS | Kiểm tra (trỏ tới Step 99) rồi sang Step 4. | BR-01 | None |
| Step 3 | ACT-SYS | Bước bị bỏ qua. | BR-01 | None |
| Step 4 | ACT-SYS | Hoàn tất. | BR-01 | None -> ES-01 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 4 | Xong | Hoàn tất |
"""
    findings = workflow_connection_findings(broken)
    codes = {f["code"] for f in findings}
    assert "WF_DUP_STEP" in codes
    assert "WF_MISSING_TARGET" in codes
    assert "WF_UNREACHABLE_TASK" in codes
    assert all(f["message_vi"] != f["message"] for f in findings)

    broken_seq = """## Main Flow
| Step | Actor | Action | BR | Gateway |
|---|---|---|---|---|
| Step 01 | ACT-U | Submit | BR-01 | None |
| Step 02 | ACT-S | Decide | BR-01 | XOR |
| Step 03 | ACT-S | Done | BR-01 | None |

## Sequence Flows
| Source Step | Target |
|---|---|
| Step 01 | Step 02 |
| Step 02 | Step 03 |

## End States
| ID | Source Step | Branch Condition | End State |
|---|---|---|---|
| ES-01 | Step 03 | Done | Done |
"""
    seq_findings = workflow_connection_findings(broken_seq)
    assert any(f["code"] == "WF_GATEWAY_OUTGOING" for f in seq_findings)
    assert all(f["message_vi"] != f["message"] for f in seq_findings)
