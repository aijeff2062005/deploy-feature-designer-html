"""Screens of a session (HTML designer): list, read, save, versions, iframe document, screenshot.

Access follows ``designer_access``: members read, DESIGNER (or ADMIN) writes. The vendor
scripts the iframe loads are public (``/render/vendor``) because a sandboxed iframe sends
no cookies.
"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Literal
from uuid import UUID
from urllib.parse import urlsplit

from fastapi import APIRouter, Query, Request, Response, status
from platform_core.artifacts import get as get_platform_artifact
from platform_core.storage import get_storage
from pydantic import BaseModel

from ..core.errors import AppError, not_found
from ..designsystem.service import design_context
from ..models import ScreenVersionView, ScreenView, ScreenWrite
from ..render import build_document
from ..render.assets import inline_assets
from ..render.document import VENDOR_DIR
from ..workflow.ba_guard import extract_screen_ba_constraints, validate_html_against_ba
from .access import current_username

router = APIRouter(prefix="/api/v1")

SCREEN_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
VENDOR_FILES = {p.name for p in VENDOR_DIR.glob("*.js")}
_BLOCKING_NAVIGATION_CODES = {"MISSING_NAVIGATION_TARGET"}


def _blocking_navigation_violations(
    html: str,
    constraints: dict[str, object],
) -> list[dict[str, str]]:
    result = validate_html_against_ba(html, constraints)
    return [
        item for item in result["violations"]
        if item.get("code") in _BLOCKING_NAVIGATION_CODES
    ]


def _screen_id(value: str) -> str:
    if not SCREEN_ID.fullmatch(value):
        raise AppError("SCREEN_ID_INVALID", "Invalid screen id", "Use lowercase letters, digits and '-'.", 422)
    return value


async def _session(request: Request, session_id: UUID) -> None:
    if not await request.app.state.store.get_session(session_id):
        raise not_found("Session")


async def _screen(request: Request, session_id: UUID, screen_id: str, version: int | None = None) -> ScreenView:
    await _session(request, session_id)
    screen = await request.app.state.store.get_screen(session_id, _screen_id(screen_id), version)
    if screen is None:
        raise not_found("Screen")
    return screen


def vendor_base(request: Request) -> str:
    # Screen documents run in a sandboxed iframe, so their vendor scripts need
    # an absolute URL. Prefer the public origin forwarded by the gateway (this
    # matters when ngrok terminates HTTPS); retain the configured URL for direct
    # service calls that did not pass through the gateway.
    forwarded_host = request.headers.get("x-forwarded-host", "").split(",", 1)[0].strip()
    forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
    configured_origin = request.app.state.settings.platform_public_url.rstrip("/")
    configured = urlsplit(configured_origin)
    # ngrok terminates TLS before forwarding to the local HTTP gateway. Some
    # gateway/tunnel combinations still forward ``http`` here even though the
    # browser is on the public HTTPS URL. Using that value creates mixed-content
    # script URLs inside the sandboxed screen iframe, so Tailwind never loads.
    if forwarded_host.lower().endswith((".ngrok-free.dev", ".ngrok-free.app", ".ngrok.io")):
        forwarded_proto = "https"
    if forwarded_host and forwarded_proto in {"http", "https"}:
        # Local reverse proxies often forward ``localhost`` without its
        # browser-facing port. Preserve the configured port when both hosts
        # refer to the same local machine; otherwise iframe assets fall back
        # to port 80 and fail with ERR_CONNECTION_REFUSED.
        forwarded_name = forwarded_host.rsplit(":", 1)[0].lower()
        configured_name = (configured.hostname or "").lower()
        configured_has_port = configured.port is not None
        if (":" not in forwarded_host and configured_has_port
                and forwarded_name == configured_name
                and forwarded_name in {"localhost", "127.0.0.1"}):
            forwarded_host = configured.netloc
        public_origin = f"{forwarded_proto}://{forwarded_host}"
    else:
        public_origin = configured_origin
    return public_origin + "/designer/api/v1/render/vendor/"


@router.get("/render/vendor/{name}")
async def vendor_file(name: str) -> Response:
    if name not in VENDOR_FILES:
        raise not_found("Vendor file")
    return Response(
        (VENDOR_DIR / name).read_bytes(),
        media_type="text/javascript",
        headers={"Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*"},
    )


@router.get("/sessions/{session_id}/screens", response_model=list[ScreenView])
async def list_screens(request: Request, session_id: UUID) -> list[ScreenView]:
    await _session(request, session_id)
    return await request.app.state.store.list_screens(session_id)


@router.get("/sessions/{session_id}/pending-screen-edit-proposals")
async def pending_screen_edit_proposals(request: Request, session_id: UUID) -> list[dict[str, str]]:
    await _session(request, session_id)
    return await request.app.state.store.list_pending_screen_edit_proposals(session_id)


@router.get("/sessions/{session_id}/screens/{screen_id}", response_model=ScreenView)
async def get_screen(request: Request, session_id: UUID, screen_id: str, version: int | None = None) -> ScreenView:
    return await _screen(request, session_id, screen_id, version)


@router.put("/sessions/{session_id}/screens/{screen_id}", response_model=ScreenView)
async def save_screen(request: Request, session_id: UUID, screen_id: str, body: ScreenWrite) -> ScreenView:
    """A designer's manual edit (code view in the design page); the agent saves through the store."""
    normalized_id = _screen_id(screen_id)
    await _screen(request, session_id, normalized_id)
    constraints = await _load_screen_ba_constraints(request, session_id, normalized_id)
    navigation_violations = _blocking_navigation_violations(body.html, constraints)
    if navigation_violations:
        details = " ".join(item["message"] for item in navigation_violations)
        raise AppError(
            "SCREEN_NAVIGATION_INCOMPLETE",
            "Required prototype navigation is incomplete",
            details,
            422,
            False,
            action="Add the exact data-goto destination required by the BA contract, then save again.",
        )
    return await request.app.state.store.save_screen(
        session_id, normalized_id, body, updated_by=current_username()
    )


