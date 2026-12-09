"""Optional LLM commentary after the deterministic VA report."""

from __future__ import annotations

import asyncio

from google.adk import Context
from google.adk.workflow import node

from agents.sub_graph.validation_agent.llm import explain_validation_with_llm


@node(name="va_explain")
async def va_explain_node(ctx: Context) -> str:
    """Appendix only. Empty string if passed or LLM is down — report already streamed."""
    last_val = ctx.state.get("last_validation") or {}
    if str(last_val.get("status") or "").strip().lower() == "passed":
        return ""
    try:
        return (await asyncio.to_thread(explain_validation_with_llm, ctx.state)) or ""
    except Exception:  # noqa: BLE001
        return ""
