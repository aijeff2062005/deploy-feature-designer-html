"""Workflow section schemas."""

from __future__ import annotations

from pydantic import BaseModel, Field


class WorkflowHandoffMapping(BaseModel):
    """One-to-one link from one FD handoff to a unique Workflow End State."""

    handoff_index: int = Field(
        ..., ge=1, description="1-based index of the matching Feature Definition continuity.handoffs record."
    )
    workflow_end_state_id: str = Field(
        ..., description="Exact, unique ID from the Workflow End States section. No two handoffs may share it; create a branch-specific End State and unused ID when needed. Never copy exit_state_id unless it is also the actual Workflow ID."
    )


class WorkflowPatch(BaseModel):
    """Incremental patch to apply to CURRENT WORKFLOW markdown without rewriting the whole document."""

    find: str | None = Field(
        None,
        description="Exact substring/row/block in CURRENT WORKFLOW to replace. Omit when appending to a section.",
    )
    replace: str = Field(
        "",
        description="Replacement text (or markdown table rows to append when append_to_section is set).",
    )
    append_to_section: str | None = Field(
        None,
        description="Optional heading name (e.g. 'Exception Flows', 'End States', 'Alternative Flows', 'Main Flow') to append replace lines to.",
    )


class WorkflowData(BaseModel):
    """Delta output from WF extractor — merge vào artifacts.workflow."""

    artifact_id: str | None = Field(
        None,
        description="ID artifact dạng WF-{MODULE}-001. Chỉ set khi User/PO cung cấp.",
    )
    version: str | None = Field(
        None,
        description="Version semver của workflow doc, VD 1.0.0.",
    )
    workflow_md_path: str | None = Field(
        None,
        description="Đường dẫn file markdown nếu có; thường để trống khi content inline.",
    )
    workflow_md_content: str | None = Field(
        None,
        description=(
            "Full workflow markdown. Bắt buộc có các section dạng bảng: "
            "Nếu tài liệu có Sequence Flows (Source Step, Target), Alternative Flows (ID, Source Step, Branch Condition, Target), Exception Flows (ID, Source Step, Branch Condition, Handling, Target, BR), End States (ID, Source Step, Branch Condition, End State), giữ cấu trúc này và đủ mọi dòng, không chuyển sang format cũ dưới đây. "
            "## Main Flow (bảng | Step | Actor | Action | BR | Gateway | Task Type |, BẮT BUỘC ≥3 bước; mỗi dòng chỉ 1 hành động của 1 Actor. Task Type: userTask cho thao tác của người dùng, serviceTask cho bước hệ thống tự xử lý; nếu chưa rõ thì để trống. Giữ Task Type hiện có khi sửa bảng), "
            "## Alternative Flows (bảng | Step | Actor | Action | BR | Gateway |, ghi riêng từng nhánh phụ thực sự có trong nghiệp vụ), "
            "## Exception Flows (BẮT BUỘC dùng bảng | Step | Actor | Action | BR | Gateway |, không dùng bullet list), "
            "## End States (bảng | ID | Description | Branch Condition |, đủ ES-xx cho mọi nhánh). "
            "Dùng ID Step số duy nhất, tăng dần; mọi tham chiếu trong Action phải viết chuẩn `Step NN` (không viết kiểu `Tên nhánh (NN)`). "
            "Mỗi gateway XOR/AND phải có tối thiểu hai đường ra được khai báo rõ bằng đích `Step NN`, `AF-xx`, `EX-xx` hoặc `ES-xx`; không để nhánh chỉ nằm trong tiêu đề hay văn xuôi. "
            "Mỗi Alternative Flow dùng một AF-xx ổn định cho các dòng thuộc cùng nhánh; dòng đầu ghi `AF-xx from Step NN`, các Action là bước nguyên tử và dòng cuối ghi đích Step/AF/EX/ES rõ ràng. "
            "Mỗi Exception Flow dùng một EX-xx ổn định; ô Step ghi `EX-xx from Step NN`, Action ghi cách quay lại `Step NN` hoặc trạng thái kết thúc `ES-xx`. "
            "Branch Condition của mỗi ES-xx phải nêu rõ nguồn kết thúc như `after Step NN`, `after AF-xx`, hoặc `after EX-xx`; mọi ID được tham chiếu phải tồn tại đúng một lần. "
            "Không mã hóa nhiều luồng độc lập thành các tiêu đề Nhánh A/B trong Main Flow; thể hiện liên kết bằng đích tường minh và dùng Alternative Flows khi đó là nhánh rẽ. "
            "Chỉ đặt Gateway=XOR tại bước User chọn nhiều hướng hoặc bước System kiểm tra điều kiện rẽ E-xx; bước nhập liệu/CTA đơn dùng None. Dùng mũi tên Unicode → (không dùng LaTeX \\rightarrow). "
            "Chỉ cập nhật khi User cung cấp/chỉnh sửa luồng."
        ),
    )
    handoff_mappings: list[WorkflowHandoffMapping] | None = Field(
        None,
        description=(
            "Complete one-to-one mappings from Feature Definition handoffs to unique Workflow End State IDs. "
            "Use the exact ID in the returned workflow markdown and preserve exit_state_id. "
            "If distinct confirmed branches share one broad End State, split it into branch-specific End State rows with unused IDs; do not ask the user to provide technical IDs. "
            "Leave mappings unset only when the business destination/branch is genuinely ambiguous."
        ),
    )
    workflow_patches: list[WorkflowPatch] | None = Field(
        None,
        description=(
            "Incremental delta patches to apply on top of CURRENT WORKFLOW. "
            "Prefer this over rewriting full workflow_md_content when modifying/adding a few steps, BR refs, exceptions, or end states."
        ),
    )