@router.post("/sessions/{session_id}/screens/{screen_id}/proposals/{run_id}/apply", response_model=ScreenView)
async def apply_screen_edit_proposal(request: Request, session_id: UUID, screen_id: str, run_id: UUID) -> ScreenView:
    """Commit a completed AI screen edit proposal as a new screen version."""
    screen_id = _screen_id(screen_id)
    await _session(request, session_id)
    run = await request.app.state.store.get_run(run_id)
    if run is None or run.session_id != session_id:
        raise not_found("Screen edit proposal")
    data = await request.app.state.store.get_run_data(run.id, run.revision, "screen_edit_candidates") or {}
    html_by_screen = data.get("html_by_screen") or {}
    base_versions = data.get("base_versions") or {}
    statuses = data.get("screen_statuses") or {}
    if data.get("status") not in {"pending", "partially_resolved"} or screen_id not in html_by_screen:
        raise AppError("SCREEN_EDIT_PROPOSAL_UNAVAILABLE", "Proposal is no longer available", "Reload the screen and check the latest edit result.", 409)
    if statuses.get(screen_id) in {"applied", "discarded"}:
        raise AppError("SCREEN_EDIT_PROPOSAL_RESOLVED", "Proposal has already been resolved", "Reload the screen to see the latest result.", 409)
    screen = await _screen(request, session_id, screen_id)
    constraints = await _load_screen_ba_constraints(request, session_id, screen_id)
    navigation_violations = _blocking_navigation_violations(
        html_by_screen[screen_id], constraints
    )
    if navigation_violations:
        details = " ".join(item["message"] for item in navigation_violations)
        raise AppError(
            "SCREEN_NAVIGATION_INCOMPLETE",
            "Required prototype navigation is incomplete",
            details,
            422,
            False,
            action="Fix the required navigation in the proposal before applying it.",
        )
    result = await request.app.state.store.save_screen(
        session_id, screen_id,
        ScreenWrite(
            name=screen.name, platform=screen.platform, html=html_by_screen[screen_id],
            note=f"AI edit proposal {run_id}", expected_version=base_versions.get(screen_id),
        ),
        run_id=run.id, updated_by=current_username(),
    )
    statuses[screen_id] = "applied"
    del html_by_screen[screen_id]
    remaining = [key for key in html_by_screen if statuses.get(key) not in {"applied", "discarded"}]
    data["screen_statuses"] = statuses
    data["html_by_screen"] = html_by_screen
    data["status"] = "partially_resolved" if remaining else "applied"
    await request.app.state.store.set_run_data(run.id, run.revision, "screen_edit_candidates", data)
    if data["status"] == "applied":
        from ..workflow.publish import publish_design

        asyncio.create_task(publish_design(request.app.state.runs, run.id))
    return result


