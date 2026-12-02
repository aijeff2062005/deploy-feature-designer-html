"""Map the BA Common Envelope to the stable Designer handoff contract."""

from __future__ import annotations

from typing import Any

MAX_HANDOFF_ASSETS = 4


def _assets(payload: dict[str, Any]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for asset in payload.get("reference_assets") or []:
        if not isinstance(asset, dict) or not asset.get("id") or not asset.get("filename"):
            continue
        uri = str(asset.get("uri") or "")
        data_mime = ""
        if uri.startswith("data:") and ";" in uri[5:]:
            data_mime = uri[5:].split(";", 1)[0]
        result.append(
            {
                "id": str(asset["id"]),
                "name": str(asset.get("filename") or asset["id"]),
                "mime_type": str(asset.get("mime_type") or data_mime or "image/png"),
                "usage": "exact",
                "visual_role": str(asset.get("visual_role") or "image"),
                "recommended_fit": "contain",
                "recommended_placement": "content area",
            }
        )
    return result[:MAX_HANDOFF_ASSETS]


def _asset_data_urls(payload: dict[str, Any], allowed_ids: set[str] | None = None) -> dict[str, str]:
    result: dict[str, str] = {}
    for asset in payload.get("reference_assets") or []:
        if not isinstance(asset, dict) or not asset.get("id"):
            continue
        aid = str(asset["id"])
        if allowed_ids is not None and aid not in allowed_ids:
            continue
        uri = str(asset.get("uri") or "")
        if uri.startswith("data:image/"):
            result[aid] = uri
    return result


def _feature_definition(payload: dict[str, Any]) -> dict[str, Any]:
    artifacts = payload.get("artifacts")
    if isinstance(artifacts, dict) and isinstance(artifacts.get("feature_definition"), dict):
        return artifacts["feature_definition"]
    fd = payload.get("feature_definition")
    return fd if isinstance(fd, dict) else {}


def _infer_platform(screen_specs: list[Any]) -> str:
    platforms = {
        str(spec.get("platform") or "").strip().lower()
        for spec in screen_specs
        if isinstance(spec, dict) and str(spec.get("platform") or "").strip()
    }
    if any("mobile" in p or "app" in p or "ios" in p or "android" in p for p in platforms) and not any(
        "desktop" in p or "web" in p for p in platforms
    ):
        return "mobile"
    if any("desktop" in p for p in platforms) and not any("mobile" in p for p in platforms):
        return "desktop"
    return "responsive"


def build_designer_handoff(envelope: dict[str, Any]) -> dict[str, Any]:
    payload = envelope.get("payload") or {}
    title = str(payload.get("feature_title") or "BA feature")
    # Common Envelope keeps correlation_id/feature_id at the top level.
    correlation_id = str(envelope.get("correlation_id") or "")
    feature_id = str(envelope.get("feature_id") or correlation_id)
    # Version the integration identity so packages created by the old
    # prompt-only adapter are not incorrectly reused after this attachment
    # handoff upgrade.
    handoff_correlation_id = f"{correlation_id or feature_id}:designer-v2"
    assets = _assets(payload)
    asset_ids = {item["id"] for item in assets}
    fd = _feature_definition(payload)
    screen_specs = [s for s in (fd.get("screen_specs") or []) if isinstance(s, dict)]
    raw_cont = fd.get("continuity") if isinstance(fd.get("continuity"), dict) else {}
    continuity = {
        "has_predecessor": raw_cont.get("has_predecessor"),
        "has_successor": raw_cont.get("has_successor"),
        "handoffs": list(raw_cont.get("handoffs") or []),
        "incoming_handoffs": list(raw_cont.get("incoming_handoffs") or []),
    }
    return {
        "source_agent": "ba-agent",
        "correlation_id": handoff_correlation_id,
        "feature_id": feature_id,
        "title": title,
        "prompt": (
            "Analyze the attached approved BA package as the source of truth. "
            "Determine the screen scope and ask for approval before designing."
        ),
        "screen_name": title[:120],
        "platform": _infer_platform(screen_specs),
        "screen_specs": screen_specs,
        "continuity": continuity,
        "assets": assets,
        "asset_data_urls": _asset_data_urls(payload, allowed_ids=asset_ids),
        "ba_package": envelope,
    }
