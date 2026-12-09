"""Rendered screens -> Penpot .penpot archive (v3 JSON + ZIP package).

Produces a standard Penpot v3 binfile (`.penpot` ZIP archive) directly from the
CapturedScreen DOM/layout trees and Chromium element screenshots so users can
download `.penpot` or push it to a Penpot server via `import-binfile`.
"""

from __future__ import annotations

import io
import json
import uuid
import zipfile
from typing import Any

from .figma import CapturedScreen, FigLayout, GAP, SHOT_SCALE, hexa

ROOT_ID = "00000000-0000-0000-0000-000000000000"
PENPOT_FORMAT_VERSION = 2
PENPOT_FEATURES = [
    "layout/grid",
    "fdata/shape-data-type",
    "components/v2",
    "styles/v2",
]
IDENTITY_MATRIX = {"a": 1.0, "b": 0.0, "c": 0.0, "d": 1.0, "e": 0.0, "f": 0.0}

PENPOT_JUSTIFY = {
    "center": "center",
    "flex-end": "end",
    "end": "end",
    "right": "end",
    "space-between": "space-between",
    "space-around": "space-around",
    "space-evenly": "space-evenly",
}
PENPOT_ALIGN = {
    "center": "center",
    "flex-end": "end",
    "end": "end",
    "stretch": "stretch",
}


def _new_id() -> str:
    return str(uuid.uuid4())


def _rgba_hex_opacity(rgba: list[float] | None) -> tuple[str, float]:
    """Return 6-digit hex color and normalized alpha in [0, 1]."""
    if not rgba:
        return "#000000", 1.0
    r, g, b, a = rgba
    color = f"#{int(r):02x}{int(g):02x}{int(b):02x}"
    opacity = max(0.0, min(1.0, float(a)))
    return color, round(opacity, 4)


def _geometry(x: float, y: float, w: float, h: float) -> dict[str, Any]:
    """Build Penpot shape geometry (absolute canvas coordinates)."""
    x1 = round(float(x), 2)
    y1 = round(float(y), 2)
    width = round(max(float(w), 0.01), 2)
    height = round(max(float(h), 0.01), 2)
    x2 = round(x1 + width, 2)
    y2 = round(y1 + height, 2)
    return {
        "x": x1,
        "y": y1,
        "width": width,
        "height": height,
        "selrect": {
            "x": x1,
            "y": y1,
            "width": width,
            "height": height,
            "x1": x1,
            "y1": y1,
            "x2": x2,
            "y2": y2,
        },
        "points": [
            {"x": x1, "y": y1},
            {"x": x2, "y": y1},
            {"x": x2, "y": y2},
            {"x": x1, "y": y2},
        ],
        "transform": dict(IDENTITY_MATRIX),
        "transformInverse": dict(IDENTITY_MATRIX),
    }


def _solid_fill(rgba: list[float] | None) -> list[dict[str, Any]]:
    if not rgba:
        return []
    color, opacity = _rgba_hex_opacity(rgba)
    if opacity <= 0:
        return []
    return [{"fillColor": color, "fillOpacity": opacity}]


