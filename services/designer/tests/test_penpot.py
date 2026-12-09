"""Unit tests for Penpot `.penpot` exporter and Penpot Server/MCP sync client."""

from __future__ import annotations

import asyncio
import io
import json
import zipfile

import httpx
import pytest

from app.core.config import Settings
from app.core.errors import AppError
from app.export.figma import CapturedScreen
from app.export.penpot import ROOT_ID, build_penpot
from app.penpot.client import PenpotClient


def _sample_screens() -> list[CapturedScreen]:
    fake_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
    tree_a = {
        "kind": "frame",
        "name": "Login Screen",
        "x": 100.0,
        "y": 50.0,
        "w": 390.0,
        "h": 844.0,
        "box": {
            "bg": [255, 255, 255, 1.0],
            "flex": {"dir": "VERTICAL", "gap": 16, "pad": [24, 20, 24, 20], "justify": "flex-start", "align": "stretch"},
            "clip": True,
        },
        "children": [
            {
                "kind": "frame",
                "name": "Header Card",
                "x": 120.0,
                "y": 74.0,
                "w": 350.0,
                "h": 120.0,
                "box": {
                    "bg": [240, 244, 255, 1.0],
                    "border": [{"w": 1, "c": [200, 210, 230, 1.0]}],
                    "radius": [12, 12, 12, 12],
                    "shadows": [{"x": 0, "y": 4, "blur": 12, "spread": 0, "color": [0, 0, 0, 0.12], "inset": False}],
                },
                "children": [
                    {
                        "kind": "text",
                        "name": "Title",
                        "x": 136.0,
                        "y": 90.0,
                        "w": 200.0,
                        "h": 28.0,
                        "text": "Đăng nhập",
                        "style": {
                            "family": "Inter",
                            "size": 20,
                            "weight": 700,
                            "color": [15, 23, 42, 1.0],
                            "align": "center",
                            "lineHeight": 28,
                        },
                    },
                    {
                        "kind": "raster",
                        "name": "Logo",
                        "x": 136.0,
                        "y": 130.0,
                        "w": 48.0,
                        "h": 48.0,
                        "shot": "logo-1",
                    },
                ],
            }
        ],
    }
    tree_b = {
        "kind": "frame",
        "name": "Home Screen",
        "x": 0.0,
        "y": 0.0,
        "w": 390.0,
        "h": 844.0,
        "box": {"bg": [248, 250, 252, 1.0]},
        "children": [],
    }
    return [
        CapturedScreen(name="Đăng nhập", tree=tree_a, shots={"logo-1": fake_png}, group="login"),
        CapturedScreen(name="Trang chủ", tree=tree_b, shots={}, group="home"),
    ]


def test_build_penpot_rows_and_pages_structure() -> None:
    screens = _sample_screens()

    raw_rows = build_penpot(screens, "VeloStay", layout="rows")
    with zipfile.ZipFile(io.BytesIO(raw_rows), "r") as z:
        names = set(z.namelist())
        assert "manifest.json" in names
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["type"] == "penpot/export-files"
        assert len(manifest["files"]) == 1
        file_entry = manifest["files"][0]
        assert file_entry["name"] == "VeloStay"
        assert file_entry["hasMedia"] is True

        file_id = file_entry["id"]
        file_meta = json.loads(z.read(f"files/{file_id}.json"))
        assert len(file_meta["pages"]) == 1
        page_id = file_meta["pages"][0]

        root_shape = json.loads(z.read(f"files/{file_id}/pages/{page_id}/{ROOT_ID}.json"))
        assert len(root_shape["shapes"]) == 2

        # Screen 1 starts at canvas x=0, y=0 despite original tree x=100, y=50
        artboard1 = json.loads(z.read(f"files/{file_id}/pages/{page_id}/{root_shape['shapes'][0]}.json"))
        assert artboard1["type"] == "frame"
        assert artboard1["x"] == 0.0
        assert artboard1["y"] == 0.0
        assert artboard1["layout"] == "flex"
        assert artboard1["layoutFlexDir"] == "column"

        card = json.loads(z.read(f"files/{file_id}/pages/{page_id}/{artboard1['shapes'][0]}.json"))
        assert card["x"] == 20.0
        assert card["y"] == 24.0
        assert card["r1"] == 12.0
        assert len(card["shadow"]) == 1
        assert len(card["strokes"]) == 1

        text_shape = json.loads(z.read(f"files/{file_id}/pages/{page_id}/{card['shapes'][0]}.json"))
        assert text_shape["type"] == "text"
        assert text_shape["content"]["children"][0]["children"][0]["children"][0]["text"] == "Đăng nhập"

        rect_shape = json.loads(z.read(f"files/{file_id}/pages/{page_id}/{card['shapes'][1]}.json"))
        assert rect_shape["type"] == "rect"
        media_id = rect_shape["fills"][0]["fillImage"]["id"]
        media_meta = json.loads(z.read(f"files/{file_id}/media/{media_id}.json"))
        storage_id = media_meta["mediaId"]
        assert f"objects/{storage_id}.png" in names
        assert f"objects/{storage_id}.json" in names

    raw_pages = build_penpot(screens, "VeloStay", layout="pages")
    with zipfile.ZipFile(io.BytesIO(raw_pages), "r") as z:
        manifest = json.loads(z.read("manifest.json"))
        file_id = manifest["files"][0]["id"]
        file_meta = json.loads(z.read(f"files/{file_id}.json"))
        assert len(file_meta["pages"]) == 2


def test_penpot_client_status_and_sync_rpc() -> None:
    empty_settings = Settings(
        llm_model="openai/test",
        penpot_base_url="",
        penpot_access_token="",
        penpot_project_id="",
        penpot_team_id="",
        penpot_mcp_url="",
    )
    unconfigured = PenpotClient(empty_settings)
    st = unconfigured.status()
    assert st["configured"] is False
    assert st["mode"] == "none"

    with pytest.raises(AppError) as exc_info:
        asyncio.run(unconfigured.sync_binfile(b"zipbytes", filename="design.penpot"))
    assert exc_info.value.code == "PENPOT_NOT_CONFIGURED"

    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(200, json={"file-id": "file-uuid-123"})

    rpc_settings = Settings(
        llm_model="openai/test",
        penpot_base_url="https://penpot.example.com",
        penpot_public_uri="",
        penpot_access_token="tok-secret",
        penpot_project_id="proj-uuid-456",
        penpot_team_id="team-uuid-789",
    )
    client = PenpotClient(rpc_settings, transport=httpx.MockTransport(handler))
    assert client.status()["configured"] is True
    assert client.status()["mode"] == "rpc"

    res = asyncio.run(client.sync_binfile(b"zipbytes", filename="velostay.penpot"))
    assert res["mode"] == "rpc"
    assert res["file_id"] == "file-uuid-123"
    assert res["workspace_url"] == "https://penpot.example.com/#/workspace/proj-uuid-456/file-uuid-123"
    assert len(captured_requests) == 1
    assert captured_requests[0].url.path == "/api/main/methods/import-binfile"
    assert captured_requests[0].headers["Authorization"] == "Token tok-secret"