@router.post("/sessions/{session_id}/screens/{screen_id}/proposals/{run_id}/discard")
async def discard_screen_edit_proposal(request: Request, session_id: UUID, screen_id: str, run_id: UUID) -> dict[str, str]:
    """Discard a staged AI edit without changing the current screen version."""
    screen_id = _screen_id(screen_id)
    await _session(request, session_id)
    run = await request.app.state.store.get_run(run_id)
    if run is None or run.session_id != session_id:
        raise not_found("Screen edit proposal")
    data = await request.app.state.store.get_run_data(run.id, run.revision, "screen_edit_candidates") or {}
    html_by_screen = data.get("html_by_screen") or {}
    statuses = data.get("screen_statuses") or {}
    if data.get("status") not in {"pending", "partially_resolved"} or screen_id not in html_by_screen:
        raise AppError("SCREEN_EDIT_PROPOSAL_UNAVAILABLE", "Proposal is no longer available", "Reload the screen and check the latest edit result.", 409)
    if statuses.get(screen_id) in {"applied", "discarded"}:
        raise AppError("SCREEN_EDIT_PROPOSAL_RESOLVED", "Proposal has already been resolved", "Reload the screen to see the latest result.", 409)
    statuses[screen_id] = "discarded"
    del html_by_screen[screen_id]
    remaining = [key for key in data.get("base_versions", {}) if statuses.get(key) not in {"applied", "discarded"}]
    data["html_by_screen"] = html_by_screen
    data["screen_statuses"] = statuses
    data["status"] = "partially_resolved" if remaining else "discarded"
    await request.app.state.store.set_run_data(run.id, run.revision, "screen_edit_candidates", data)
    return {"status": "discarded"}


