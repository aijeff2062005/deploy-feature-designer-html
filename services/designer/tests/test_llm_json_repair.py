"""Unit tests for parse_structured_output JSON repair fallback in app.core.llm."""

from __future__ import annotations

import pytest

from app.core.errors import AppError
from app.core.llm import parse_structured_output
from app.workflow.schemas import DesignDecision


def test_parse_structured_output_accepts_valid_json() -> None:
    payload = '{"intent": "propose_scope", "reply": "Đề xuất 4 màn hình.", "brief": {"product_name": "VeloStay"}}'
    decision = parse_structured_output(payload, DesignDecision)
    assert decision.intent == "propose_scope"
    assert decision.brief.product_name == "VeloStay"


def test_parse_structured_output_repairs_unescaped_vietnamese_quotes() -> None:
    # Simulates LLM forgetting to escape inner quotes inside Vietnamese prose.
    malformed = """```json
{
  "intent": "propose_scope",
  "reply": "1. **Chi tiết phiếu đặt phòng**: Nhấn nút "Xác nhận" để lấy mã QR.",
  "brief": {
    "product_name": "VeloStay",
    "screens": [
      {
        "id": "chi-tiet-phieu-dat-phong",
        "name": "Chi tiết phiếu đặt phòng",
        "purpose": "Xem mã nhận phòng QR và nhấn "Nhận phòng trực tuyến""
      }
    ]
  }
}
```"""
    decision = parse_structured_output(malformed, DesignDecision)
    assert decision.intent == "propose_scope"
    assert "Xác nhận" in decision.reply
    assert len(decision.brief.screens) == 1
    assert decision.brief.screens[0].id == "chi-tiet-phieu-dat-phong"


def test_parse_structured_output_repairs_missing_and_trailing_commas() -> None:
    malformed = """{
  "intent": "gather"
  "reply": "Đã ghi nhận phạm vi màn hình."
  "brief": {
    "product_name": "VeloStay",
  },
}"""
    decision = parse_structured_output(malformed, DesignDecision)
    assert decision.intent == "gather"
    assert decision.brief.product_name == "VeloStay"


def test_parse_structured_output_still_rejects_missing_required_schema_fields() -> None:
    incomplete = '{"intent": "propose_scope", "brief": {"product_name": "VeloStay"}}'
    with pytest.raises(AppError) as exc_info:
        parse_structured_output(incomplete, DesignDecision)
    assert exc_info.value.code == "LLM_OUTPUT_INVALID"
