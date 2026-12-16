"""Map the BA Common Envelope to the stable Designer handoff contract."""

from __future__ import annotations

from copy import deepcopy
import re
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


def _normalize_internal_navigation(screen_specs: list[Any]) -> list[dict[str, Any]]:
    """Project free-form legacy navigation values onto this feature's screen IDs.

    ``navigation`` is an in-feature contract. Older/extractor-produced packages may
    put a whole action sentence there; retain only exact IDs drawn from this same
    screen inventory. Out-of-feature destinations remain in the screen actions and
    continuity data, where they can be represented by their own contracts.
    """
    specs = [deepcopy(spec) for spec in screen_specs if isinstance(spec, dict)]
    screen_ids = list(
        dict.fromkeys(
            str(spec.get("screen_id") or spec.get("id") or "").strip()
            for spec in specs
            if str(spec.get("screen_id") or spec.get("id") or "").strip()
        )
    )
    patterns = [
        (
            screen_id,
            re.compile(
                rf"(?<![A-Za-z0-9_-]){re.escape(screen_id)}(?![A-Za-z0-9_-])",
                re.IGNORECASE,
            ),
        )
        for screen_id in screen_ids
    ]

    for spec in specs:
        own_id = str(spec.get("screen_id") or spec.get("id") or "").strip()
        navigation = spec.get("navigation")
        destinations: list[str] = []
        seen: set[str] = set()
        raw_actions = spec.get("actions")
        actions = [str(action) for action in raw_actions if action] if isinstance(raw_actions, list) else []
        if isinstance(navigation, list):
            for value in navigation:
                text = str(value or "").strip()
                if text not in screen_ids and text not in actions:
                    actions.append(text)
                for screen_id, pattern in patterns:
                    if pattern.search(text) and screen_id not in seen:
                        destinations.append(screen_id)
                        seen.add(screen_id)
        else:
            for action in actions:
                for screen_id, pattern in patterns:
                    if screen_id != own_id and pattern.search(action) and screen_id not in seen:
                        destinations.append(screen_id)
                        seen.add(screen_id)
        spec["navigation"] = destinations
        spec["actions"] = actions
    return specs


def _package_with_normalized_navigation(envelope: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Copy a package and normalize its screen contract without changing saved BA data."""
    package = deepcopy(envelope)
    payload = package.get("payload")
    if not isinstance(payload, dict):
        payload = {}
        package["payload"] = payload
    artifacts = payload.get("artifacts")
    if not isinstance(artifacts, dict):
        artifacts = {}
        payload["artifacts"] = artifacts
    feature = artifacts.get("feature_definition")
    if not isinstance(feature, dict):
        feature = payload.get("feature_definition")
    if not isinstance(feature, dict):
        feature = {}
    artifacts["feature_definition"] = feature
    raw_specs = feature.get("screen_specs")
    specs = _normalize_internal_navigation(raw_specs if isinstance(raw_specs, list) else [])
    feature["screen_specs"] = specs
    return package, specs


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
    ba_package, screen_specs = _package_with_normalized_navigation(envelope)
    fd = _feature_definition(payload)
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
        "ba_package": ba_package,
    }
