"""Deterministic BPMN 2.0 collaboration XML from a Workflow markdown section.

Emits collaboration + participant + swimlanes (one lane per WF actor),
XOR/AND gateways from the Gateway column, and userTasks for human steps.
BPMNDI prefers ELK layout via Node ``tools/bpmn_elk`` when available; otherwise
DIY horizontal swimlanes (Y=lane, X=sequence). Client ensureBpmnDi remains a
fallback only when DI is missing.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from html import escape as xml_escape
from typing import Any

from agents.ba_agent.section_gate import all_required_sections_complete
from managers.control.bpmn_elk import build_elk_bpmn_json, layout_elk_bpmn

logger = logging.getLogger(__name__)

BPMN_NS = "http://www.omg.org/spec/BPMN/20100524/MODEL"
BPMNDI_NS = "http://www.omg.org/spec/BPMN/20100524/DI"
DC_NS = "http://www.omg.org/spec/DD/20100524/DC"
DI_NS = "http://www.omg.org/spec/DD/20100524/DI"

# Horizontal swimlane layout (matches plan: Y = lane, X = sequence)
_LANE_HEIGHT = 140
_ORIGIN_X = 160
_ORIGIN_Y = 80
_COL_GAP = 180
_TASK_W, _TASK_H = 100, 80
_EVENT_W, _EVENT_H = 36, 36
_GW_W, _GW_H = 50, 50
_PARTICIPANT_PAD_X = 30
_PARTICIPANT_PAD_Y = 20
_PARTICIPANT_LABEL_W = 30


def can_generate_bpmn(state: dict[str, Any]) -> bool:
    """Group 2 BPMN unlocks only after sequential FD→BR→WF→UC is complete."""
    markdown = ((state.get("artifacts") or {}).get("workflow") or {}).get("workflow_md_content") or ""
    return all_required_sections_complete(state) and not workflow_connection_issues(markdown)


def _xml(text: str) -> str:
    return xml_escape(str(text or ""), quote=True)


def _compact_task_label(text: str, max_words: int = 8, max_chars: int = 56) -> str:
    """Produce a concise BPMN task box label while keeping full text in documentation."""
    raw = re.sub(r"[`*]+", "", str(text or "")).strip()
    if not raw:
        return ""
    stripped = re.sub(r"\([^)]*\)", " ", raw)
    stripped = re.sub(r"\s*(?:→|->)\s*.*$", "", stripped)
    stripped = re.sub(r"\s+", " ", stripped).strip(" .,:;")
    base = stripped if len(stripped.split()) >= 2 else re.sub(r"\s+", " ", raw).strip()
    if len(base) > max_chars:
        first_clause = re.split(r"[.;]\s+", base, maxsplit=1)[0].strip()
        if len(first_clause.split()) >= 2:
            base = first_clause
    words = base.split()
    trimmed = False
    if len(words) > max_words:
        words = words[:max_words]
        trimmed = True
    while len(words) > 1 and len(" ".join(words)) > (max_chars - 1 if trimmed else max_chars):
        words.pop()
        trimmed = True
    out = " ".join(words)
    if len(out) > max_chars:
        out = out[: max_chars - 1].rstrip()
        trimmed = True
    return f"{out}…" if trimmed and not out.endswith("…") else out


def _inject_node_documentation(xml: str, nodes: list[dict[str, Any]]) -> str:
    """Attach <bpmn:documentation> elements for nodes with rich descriptions (ELK and DIY)."""
    docs_by_id = {
        str(n["id"]): str(n["documentation"]).strip()
        for n in nodes
        if n.get("id") and str(n.get("documentation") or "").strip()
    }
    if not docs_by_id:
        return xml

    def _attach(match: re.Match[str]) -> str:
        full_tag = match.group(0)
        nid = match.group(2)
        doc = docs_by_id.get(nid)
        if not doc:
            return full_tag
        doc_xml = f"<bpmn:documentation>{_xml(doc)}</bpmn:documentation>"
        if "<bpmn:documentation>" in full_tag:
            return full_tag
        if full_tag.endswith("/>"):
            elem = match.group(1)
            return f"{full_tag[:-2]}>{doc_xml}</bpmn:{elem}>"
        return full_tag

    pattern = re.compile(
        r'<bpmn:(userTask|serviceTask|endEvent)\b[^>]*\bid="([^"]+)"[^>]*/>',
        re.MULTILINE,
    )
    out = pattern.sub(_attach, xml)
    # Also handle non-self-closing tags (e.g. from ELK) where </bpmn:elem> follows.
    for nid, doc in docs_by_id.items():
        doc_xml = f"<bpmn:documentation>{_xml(doc)}</bpmn:documentation>"
        if doc_xml in out:
            continue
        open_pat = re.compile(
            rf'(<bpmn:(?:userTask|serviceTask|endEvent)\b[^>]*\bid="{re.escape(nid)}"[^>]*>)'
        )
        out = open_pat.sub(rf"\1{doc_xml}", out, count=1)
    return out


def _slug(text: str, fallback: str, max_len: int = 48) -> str:
    raw = str(text or "").strip().replace("đ", "d").replace("Đ", "D")
    ascii_text = "".join(
        ch for ch in unicodedata.normalize("NFKD", raw) if not unicodedata.combining(ch)
    )
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", ascii_text).strip("_") or fallback
    if cleaned[0].isdigit():
        cleaned = f"N_{cleaned}"
    return cleaned[:max_len].rstrip("_") or fallback


def _heading_section(content: str, heading: str) -> str | None:
    lines = content.splitlines()
    start = None
    section_level = None
    # Accept ordered headings while keeping each parsed section isolated.
    heading_name = re.escape(heading)
    if heading.casefold() == "end states":
        # Accept both "## End States" and the common full title
        # "## Workflow End States" (optionally preceded by a section number).
        heading_name = rf"(?:Workflow\s+)?{heading_name}"
    pattern = re.compile(
        rf"^#{{1,6}}\s*(?:\d+[.)]?\s*)?{heading_name}\b",
        re.IGNORECASE,
    )
    for i, raw in enumerate(lines):
        if pattern.match(raw.strip()):
            start = i + 1
            section_level = len(re.match(r"^#{1,6}", raw.strip()).group(0))
            break
    if start is None:
        return None
    end = len(lines)
    for j in range(start, len(lines)):
        next_heading = re.match(r"^(#{1,6})\s+\S", lines[j].strip())
        # Keep lower-level headings (for example, "## Nhánh A") inside a
        # top-level Main Flow section. Only a peer or parent heading starts
        # the next section.
        if (
            next_heading
            and len(next_heading.group(1)) <= section_level
            and not pattern.match(lines[j].strip())
        ):
            end = j
            break
    return "\n".join(lines[start:end])


def _normalize_gateway(raw: str) -> str:
    token = str(raw or "").strip().upper()
    if not token or token in {"-", "—", "N/A", "NA", "NONE", "BLANK"}:
        return ""
    if token in {"XOR", "EXCLUSIVE", "X"} or "XOR" in token:
        return "XOR"
    if token in {"AND", "PARALLEL", "+"} or "AND" in token or "PARALLEL" in token:
        return "AND"
    return ""


def _is_separator_row(cells: list[str]) -> bool:
    """Markdown table rule row, including alignment colons (``|:---|---:|``)."""
    return all(re.fullmatch(r":?-+:?", c or "") or not c for c in cells)


def _table_cells(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def _is_table_header(lines: list[str], index: int) -> bool:
    if index + 1 >= len(lines) or not lines[index].strip().startswith("|"):
        return False
    next_line = lines[index + 1].strip()
    return next_line.startswith("|") and _is_separator_row(_table_cells(next_line))


def _parse_end_state_list_item(line: str) -> tuple[str, str] | None:
    """Return the explicit ID and description from a Markdown list entry."""
    item = re.sub(r"^(?:[-*+•]\s+|\d+[.)]\s+)", "", line.strip())
    identifier = r"[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*"
    patterns = (
        rf"^[*_`]*(?P<id>{identifier})[*_`]*\s*[:：]\s*[*_`]*(?P<label>.+?)\s*[*_`]*$",
        rf"^[*_`]*(?P<id>{identifier})[*_`]*\s+[—–-]\s+[*_`]*(?P<label>.+?)\s*[*_`]*$",
    )
    for pattern in patterns:
        match = re.match(pattern, item)
        if match:
            label = match.group("label").strip()
            if label:
                return match.group("id"), label
    return None


def _clean_end_state_id(value: str) -> str:
    """Remove Markdown emphasis/code wrappers around a state identifier."""
    return re.sub(r"^[*_`]+|[*_`]+$", "", str(value or "").strip()).strip()


def _clean_cell(value: str) -> str:
    return re.sub(r"[*_`]+", "", str(value or "")).strip()


def _header_key(value: str) -> str:
    raw = _clean_cell(value).replace("đ", "d").replace("Đ", "D")
    ascii_text = "".join(
        ch for ch in unicodedata.normalize("NFKD", raw) if not unicodedata.combining(ch)
    )
    return re.sub(r"[^a-z0-9]+", " ", ascii_text.casefold()).strip()


def _workflow_table_rows(section: str | None) -> list[dict[str, str]]:
    """Read markdown table rows by header name, preserving nested branch headings."""
    if not section:
        return []
    lines = section.splitlines()
    headers: list[str] = []
    group = ""
    rows: list[dict[str, str]] = []
    for index, raw in enumerate(lines):
        line = raw.strip()
        heading = re.match(r"^#{1,6}\s+(.+)$", line)
        if heading:
            group = _clean_cell(heading.group(1))
            continue
        if not line.startswith("|"):
            continue
        if _is_table_header(lines, index):
            headers = [_header_key(cell) for cell in _table_cells(line)]
            continue
        if not headers or _is_separator_row(_table_cells(line)):
            continue
        cells = _table_cells(line)
        row = {key: _clean_cell(cells[i]) for i, key in enumerate(headers) if i < len(cells)}
        row["_group"] = group
        rows.append(row)
    return rows


def _row_value(row: dict[str, str], *names: str) -> str:
    for name in names:
        wanted = _header_key(name)
        for key, value in row.items():
            if key == wanted or key.startswith(wanted + " "):
                if value:
                    return value
    return ""


def _step_ref(value: str) -> str:
    """Normalize a numeric workflow step ID without confusing BR/AF/EX IDs."""
    cleaned = _clean_cell(value)
    match = re.fullmatch(
        r"(?:(?:step|bước|buoc|s)\s*[-#]?\s*)?0*(\d+)\.?",
        cleaned,
        re.IGNORECASE,
    )
    return str(int(match.group(1))) if match else ""


def _referenced_steps(value: str) -> list[str]:
    refs: list[str] = []
    text = str(value or "")
    patterns = (
        r"\b(?:step|bước|buoc)\s*#?\s*0*(\d+)\b",
        r"\(\s*(?:step|bước|buoc)\s*#?\s*0*(\d+)\s*\)",
    )
    for pattern in patterns:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            ref = str(int(match.group(1)))
            if ref not in refs:
                refs.append(ref)
    return refs


def _referenced_ids(value: str, prefix: str) -> list[str]:
    refs: list[str] = []
    if prefix.upper() in {"EX", "E"}:
        pattern = rf"\b{re.escape(prefix)}(?:-SYS)?-?\d+\b"
    else:
        pattern = rf"\b{re.escape(prefix)}-?\d+\b"
    for match in re.finditer(pattern, str(value or ""), re.IGNORECASE):
        token = re.sub(r"\s+", "", match.group(0)).upper()
        if token not in refs:
            refs.append(token)
    return refs


def _canonical_flow_id(value: str) -> str:
    """Normalize flow IDs for matching (e.g. E-01 == E-1, EX-SYS-01 == EX-SYS-1)."""
    cleaned = _clean_end_state_id(value).casefold()
    match = re.fullmatch(r"([a-z]+(?:-[a-z]+)*?)-?0*(\d+)", cleaned)
    if match:
        return f"{match.group(1)}-{int(match.group(2))}"
    return cleaned


def _extract_source_steps(step_label: str, raw_source: str) -> list[str]:
    """Extract all referenced source step numbers from label and Source Step cell."""
    found: list[str] = []

    def _add(ref: str) -> None:
        if ref and ref not in found:
            found.append(ref)

    for ref in _referenced_steps(step_label):
        _add(ref)
    for ref in _referenced_steps(raw_source):
        _add(ref)
    for origin in (_branch_origin(step_label), _branch_origin(raw_source)):
        _add(origin)
    for part in re.split(r"[,;/+]|\b(?:and|và)\b", str(raw_source or ""), flags=re.IGNORECASE):
        _add(_step_ref(part))
    return found


def _raw_row_value(row: dict[str, str], *names: str) -> str:
    for name in names:
        wanted = _header_key(name)
        for key, value in row.items():
            if key == wanted or key.startswith(wanted + " "):
                if str(value or "").strip():
                    return value
    return ""


def _branch_origin(value: str) -> str:
    match = re.search(
        r"(?:from|at|after|từ|tại|sau)\s+(?:step|bước)?\s*#?\s*0*(\d+)",
        _clean_cell(value),
        re.IGNORECASE,
    )
    return str(int(match.group(1))) if match else ""


def _extract_first_step_table(content: str) -> str:
    """Fallback: extract the first ``Step | Actor | Action`` table outside secondary sections."""
    skip_section = False
    table_lines: list[str] = []
    lines = content.splitlines()
    for i, raw in enumerate(lines):
        stripped = raw.strip()
        heading_match = re.match(r"^#{1,6}\s+(.+)$", stripped)
        if heading_match:
            if table_lines:
                break
            title = heading_match.group(1).lower()
            skip_section = any(
                key in title
                for key in ("alternative flow", "exception flow", "end state")
            )
            continue
        if skip_section:
            continue
        if stripped.startswith("|"):
            if not table_lines:
                if _is_table_header(lines, i):
                    cells = [c.lower() for c in _table_cells(stripped)]
                    if cells and "step" in cells[0] and any("actor" in c for c in cells):
                        table_lines.append(raw)
            else:
                table_lines.append(raw)
        elif table_lines:
            break
    return "\n".join(table_lines)


WORKFLOW_TASK_TYPES = {"usertask": "userTask", "servicetask": "serviceTask"}


_WF_BLOCK_HEADING_RE = re.compile(
    r"(?im)^#{1,3}[^\n]*\b(WF-[A-Z0-9]+(?:-[A-Z0-9]+)*-\d+)\b[^\n]*(?:\n|$)"
)


def split_workflow_blocks(content: str) -> list[tuple[str, str]]:
    """Split multi-workflow markdown into ``(wf_id, block_text)`` slices when >=2 workflows exist."""
    text = str(content or "")
    matches = list(_WF_BLOCK_HEADING_RE.finditer(text))
    if len(matches) < 2:
        return []
    blocks: list[tuple[str, str]] = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        blocks.append((match.group(1).upper(), text[match.start():end]))
    main_count = sum(
        1 for _, block_text in blocks if _heading_section(block_text, "Main Flow") is not None
    )
    return blocks if main_count >= 2 else []


def parse_workflow_steps(workflow_md: str) -> dict[str, Any]:
    """Extract main-flow steps, exceptions, and end states from markdown.

    Supports single-workflow documents and multi-workflow documents containing
    multiple ``WF-...`` headings with independent ``Main Flow`` sections.
    """
    content = str(workflow_md or "")
    blocks = split_workflow_blocks(content)
    if not blocks:
        return _parse_single_workflow_steps(content)

    aggregated: dict[str, Any] = {
        "steps": [],
        "alternatives": [],
        "exceptions": [],
        "end_states": [],
        "end_state_ids": [],
        "end_state_conditions": [],
        "end_state_headers": [],
    }
    for wf_id, block_text in blocks:
        parsed = _parse_single_workflow_steps(block_text)
        for key in ("steps", "alternatives", "exceptions"):
            for item in parsed.get(key) or []:
                tagged = dict(item)
                tagged["workflow_id"] = wf_id
                aggregated[key].append(tagged)
        for key in ("end_states", "end_state_ids", "end_state_conditions"):
            aggregated[key].extend(parsed.get(key) or [])
        if not aggregated["end_state_headers"] and parsed.get("end_state_headers"):
            aggregated["end_state_headers"] = list(parsed["end_state_headers"])
    return aggregated


def _parse_single_workflow_steps(workflow_md: str) -> dict[str, Any]:
    """Extract main-flow steps, exceptions, and end states from one workflow block."""
    content = str(workflow_md or "")
    main_section = _heading_section(content, "Main Flow")
    has_section_headings = any(re.match(r"^#{1,6}\s+\S", line.strip()) for line in content.splitlines())
    if main_section is not None:
        main = main_section
    elif has_section_headings:
        main = _extract_first_step_table(content)
    else:
        main = content
    steps: list[dict[str, Any]] = []
    main_lines = main.splitlines()
    branch_group = ""
    main_headers: list[str] = []
    for line_index, raw in enumerate(main_lines):
        line = raw.strip()
        if not line:
            continue
        heading = re.match(r"^#{1,6}\s+(.+)$", line)
        if heading:
            title = _clean_cell(heading.group(1))
            if re.match(r"^(?:nhánh|branch|flow)\b", title, re.IGNORECASE):
                branch_group = title
            continue
        if line.startswith("|"):
            cells = _table_cells(line)
            if not cells or _is_separator_row(cells):
                continue
            if _is_table_header(main_lines, line_index):
                main_headers = [_header_key(cell) for cell in cells]
                continue
            if main_headers:
                raw_row = {
                    key: cells[i]
                    for i, key in enumerate(main_headers)
                    if i < len(cells)
                }
                step_no = _raw_row_value(raw_row, "step", "buoc", "id") or cells[0]
                if not _step_ref(step_no):
                    continue
                actor = _raw_row_value(raw_row, "actor", "lane")
                action = _raw_row_value(raw_row, "action", "activity", "description", "mo ta") or step_no
                br_ref = _raw_row_value(raw_row, "br", "br ref", "business rule")
                gateway = _normalize_gateway(_raw_row_value(raw_row, "gateway"))
                task_type = _clean_cell(_raw_row_value(raw_row, "task type", "type"))
            else:
                step_no = cells[0]
                if not _step_ref(step_no) or len(cells) < 3:
                    continue
                actor = cells[1] if len(cells) > 1 else ""
                action = cells[2] if len(cells) > 2 else step_no
                br_ref = cells[3] if len(cells) > 3 else ""
                gateway = _normalize_gateway(cells[4] if len(cells) > 4 else "")
                task_type = _clean_cell(cells[5]) if len(cells) == 6 else ""
            steps.append(
                {
                    "step": step_no,
                    "actor": actor,
                    "action": action,
                    "br_ref": br_ref,
                    "gateway": gateway,
                    "task_type": task_type,
                    "group": branch_group,
                }
            )
            continue
        numbered = re.match(r"^(\d+)[.)]\s+(.+)$", line)
        if numbered:
            rest = numbered.group(2)
            actor, action = _split_actor_action(rest)
            steps.append(
                {
                    "step": numbered.group(1),
                    "actor": actor,
                    "action": action,
                    "br_ref": "",
                    "gateway": "",
                    "group": branch_group,
                }
            )
            continue
        bullet = re.match(r"^[-*•]\s+(.+)$", line)
        if bullet:
            actor, action = _split_actor_action(bullet.group(1))
            steps.append(
                {
                    "step": str(len(steps) + 1),
                    "actor": actor,
                    "action": action,
                    "br_ref": "",
                    "gateway": "",
                    "group": branch_group,
                }
            )

    alternative_rows = _workflow_table_rows(_heading_section(content, "Alternative Flows"))
    alternatives: list[dict[str, Any]] = []
    for row in alternative_rows:
        step_label = _row_value(row, "step", "id")
        action = _row_value(row, "action", "activity", "handling", "branch condition", "condition")
        target = _row_value(row, "target", "next", "destination")
        if target and target.casefold() not in action.casefold():
            action = f"{action} → {target}" if action else target
        if not step_label and not action:
            continue
        raw_source = _row_value(row, "source step", "source", "branch from", "from step", "at step")
        source_steps = _extract_source_steps(step_label, raw_source)
        branch_match = re.search(r"\bAF-?\d+\b", step_label, re.IGNORECASE)
        alternatives.append(
            {
                "id": branch_match.group(0).upper() if branch_match else step_label,
                "step": step_label,
                "actor": _row_value(row, "actor", "lane"),
                "action": action,
                "target": target,
                "br_ref": _row_value(row, "br", "br ref", "business rule"),
                "gateway": _normalize_gateway(_row_value(row, "gateway")),
                "source_step": source_steps[0] if source_steps else "",
                "source_steps": source_steps,
                "source_ref": raw_source.strip(),
                "group": row.get("_group", ""),
            }
        )

    exceptions: list[dict[str, Any]] = []
    exc_section = _heading_section(content, "Exception Flows") or ""
    exception_rows = _workflow_table_rows(exc_section)
    exception_table_is_flow = bool(
        exception_rows
        and any(
            ("actor" in row and "action" in row)
            or any(
                k in row
                for k in ("source step", "source", "branch from", "from step", "at step")
            )
            for row in exception_rows
        )
    )
    if exception_table_is_flow:
        for row in exception_rows:
            step_label = _row_value(row, "step", "id")
            action = _row_value(row, "action", "activity", "handling")
            target = _row_value(row, "target", "next", "destination")
            if target and target.casefold() not in action.casefold():
                action = f"{action} → {target}" if action else target
            id_match = re.search(r"\b(?:EX|E)(?:-SYS)?-?\d+\b", step_label, re.IGNORECASE)
            if not action and not step_label:
                continue
            raw_source = _row_value(row, "source step", "source", "branch from", "from step", "at step")
            source_steps = _extract_source_steps(step_label, raw_source)
            exceptions.append(
                {
                    "id": id_match.group(0).upper() if id_match else step_label,
                    "condition": _row_value(row, "branch condition", "condition", "exception condition") or step_label,
                    "handling": action,
                    "actor": _row_value(row, "actor", "lane"),
                    "action": action,
                    "target": target,
                    "br_ref": _row_value(row, "br", "br ref", "business rule"),
                    "gateway": _normalize_gateway(_row_value(row, "gateway")),
                    "source_step": source_steps[0] if source_steps else "",
                    "source_steps": source_steps,
                    "source_ref": raw_source.strip(),
                }
            )
    exception_lines = exc_section.splitlines()
    for line_index, raw in enumerate(exception_lines if not exception_table_is_flow else []):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("|"):
            cells = _table_cells(line)
            if not cells or _is_separator_row(cells):
                continue
            if _is_table_header(exception_lines, line_index):
                continue
            exceptions.append(
                {
                    "id": cells[0],
                    "condition": cells[1] if len(cells) > 1 else cells[0],
                    "handling": cells[2] if len(cells) > 2 else "",
                    "br_ref": cells[3] if len(cells) > 3 else "",
                    "actor": "",
                    "action": cells[2] if len(cells) > 2 else cells[1] if len(cells) > 1 else cells[0],
                    "source_step": _branch_origin(cells[0]),
                }
            )
            continue
        item = re.match(r"^[-*•]?\s*((?:EX|E)(?:-SYS)?-?\d+)?\s*[.—:-]?\s*(.+)$", line, re.IGNORECASE)
        if item:
            exceptions.append(
                {
                    "id": item.group(1) or f"E-{len(exceptions) + 1:02d}",
                    "condition": item.group(2),
                    "handling": "",
                    "br_ref": "",
                    "actor": "",
                    "action": item.group(2),
                    "source_step": _branch_origin(item.group(2)),
                }
            )

    end_states: list[str] = []
    end_state_ids: list[str] = []
    end_state_conditions: list[str] = []
    end_state_headers: list[str] = []
    end_section = _heading_section(content, "End States") or ""
    end_lines = end_section.splitlines()
    for line_index, raw in enumerate(end_lines):
        line = raw.strip()
        if not line:
            continue
        # A horizontal rule may close the End States table before the next
        # heading. It is presentation syntax, not an additional state label.
        if re.fullmatch(r"(?:[-*_]\s*){3,}", line):
            continue
        if line.startswith("|"):
            cells = _table_cells(line)
            if not cells or _is_separator_row(cells):
                continue
            if _is_table_header(end_lines, line_index):
                end_state_headers = cells
                continue
            if end_state_headers:
                if cells:
                    end_state_ids.append(_clean_end_state_id(cells[0]))
                    label_index = next(
                        (
                            i for i, header in enumerate(end_state_headers)
                            if _header_key(header) in {"end state", "description", "outcome", "state"}
                        ),
                        1 if len(cells) > 1 else 0,
                    )
                    label = cells[label_index] if 0 <= label_index < len(cells) else (cells[1] if len(cells) > 1 else cells[0])
                    if label:
                        end_states.append(label)
                    source_index = next(
                        (i for i, header in enumerate(end_state_headers) if _header_key(header) in {"source step", "source"}),
                        -1,
                    )
                    condition_index = next(
                        (i for i, header in enumerate(end_state_headers) if "condition" in _header_key(header)),
                        -1,
                    )
                    src_val = cells[source_index] if 0 <= source_index < len(cells) else ""
                    if src_val and not _referenced_steps(src_val):
                        bare_step = _step_ref(src_val)
                        if bare_step:
                            src_val = f"Step {bare_step}"
                    cond_val = cells[condition_index] if 0 <= condition_index < len(cells) else ""
                    combined_cond = f"{src_val}: {cond_val}" if (src_val and cond_val) else (src_val or cond_val)
                    end_state_conditions.append(combined_cond)
            continue
        parsed_item = _parse_end_state_list_item(line)
        if parsed_item:
            state_id, label = parsed_item
            end_state_ids.append(state_id)
            end_states.append(label)
            end_state_conditions.append("")
        else:
            end_states.append(line)
            end_state_ids.append("")
            end_state_conditions.append("")

    return {
        "steps": steps,
        "alternatives": alternatives,
        "exceptions": exceptions,
        "end_states": end_states,
        "end_state_ids": end_state_ids,
        "end_state_conditions": end_state_conditions,
        "end_state_headers": end_state_headers,
    }


def _split_actor_action(text: str) -> tuple[str, str]:
    if ":" in text:
        actor, action = text.split(":", 1)
        return actor.strip(), action.strip()
    parts = text.split(None, 1)
    if len(parts) == 2 and parts[0].upper().startswith("ACT-"):
        return parts[0], parts[1]
    return "", text


def _fd_actor_ids(allowed_actors: list[str] | None) -> list[str]:
    """Normalize FD actor entries to lane labels (prefer ACT- ids)."""
    if not allowed_actors:
        return []
    out: list[str] = []
    for raw in allowed_actors:
        text = str(raw or "").strip()
        if not text:
            continue
        # "ACT-KE-TOAN: Kế toán" → ACT-KE-TOAN
        act_id = text.split(":", 1)[0].strip()
        if act_id and act_id not in out:
            out.append(act_id)
    return out


def _resolve_step_actor(
    raw_actor: str,
    *,
    allowed: list[str],
    fallback: str,
) -> str:
    actor = (raw_actor or "").strip()
    if not actor:
        return fallback
    if not allowed:
        return actor
    # Exact or prefix match against FD actors — never invent Management/Supplier.
    upper = actor.upper()
    for a in allowed:
        if a.upper() == upper or upper.startswith(a.upper()) or a.upper() in upper:
            return a
    # Match canonical ACT IDs to their normalized display names as well.
    import unicodedata

    normalized = unicodedata.normalize("NFKD", actor).encode("ascii", "ignore").decode().upper()
    slug = re.sub(r"[^A-Z0-9]+", "-", normalized).strip("-")
    matches = [a for a in allowed if slug and a.upper().removeprefix("ACT-").startswith(slug)]
    if len(matches) == 1:
        return matches[0]
    # Actor not in FD/story: map to first allowed lane (do not invent new lanes).
    return allowed[0] if allowed else fallback


def _lane_actors(
    steps: list[dict[str, str]],
    *,
    allowed_actors: list[str] | None,
) -> list[str]:
    allowed = _fd_actor_ids(allowed_actors)
    fallback = allowed[0] if allowed else "Actor"
    actors: list[str] = []
    seen: set[str] = set()
    for step in steps:
        actor = _resolve_step_actor(
            step.get("actor") or "",
            allowed=allowed,
            fallback=fallback,
        )
        step["_lane"] = actor
        if actor not in seen:
            seen.add(actor)
            actors.append(actor)
    if not actors:
        actors = [fallback]
    return actors


def build_bpmn_xml(
    *,
    feature_title: str,
    workflow_md: str,
    artifact_id: str = "BPMN-001",
    allowed_actors: list[str] | None = None,
    story_id: str | None = None,
    prefer_elk: bool = True,
) -> str:
    """Build collaboration BPMN with lanes, gateways, and BPMNDI swimlanes.

    Prefers ELK layout (Node ``bpmn-elk-layout``) when available; on any failure
    falls back to DIY DI so generation never breaks.
    """
    xml, _engine = build_bpmn_xml_with_engine(
        feature_title=feature_title,
        workflow_md=workflow_md,
        artifact_id=artifact_id,
        allowed_actors=allowed_actors,
        story_id=story_id,
        prefer_elk=prefer_elk,
    )
    return xml


def build_bpmn_xml_with_engine(
    *,
    feature_title: str,
    workflow_md: str,
    artifact_id: str = "BPMN-001",
    allowed_actors: list[str] | None = None,
    story_id: str | None = None,
    prefer_elk: bool = True,
) -> tuple[str, str]:
    """Return ``(xml, layout_engine)`` where engine is ``elk`` or ``diy``."""
    graph = assemble_flow_graph(
        feature_title=feature_title,
        workflow_md=workflow_md,
        artifact_id=artifact_id,
        allowed_actors=allowed_actors,
        story_id=story_id,
    )
    if prefer_elk:
        try:
            elk_json = build_elk_bpmn_json(graph)
            laid_out = layout_elk_bpmn(elk_json)
            if laid_out:
                logger.info(
                    "bpmn layout path=elk artifact_id=%s story_id=%s",
                    artifact_id,
                    story_id or "",
                )
                return _inject_node_documentation(laid_out, graph["nodes"]), "elk"
        except Exception as exc:
            # Never break BPMN generation — DIY path below.
            logger.info(
                "bpmn layout path=diy (elk error) artifact_id=%s err=%s",
                artifact_id,
                exc,
            )
    else:
        logger.info(
            "bpmn layout path=diy (prefer_elk=false) artifact_id=%s",
            artifact_id,
        )
    if prefer_elk:
        logger.info(
            "bpmn layout path=diy (elk unavailable) artifact_id=%s story_id=%s",
            artifact_id,
            story_id or "",
        )
    return _inject_node_documentation(render_diy_bpmn_xml(graph), graph["nodes"]), "diy"


def assemble_flow_graph(
    *,
    feature_title: str,
    workflow_md: str,
    artifact_id: str = "BPMN-001",
    allowed_actors: list[str] | None = None,
    story_id: str | None = None,
) -> dict[str, Any]:
    """Parse WF markdown into a graph with explicit step, branch and end routes."""
    if _heading_section(workflow_md, "Sequence Flows") is not None:
        from managers.control.workflow_graph import explicit_workflow_graph

        return explicit_workflow_graph(
            workflow_md=workflow_md, feature_title=feature_title,
            artifact_id=artifact_id, allowed_actors=allowed_actors, story_id=story_id,
        )
    parsed = parse_workflow_steps(workflow_md)
    steps = parsed["steps"] or [
        {"step": "1", "actor": "", "action": "Main flow (placeholder)", "br_ref": "", "gateway": "", "group": ""}
    ]
    alternatives = parsed.get("alternatives") or []
    exceptions = parsed["exceptions"]
    end_states = parsed["end_states"] or ["Complete"]
    end_state_ids = parsed.get("end_state_ids") or []
    end_state_conditions = parsed.get("end_state_conditions") or []
    lane_records = [*steps, *alternatives, *exceptions]
    actors = _lane_actors(lane_records, allowed_actors=allowed_actors)
    process_id = _slug(artifact_id, "Process_1")
    collab_id = f"Collaboration_{process_id}"
    participant_id = f"Participant_{process_id}"
    start_id = "StartEvent_1"

    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    layout: list[tuple[str, str, int, int]] = []
    lane_of: dict[str, str] = {}
    lane_index = {actor: index for index, actor in enumerate(actors)}
    seq = 0
    flow_n = 1

    def _add_node(nid: str, kind: str, actor: str, *, element: str, name: str, documentation: str = "") -> str:
        nonlocal seq
        display_name = name
        doc_text = str(documentation or "").strip()
        if kind == "task":
            clean_raw = re.sub(r"[`*]+", "", str(name or "")).strip()
            compact = _compact_task_label(name)
            if compact:
                display_name = compact
            if not doc_text and clean_raw:
                doc_text = clean_raw
            elif doc_text and clean_raw and clean_raw not in doc_text:
                doc_text = f"{clean_raw}\n{doc_text}"
        nodes.append({
            "id": nid,
            "kind": kind,
            "actor": actor,
            "element": element,
            "name": display_name,
            "documentation": doc_text,
        })
        layout.append((nid, kind, lane_index.get(actor, 0), seq))
        lane_of[nid] = actor
        seq += 1
        return nid

    def _add_edge(source: str, target: str, name: str = "") -> None:
        nonlocal flow_n
        if not source or not target:
            return
        if any(edge["source"] == source and edge["target"] == target and edge.get("name", "") == name for edge in edges):
            return
        edges.append({"id": f"Flow_{flow_n}", "source": source, "target": target, "name": name})
        flow_n += 1

    def _exception_key(value: str) -> str:
        match = re.search(r"\b(?:EX|E)(?:-(SYS))?-?0*(\d+)\b", str(value or ""), re.IGNORECASE)
        if not match:
            return _clean_cell(value).upper()
        sys_prefix = "SYS-" if match.group(1) else ""
        return f"{sys_prefix}{int(match.group(2))}"

    def _state_key(value: str) -> str:
        return _canonical_flow_id(value)

    first_lane = actors[0]
    _add_node(start_id, "event", first_lane, element="startEvent", name="Start")

    step_task: dict[str, str] = {}
    step_route: dict[str, str] = {}
    step_route_by_index: list[str] = []
    step_by_ref: dict[str, int] = {}
    task_ids: list[str] = []
    main_refs: list[str] = []
    main_exception_refs: list[list[str]] = []
    main_alternative_refs: list[list[str]] = []
    main_state_refs: list[list[str]] = []
    xor_routes: list[str] = []

    for index, step in enumerate(steps, start=1):
        actor = step.get("_lane") or first_lane
        step_br = str(step.get("br_ref") or "").strip()
        step_doc = f"BR: {step_br}" if step_br else ""
        task_id = _add_node(
            f"Task_{index}",
            "task",
            actor,
            element=WORKFLOW_TASK_TYPES.get(step.get("task_type", "").casefold(), "userTask"),
            name=step.get("action") or step.get("step") or f"Step {index}",
            documentation=step_doc,
        )
        task_ids.append(task_id)
        step_ref = _step_ref(step.get("step", ""))
        if step_ref and step_ref not in step_by_ref:
            step_by_ref[step_ref] = index - 1
            step_task[step_ref] = task_id

        action = " ".join((step.get("action") or "", step.get("gateway") or ""))
        target_refs = _referenced_steps(action)
        exception_refs = _referenced_ids(action, "EX") + _referenced_ids(action, "E")
        alternative_refs = _referenced_ids(action, "AF")
        state_refs = _referenced_ids(action, "ES")
        step_has_alternative = any(
            step_ref in (alt.get("source_steps") or ([alt.get("source_step")] if alt.get("source_step") else []))
            or _canonical_flow_id(alt.get("id", "")) in [_canonical_flow_id(ref) for ref in alternative_refs]
            for alt in alternatives
        )
        step_has_exception = any(
            step_ref in (exc.get("source_steps") or ([exc.get("source_step")] if exc.get("source_step") else []))
            for exc in exceptions
        )
        main_refs.append(step_ref)
        main_exception_refs.append(list(dict.fromkeys(exception_refs)))
        main_alternative_refs.append(list(dict.fromkeys(alternative_refs)))
        main_state_refs.append(list(dict.fromkeys(state_refs)))

        declared_gateway = (step.get("gateway") or "").upper()
        needs_branch = (
            len(target_refs) + len(exception_refs) + len(alternative_refs) + len(state_refs) > 1
            or bool(exception_refs)
            or bool(alternative_refs)
            or step_has_alternative
            or step_has_exception
        )
        gateway_type = declared_gateway if declared_gateway in {"XOR", "AND"} else ("XOR" if needs_branch else "")
        gateway_id: str | None = None
        if gateway_type:
            element = "exclusiveGateway" if gateway_type == "XOR" else "parallelGateway"
            gateway_id = _add_node(
                f"Gateway_{gateway_type}_{index}",
                "gateway",
                actor,
                element=element,
                name=gateway_type,
            )
            _add_edge(task_id, gateway_id)
            if gateway_type == "XOR":
                xor_routes.append(gateway_id)
        step_route[step_ref] = gateway_id or task_id
        step_route_by_index.append(gateway_id or task_id)

    exception_nodes: dict[str, str] = {}
    exception_end_nodes: dict[str, str] = {}
    exception_by_key: dict[str, dict[str, Any]] = {}
    for index, exc in enumerate(exceptions, start=1):
        exc_id = exc.get("id") or f"EX-{index:02d}"
        key = _exception_key(exc_id)
        label = exc.get("action") or exc.get("handling") or exc.get("condition") or exc_id
        exc_doc_parts = []
        if exc.get("condition"):
            exc_doc_parts.append(f"Điều kiện: {exc['condition']}")
        if exc.get("handling"):
            exc_doc_parts.append(f"Xử lý: {exc['handling']}")
        if exc.get("br_ref"):
            exc_doc_parts.append(f"BR: {exc['br_ref']}")
        node_id = _add_node(
            f"Task_Exception_{index}",
            "task",
            exc.get("_lane") or first_lane,
            element="userTask",
            name=label,
            documentation="\n".join(exc_doc_parts),
        )
        exception_nodes[key] = node_id
        exception_by_key[key] = exc

    alternative_groups: dict[str, list[dict[str, Any]]] = {}
    for index, alt in enumerate(alternatives, start=1):
        branch_id = alt.get("id") or f"AF-{index:02d}"
        key_match = re.search(r"\bAF-?\d+\b", branch_id, re.IGNORECASE)
        key = _canonical_flow_id(key_match.group(0) if key_match else branch_id).upper()
        alt["_branch_key"] = key
        alt["_node_id"] = _add_node(
            f"Task_Alternative_{index}",
            "task",
            alt.get("_lane") or first_lane,
            element="userTask",
            name=alt.get("action") or branch_id,
        )
        alternative_groups.setdefault(key, []).append(alt)

    end_state_nodes: dict[int, str] = {}

    def _short_end_state_label(raw: str, fallback: str, max_len: int = 36) -> str:
        cleaned = re.sub(r"[*_`]+", "", str(raw or "")).strip()
        cleaned = re.sub(r"\s+", " ", cleaned)
        if not cleaned:
            return fallback
        colon_idx = cleaned.find(":")
        if 0 < colon_idx <= 60:
            cleaned = cleaned[:colon_idx].strip()
        if len(cleaned) <= max_len:
            return cleaned
        trimmed = cleaned[: max_len - 1].rsplit(" ", 1)[0].strip() or cleaned[: max_len - 1]
        return f"{trimmed}…"

    def _end_state_node(index: int, actor: str = "") -> str:
        if index not in end_state_nodes:
            state_id = end_state_ids[index] if index < len(end_state_ids) else ""
            raw_label = str(end_states[index] if index < len(end_states) else "").strip()
            node_id = "EndEvent_" + _slug(state_id or f"Outcome_{index + 1}", f"Outcome_{index + 1}")
            end_state_nodes[index] = _add_node(
                node_id,
                "event",
                actor or first_lane,
                element="endEvent",
                name=_short_end_state_label(raw_label, state_id or f"Outcome {index + 1}"),
                documentation=raw_label or None,
            )
        return end_state_nodes[index]

    def _implicit_end(key: str, label: str, actor: str) -> str:
        safe = _slug(key or label, "Outcome")
        node_id = f"EndEvent_{safe}"
        if node_id not in lane_of:
            raw_label = str(label or "").strip()
            _add_node(
                node_id,
                "event",
                actor or first_lane,
                element="endEvent",
                name=_short_end_state_label(raw_label, key or "Complete"),
                documentation=raw_label or None,
            )
        return node_id

    def _state_indexes_for_refs(refs: list[str]) -> list[int]:
        wanted = {_state_key(ref) for ref in refs}
        return [
            index
            for index, state_id in enumerate(end_state_ids)
            if state_id and _state_key(state_id) in wanted
        ]

    def _states_for_condition_id(value: str, prefix: str) -> list[int]:
        wanted = {_canonical_flow_id(ref) for ref in _referenced_ids(value, prefix)}
        if not wanted:
            return []
        return [
            index
            for index, condition in enumerate(end_state_conditions)
            if {_canonical_flow_id(ref) for ref in _referenced_ids(condition, prefix)} & wanted
        ]

    def _states_for_step(step_ref: str) -> list[int]:
        if not step_ref:
            return []
        return [
            index
            for index, condition in enumerate(end_state_conditions)
            if step_ref in _referenced_steps(condition)
        ]

    # Start the main flow once. Explicit step references create real branch routes;
    # otherwise steps remain sequential only within the same named workflow branch.
    _add_edge(start_id, task_ids[0])
    for index, step in enumerate(steps):
        source = step_route_by_index[index]
        action = " ".join((step.get("action") or "", step.get("gateway") or ""))
        target_steps = _referenced_steps(action)
        target_states = _state_indexes_for_refs(main_state_refs[index])
        explicit_step_targets = [step_task[ref] for ref in target_steps if ref in step_task]
        for target in explicit_step_targets:
            _add_edge(source, target)
        for state_index in target_states:
            _add_edge(source, _end_state_node(state_index, step.get("_lane") or first_lane))

        for ref in main_exception_refs[index]:
            exc_node = exception_nodes.get(_exception_key(ref))
            if exc_node:
                _add_edge(source, exc_node, ref)
        for ref in main_alternative_refs[index]:
            group = alternative_groups.get(_canonical_flow_id(ref).upper()) or []
            if group:
                _add_edge(source, group[0]["_node_id"], ref)

        has_explicit_step_or_state = bool(explicit_step_targets or target_states)
        step_has_gateway = (
            (step.get("gateway") or "").upper() in {"XOR", "AND"}
            or source != task_ids[index]
        )
        continue_normal_flow = (not explicit_step_targets) and (
            not target_states or step_has_gateway
        )
        next_index = index + 1
        same_group_next = (
            next_index < len(steps)
            and (step.get("group") or "") == (steps[next_index].get("group") or "")
        )
        has_grouped_main = any(item.get("group") for item in steps)
        if continue_normal_flow and same_group_next:
            # Error/alternative/terminal branch edges on a gateway are conditional; preserve the normal route.
            _add_edge(source, task_ids[next_index])
        elif continue_normal_flow and not has_grouped_main and next_index < len(steps):
            _add_edge(source, task_ids[next_index])
        elif not has_explicit_step_or_state and not same_group_next:
            step_ref = main_refs[index]
            matching_states = _states_for_step(step_ref)
            if not matching_states and len(end_states) == 1:
                matching_states = [0]
            for state_index in matching_states:
                _add_edge(source, _end_state_node(state_index, step.get("_lane") or first_lane))
            if not matching_states and (next_index >= len(steps) or has_grouped_main):
                group_label = step.get("group") or step_ref or "Main_Flow"
                _add_edge(source, _implicit_end(f"Main_{group_label}_{index + 1}", group_label, step.get("_lane") or first_lane))

    af_node_by_id = {
        _canonical_flow_id(branch_id): rows[0]["_node_id"]
        for branch_id, rows in alternative_groups.items()
        if rows
    }

    # Exceptions leave from their originating decision step when the workflow names it.
    # Legacy records without an origin retain a deterministic fallback to the latest XOR.
    for index, exc in enumerate(exceptions, start=1):
        exc_id = exc.get("id") or f"EX-{index:02d}"
        key = _exception_key(exc_id)
        target = exception_nodes.get(key)
        if not target:
            continue
        source_steps = exc.get("source_steps") or ([exc.get("source_step")] if exc.get("source_step") else [])
        source_ref = exc.get("source_ref") or ""
        source_step_indexes = [step_by_ref[s] for s in source_steps if s in step_by_ref]
        if not source_step_indexes:
            source_step_indexes = [
                step_index
                for step_index, refs in enumerate(main_exception_refs)
                if any(_exception_key(ref) == key for ref in refs)
            ]
        af_source_nodes = [
            af_node_by_id[_canonical_flow_id(ref)]
            for ref in _referenced_ids(source_ref, "AF")
            if _canonical_flow_id(ref) in af_node_by_id
        ]
        if not source_step_indexes and not af_source_nodes:
            af_source_nodes = [
                row["_node_id"]
                for rows in alternative_groups.values()
                for row in rows
                if any(
                    _exception_key(ref) == key
                    for ref in (
                        _referenced_ids(" ".join((row.get("action") or "", row.get("gateway") or "")), "EX")
                        + _referenced_ids(" ".join((row.get("action") or "", row.get("gateway") or "")), "E")
                    )
                )
            ]
        if source_step_indexes:
            for step_index in source_step_indexes:
                step = steps[step_index]
                source_ref = main_refs[step_index]
                source = step_route_by_index[step_index]
                _add_edge(source, target, exc_id)
        elif af_source_nodes:
            for src_node in af_source_nodes:
                _add_edge(src_node, target, exc_id)
        elif xor_routes:
            _add_edge(xor_routes[-1], target, exc_id)
        else:
            _add_edge(task_ids[-1], target, exc_id)

        handling = " ".join((exc.get("handling") or "", exc.get("action") or ""))
        return_steps = [step_task[ref] for ref in _referenced_steps(handling) if ref in step_task]
        return_afs = [
            af_node_by_id[_canonical_flow_id(ref)]
            for ref in _referenced_ids(handling, "AF")
            if _canonical_flow_id(ref) in af_node_by_id
        ]
        return_states = _state_indexes_for_refs(_referenced_ids(handling, "ES"))
        if return_steps or return_afs:
            for node_id in return_steps + return_afs:
                _add_edge(target, node_id)
        elif return_states:
            for state_index in return_states:
                _add_edge(target, _end_state_node(state_index, exc.get("_lane") or first_lane))
        else:
            mapped_states = _states_for_condition_id(exc_id, "EX") or _states_for_condition_id(exc_id, "E")
            if mapped_states:
                for state_index in mapped_states:
                    _add_edge(target, _end_state_node(state_index, exc.get("_lane") or first_lane))
            else:
                end_id = f"EndEvent_Exception_{_slug(exc_id, f'Exception_{index}') }"
                exception_end_nodes[key] = _add_node(
                    end_id,
                    "event",
                    exc.get("_lane") or first_lane,
                    element="endEvent",
                    name=exc_id,
                )
                _add_edge(target, exception_end_nodes[key])

    # Alternative flows are independent branch paths. Their source may be explicit
    # in the AF row ("AF-01 from step 2"), referenced by a main step, or inferred
    # only when the workflow has one unambiguous XOR gateway.
    for branch_id, rows in alternative_groups.items():
        branch_canon = _canonical_flow_id(branch_id)
        row_source_steps: list[str] = []
        for row in rows:
            for s in row.get("source_steps") or ([row.get("source_step")] if row.get("source_step") else []):
                if s and s not in row_source_steps:
                    row_source_steps.append(s)
        source_ref = next((row.get("source_ref") for row in rows if row.get("source_ref")), "")
        source_candidates = [step_by_ref[s] for s in row_source_steps if s in step_by_ref]
        if not source_candidates:
            source_candidates = [
                step_index
                for step_index, refs in enumerate(main_alternative_refs)
                if branch_canon in [_canonical_flow_id(ref) for ref in refs]
            ]
        af_parent_nodes = [
            af_node_by_id[_canonical_flow_id(ref)]
            for ref in _referenced_ids(source_ref, "AF")
            if _canonical_flow_id(ref) in af_node_by_id and _canonical_flow_id(ref) != branch_canon
        ]
        if af_parent_nodes and not source_candidates:
            for parent_node in af_parent_nodes:
                _add_edge(parent_node, rows[0]["_node_id"])
        else:
            if not source_candidates and len(xor_routes) == 1:
                _add_edge(xor_routes[0], rows[0]["_node_id"], branch_id)
            elif source_candidates:
                for source_index in source_candidates:
                    _add_edge(step_route_by_index[source_index], rows[0]["_node_id"], branch_id)
            elif xor_routes:
                _add_edge(xor_routes[-1], rows[0]["_node_id"], branch_id)
                logger.warning("BPMN alternative %s has no explicit source; using last XOR for legacy workflow", branch_id)
            else:
                source_node = task_ids[-1]
                synthetic_id = f"Gateway_Alternative_{_slug(branch_id, 'Branch')}"
                if synthetic_id not in lane_of:
                    actor = rows[0].get("_lane") or first_lane
                    gateway_id = _add_node(synthetic_id, "gateway", actor, element="exclusiveGateway", name="XOR")
                    _add_edge(source_node, gateway_id)
                    source_node = gateway_id
                _add_edge(source_node, rows[0]["_node_id"], branch_id)
        for row_index, row in enumerate(rows):
            action = row.get("action") or ""
            targets = [step_task[ref] for ref in _referenced_steps(action) if ref in step_task]
            targets.extend(
                af_node_by_id[_canonical_flow_id(ref)]
                for ref in _referenced_ids(action, "AF")
                if _canonical_flow_id(ref) in af_node_by_id and _canonical_flow_id(ref) != branch_canon
            )
            targets.extend(_end_state_node(state_index, row.get("_lane") or first_lane) for state_index in _state_indexes_for_refs(_referenced_ids(action, "ES")))
            if targets:
                for target_node in targets:
                    _add_edge(row["_node_id"], target_node)
            elif row_index + 1 < len(rows):
                _add_edge(row["_node_id"], rows[row_index + 1]["_node_id"])
            else:
                mapped_states = _states_for_condition_id(branch_id, "AF")
                if mapped_states:
                    for state_index in mapped_states:
                        _add_edge(row["_node_id"], _end_state_node(state_index, row.get("_lane") or first_lane))
                else:
                    _add_edge(row["_node_id"], _implicit_end(f"Alternative_{branch_id}", branch_id, row.get("_lane") or first_lane))

    # Collapse degenerate gateways that ended up with only 1 outgoing edge
    # (e.g., LLM marked Gateway=XOR on a sequential or terminal step).
    out_edges: dict[str, list[dict[str, str]]] = {}
    in_edges: dict[str, list[dict[str, str]]] = {}
    for edge in edges:
        out_edges.setdefault(edge["source"], []).append(edge)
        in_edges.setdefault(edge["target"], []).append(edge)
    collapsed_gateways: set[str] = set()
    for node in nodes:
        if node.get("kind") != "gateway":
            continue
        gw_id = node["id"]
        outs = out_edges.get(gw_id, [])
        ins = in_edges.get(gw_id, [])
        if len(outs) == 1 and ins:
            target = outs[0]["target"]
            out_name = outs[0].get("name", "")
            for in_edge in ins:
                _add_edge(in_edge["source"], target, in_edge.get("name", "") or out_name)
            collapsed_gateways.add(gw_id)
    if collapsed_gateways:
        nodes = [node for node in nodes if node["id"] not in collapsed_gateways]
        edges = [
            edge
            for edge in edges
            if edge["source"] not in collapsed_gateways and edge["target"] not in collapsed_gateways
        ]
        layout = [item for item in layout if item[0] not in collapsed_gateways]
        for gw_id in collapsed_gateways:
            lane_of.pop(gw_id, None)

    title = feature_title or artifact_id
    if story_id:
        title = f"{title} ({story_id})"
    lane_ids = {actor: "Lane_" + _slug(actor, "Actor") for actor in actors}
    return {
        "title": title,
        "participant_name": title,
        "process_id": process_id,
        "collab_id": collab_id,
        "participant_id": participant_id,
        "actors": actors,
        "lane_ids": lane_ids,
        "nodes": nodes,
        "edges": edges,
        "lane_of": lane_of,
        "layout": layout,
    }


def normalize_workflow_markdown(workflow_md: str) -> str:
    """Safely normalize deterministic formatting quirks without altering workflow semantics."""
    text = str(workflow_md or "")
    if not text.strip():
        return text
    blocks = split_workflow_blocks(text)
    if not blocks:
        return _normalize_single_workflow_markdown(text)
    matches = list(_WF_BLOCK_HEADING_RE.finditer(text))
    parts: list[str] = [text[: matches[0].start()]]
    for (_, block_text) in blocks:
        parts.append(_normalize_single_workflow_markdown(block_text))
    return "".join(parts)


def _normalize_single_workflow_markdown(workflow_md: str) -> str:
    text = str(workflow_md or "")
    if not text.strip():
        return text

    parsed = _parse_single_workflow_steps(text)
    canonical_map: dict[tuple[str, int], str] = {}
    ambiguous: set[tuple[str, int]] = set()
    id_re = re.compile(r"^([A-Z]+(?:-[A-Z]+)*?)-?0*(\d+)$")

    def _register_id(raw_id: str) -> None:
        cleaned = _clean_end_state_id(raw_id).upper()
        m = id_re.fullmatch(cleaned)
        if not m:
            return
        key = (m.group(1), int(m.group(2)))
        if key in ambiguous:
            return
        existing = canonical_map.get(key)
        if existing and existing != cleaned:
            canonical_map.pop(key, None)
            ambiguous.add(key)
        else:
            canonical_map[key] = cleaned

    for row in parsed.get("alternatives") or []:
        _register_id(str(row.get("id") or ""))
    for row in parsed.get("exceptions") or []:
        _register_id(str(row.get("id") or ""))
    for sid in parsed.get("end_state_ids") or []:
        _register_id(str(sid or ""))

    def _align_id_tokens(cell: str) -> str:
        if not canonical_map:
            return cell
        def _repl(match: re.Match[str]) -> str:
            prefix = match.group(1).upper()
            num = int(match.group(2))
            return canonical_map.get((prefix, num), match.group(0))
        return re.sub(
            r"\b(AF|ES|EX-SYS|E-SYS|EX|E)-?0*(\d+)\b",
            _repl,
            cell,
            flags=re.IGNORECASE,
        )

    lines = text.splitlines()
    out_lines: list[str] = []
    headers: list[str] = []
    in_code_block = False
    current_section = ""
    for index, raw in enumerate(lines):
        stripped = raw.strip()
        if stripped.startswith("```"):
            in_code_block = not in_code_block
            out_lines.append(raw)
            continue
        if in_code_block:
            out_lines.append(raw)
            continue
        heading_match = re.match(r"^#{1,6}\s+(.+)$", stripped)
        if heading_match:
            headers = []
            title_lower = heading_match.group(1).casefold()
            if "main flow" in title_lower:
                current_section = "main"
            elif "alternative" in title_lower:
                current_section = "alternatives"
            elif "exception" in title_lower:
                current_section = "exceptions"
            elif "end state" in title_lower:
                current_section = "ends"
            else:
                current_section = "other"
            out_lines.append(raw)
            continue
        if not stripped.startswith("|"):
            out_lines.append(raw)
            continue
        cells = _table_cells(raw)
        if _is_separator_row(cells):
            out_lines.append(raw)
            continue
        if _is_table_header(lines, index):
            headers = [_header_key(c) for c in cells]
            out_lines.append(raw)
            continue

        new_cells = list(cells)
        changed = False
        for col_idx, cell in enumerate(new_cells):
            updated_cell = re.sub(r"(?<![-!])->(?![>-])", "→", cell)
            updated_cell = _align_id_tokens(updated_cell)
            col_header = headers[col_idx] if col_idx < len(headers) else ""
            if col_header in {"step", "buoc"} and current_section == "main":
                updated_cell = re.sub(
                    r"\b(?:bước|buoc)\s*#?\s*(\d+)\b",
                    r"Step \1",
                    updated_cell,
                    flags=re.IGNORECASE,
                )
            elif col_header in {"source step", "source", "branch from", "from step", "at step"}:
                updated_cell = re.sub(
                    r"\b(?:bước|buoc)\s*#?\s*(\d+)\b",
                    r"Step \1",
                    updated_cell,
                    flags=re.IGNORECASE,
                )
                bare_match = re.fullmatch(r"([*`]*)\s*(\d+)\s*([*`]*)", updated_cell.strip())
                if bare_match and current_section in {"alternatives", "exceptions", "ends"}:
                    updated_cell = f"{bare_match.group(1)}Step {bare_match.group(2)}{bare_match.group(3)}"
            if updated_cell != cell:
                new_cells[col_idx] = updated_cell
                changed = True
        if changed:
            leading = raw[: len(raw) - len(raw.lstrip())]
            out_lines.append(f"{leading}| " + " | ".join(new_cells) + " |")
        else:
            out_lines.append(raw)

    result = "\n".join(out_lines)
    if text.endswith("\n") and not result.endswith("\n"):
        result += "\n"
    return result


_WF_CONN_ISSUE_RULES: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("WF_MISSING_SOURCE", re.compile(r"^(.+?) starts from missing Step (.+?)\.?$"), r"\1 bắt đầu từ Step \2 không tồn tại"),
    ("WF_MISSING_SOURCE", re.compile(r"^(.+?) starts from missing (.+?)\.?$"), r"\1 bắt đầu từ \2 không tồn tại"),
    ("WF_MISSING_TARGET", re.compile(r"^(.+?) references missing Step (.+?)\.?$"), r"\1 đang trỏ tới Step \2 không tồn tại"),
    ("WF_MISSING_TARGET", re.compile(r"^(.+?) references missing (.+?)\.?$"), r"\1 đang trỏ tới \2 không tồn tại"),
    ("WF_MISSING_SOURCE", re.compile(r"^(.+?) has no explicit source Step\.?$"), r"\1 chưa có Source Step (bước nguồn) rõ ràng"),
    ("WF_MISSING_DESTINATION", re.compile(r"^The last (.+?) action has no explicit Step/AF/EX/ES destination\.?$"), r"Bước cuối của \1 chưa có điểm đích (Step/AF/EX/ES) rõ ràng"),
    ("WF_MISSING_DESTINATION", re.compile(r"^(.+?) has no explicit return Step or terminal destination\.?$"), r"\1 chưa có bước quay lại hoặc End State đích rõ ràng"),
    ("WF_MISSING_END_CONDITION", re.compile(r"^(.+?) has no explicit terminal branch condition\.?$"), r"\1 chưa có điều kiện nhánh kết thúc rõ ràng"),
    ("WF_DUP_WORKFLOW_ID", re.compile(r"^Duplicate Workflow ID:\s*(.+?)\.?$"), r"Trùng mã Workflow ID: \1"),
    ("WF_UNRESOLVED_CONNECTION", re.compile(r"^Unresolved connection:\s*(.+?)\.?$"), r"Kết nối chưa hợp lệ: \1"),
    ("WF_DUP_STEP", re.compile(r"^Main Flow has duplicate Step IDs:\s*(.+?)\.?$"), r"Main Flow bị trùng mã Step: \1"),
    ("WF_DUP_END_STATE", re.compile(r"^End States have duplicate IDs:\s*(.+?)\.?$"), r"End States bị trùng mã: \1"),
    ("WF_DUP_EXCEPTION", re.compile(r"^Exception Flows have duplicate IDs:\s*(.+?)\.?$"), r"Exception Flows bị trùng mã: \1"),
    ("WF_BRANCH_HEADING_ONLY", re.compile(r"^Main Flow uses branch headings without Alternative Flow rows.*$"), r"Main Flow đang tách nhánh bằng tiêu đề con nhưng chưa có bảng Alternative Flows tương ứng"),
    ("WF_UNREACHABLE_TASK", re.compile(r"^BPMN tasks are unreachable from Start:\s*(.+?)\.?$"), r"Các bước BPMN sau chưa có đường nối từ Start: \1"),
    ("WF_UNREACHABLE_TASK", re.compile(r"^(.+?) is unreachable from Start\.?$"), r"\1 chưa có đường nối từ Start"),
    ("WF_NO_ROUTE_TO_END", re.compile(r"^(.+?) has no route to an End State\.?$"), r"\1 chưa có đường đi tới End State"),
    ("WF_GATEWAY_OUTGOING", re.compile(r"^Gateway (.+?) has fewer than two outgoing paths\.?$"), r"Gateway \1 cần tối thiểu 2 đường ra tường minh"),
    ("WF_GATEWAY_OUTGOING", re.compile(r"^(.+?) gateway has fewer than two destinations\.?$"), r"Gateway của \1 cần tối thiểu 2 điểm đích"),
    ("WF_INVALID_TASK_TYPE", re.compile(r"^Invalid Task Type at (.+?):\s*(.+?)\.\s*Use userTask or serviceTask\.?$"), r"Task Type không hợp lệ tại \1: \2 (chỉ dùng userTask hoặc serviceTask)"),
    ("WF_MISSING_SOURCE_OR_TARGET", re.compile(r"^(.+?) row lacks Source Step or Target:\s*(.+?)\.?$"), r"Dòng \2 (\1) đang thiếu Source Step hoặc Target"),
    ("WF_MISSING_MAIN_OR_END", re.compile(r"^Workflow requires Main Flow steps and End States\.?$"), r"Workflow cần có đầy đủ bước Main Flow và bảng End States"),
    ("WF_MISSING_AF_ID", re.compile(r"^An Alternative Flow row has no AF ID\.?$"), r"Có dòng trong Alternative Flows chưa có mã AF-xx"),
    ("WF_PARENTHETICAL_STEP_REF", re.compile(r"^Step (.+?) uses a numeric parenthetical reference.*$"), r"Step \1 đang tham chiếu bước bằng số trong ngoặc đơn; hãy ghi rõ `Step NN`"),
)

_WF_PREFIX_RE = re.compile(r"^\[(WF-[A-Z0-9-]+)\]\s*(.+)$", re.IGNORECASE)


def _split_issue_prefix(raw: str) -> tuple[str, str]:
    text = str(raw or "").strip().rstrip(".")
    match = _WF_PREFIX_RE.match(text)
    if match:
        return match.group(1).upper(), match.group(2).strip()
    return "", text


def classify_workflow_connection_issue(raw: str) -> str:
    """Return a structured error code for a WF-F7 connectivity message."""
    _wf_id, body = _split_issue_prefix(raw)
    for code, pattern, _repl in _WF_CONN_ISSUE_RULES:
        if pattern.match(body):
            return code
    return "WF_CONNECTION_ISSUE"


def format_workflow_connection_issue_vi(raw: str) -> str:
    """Translate a deterministic WF-F7 English finding into Vietnamese."""
    wf_id, body = _split_issue_prefix(raw)
    translated = body
    for _code, pattern, repl in _WF_CONN_ISSUE_RULES:
        if pattern.match(body):
            translated = pattern.sub(repl, body)
            break
    return f"[{wf_id}] {translated}" if wf_id else translated


def workflow_connection_findings(workflow_md: str) -> list[dict[str, str]]:
    """Return structured WF-F7 findings with issue codes and Vietnamese localization."""
    findings: list[dict[str, str]] = []
    for issue in workflow_connection_issues(workflow_md):
        wf_id, _body = _split_issue_prefix(issue)
        findings.append(
            {
                "code": classify_workflow_connection_issue(issue),
                "workflow_id": wf_id,
                "message": issue,
                "message_vi": format_workflow_connection_issue_vi(issue),
            }
        )
    return findings


def workflow_connection_issues(workflow_md: str) -> list[str]:
    """Return deterministic BPMN connectivity findings without changing source data."""
    blocks = split_workflow_blocks(workflow_md)
    if not blocks:
        return _single_workflow_connection_issues(workflow_md)
    issues: list[str] = []
    for wf_id, block_text in blocks:
        for issue in _single_workflow_connection_issues(block_text):
            issues.append(f"[{wf_id}] {issue}")
    return list(dict.fromkeys(issues))


def _single_workflow_connection_issues(workflow_md: str) -> list[str]:
    if _heading_section(workflow_md, "Sequence Flows") is not None:
        from managers.control.workflow_graph import explicit_workflow_issues

        return explicit_workflow_issues(workflow_md)
    parsed = _parse_single_workflow_steps(workflow_md)
    steps = parsed.get("steps") or []
    alternatives = parsed.get("alternatives") or []
    exceptions = parsed.get("exceptions") or []
    end_state_ids = {
        _canonical_flow_id(value)
        for value in parsed.get("end_state_ids") or []
        if _clean_end_state_id(value)
    }
    known_alternatives = {
        _canonical_flow_id(str(row.get("id") or ""))
        for row in alternatives
        if str(row.get("id") or "").strip()
    }
    known_exceptions = {
        _canonical_flow_id(str(row.get("id") or ""))
        for row in exceptions
        if str(row.get("id") or "").strip()
    }
    step_refs = {_step_ref(step.get("step", "")) for step in steps}
    step_refs.discard("")
    step_ref_list = [_step_ref(step.get("step", "")) for step in steps]
    issues: list[str] = []
    duplicated_steps = sorted({ref for ref in step_ref_list if ref and step_ref_list.count(ref) > 1})
    if duplicated_steps:
        issues.append("Main Flow has duplicate Step IDs: " + ", ".join(duplicated_steps) + ".")
    raw_end_state_ids = [
        _canonical_flow_id(value)
        for value in parsed.get("end_state_ids") or []
        if _clean_end_state_id(value)
    ]
    duplicated_states = sorted({ref for ref in raw_end_state_ids if raw_end_state_ids.count(ref) > 1})
    if duplicated_states:
        issues.append("End States have duplicate IDs: " + ", ".join(duplicated_states) + ".")
    exception_id_list = [
        _canonical_flow_id(str(row.get("id") or ""))
        for row in exceptions
        if str(row.get("id") or "").strip()
    ]
    duplicated_exceptions = sorted({ref for ref in exception_id_list if ref and exception_id_list.count(ref) > 1})
    if duplicated_exceptions:
        issues.append("Exception Flows have duplicate IDs: " + ", ".join(duplicated_exceptions) + ".")

    branch_groups = {
        str(step.get("group") or "").strip()
        for step in steps
        if str(step.get("group") or "").strip()
    }
    if branch_groups and not alternatives:
        issues.append(
            "Main Flow uses branch headings without Alternative Flow rows; headings alone do not connect routes."
        )

    def _check_targets(text: str, context: str) -> list[str]:
        findings: list[str] = []
        for ref in _referenced_steps(text):
            if ref not in step_refs:
                findings.append(f"{context} references missing Step {ref}.")
        for ref in _referenced_ids(text, "ES"):
            if _canonical_flow_id(ref) not in end_state_ids:
                findings.append(f"{context} references missing {ref}.")
        for prefix, known in (
            ("AF", known_alternatives),
            ("EX", known_exceptions),
            ("E", known_exceptions),
        ):
            for ref in _referenced_ids(text, prefix):
                if _canonical_flow_id(ref) not in known:
                    findings.append(f"{context} references missing {ref}.")
        return findings

    inferred_af_sources: dict[str, str] = {}
    inferred_exc_sources: dict[str, str] = {}
    for step in steps:
        step_ref = _step_ref(step.get("step", "")) or "?"
        action = step.get("action", "")
        action_and_gw = " ".join((action, step.get("gateway", "")))
        for ref in _referenced_ids(action_and_gw, "AF"):
            inferred_af_sources.setdefault(_canonical_flow_id(ref), step_ref)
        for ref in _referenced_ids(action_and_gw, "EX") + _referenced_ids(action_and_gw, "E"):
            inferred_exc_sources.setdefault(_canonical_flow_id(ref), step_ref)
        issues.extend(_check_targets(action, f"Step {step_ref}"))

    for row in alternatives:
        alt_id = str(row.get("id") or "").strip().upper() or "AF"
        alt_text = " ".join((row.get("action") or "", row.get("gateway") or ""))
        for ref in _referenced_ids(alt_text, "EX") + _referenced_ids(alt_text, "E"):
            inferred_exc_sources.setdefault(_canonical_flow_id(ref), alt_id)

    end_state_ref_ids: set[str] = {
        _canonical_flow_id(ref)
        for cond in (parsed.get("end_state_conditions") or [])
        for ref in (_referenced_ids(cond, "AF") + _referenced_ids(cond, "EX") + _referenced_ids(cond, "E"))
    }

    chained_af_sources: set[str] = {
        _canonical_flow_id(ref)
        for row in alternatives
        for ref in _referenced_ids(row.get("action", ""), "AF")
    }
    downstream_af_source_refs: set[str] = {
        _canonical_flow_id(ref)
        for row in alternatives
        for ref in _referenced_ids(row.get("source_ref") or "", "AF")
        if _canonical_flow_id(ref) != _canonical_flow_id(str(row.get("id") or ""))
    }

    grouped_alternatives: dict[str, list[dict[str, Any]]] = {}
    for row in alternatives:
        branch_id = str(row.get("id") or "").strip().upper()
        if not branch_id:
            issues.append("An Alternative Flow row has no AF ID.")
            continue
        grouped_alternatives.setdefault(branch_id, []).append(row)
        row_sources = row.get("source_steps") or ([row.get("source_step")] if row.get("source_step") else [])
        for source in row_sources:
            if source and source not in step_refs:
                issues.append(f"{branch_id} starts from missing Step {source}.")
        issues.extend(_check_targets(row.get("action", ""), branch_id))
    for branch_id, rows in grouped_alternatives.items():
        branch_key = _canonical_flow_id(branch_id)
        has_af_source = any(
            _canonical_flow_id(ref) in known_alternatives
            for row in rows
            for ref in _referenced_ids(row.get("source_ref") or "", "AF")
        )
        has_source = (
            any(row.get("source_step") for row in rows)
            or has_af_source
            or branch_key in inferred_af_sources
            or branch_key in chained_af_sources
        )
        if not has_source:
            issues.append(f"{branch_id} has no explicit source Step.")
        last_action = rows[-1].get("action", "")
        has_destination = bool(
            _referenced_steps(last_action)
            or _referenced_ids(last_action, "ES")
            or _referenced_ids(last_action, "AF")
            or _referenced_ids(last_action, "EX")
            or _referenced_ids(last_action, "E")
            or branch_key in end_state_ref_ids
            or branch_key in downstream_af_source_refs
        )
        if not has_destination:
            issues.append(f"The last {branch_id} action has no explicit Step/AF/EX/ES destination.")

    for row in exceptions:
        exc_id = str(row.get("id") or "EX").strip().upper()
        exc_key = _canonical_flow_id(exc_id)
        row_sources = row.get("source_steps") or ([row.get("source_step")] if row.get("source_step") else [])
        has_af_source = any(
            _canonical_flow_id(ref) in known_alternatives
            for ref in _referenced_ids(row.get("source_ref") or "", "AF")
        )
        if not row_sources and not has_af_source and exc_key not in inferred_exc_sources:
            issues.append(f"{exc_id} has no explicit source Step.")
        for source in row_sources:
            if source and source not in step_refs:
                issues.append(f"{exc_id} starts from missing Step {source}.")
        handling = " ".join((row.get("handling") or "", row.get("action") or ""))
        destinations = (
            _referenced_steps(handling)
            + _referenced_ids(handling, "ES")
            + _referenced_ids(handling, "AF")
            + _referenced_ids(handling, "EX")
            + _referenced_ids(handling, "E")
        )
        if not destinations and exc_key not in end_state_ref_ids:
            issues.append(f"{exc_id} has no explicit return Step or terminal destination.")
        issues.extend(_check_targets(handling, exc_id))

    for index, condition in enumerate(parsed.get("end_state_conditions") or []):
        context = (
            parsed.get("end_state_ids", [])[index]
            if index < len(parsed.get("end_state_ids") or [])
            else f"End State {index + 1}"
        )
        if not (
            _referenced_steps(condition)
            or _referenced_ids(condition, "AF")
            or _referenced_ids(condition, "EX")
            or _referenced_ids(condition, "E")
        ):
            issues.append(f"{context} has no explicit terminal branch condition.")
        issues.extend(_check_targets(condition, str(context)))
        for prefix, known in (
            ("EX", known_exceptions),
            ("E", known_exceptions),
            ("AF", known_alternatives),
        ):
            for ref in _referenced_ids(condition, prefix):
                if _canonical_flow_id(ref) not in known:
                    issues.append(f"{context} references missing {ref}.")

    graph = assemble_flow_graph(
        feature_title="Workflow connectivity review",
        workflow_md=workflow_md,
    )
    adjacency: dict[str, list[str]] = {}
    for edge in graph["edges"]:
        adjacency.setdefault(edge["source"], []).append(edge["target"])
    start = next(
        (node["id"] for node in graph["nodes"] if node.get("element") == "startEvent"),
        "",
    )
    reachable: set[str] = set()
    stack = [start] if start else []
    while stack:
        node_id = stack.pop()
        if node_id in reachable:
            continue
        reachable.add(node_id)
        stack.extend(adjacency.get(node_id, []))
    unreachable = [
        node for node in graph["nodes"]
        if node.get("kind") == "task" and node.get("id") not in reachable
    ]
    if unreachable:
        labels = [str(node.get("name") or node.get("id")) for node in unreachable[:5]]
        more = f" (+{len(unreachable) - len(labels)} more)" if len(unreachable) > len(labels) else ""
        issues.append("BPMN tasks are unreachable from Start: " + "; ".join(labels) + more + ".")

    for node in graph["nodes"]:
        if node.get("kind") == "gateway" and len(adjacency.get(node["id"], [])) < 2:
            issues.append(f"Gateway {node.get('name') or node['id']} has fewer than two outgoing paths.")

    return list(dict.fromkeys(issues))


def render_diy_bpmn_xml(graph: dict[str, Any]) -> str:
    """Hand-placed BPMNDI (Y=lane, X=sequence) — fallback when ELK is unavailable."""
    actors: list[str] = list(graph["actors"])
    nodes: list[dict[str, Any]] = list(graph["nodes"])
    edges: list[dict[str, Any]] = list(graph["edges"])
    lane_of: dict[str, str] = dict(graph["lane_of"])
    layout: list[tuple[str, str, int, int]] = list(graph["layout"])
    process_id = str(graph["process_id"])
    collab_id = str(graph["collab_id"])
    participant_id = str(graph["participant_id"])
    title = str(graph["title"])
    participant_name = str(graph["participant_name"])
    lane_ids: dict[str, str] = dict(graph["lane_ids"])

    node_elems = [_diy_node_xml(n) for n in nodes]
    flow_elems = [_diy_edge_xml(e) for e in edges]

    lane_xml: list[str] = []
    for actor in actors:
        lid = lane_ids[actor]
        refs = [
            f"      <bpmn:flowNodeRef>{nid}</bpmn:flowNodeRef>"
            for nid, a in lane_of.items()
            if a == actor
        ]
        lane_xml.append(
            f'      <bpmn:lane id="{lid}" name="{_xml(actor)}">\n'
            + "\n".join(refs)
            + "\n      </bpmn:lane>"
        )

    di_xml = _build_bpmndi(
        collab_id=collab_id,
        participant_id=participant_id,
        process_id=process_id,
        actors=actors,
        lane_ids=lane_ids,
        layout=layout,
        flows=flow_elems,
    )

    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<bpmn:definitions xmlns:bpmn="{BPMN_NS}" '
        f'xmlns:bpmndi="{BPMNDI_NS}" '
        f'xmlns:dc="{DC_NS}" '
        f'xmlns:di="{DI_NS}" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        f'id="Definitions_{_xml(process_id)}" name="{_xml(title)}" '
        'targetNamespace="https://imespro.ai/bpmn" exporter="ba-agent">\n'
        f'  <bpmn:collaboration id="{collab_id}">\n'
        f'    <bpmn:participant id="{participant_id}" name="{_xml(participant_name)}" '
        f'processRef="{process_id}"/>\n'
        "  </bpmn:collaboration>\n"
        f'  <bpmn:process id="{process_id}" name="{_xml(title)}" isExecutable="false">\n'
        "    <bpmn:laneSet>\n"
        + "\n".join(lane_xml)
        + "\n    </bpmn:laneSet>\n"
        + "\n".join(node_elems)
        + "\n"
        + "\n".join(flow_elems)
        + "\n"
        "  </bpmn:process>\n"
        + di_xml
        + "</bpmn:definitions>\n"
    )


def _diy_node_xml(node: dict[str, Any]) -> str:
    nid = node["id"]
    name = _xml(node.get("name") or "")
    element = node["element"]
    if element == "startEvent":
        return f'    <bpmn:startEvent id="{nid}" name="{name}"/>'
    if element == "endEvent":
        return f'    <bpmn:endEvent id="{nid}" name="{name}"/>'
    if element == "boundaryEvent":
        attached = _xml(node.get("attachedToRef") or "")
        return (f'    <bpmn:boundaryEvent id="{nid}" name="{name}" attachedToRef="{attached}">'
                f'<bpmn:errorEventDefinition id="Error_{nid}"/></bpmn:boundaryEvent>')
    if element == "serviceTask":
        return f'    <bpmn:serviceTask id="{nid}" name="{name}"/>'
    if element == "exclusiveGateway":
        return (
            f'    <bpmn:exclusiveGateway id="{nid}" name="{name}" '
            'isMarkerVisible="true"/>'
        )
    if element == "parallelGateway":
        return f'    <bpmn:parallelGateway id="{nid}" name="{name}"/>'
    return f'    <bpmn:userTask id="{nid}" name="{name}"/>'


def _diy_edge_xml(edge: dict[str, Any]) -> str:
    fid = edge["id"]
    src = edge["source"]
    tgt = edge["target"]
    name = edge.get("name") or ""
    if name:
        return (
            f'    <bpmn:sequenceFlow id="{fid}" name="{_xml(name)}" '
            f'sourceRef="{src}" targetRef="{tgt}"/>'
        )
    return f'    <bpmn:sequenceFlow id="{fid}" sourceRef="{src}" targetRef="{tgt}"/>'


def _node_size(kind: str) -> tuple[int, int]:
    if kind == "gateway":
        return _GW_W, _GW_H
    if kind == "event":
        return _EVENT_W, _EVENT_H
    return _TASK_W, _TASK_H


def _parse_flow_refs(flow_elems: list[str]) -> list[tuple[str, str, str]]:
    """Return (flow_id, source, target) from sequenceFlow XML lines."""
    out: list[tuple[str, str, str]] = []
    pat = re.compile(
        r'id="([^"]+)"[^>]*sourceRef="([^"]+)"[^>]*targetRef="([^"]+)"'
    )
    pat2 = re.compile(
        r'id="([^"]+)"[^>]*name="[^"]*"[^>]*sourceRef="([^"]+)"[^>]*targetRef="([^"]+)"'
    )
    for line in flow_elems:
        m = pat.search(line) or pat2.search(line)
        if m:
            out.append((m.group(1), m.group(2), m.group(3)))
    return out


def _build_bpmndi(
    *,
    collab_id: str,
    participant_id: str,
    process_id: str,
    actors: list[str],
    layout: list[tuple[str, str, int, int]],
    flows: list[str],
    lane_ids: dict[str, str] | None = None,
) -> str:
    """Horizontal swimlanes: Y = lane index, X = sequence index."""
    max_seq = max((s for _, _, _, s in layout), default=0)
    n_lanes = max(len(actors), 1)
    pool_w = _ORIGIN_X + (max_seq + 1) * _COL_GAP + 40
    pool_h = n_lanes * _LANE_HEIGHT + _PARTICIPANT_PAD_Y
    pool_x = _PARTICIPANT_PAD_X
    pool_y = _PARTICIPANT_PAD_Y
    resolved_lanes = lane_ids or {a: "Lane_" + _slug(a, "Actor") for a in actors}

    shapes: list[str] = []
    # Participant (pool)
    shapes.append(
        f'      <bpmndi:BPMNShape id="{participant_id}_di" bpmnElement="{participant_id}" isHorizontal="true">\n'
        f'        <dc:Bounds x="{pool_x}" y="{pool_y}" width="{pool_w}" height="{pool_h}"/>\n'
        "      </bpmndi:BPMNShape>"
    )
    # Lanes
    for i, actor in enumerate(actors):
        lid = resolved_lanes[actor]
        ly = pool_y + i * _LANE_HEIGHT
        shapes.append(
            f'      <bpmndi:BPMNShape id="{lid}_di" bpmnElement="{lid}" isHorizontal="true">\n'
            f'        <dc:Bounds x="{pool_x + _PARTICIPANT_LABEL_W}" y="{ly}" '
            f'width="{pool_w - _PARTICIPANT_LABEL_W}" height="{_LANE_HEIGHT}"/>\n'
            "      </bpmndi:BPMNShape>"
        )

    centers: dict[str, tuple[float, float]] = {}
    for nid, kind, lane_i, seq_i in layout:
        w, h = _node_size(kind)
        x = _ORIGIN_X + seq_i * _COL_GAP
        y = pool_y + lane_i * _LANE_HEIGHT + (_LANE_HEIGHT - h) / 2
        if kind == "gateway" and (
            "XOR" in nid.upper() or nid == "Gateway_Exceptions"
        ):
            marker = ' isMarkerVisible="true"'
        else:
            marker = ""
        shapes.append(
            f'      <bpmndi:BPMNShape id="{nid}_di" bpmnElement="{nid}"{marker}>\n'
            f'        <dc:Bounds x="{x:.0f}" y="{y:.0f}" width="{w}" height="{h}"/>\n'
            "      </bpmndi:BPMNShape>"
        )
        centers[nid] = (x + w / 2, y + h / 2)

    edges: list[str] = []
    for fid, src, tgt in _parse_flow_refs(flows):
        sc = centers.get(src)
        tc = centers.get(tgt)
        if not sc or not tc:
            continue
        edges.append(
            f'      <bpmndi:BPMNEdge id="{fid}_di" bpmnElement="{fid}">\n'
            f'        <di:waypoint x="{sc[0]:.0f}" y="{sc[1]:.0f}"/>\n'
            f'        <di:waypoint x="{tc[0]:.0f}" y="{tc[1]:.0f}"/>\n'
            "      </bpmndi:BPMNEdge>"
        )

    return (
        '  <bpmndi:BPMNDiagram id="BPMNDiagram_1">\n'
        f'    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="{collab_id}">\n'
        + "\n".join(shapes)
        + "\n"
        + "\n".join(edges)
        + "\n"
        "    </bpmndi:BPMNPlane>\n"
        "  </bpmndi:BPMNDiagram>\n"
    )


def resolve_active_story_id(state: dict[str, Any]) -> str:
    """Resolve the active story from session state or available use cases."""
    artifacts = state.get("artifacts") or {}
    cases = artifacts.get("use_cases") or []
    cases_list = cases if isinstance(cases, list) else []
    active = state.get("active_user_story_id")
    try:
        from agents.sub_graph.use_cases.merge import resolve_active_user_story_id

        resolved = resolve_active_user_story_id(
            [c for c in cases_list if isinstance(c, dict)],
            str(active).strip() if active else None,
        )
        if resolved:
            return str(resolved).strip()
    except Exception:
        pass
    if active:
        return str(active).strip()
    for case in cases_list:
        if isinstance(case, dict) and case.get("id"):
            cid = str(case["id"]).strip()
            if cid:
                return cid
    return ""


def _allowed_actors_from_state(state: dict[str, Any]) -> list[str]:
    artifacts = state.get("artifacts") or {}
    fd = artifacts.get("feature_definition") or {}
    actors = fd.get("actors") if isinstance(fd, dict) else None
    if isinstance(actors, list) and actors:
        return [str(a) for a in actors]
    # Fall back to actors named on the active story only (do not invent).
    story_id = resolve_active_story_id(state)
    cases = artifacts.get("use_cases") or []
    for case in cases if isinstance(cases, list) else []:
        if isinstance(case, dict) and str(case.get("id") or "") == story_id:
            aid = case.get("actor_id")
            if aid:
                return [str(aid)]
    return []


def bpmn_artifact_from_state(state: dict[str, Any]) -> dict[str, Any]:
    artifacts = state.get("artifacts") or {}
    workflow = artifacts.get("workflow") or {}
    md = str(workflow.get("workflow_md_content") or "")
    title = str(state.get("feature_title") or "BA Feature")
    story_id = resolve_active_story_id(state)
    artifact_id = f"BPMN-{_slug(title, 'FEATURE', max_len=28)}-{_slug(story_id, 'US', max_len=16)}"
    allowed = _allowed_actors_from_state(state)
    xml, layout_engine = build_bpmn_xml_with_engine(
        feature_title=title,
        workflow_md=md,
        artifact_id=artifact_id,
        allowed_actors=allowed or None,
        story_id=story_id,
    )
    parsed = parse_workflow_steps(md)
    return {
        "artifact_id": artifact_id,
        "version": "1.0.0",
        "source": "deterministic_workflow",
        "layout_engine": layout_engine,
        "story_id": story_id,
        "bpmn_xml_path": f"{artifact_id}.bpmn",
        "bpmn_xml_content": xml,
        "validation_status": "draft",
        "steps": parsed["steps"],
        "exceptions": parsed["exceptions"],
        "end_states": parsed["end_states"],
    }


def ensure_bpmn_artifact(state: dict[str, Any], *, force: bool = False) -> dict[str, Any] | None:
    """Write bpmn_by_story[active] + bpmn_reference when Group 2 is unlocked."""
    if not can_generate_bpmn(state):
        return None
    if (state.get("sections_status") or {}).get("bpmn_reference") == "needs_review":
        force = True
    artifacts = dict(state.get("artifacts") or {})
    story_id = resolve_active_story_id(state)
    by_story = dict(artifacts.get("bpmn_by_story") or {})
    existing = by_story.get(story_id)
    if (
        existing
        and isinstance(existing, dict)
        and existing.get("bpmn_xml_content")
        and not force
    ):
        artifacts["bpmn_reference"] = existing
        artifacts["bpmn_by_story"] = by_story
        state["artifacts"] = artifacts
        sections = dict(state.get("sections_status") or {})
        sections["bpmn_reference"] = "completed"
        state["sections_status"] = sections
        return existing

    # Also reuse legacy bpmn_reference if present and not forcing
    legacy = artifacts.get("bpmn_reference")
    if (
        legacy
        and isinstance(legacy, dict)
        and legacy.get("bpmn_xml_content")
        and legacy.get("story_id") == story_id
        and not force
        and "bpmndi:BPMNShape" in str(legacy.get("bpmn_xml_content") or "")
    ):
        by_story[story_id] = legacy
        artifacts["bpmn_by_story"] = by_story
        state["artifacts"] = artifacts
        return legacy

    artifact = bpmn_artifact_from_state(state)
    by_story[story_id] = artifact
    artifacts["bpmn_by_story"] = by_story
    artifacts["bpmn_reference"] = artifact
    state["artifacts"] = artifacts
    sections = dict(state.get("sections_status") or {})
    sections["bpmn_reference"] = "completed"
    state["sections_status"] = sections
    from agents.ba_agent.section_gate import record_package_change_review

    record_package_change_review(state, "bpmn_reference")
    return artifact
