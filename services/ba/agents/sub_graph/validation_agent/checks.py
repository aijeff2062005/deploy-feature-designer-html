"""BA-package cross-section checks for Validation Agent (G1, no Penpot)."""

from __future__ import annotations

import re
from typing import Any

RULESET_VERSION = "ba-va-1.1.0"

_STOP = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "from",
        "this",
        "that",
        "hệ",
        "thống",
        "một",
        "các",
        "và",
        "của",
        "cho",
        "khi",
        "thì",
        "là",
        "có",
        "được",
        "không",
        "tôi",
        "muốn",
        "given",
        "when",
        "then",
    }
)


def _fd(artifacts: dict[str, Any]) -> dict[str, Any]:
    fd = artifacts.get("feature_definition") or {}
    return fd if isinstance(fd, dict) else {}


def _rules(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    raw = artifacts.get("business_rules") or []
    out: list[dict[str, Any]] = []
    for item in raw:
        if isinstance(item, dict):
            out.append(item)
        elif item:
            out.append({"id": "", "statement": str(item)})
    return out


def _workflow_md(artifacts: dict[str, Any]) -> str:
    wf = artifacts.get("workflow") or {}
    if isinstance(wf, dict):
        return str(wf.get("workflow_md_content") or "")
    return str(wf or "")


def _use_cases(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    raw = artifacts.get("use_cases") or []
    return [item for item in raw if isinstance(item, dict)]


def _touchpoints(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    raw = artifacts.get("ui_touchpoints") or []
    if isinstance(raw, dict):
        raw = raw.get("ui_touchpoints") or []
    return [item for item in raw if isinstance(item, dict)]


def _actor_ids(fd: dict[str, Any]) -> list[str]:
    ids: list[str] = []
    for actor in fd.get("actors") or []:
        raw = str(actor).strip()
        aid = raw.split(":", 1)[0].strip() if ":" in raw else raw
        if aid:
            ids.append(aid)
    return ids


def _finding(
    check_id: str,
    name: str,
    detail: str,
    sections: list[str],
    *,
    severity: str = "error",
    suggestion: str = "",
) -> dict[str, Any]:
    return {
        "check_id": check_id,
        "name": name,
        "severity": severity,
        "detail": detail,
        "suggestion": suggestion,
        "affected_sections": sections,
    }


def _tokens(text: str) -> set[str]:
    return {
        tok.lower()
        for tok in re.findall(r"[A-Za-zÀ-ỹ0-9]{4,}", text or "")
        if tok.lower() not in _STOP
    }


def coverage_summary(artifacts: dict[str, Any], evidence_count: int) -> dict[str, Any]:
    wf = _workflow_md(artifacts)
    exceptions = re.findall(r"\b(?:EX|E)-(?:SYS-)?\d+\b", wf, flags=re.I)
    bpmn = artifacts.get("bpmn_reference") or {}
    bpmn_ok = bool(isinstance(bpmn, dict) and bpmn.get("bpmn_xml_content"))
    return {
        "use_cases": len(_use_cases(artifacts)),
        "business_rules": len(_rules(artifacts)),
        "fd_actors": len(_actor_ids(_fd(artifacts))),
        "exception_flows": len(exceptions),
        "ui_touchpoints": len(_touchpoints(artifacts)),
        "bpmn_present": bpmn_ok,
        "wiki_pages": evidence_count,
        "ruleset_version": RULESET_VERSION,
    }


def run_cross_section_checks(state: dict[str, Any]) -> tuple[list[dict], list[dict], list[dict]]:
    """Return failed, warnings, passed_checks."""
    payload = state.get("_va_payload") or {}
    artifacts = payload.get("artifacts") or state.get("artifacts") or {}
    fd = _fd(artifacts)
    rules = _rules(artifacts)
    wf_text = _workflow_md(artifacts)
    ucs = _use_cases(artifacts)
    actor_ids = _actor_ids(fd)
    actor_set = set(actor_ids)
    rule_ids = {str(rule.get("id") or "") for rule in rules if rule.get("id")}
    failed: list[dict] = []
    warnings: list[dict] = []
    passed: list[dict] = []

    from managers.control.bpmn import workflow_connection_issues

    if wf_text.strip():
        issues = workflow_connection_issues(wf_text)
        if issues:
            failed.append(_finding("WF-F7", "Kết nối luồng Workflow BPMN", " ".join(issues),
                                   ["workflow", "bpmn_reference"],
                                   suggestion="Cần sửa lại bước nguồn (Source Step) và điểm đích (Target) trong Workflow trước khi sinh BPMN."))

    if wf_text.strip() and rule_ids:
        missing = [
            rid
            for rid in sorted(rule_ids)
            if not re.search(rf"(?<![A-Za-z0-9_-]){re.escape(rid)}(?![A-Za-z0-9_-])", wf_text, re.I)
        ]
        if missing:
            failed.append(
                _finding(
                    "V-02",
                    "Đối chiếu BR ↔ Workflow",
                    "BR " + ", ".join(missing) + " không xuất hiện trong workflow",
                    ["business_rules", "workflow"],
                    suggestion="Thêm bước hoặc BR Ref trong workflow, hoặc bỏ rule không còn dùng.",
                )
            )
        else:
            passed.append({"check_id": "V-02", "name": "Đối chiếu BR ↔ Workflow"})

    for uc in ucs:
        references = {str(uc.get("actor_id") or "").strip()} - {""}
        for ac in uc.get("acceptance_criteria") or []:
            if isinstance(ac, dict):
                references.update(
                    str(actor_id).strip()
                    for actor_id in ac.get("actor_ids") or []
                    if str(actor_id).strip()
                )
        for actor in sorted(references - actor_set):
            failed.append(
                _finding(
                    "V-03",
                    "Hợp lệ Actor trong User Story",
                    f"UC {uc.get('id')} dùng actor {actor} chưa khai báo trong Feature Definition",
                    ["use_cases", "feature_definition"],
                    suggestion="Thêm actor vào Feature Definition hoặc sửa actor_id/actor_ids của User Story.",
                )
            )
    if ucs and actor_ids and all(
        (
            not uc.get("actor_id")
            or str(uc.get("actor_id") or "").strip() in actor_set
        )
        and all(
            str(actor_id).strip() in actor_set
            for ac in (uc.get("acceptance_criteria") or [])
            if isinstance(ac, dict)
            for actor_id in (ac.get("actor_ids") or [])
        )
        for uc in ucs
    ):
        passed.append({"check_id": "V-03", "name": "Hợp lệ Actor trong User Story"})

    if wf_text.strip() and ucs:
        wf_l = wf_text.lower()
        for uc in ucs:
            for ac in uc.get("acceptance_criteria") or []:
                then = str((ac or {}).get("then") or "")
                tokens = _tokens(then)
                if len(tokens) < 2:
                    continue
                if not any(tok in wf_l for tok in tokens):
                    warnings.append(
                        _finding(
                            "V-05",
                            "Khớp User Story AC ↔ Workflow",
                            f"{ac.get('id') or 'AC'} của {uc.get('id')} mô tả “{then[:80]}” nhưng workflow chưa có từ khóa tương ứng",
                            ["use_cases", "workflow"],
                            severity="warning",
                            suggestion="Cập nhật AC hoặc thêm bước workflow khớp hành vi.",
                        )
                    )
                    break

    for uc in ucs:
        for rid in uc.get("rule_ids") or []:
            rid_s = str(rid)
            if rid_s and rid_s not in rule_ids:
                failed.append(
                    _finding(
                        "V-06",
                        "Đối chiếu User Story ↔ BR",
                        f"UC {uc.get('id')} tham chiếu {rid_s} nhưng Business Rules chưa có mã này",
                        ["use_cases", "business_rules"],
                        suggestion="Thêm Business Rule hoặc sửa rule_ids trên User Story.",
                    )
                )

    exceptions = re.findall(r"\b(?:EX|E)-(?:SYS-)?\d+\b", wf_text, flags=re.I)
    if wf_text.strip() and len(exceptions) < 1:
        warnings.append(
            _finding(
                "V-07",
                "Độ bao phủ Exception Flow",
                "Workflow chưa có Exception Flow (E-01…). Tính năng thường cần ít nhất một nhánh lỗi/timeout.",
                ["workflow"],
                severity="warning",
                suggestion="Thêm bảng Exception Flows với điều kiện rẽ nhánh và cách xử lý.",
            )
        )
    elif wf_text.strip() and exceptions:
        passed.append({"check_id": "V-07", "name": "Độ bao phủ Exception Flow"})

    uc_actors = {str(uc.get("actor_id") or "").strip() for uc in ucs if uc.get("actor_id")}
    uc_actors.update(
        str(actor_id).strip()
        for uc in ucs
        for ac in (uc.get("acceptance_criteria") or [])
        if isinstance(ac, dict)
        for actor_id in (ac.get("actor_ids") or [])
        if str(actor_id).strip()
    )
    for aid in actor_ids:
        if aid and aid not in uc_actors and ucs:
            warnings.append(
                _finding(
                    "V-08",
                    "Độ đầy đủ Actor",
                    f"Actor {aid} chưa có User Story nào",
                    ["feature_definition", "use_cases"],
                    severity="warning",
                    suggestion="Thêm User Story cho actor này hoặc bỏ actor khỏi Feature Definition.",
                )
            )

    tps = _touchpoints(artifacts)
    if tps and ucs:
        uc_ids = {str(uc.get("id") or "") for uc in ucs}
        orphan = [
            str(tp.get("id") or tp.get("name") or "UIT")
            for tp in tps
            if tp.get("related_uc_ids")
            and not any(str(uid) in uc_ids for uid in tp.get("related_uc_ids") or [])
        ]
        if orphan:
            warnings.append(
                _finding(
                    "V-09",
                    "Liên kết UI Touchpoint ↔ User Story",
                    "UI touchpoint " + ", ".join(orphan[:6]) + " không trỏ tới UC hiện có",
                    ["ui_touchpoints", "use_cases"],
                    severity="warning",
                    suggestion="Gắn related_uc_ids khớp Use Case, hoặc xóa touchpoint mồ côi.",
                )
            )
        else:
            passed.append({"check_id": "V-09", "name": "Touchpoint-UC mapping"})

    return failed, warnings, passed
