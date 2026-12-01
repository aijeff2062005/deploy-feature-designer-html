"""Compile explicit Workflow connection tables without inferring row-order flows."""

from __future__ import annotations

from collections import Counter, defaultdict
from typing import Any

from managers.control.bpmn import (
    _heading_section, _lane_actors, _referenced_steps, _row_value,
    _slug, _step_ref, _workflow_table_rows, parse_workflow_steps,
    WORKFLOW_TASK_TYPES,
)


def _tables(markdown: str) -> dict[str, Any]:
    return {
        "steps": parse_workflow_steps(markdown)["steps"],
        "sequence": _workflow_table_rows(_heading_section(markdown, "Sequence Flows")),
        "alternatives": _workflow_table_rows(_heading_section(markdown, "Alternative Flows")),
        "exceptions": _workflow_table_rows(_heading_section(markdown, "Exception Flows")),
        "ends": _workflow_table_rows(_heading_section(markdown, "End States")),
    }


def _connections(tables: dict[str, Any]) -> list[tuple[str, str, str, str]]:
    """Source, target, condition, exception ID (empty for normal flows)."""
    result: list[tuple[str, str, str, str]] = []
    for category in ("sequence", "alternatives", "exceptions"):
        for row in tables[category]:
            source = _row_value(row, "source step")
            target = _row_value(row, "target")
            condition = _row_value(row, "branch condition")
            exception_id = _row_value(row, "id") if category == "exceptions" else ""
            for ref in _referenced_steps(source):
                result.append((f"Step {int(ref):02d}", target, condition, exception_id))
    # An end state's source describes an outcome. Exception routes to the same
    # end already carry their condition and must not gain an unconditional exit.
    for row in tables["ends"]:
        end_id = _row_value(row, "id")
        for ref in _referenced_steps(_row_value(row, "source step")):
            source = f"Step {int(ref):02d}"
            if not any(s == source and target == end_id for s, target, _, _ in result):
                result.append((source, end_id, _row_value(row, "branch condition"), ""))
    return result


def _canonical(value: str) -> str:
    ref = _step_ref(value)
    return f"Step {int(ref):02d}" if ref else value.strip().upper()


def explicit_workflow_issues(markdown: str) -> list[str]:
    tables = _tables(markdown)
    ids = [_canonical(row["step"]) for row in tables["steps"]]
    ids += [_canonical(_row_value(row, "id")) for row in tables["ends"]]
    known = set(ids)
    issues = [f"Duplicate Workflow ID: {key}." for key, n in Counter(ids).items() if n > 1]
    for step in tables["steps"]:
        task_type = step.get("task_type", "")
        if task_type and task_type.casefold() not in WORKFLOW_TASK_TYPES:
            issues.append(f"Invalid Task Type at {step['step']}: {task_type}. Use userTask or serviceTask.")
    adjacency: dict[str, set[str]] = defaultdict(set)
    for source, target, _, _ in _connections(tables):
        source, target = _canonical(source), _canonical(target)
        if source not in known or target not in known:
            issues.append(f"Unresolved connection: {source} → {target}.")
        adjacency[source].add(target)
    for category in ("sequence", "alternatives", "exceptions"):
        for row in tables[category]:
            if not _referenced_steps(_row_value(row, "source step")) or not _row_value(row, "target"):
                issues.append(f"{category} row lacks Source Step or Target: {_row_value(row, 'id')}.")
    if not tables["steps"] or not tables["ends"]:
        issues.append("Workflow requires Main Flow steps and End States.")
        return issues
    reachable: set[str] = set()
    queue = [_canonical(tables["steps"][0]["step"])]
    while queue:
        item = queue.pop()
        if item in reachable:
            continue
        reachable.add(item)
        queue.extend(adjacency.get(item, ()))
    for key in sorted(known - reachable):
        issues.append(f"{key} is unreachable from Start.")
    terminals = {_canonical(_row_value(row, "id")) for row in tables["ends"]}
    can_finish = set(terminals)
    while True:
        predecessors = {source for source, targets in adjacency.items() if targets & can_finish}
        expanded = can_finish | predecessors
        if expanded == can_finish:
            break
        can_finish = expanded
    for row in tables["steps"]:
        key = _canonical(row["step"])
        if key not in can_finish:
            issues.append(f"{key} has no route to an End State.")
        if row.get("gateway") and len(adjacency.get(key, ())) < 2:
            issues.append(f"{key} gateway has fewer than two destinations.")
    return list(dict.fromkeys(issues))