class _PenpotArchive:
    def __init__(self, file_name: str) -> None:
        self.file_id = _new_id()
        self.file_name = file_name
        self.pages: list[dict[str, Any]] = []
        self.page_shapes: dict[str, dict[str, dict[str, Any]]] = {}
        self.media_entries: dict[str, dict[str, Any]] = {}
        self.objects_meta: dict[str, dict[str, Any]] = {}
        self.objects_bin: dict[str, bytes] = {}

    def add_page(self, name: str) -> str:
        page_id = _new_id()
        self.pages.append({"id": page_id, "name": name, "options": {}})
        root_shape = {
            "id": ROOT_ID,
            "type": "frame",
            "name": "Root Frame",
            "frameId": ROOT_ID,
            "parentId": ROOT_ID,
            **_geometry(0.0, 0.0, 0.01, 0.01),
            "fills": [],
            "strokes": [],
            "shapes": [],
        }
        self.page_shapes[page_id] = {ROOT_ID: root_shape}
        return page_id

    def register_png(self, name: str, png_bytes: bytes, width_px: int, height_px: int) -> dict[str, Any]:
        media_id = _new_id()
        storage_id = _new_id()
        w_int = max(1, int(width_px))
        h_int = max(1, int(height_px))
        self.objects_bin[f"{storage_id}.png"] = png_bytes
        self.objects_meta[storage_id] = {
            "id": storage_id,
            "contentType": "image/png",
            "size": len(png_bytes),
        }
        self.media_entries[media_id] = {
            "id": media_id,
            "name": name[:80] or "image",
            "width": w_int,
            "height": h_int,
            "mtype": "image/png",
            "mediaId": storage_id,
        }
        return {
            "id": media_id,
            "width": w_int,
            "height": h_int,
            "mtype": "image/png",
            "keepAspectRatio": True,
        }

    def add_shape(self, page_id: str, parent_id: str, shape: dict[str, Any]) -> str:
        shape_id = shape["id"]
        shapes_map = self.page_shapes[page_id]
        shapes_map[shape_id] = shape
        parent = shapes_map[parent_id]
        parent.setdefault("shapes", []).append(shape_id)
        return shape_id

    def write_layer(
        self,
        page_id: str,
        parent_id: str,
        frame_id: str,
        layer: dict[str, Any],
        canvas_origin: tuple[float, float],
        parent_layer: dict[str, Any] | None,
        shots: dict[str, bytes],
    ) -> None:
        abs_x = canvas_origin[0] + float(layer["x"])
        abs_y = canvas_origin[1] + float(layer["y"])
        w = max(float(layer["w"]), 0.01)
        h = max(float(layer["h"]), 0.01)
        child_of_flex = bool(parent_layer and (parent_layer.get("box") or {}).get("flex"))
        flex_item_props: dict[str, Any] = {}
        if child_of_flex:
            if layer.get("absolute"):
                flex_item_props["layoutItemAbsolute"] = True
            if layer.get("grow"):
                flex_item_props["layoutItemHSize"] = "fill"
            if layer.get("stretch"):
                flex_item_props["layoutItemAlignSelf"] = "stretch"

        kind = layer["kind"]
        if kind == "text":
            self._write_text(page_id, parent_id, frame_id, layer, abs_x, abs_y, w, h, flex_item_props)
            return
        if kind == "raster":
            data = shots.get(layer.get("shot", ""))
            if data:
                fill_img = self.register_png(
                    layer.get("name", "image"),
                    data,
                    round(w * SHOT_SCALE),
                    round(h * SHOT_SCALE),
                )
                self.add_shape(
                    page_id,
                    parent_id,
                    {
                        "id": _new_id(),
                        "type": "rect",
                        "name": (layer.get("name") or "Image")[:80],
                        "frameId": frame_id,
                        "parentId": parent_id,
                        **_geometry(abs_x, abs_y, w, h),
                        "fills": [{"fillImage": fill_img}],
                        "strokes": [],
                        **flex_item_props,
                    },
                )
            return

        box = layer.get("box") or {}
        children = layer.get("children") or []
        if (
            self._transparent(box)
            and len(children) == 1
            and not box.get("flex")
            and not layer.get("root")
            and not layer.get("bgShot")
        ):
            only = children[0]
            if (
                abs(only["x"] - layer["x"]) < 0.5
                and abs(only["y"] - layer["y"]) < 0.5
                and abs(only["w"] - w) < 0.5
            ):
                self.write_layer(page_id, parent_id, frame_id, only, canvas_origin, parent_layer, shots)
                return
        if not children and self._transparent(box) and not layer.get("bgShot"):
            return

        new_frame_id = _new_id()
        frame_shape: dict[str, Any] = {
            "id": new_frame_id,
            "type": "frame",
            "name": (layer.get("name") or "Frame")[:80],
            "frameId": frame_id,
            "parentId": parent_id,
            **_geometry(abs_x, abs_y, w, h),
            "showContent": not bool(box.get("clip")),
            "shapes": [],
            **self._paint(box, w, h, shots.get(layer.get("bgShot") or ""), layer.get("name") or "bg"),
            **self._flex_layout(box),
            **flex_item_props,
        }
        self.add_shape(page_id, parent_id, frame_shape)
        for child in self._paint_order(children, auto_layout=bool(box.get("flex"))):
            self.write_layer(page_id, new_frame_id, new_frame_id, child, canvas_origin, layer, shots)

    def _write_text(
        self,
        page_id: str,
        parent_id: str,
        frame_id: str,
        layer: dict[str, Any],
        abs_x: float,
        abs_y: float,
        w: float,
        h: float,
        flex_item_props: dict[str, Any],
    ) -> None:
        st = layer["style"]
        text = str(layer.get("text") or "")
        if st.get("transform") == "uppercase":
            text = text.upper()
        color, opacity = _rgba_hex_opacity(st.get("color"))
        align = {
            "center": "center",
            "right": "right",
            "end": "right",
            "justify": "justify",
        }.get(st.get("align"), "left")
        weight = int(st.get("weight", 400))
        font_family = str(st.get("family") or "Inter")
        font_size = float(st.get("size") or 14)
        line_height = st.get("lineHeight")
        line_height_ratio = (
            round(float(line_height) / max(font_size, 1.0), 3)
            if line_height
            else 1.2
        )
        span: dict[str, Any] = {
            "text": text,
            "fontFamily": font_family,
            "fontSize": str(round(font_size, 2)),
            "fontWeight": str(weight),
            "fontStyle": "italic" if st.get("italic") else "normal",
            "lineHeight": str(line_height_ratio),
            "fills": [{"fillColor": color, "fillOpacity": opacity}],
        }
        if st.get("letterSpacing"):
            span["letterSpacing"] = str(round(float(st["letterSpacing"]), 3))
        if st.get("decoration") and "underline" in str(st["decoration"]):
            span["textDecoration"] = "underline"

        self.add_shape(
            page_id,
            parent_id,
            {
                "id": _new_id(),
                "type": "text",
                "name": (text.splitlines()[0] if text else "Text")[:40] or "Text",
                "frameId": frame_id,
                "parentId": parent_id,
                **_geometry(abs_x, abs_y, w + 1, h),
                "growType": "auto-height",
                "fills": [],
                "strokes": [],
                "content": {
                    "type": "root",
                    "children": [
                        {
                            "type": "paragraph-set",
                            "children": [
                                {
                                    "type": "paragraph",
                                    "textAlign": align,
                                    "children": [span],
                                }
                            ],
                        }
                    ],
                },
                **flex_item_props,
            },
        )

    @staticmethod
    def _transparent(box: dict[str, Any]) -> bool:
        return (
            not box.get("bg")
            and not any(b["w"] and b["c"] for b in box.get("border", []))
            and not box.get("shadows")
        )

    @staticmethod
    def _paint_order(children: list[dict[str, Any]], *, auto_layout: bool) -> list[dict[str, Any]]:
        def css(c: dict[str, Any]) -> tuple[int, int]:
            if c.get("positioned"):
                return (2 if c.get("z", 0) >= 0 else 0, c.get("z", 0))
            return (1, 0)

        if not auto_layout:
            return sorted(children, key=css)
        below = [c for c in children if c.get("absolute") and c.get("z", 0) < 0]
        above = sorted((c for c in children if c.get("absolute") and c.get("z", 0) > 0), key=lambda c: c.get("z", 0))
        middle = [c for c in children if c not in below and c not in above]
        return below + middle + above

    @staticmethod
    def _flex_layout(box: dict[str, Any]) -> dict[str, Any]:
        flex = box.get("flex")
        if not flex:
            return {}
        pad = flex.get("pad") or [0, 0, 0, 0]
        gap = float(flex.get("gap") or 0)
        is_row = flex.get("dir") == "HORIZONTAL"
        return {
            "layout": "flex",
            "layoutFlexDir": "row" if is_row else "column",
            "layoutGap": {"rowGap": gap, "columnGap": gap},
            "layoutPadding": {
                "p1": float(pad[0]),
                "p2": float(pad[1]),
                "p3": float(pad[2]),
                "p4": float(pad[3]),
            },
            "layoutJustifyContent": PENPOT_JUSTIFY.get(flex.get("justify", ""), "start"),
            "layoutAlignItems": PENPOT_ALIGN.get(flex.get("align", ""), "start"),
        }

    def _paint(
        self,
        box: dict[str, Any],
        w: float,
        h: float,
        background: bytes | None,
        bg_name: str,
    ) -> dict[str, Any]:
        if background:
            fill_img = self.register_png(bg_name, background, round(w * SHOT_SCALE), round(h * SHOT_SCALE))
            fills = [{"fillImage": fill_img}]
        else:
            fills = _solid_fill(box.get("bg"))
        fields: dict[str, Any] = {"fills": fills, "strokes": []}
        borders = [b for b in box.get("border", []) if b["w"] and b["c"]]
        if borders:
            stroke_color, stroke_opacity = _rgba_hex_opacity(borders[0]["c"])
            weights = [float(b["w"]) if b["c"] else 0.0 for b in box["border"]]
            fields["strokes"] = [
                {
                    "strokeColor": stroke_color,
                    "strokeOpacity": stroke_opacity,
                    "strokeWidth": max(weights),
                    "strokeAlignment": "inner",
                    "strokeStyle": "solid",
                }
            ]
        radius = [round(min(float(r), w / 2, h / 2), 2) for r in box.get("radius", [0, 0, 0, 0])]
        if any(radius):
            fields.update(r1=radius[0], r2=radius[1], r3=radius[2], r4=radius[3])
        shadows = []
        for s in box.get("shadows", []):
            sc, so = _rgba_hex_opacity(s.get("color"))
            shadows.append(
                {
                    "id": _new_id(),
                    "style": "inner-shadow" if s.get("inset") else "drop-shadow",
                    "alignment": "inner" if s.get("inset") else "drop",
                    "offsetX": float(s.get("x", 0)),
                    "offsetY": float(s.get("y", 0)),
                    "blur": float(s.get("blur", 0)),
                    "spread": float(s.get("spread", 0)),
                    "hidden": False,
                    "color": {"color": sc, "opacity": so},
                }
            )
        if shadows:
            fields["shadow"] = shadows
        if box.get("opacity", 1) < 1:
            fields["opacity"] = float(box["opacity"])
        return fields

    def to_bytes(self) -> bytes:
        buf = io.BytesIO()
        has_media = bool(self.media_entries)
        manifest = {
            "type": "penpot/export-files",
            "version": PENPOT_FORMAT_VERSION,
            "generatedBy": "ai-factory-designer",
            "referer": "penpot",
            "files": [
                {
                    "id": self.file_id,
                    "name": self.file_name,
                    "features": list(PENPOT_FEATURES),
                    "hasMedia": has_media,
                    "hasColors": False,
                    "hasTypographies": False,
                    "hasComponents": False,
                    "hasLibraries": False,
                }
            ],
        }
        file_meta = {
            "id": self.file_id,
            "name": self.file_name,
            "pages": [page["id"] for page in self.pages],
            "features": list(PENPOT_FEATURES),
        }
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            z.writestr(f"files/{self.file_id}.json", json.dumps(file_meta, ensure_ascii=False, indent=2))
            for page in self.pages:
                page_id = page["id"]
                z.writestr(
                    f"files/{self.file_id}/pages/{page_id}.json",
                    json.dumps(page, ensure_ascii=False, indent=2),
                )
                for shape_id, shape in self.page_shapes[page_id].items():
                    z.writestr(
                        f"files/{self.file_id}/pages/{page_id}/{shape_id}.json",
                        json.dumps(shape, ensure_ascii=False),
                    )
            for media_id, meta in self.media_entries.items():
                z.writestr(
                    f"files/{self.file_id}/media/{media_id}.json",
                    json.dumps(meta, ensure_ascii=False),
                )
            for storage_id, meta in self.objects_meta.items():
                z.writestr(f"objects/{storage_id}.json", json.dumps(meta, ensure_ascii=False))
            for obj_name, raw in self.objects_bin.items():
                z.writestr(f"objects/{obj_name}", raw, zipfile.ZIP_STORED)
        return buf.getvalue()


