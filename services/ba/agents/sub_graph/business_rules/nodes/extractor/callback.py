"""BR extractor callbacks."""

from __future__ import annotations

import json

from google.adk.agents.callback_context import CallbackContext
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse

from agents.ba_agent.constants import INTERNAL_START_TOKEN
from agents.sub_graph.business_rules.merge import merge_business_rules
from agents.sub_graph.business_rules.schemas import BusinessRulesData
from callbacks.inject_context import insert_context
from utils.utils import parse_str_to_dict


async def br_merge_callback(
    callback_context: CallbackContext, llm_response: LlmResponse
) -> None:
    raw = llm_response.content.parts[0].text
    parsed_dict = parse_str_to_dict(raw)
    if not parsed_dict:
        return
    try:
        parsed = BusinessRulesData.model_validate(parsed_dict)
    except Exception:
        return
    state = callback_context.state
    artifacts = dict(state.get("artifacts", {}))
    current = artifacts.get("business_rules", [])
    artifacts["business_rules"] = merge_business_rules(current, parsed)
    state["artifacts"] = artifacts


async def br_extractor_inject_callback(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> LlmResponse | None:
    from agents.sub_graph.shared.context_trim import (
        empty_extractor_response,
        extract_latest_user_text,
        should_skip_extractor_for_question,
        trim_feature_definition,
        trim_workflow,
    )

    user_text = extract_latest_user_text(callback_context, llm_request)
    if user_text.lstrip().startswith(INTERNAL_START_TOKEN):
        return empty_extractor_response(BusinessRulesData().model_dump_json())
    if should_skip_extractor_for_question(user_text):
        return empty_extractor_response(BusinessRulesData().model_dump_json())

    artifacts = callback_context.state.get("artifacts", {})
    rules = artifacts.get("business_rules", [])
    fd = trim_feature_definition(artifacts.get("feature_definition", {}))
    wf = trim_workflow(artifacts.get("workflow", {}))
    br_flags = callback_context.state.get("flags", {}).get("br", {})
    failed_br_flags = {
        k: v
        for k, v in br_flags.items()
        if isinstance(v, dict) and v.get("status") in {"FAIL", "NOT_YET_REASONABLE", "MISSING_VALUE"}
    }
    ctx = (
        f"=== FEATURE DEFINITION (context) ===\n"
        f"{json.dumps(fd, ensure_ascii=False)}\n\n"
        f"=== CURRENT BUSINESS RULES ===\n"
        f"{json.dumps(rules, ensure_ascii=False)}"
    )
    if wf.get("workflow_md_content"):
        ctx += f"\n\n=== WORKFLOW (context) ===\n{json.dumps(wf, ensure_ascii=False)}"
    if failed_br_flags:
        ctx += f"\n\n=== FAILED BR FLAGS ===\n{json.dumps(failed_br_flags, ensure_ascii=False)}"
    insert_context(llm_request, ctx)