@router.delete("/sessions/{session_id}/screens/{screen_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_screen(request: Request, session_id: UUID, screen_id: str) -> Response:
    await _session(request, session_id)
    if not await request.app.state.store.delete_screen(session_id, _screen_id(screen_id)):
        raise not_found("Screen")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class ValidateBaRequest(BaseModel):
    html: str


def _load_ba_package_sync(session: object) -> dict[str, object] | None:
    artifact_id = getattr(session, "source_artifact_id", None)
    if not artifact_id:
        return None
    try:
        artifact = get_platform_artifact(artifact_id)
        if not artifact or artifact.get("kind") != "ba_package" or not artifact.get("storage_key"):
            return None
        raw = get_storage().get(artifact["storage_key"])
        data = json.loads(raw.decode("utf-8") if isinstance(raw, bytes) else raw)
        return data if isinstance(data, dict) else None
    except Exception:  # noqa: BLE001 — optional external artifact lookup
        return None


async def _load_screen_ba_constraints(request: Request, session_id: UUID, screen_id: str) -> dict[str, object]:
    store = request.app.state.store
    session = await store.get_session(session_id)
    if session is None:
        raise not_found("Session")
    screen = await store.get_screen(session_id, screen_id)
    if screen is None:
        raise not_found("Screen")
    screens = await store.list_screens(session_id)
    allowed_ids = [s.id for s in screens]
    runs = await store.list_runs(session_id)
    spec: dict[str, object] = {}
    for run in runs:
        if isinstance(run.specification, dict) and run.specification:
            spec = run.specification
            break
    spec_screens = spec.get("screens") if isinstance(spec.get("screens"), list) else []
    screen_spec = next(
        (item for item in spec_screens if isinstance(item, dict) and str(item.get("id")) == screen_id),
        {},
    )
    if spec_screens:
        spec_ids = [str(item.get("id")) for item in spec_screens if isinstance(item, dict) and item.get("id")]
        if spec_ids:
            allowed_ids = list(dict.fromkeys([*allowed_ids, *spec_ids]))
    approved_defaults = spec.get("approved_default_screens")
    approved_screen = (
        approved_defaults.get(screen_id, {})
        if isinstance(approved_defaults, dict)
        else {}
    )
    ba_package = await asyncio.to_thread(_load_ba_package_sync, session)
    return extract_screen_ba_constraints(
        approved_screen if isinstance(approved_screen, dict) else {},
        screen_spec if isinstance(screen_spec, dict) else {},
        allowed_ids,
        ba_package=ba_package,
    )


@router.get("/sessions/{session_id}/screens/{screen_id}/ba-constraints")
async def get_screen_ba_constraints(request: Request, session_id: UUID, screen_id: str) -> dict[str, object]:
    """Return extracted BA Package constraints and valid navigation targets for this screen."""
    return await _load_screen_ba_constraints(request, session_id, _screen_id(screen_id))


@router.post("/sessions/{session_id}/screens/{screen_id}/validate-ba")
async def validate_screen_ba(
    request: Request,
    session_id: UUID,
    screen_id: str,
    body: ValidateBaRequest,
) -> dict[str, object]:
    """Check edited HTML against the session's locked BA Package constraints (Warn & Override)."""
    normalized_id = _screen_id(screen_id)
    screen = await _screen(request, session_id, normalized_id)
    constraints = await _load_screen_ba_constraints(request, session_id, normalized_id)
    return validate_html_against_ba(body.html, constraints, baseline_html=screen.html)


@router.get("/sessions/{session_id}/screens/{screen_id}/versions", response_model=list[ScreenVersionView])
async def screen_versions(request: Request, session_id: UUID, screen_id: str) -> list[ScreenVersionView]:
    await _screen(request, session_id, screen_id)
    return await request.app.state.store.list_screen_versions(session_id, screen_id)


@router.get("/sessions/{session_id}/screens/{screen_id}/document")
async def screen_document(request: Request, session_id: UUID, screen_id: str, version: int | None = None) -> Response:
    """The full HTML document for the design iframe (``srcdoc``)."""
    screen = await _screen(request, session_id, screen_id, version)
    session = await request.app.state.store.get_session(session_id)
    ds = await design_context(request.app.state.store, session)
    document = build_document(
        await inline_assets(screen.html or "", session.project_id), vendor_base=vendor_base(request), title=screen.name, theme_css=ds.theme_css, fonts=ds.fonts
    )
    return Response(document, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-store"})


@router.get("/sessions/{session_id}/screens/{screen_id}/proposals/{run_id}/document")
async def screen_edit_proposal_document(
    request: Request, session_id: UUID, screen_id: str, run_id: UUID,
) -> Response:
    """Render a pending edit proposal with the same document shell as a saved screen."""
    screen = await _screen(request, session_id, screen_id)
    run = await request.app.state.store.get_run(run_id)
    if run is None or run.session_id != session_id:
        raise not_found("Screen edit proposal")
    data = await request.app.state.store.get_run_data(run.id, run.revision, "screen_edit_candidates") or {}
    html = (data.get("html_by_screen") or {}).get(screen.id)
    if data.get("status") not in {"pending", "partially_resolved"} or not html:
        raise not_found("Screen edit proposal")
    session = await request.app.state.store.get_session(session_id)
    ds = await design_context(request.app.state.store, session)
    document = build_document(
        await inline_assets(html, session.project_id), vendor_base=vendor_base(request),
        title=screen.name, theme_css=ds.theme_css, fonts=ds.fonts,
    )
    return Response(document, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-store"})


@router.get("/sessions/{session_id}/screens/{screen_id}/screenshot")
async def screen_screenshot(
    request: Request,
    session_id: UUID,
    screen_id: str,
    version: int | None = None,
    state: str | None = Query(None, max_length=60),
    width: int | None = Query(None, ge=320, le=2560),
    format: Literal["png", "jpeg"] = "png",
    scale: float = Query(1, ge=1, le=3),
) -> Response:
    screen = await _screen(request, session_id, screen_id, version)
    session = await request.app.state.store.get_session(session_id)
    ds = await design_context(request.app.state.store, session)
    result = await request.app.state.renderer.render(
        await inline_assets(screen.html or "", session.project_id), width=width or screen.width, state=state, screenshot=format, scale=scale, lint=False,
        theme_css=ds.theme_css, fonts=ds.fonts,
    )
    name = f"{screen.id}-v{screen.version}{'-' + state if state else ''}.{'jpg' if format == 'jpeg' else 'png'}"
    return Response(
        result.image or b"",
        media_type=result.mime or "image/png",
        headers={"Content-Disposition": f'inline; filename="{name}"', "Cache-Control": "no-store"},
    )


@router.get("/sessions/{session_id}/export")
async def export_session(
    request: Request,
    session_id: UUID,
    format: Literal["fig", "penpot", "zip"] = "zip",
    layout: Literal["rows", "pages"] = "rows",
) -> Response:
    """All screens of the session: ``fig`` (Figma), ``penpot`` (Penpot v3), or ``zip`` (HTML + PNG + .fig + .penpot).

    ``layout`` arranges the .fig / .penpot: ``rows`` = one page, a row per screen; ``pages`` = a page per screen.
    """
    from ..export.bundle import export_screens

    store = request.app.state.store
    session = await store.get_session(session_id)
    if session is None:
        raise not_found("Session")
    screens = await store.list_screens(session_id, with_html=True)
    if not screens:
        raise AppError("NO_SCREENS", "Nothing to export", "The session has no screens yet.", 409)
    ds = await design_context(store, session)
    out = await export_screens(request.app.state.renderer, screens, ds, session.title, session.project_id, layout)
    if format == "fig":
        data, media = out.fig, "application/octet-stream"
    elif format == "penpot":
        data, media = out.penpot, "application/zip"
    else:
        data, media = out.zip, "application/zip"
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", session.title).strip("-") or "design"
    return Response(data, media_type=media, headers={
        "Content-Disposition": f'attachment; filename="{name}.{format}"', "Cache-Control": "no-store",
    })
