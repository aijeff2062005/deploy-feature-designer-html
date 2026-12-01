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