def build_penpot(screens: list[CapturedScreen], file_name: str, layout: FigLayout = "rows") -> bytes:
    """Build a Penpot `.penpot` archive with the same row/page arrangement as `build_fig`."""
    archive = _PenpotArchive(file_name)
    groups: dict[str, list[CapturedScreen]] = {}
    for screen in screens:
        groups.setdefault(screen.group or screen.name, []).append(screen)

    page_id = archive.add_page("Screens") if layout == "rows" else ""
    used_names: set[str] = set()
    y = 0.0
    for row in groups.values():
        if layout == "pages":
            base = row[0].name
            name, n = base, 2
            while name in used_names:
                name, n = f"{base} ({n})", n + 1
            used_names.add(name)
            page_id, y = archive.add_page(name), 0.0
        x = 0.0
        row_height = 0.0
        for screen in row:
            tree = {**screen.tree, "name": screen.name, "root": True}
            tree.setdefault("box", {})
            if not tree["box"].get("bg"):
                tree["box"]["bg"] = [255, 255, 255, 1]
            canvas_origin = (x - float(tree["x"]), y - float(tree["y"]))
            archive.write_layer(page_id, ROOT_ID, ROOT_ID, tree, canvas_origin, None, screen.shots)
            x += float(tree["w"]) + GAP
            row_height = max(row_height, float(tree["h"]))
        y += row_height + GAP
    return archive.to_bytes()