def explicit_workflow_graph(
    *, workflow_md: str, feature_title: str, artifact_id: str,
    allowed_actors: list[str] | None, story_id: str | None,
) -> dict[str, Any]:
    tables = _tables(workflow_md)
    issues = explicit_workflow_issues(workflow_md)
    if issues:
        raise ValueError("Workflow connections are invalid: " + " ".join(issues))
    steps = tables["steps"]
    actors = _lane_actors(steps, allowed_actors=allowed_actors)
    process_id = _slug(artifact_id, "Process_1")
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    layout = []
    lane_of = {}
    node_for = {}
    route_for = {}
    connections = _connections(tables)

    def node(nid: str, element: str, name: str, actor: str) -> str:
        kind = "gateway" if element.endswith("Gateway") else "event" if element.endswith("Event") else "task"
        nodes.append(dict(id=nid, kind=kind, element=element, name=name, actor=actor))
        layout.append((nid, kind, actors.index(actor), len(layout)))
        lane_of[nid] = actor
        return nid

    def edge(source: str, target: str, name: str = "") -> None:
        if any(e["source"] == source and e["target"] == target and e["name"] == name for e in edges):
            return
        edges.append(dict(id=f"Flow_{len(edges)+1}", source=source, target=target, name=name))

    start = node("StartEvent_1", "startEvent", "Start", actors[0])
    for step in steps:
        key = _canonical(step["step"])
        actor = step["_lane"]
        task_type = WORKFLOW_TASK_TYPES.get(step.get("task_type", "").casefold(), "userTask")
        nid = node("Task_" + _step_ref(key), task_type, step["action"], actor)
        node_for[key] = nid
        outgoing = [c for c in connections if _canonical(c[0]) == key]
        # A technical failure is handled by a boundary error event rather than
        # converting the success path into a business decision.
        business = [c for c in outgoing if not c[3].upper().startswith("EX-SYS-")]
        route_for[key] = nid
        if len(business) > 1:
            element = "parallelGateway" if step.get("gateway") == "AND" else "exclusiveGateway"
            gateway = node("Gateway_" + _step_ref(key), element, "AND" if element == "parallelGateway" else "XOR", actor)
            route_for[key] = gateway
            edge(nid, gateway)
    for row in tables["ends"]:
        key = _canonical(_row_value(row, "id"))
        node_for[key] = node("EndEvent_" + _slug(key, "Outcome"), "endEvent", _row_value(row, "end state", "description") or key, actors[0])
    edge(start, node_for[_canonical(steps[0]["step"])])
    for source, target, condition, exception_id in connections:
        key = _canonical(source)
        actor = lane_of[node_for[key]]
        if exception_id.upper().startswith("EX-SYS-"):
            boundary = node("Boundary_" + _slug(exception_id, "Error"), "boundaryEvent", condition, actor)
            nodes[-1]["attachedToRef"] = node_for[key]
            nodes[-1]["eventDefinitionType"] = "error"
            route = boundary
        else:
            route = route_for[key]
        if exception_id:
            record = next(r for r in tables["exceptions"] if _row_value(r, "id") == exception_id)
            handler = node("Task_" + _slug(exception_id, "Exception"), "serviceTask", _row_value(record, "handling"), actor)
            edge(route, handler, condition)
            edge(handler, node_for[_canonical(target)])
        else:
            edge(route, node_for[_canonical(target)], condition)
    title = feature_title + (f" ({story_id})" if story_id else "")
    return dict(title=title, participant_name=title, process_id=process_id,
                collab_id=f"Collaboration_{process_id}", participant_id=f"Participant_{process_id}",
                actors=actors, lane_ids={a:"Lane_"+_slug(a,"Actor") for a in actors},
                nodes=nodes, edges=edges, layout=layout, lane_of=lane_of)
