export const BRIDGE_STYLE_CSS = `
*::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
* { scrollbar-width: none !important; -ms-overflow-style: none !important; }

html[data-ve-outlines="1"]:not([data-ve-preview-clean="1"]) [data-ve-id]:not([style*="outline"]) {
  outline: 1px dashed rgba(13, 153, 255, 0.28);
  outline-offset: -1px;
}

html[data-ve-preview-clean="1"] #ve-overlay-root {
  display: none !important;
}

#ve-overlay-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483640;
  font-family: Inter, system-ui, -apple-system, sans-serif;
}

#ve-hover-box {
  position: fixed;
  display: none;
  border: 1.5px solid rgba(13, 153, 255, 0.72);
  background: rgba(13, 153, 255, 0.04);
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 1px;
}

#ve-select-box {
  position: fixed;
  display: none;
  border: 1.5px solid #0d99ff;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 1px;
}

#ve-select-tag {
  position: absolute;
  top: -20px;
  left: -1.5px;
  height: 18px;
  padding: 0 6px;
  border-radius: 3px 3px 0 0;
  background: #0d99ff;
  color: #ffffff;
  font-size: 10px;
  font-weight: 600;
  line-height: 18px;
  letter-spacing: 0.02em;
  white-space: nowrap;
  pointer-events: none;
}

.ve-resize-handle {
  position: absolute;
  pointer-events: auto;
  background: #ffffff;
  border: 1.5px solid #0d99ff;
  box-sizing: border-box;
  z-index: 2;
}

.ve-resize-handle[data-ve-resize="nw"] {
  width: 8px;
  height: 8px;
  border-radius: 1.5px;
  left: -4.5px;
  top: -4.5px;
  cursor: nwse-resize;
}

.ve-resize-handle[data-ve-resize="ne"] {
  width: 8px;
  height: 8px;
  border-radius: 1.5px;
  right: -4.5px;
  top: -4.5px;
  cursor: nesw-resize;
}

.ve-resize-handle[data-ve-resize="sw"] {
  width: 8px;
  height: 8px;
  border-radius: 1.5px;
  left: -4.5px;
  bottom: -4.5px;
  cursor: nesw-resize;
}

.ve-resize-handle[data-ve-resize="se"] {
  width: 8px;
  height: 8px;
  border-radius: 1.5px;
  right: -4.5px;
  bottom: -4.5px;
  cursor: nwse-resize;
}

.ve-resize-handle[data-ve-resize="e"] {
  width: 5px;
  height: 16px;
  border-radius: 999px;
  right: -3.5px;
  top: 50%;
  transform: translateY(-50%);
  cursor: ew-resize;
}

.ve-resize-handle[data-ve-resize="s"] {
  width: 16px;
  height: 5px;
  border-radius: 999px;
  bottom: -3.5px;
  left: 50%;
  transform: translateX(-50%);
  cursor: ns-resize;
}

.ve-rotate-handle {
  position: absolute;
  width: 18px;
  height: 18px;
  pointer-events: auto;
  z-index: 1;
  background: transparent;
}

.ve-rotate-handle[data-ve-rotate="nw"] {
  left: -18px;
  top: -18px;
  cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cg transform='rotate(180 12 12)' fill='none' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23ffffff' stroke-width='3.5'/%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23111111' stroke-width='1.5'/%3E%3C/g%3E%3C/svg%3E") 12 12, grab;
}

.ve-rotate-handle[data-ve-rotate="ne"] {
  right: -18px;
  top: -18px;
  cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cg transform='rotate(270 12 12)' fill='none' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23ffffff' stroke-width='3.5'/%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23111111' stroke-width='1.5'/%3E%3C/g%3E%3C/svg%3E") 12 12, grab;
}

.ve-rotate-handle[data-ve-rotate="sw"] {
  left: -18px;
  bottom: -18px;
  cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cg transform='rotate(90 12 12)' fill='none' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23ffffff' stroke-width='3.5'/%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23111111' stroke-width='1.5'/%3E%3C/g%3E%3C/svg%3E") 12 12, grab;
}

.ve-rotate-handle[data-ve-rotate="se"] {
  right: -18px;
  bottom: -18px;
  cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23ffffff' stroke-width='3.5'/%3E%3Cpath d='M7 16 A10 10 0 0 0 16 7 M9.5 13.5 L6.5 16 L9.5 18.5 M13.5 9.5 L16 6.5 L18.5 9.5' stroke='%23111111' stroke-width='1.5'/%3E%3C/g%3E%3C/svg%3E") 12 12, grab;
}

#ve-size-badge {
  position: absolute;
  bottom: -22px;
  left: 50%;
  transform: translateX(-50%);
  display: none;
  padding: 2px 6px;
  border-radius: 3px;
  background: #0d99ff;
  color: #ffffff;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
}

#ve-measure-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483644;
}

.ve-measure-line {
  position: fixed;
  pointer-events: none;
  background: #f43f5e;
}

.ve-measure-pill {
  position: fixed;
  pointer-events: none;
  padding: 1px 5px;
  border-radius: 999px;
  background: #f43f5e;
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 14px;
  white-space: nowrap;
  transform: translate(-50%, -50%);
}

#ve-quick-bar {
  position: fixed;
  display: none;
  align-items: center;
  gap: 2px;
  padding: 3px 4px;
  border-radius: 7px;
  background: #18181b;
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
  pointer-events: auto;
  z-index: 2147483645;
}

#ve-quick-bar button {
  appearance: none;
  border: 0;
  background: transparent;
  color: #e4e4e7;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  padding: 5px 6px;
  border-radius: 4px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

#ve-quick-bar button:hover {
  background: rgba(13, 153, 255, 0.32);
  color: #ffffff;
}

#ve-quick-bar button[data-ve-action="delete"]:hover {
  background: rgba(220, 38, 38, 0.45);
}

#ve-quick-bar button[data-ve-action="drag"] {
  cursor: grab;
}

#ve-drop-indicator {
  position: fixed;
  display: none;
  pointer-events: none;
  z-index: 2147483646;
  box-sizing: border-box;
}

#ve-drop-indicator.line {
  height: 3px;
  background: #0d99ff;
  border-radius: 999px;
  box-shadow: 0 0 0 2px rgba(13, 153, 255, 0.25);
}

#ve-drop-indicator.box {
  border: 2px dashed #0d99ff;
  background: rgba(13, 153, 255, 0.12);
  border-radius: 6px;
}

[contenteditable="true"][data-ve-editing="1"] {
  outline: 2px solid #10b981 !important;
  outline-offset: 2px;
  cursor: text !important;
}
`;

export const BRIDGE_SCRIPT_JS = `
(function () {
  if (window.__viBridgeActive) return;
  window.__viBridgeActive = true;

  var CONTAINER_TAGS = {
    div: 1, section: 1, main: 1, header: 1, footer: 1, nav: 1,
    article: 1, aside: 1, ul: 1, ol: 1, form: 1, fieldset: 1
  };

  var selectedEl = null;
  var selectedVeId = "";
  var editingEl = null;
  var draggingVeId = "";
  var lastDrop = null;
  var resizing = null;
  var rotating = null;
  var justResized = false;

  var overlayRoot = document.createElement("div");
  overlayRoot.id = "ve-overlay-root";
  overlayRoot.innerHTML =
    '<div id="ve-hover-box"></div>' +
    '<div id="ve-select-box">' +
      '<span id="ve-select-tag"></span>' +
      '<span class="ve-rotate-handle" data-ve-rotate="nw" title="Kéo để xoay (giữ Shift = bước 15°)"></span>' +
      '<span class="ve-rotate-handle" data-ve-rotate="ne" title="Kéo để xoay (giữ Shift = bước 15°)"></span>' +
      '<span class="ve-rotate-handle" data-ve-rotate="sw" title="Kéo để xoay (giữ Shift = bước 15°)"></span>' +
      '<span class="ve-rotate-handle" data-ve-rotate="se" title="Kéo để xoay (giữ Shift = bước 15°)"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="nw" title="Kéo đổi kích thước"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="ne" title="Kéo đổi kích thước"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="sw" title="Kéo đổi kích thước"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="se" title="Kéo đổi rộng & cao"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="e" title="Kéo đổi chiều rộng"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="s" title="Kéo đổi chiều cao"></span>' +
      '<span id="ve-size-badge"></span>' +
    '</div>' +
    '<div id="ve-quick-bar">' +
      '<button type="button" data-ve-action="drag" draggable="true" title="Kéo để di chuyển">⠿</button>' +
      '<button type="button" data-ve-action="up" title="Đưa lên">↑</button>' +
      '<button type="button" data-ve-action="down" title="Đưa xuống">↓</button>' +
      '<button type="button" data-ve-action="duplicate" title="Nhân bản">⧉</button>' +
      '<button type="button" data-ve-action="delete" title="Xóa">✕</button>' +
    '</div>' +
    '<div id="ve-drop-indicator"></div>' +
    '<div id="ve-measure-root"></div>';
  document.body.appendChild(overlayRoot);

  var hoverBox = document.getElementById("ve-hover-box");
  var selectBox = document.getElementById("ve-select-box");
  var selectTag = document.getElementById("ve-select-tag");
  var sizeBadge = document.getElementById("ve-size-badge");
  var quickBar = document.getElementById("ve-quick-bar");
  var dropIndicator = document.getElementById("ve-drop-indicator");
  var measureRoot = document.getElementById("ve-measure-root");

  function clearMeasureGuides() {
    if (measureRoot) measureRoot.innerHTML = "";
  }

  function addMeasureSegment(x1, y1, x2, y2, dist) {
    if (!measureRoot || dist < 1) return;
    var line = document.createElement("div");
    line.className = "ve-measure-line";
    if (Math.abs(x2 - x1) >= Math.abs(y2 - y1)) {
      line.style.left = Math.min(x1, x2) + "px";
      line.style.top = Math.round(y1) + "px";
      line.style.width = Math.max(1, Math.abs(x2 - x1)) + "px";
      line.style.height = "1px";
    } else {
      line.style.left = Math.round(x1) + "px";
      line.style.top = Math.min(y1, y2) + "px";
      line.style.width = "1px";
      line.style.height = Math.max(1, Math.abs(y2 - y1)) + "px";
    }
    var pill = document.createElement("div");
    pill.className = "ve-measure-pill";
    pill.textContent = Math.round(dist) + "px";
    pill.style.left = Math.round((x1 + x2) / 2) + "px";
    pill.style.top = Math.round((y1 + y2) / 2) + "px";
    measureRoot.appendChild(line);
    measureRoot.appendChild(pill);
  }

  function renderMeasureGuides(a, b) {
    clearMeasureGuides();
    var aInB = a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
    var bInA = b.left >= a.left && b.right <= a.right && b.top >= a.top && b.bottom <= a.bottom;
    if (aInB || bInA) {
      var inner = aInB ? a : b;
      var outer = aInB ? b : a;
      var cx = inner.left + inner.width / 2;
      var cy = inner.top + inner.height / 2;
      addMeasureSegment(cx, outer.top, cx, inner.top, inner.top - outer.top);
      addMeasureSegment(cx, inner.bottom, cx, outer.bottom, outer.bottom - inner.bottom);
      addMeasureSegment(outer.left, cy, inner.left, cy, inner.left - outer.left);
      addMeasureSegment(inner.right, cy, outer.right, cy, outer.right - inner.right);
      return;
    }
    var overlapX1 = Math.max(a.left, b.left);
    var overlapX2 = Math.min(a.right, b.right);
    var midX = overlapX2 > overlapX1 ? (overlapX1 + overlapX2) / 2 : a.left + a.width / 2;
    if (a.bottom <= b.top) {
      addMeasureSegment(midX, a.bottom, midX, b.top, b.top - a.bottom);
    } else if (b.bottom <= a.top) {
      addMeasureSegment(midX, b.bottom, midX, a.top, a.top - b.bottom);
    }
    var overlapY1 = Math.max(a.top, b.top);
    var overlapY2 = Math.min(a.bottom, b.bottom);
    var midY = overlapY2 > overlapY1 ? (overlapY1 + overlapY2) / 2 : a.top + a.height / 2;
    if (a.right <= b.left) {
      addMeasureSegment(a.right, midY, b.left, midY, b.left - a.right);
    } else if (b.right <= a.left) {
      addMeasureSegment(b.right, midY, a.left, midY, a.left - b.right);
    }
  }

  function isPreviewClean() {
    return document.documentElement.getAttribute("data-ve-preview-clean") === "1";
  }

  function post(type, payload) {
    window.parent.postMessage({ source: "vi-bridge", type: type, payload: payload || {} }, "*");
  }

  function resolveVeElement(target) {
    if (!target || typeof target.closest !== "function") return null;
    if (overlayRoot.contains(target)) return null;
    return target.closest("[data-ve-id]");
  }

  function directTextOf(el) {
    var parts = [];
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3 && n.textContent && n.textContent.trim()) {
        parts.push(n.textContent.trim());
      }
    }
    return parts.join(" ").replace(/\\s+/g, " ").trim();
  }

  function establishesContainingBlock(style, position) {
    if (position === "absolute" && style.position !== "static") return true;
    var hasTransformContext = [style.transform, style.perspective, style.filter, style.backdropFilter].some(function (value) {
      return value && value !== "none";
    });
    var hasContainment = /(?:layout|paint|strict|content)/i.test(style.contain || "");
    var hasWillChange = /(?:transform|perspective|filter|contain)/i.test(style.willChange || "");
    var hasContainerType = style.containerType && style.containerType !== "normal";
    return hasTransformContext || hasContainment || hasWillChange || hasContainerType;
  }

  function buildPositionReference(el, style, rect) {
    if (style.position !== "absolute" && style.position !== "fixed") return null;
    var reference = null;
    var cursor = el.parentElement;
    while (cursor) {
      if (establishesContainingBlock(window.getComputedStyle(cursor), style.position)) {
        reference = cursor;
        break;
      }
      cursor = cursor.parentElement;
    }

    var referenceRect = reference ? reference.getBoundingClientRect() : null;
    var viewport = !reference;
    var originX = reference
      ? referenceRect.left + window.scrollX + reference.clientLeft - reference.scrollLeft
      : 0;
    var originY = reference
      ? referenceRect.top + window.scrollY + reference.clientTop - reference.scrollTop
      : 0;
    var width = reference ? reference.clientWidth : document.documentElement.clientWidth;
    var height = reference ? reference.clientHeight : document.documentElement.clientHeight;
    var elementX = style.position === "fixed" && viewport ? rect.left : rect.left + window.scrollX;
    var elementY = style.position === "fixed" && viewport ? rect.top : rect.top + window.scrollY;
    var leftIsAuto = style.left === "auto";
    var rightIsAuto = style.right === "auto";
    var topIsAuto = style.top === "auto";
    var bottomIsAuto = style.bottom === "auto";
    var anchorX = !leftIsAuto && !rightIsAuto ? "ambiguous" : !rightIsAuto ? "right" : "left";
    var anchorY = !topIsAuto && !bottomIsAuto ? "ambiguous" : !bottomIsAuto ? "bottom" : "top";
    var reasons = [];
    var targetTransformed = [style.transform, style.rotate, style.scale, style.translate].some(function (value) {
      return value && value !== "none";
    });
    var referenceStyle = reference ? window.getComputedStyle(reference) : null;
    var referenceTransformed = referenceStyle && [
      referenceStyle.transform,
      referenceStyle.rotate,
      referenceStyle.scale,
      referenceStyle.translate,
      referenceStyle.perspective,
      referenceStyle.filter,
      referenceStyle.backdropFilter
    ].some(function (value) { return value && value !== "none"; });
    if (targetTransformed) reasons.push("transformed-element");
    if (referenceTransformed) reasons.push("transformed-reference");
    if (anchorX === "ambiguous") reasons.push("dual-horizontal-anchor");
    if (anchorY === "ambiguous") reasons.push("dual-vertical-anchor");
    var referenceId = reference ? reference.getAttribute("id") : "";
    var referenceTag = reference ? reference.tagName.toLowerCase() : "";
    return {
      kind: viewport ? "viewport" : "element",
      label: viewport ? (style.position === "fixed" ? "Viewport" : "Screen") : (referenceId ? referenceTag + "#" + referenceId : "<" + referenceTag + ">"),
      veId: reference ? (reference.getAttribute("data-ve-id") || "") : "",
      x: Number(originX.toFixed(2)),
      y: Number(originY.toFixed(2)),
      width: Number(width.toFixed(2)),
      height: Number(height.toFixed(2)),
      elementWidth: Number(rect.width.toFixed(2)),
      elementHeight: Number(rect.height.toFixed(2)),
      marginTop: Number((parseFloat(style.marginTop) || 0).toFixed(2)),
      marginRight: Number((parseFloat(style.marginRight) || 0).toFixed(2)),
      marginBottom: Number((parseFloat(style.marginBottom) || 0).toFixed(2)),
      marginLeft: Number((parseFloat(style.marginLeft) || 0).toFixed(2)),
      coordinateX: Number((elementX - originX).toFixed(2)),
      coordinateY: Number((elementY - originY).toFixed(2)),
      anchorX: anchorX,
      anchorY: anchorY,
      editable: reasons.length === 0,
      reasons: reasons
    };
  }

  function positionBox(box, rect) {
    box.style.display = "block";
    box.style.left = rect.left + "px";
    box.style.top = rect.top + "px";
    box.style.width = Math.max(rect.width, 8) + "px";
    box.style.height = Math.max(rect.height, 8) + "px";
  }

  function updateSelectedOverlay() {
    if (!selectedEl || !document.contains(selectedEl) || isPreviewClean()) {
      selectBox.style.display = "none";
      quickBar.style.display = "none";
      if (sizeBadge) sizeBadge.style.display = "none";
      return;
    }
    var rect = selectedEl.getBoundingClientRect();
    positionBox(selectBox, rect);
    var tag = selectedEl.tagName.toLowerCase();
    var idAttr = selectedEl.getAttribute("id");
    selectTag.textContent = idAttr ? tag + "#" + idAttr : tag;

    if (rect.top < 24) {
      selectTag.style.top = "2px";
      selectTag.style.borderRadius = "3px";
    } else {
      selectTag.style.top = "-20px";
      selectTag.style.borderRadius = "3px 3px 0 0";
    }

    if (sizeBadge) {
      sizeBadge.style.display = "inline-block";
      sizeBadge.textContent = Math.round(rect.width) + " × " + Math.round(rect.height);
    }

    quickBar.style.display = "inline-flex";
    var barW = quickBar.offsetWidth || 132;
    var left = Math.min(Math.max(4, rect.right - barW), window.innerWidth - barW - 4);
    var top = rect.top >= 34 ? rect.top - 30 : Math.min(rect.bottom + 4, window.innerHeight - 32);
    quickBar.style.left = left + "px";
    quickBar.style.top = Math.max(4, top) + "px";
  }

  function buildSnapshot(el) {
    var cs = window.getComputedStyle(el);
    var parentComputed = el.parentElement ? window.getComputedStyle(el.parentElement) : null;
    var inlineStyles = {};
    for (var i = 0; i < el.style.length; i++) {
      var prop = el.style[i];
      inlineStyles[prop] = el.style.getPropertyValue(prop);
    }
    var bSides = ["Top", "Right", "Bottom", "Left"];
    var activeBWidth = cs.borderTopWidth;
    var activeBColor = cs.borderTopColor;
    var activeBStyle = cs.borderTopStyle;
    for (var bIdx = 0; bIdx < bSides.length; bIdx++) {
      var sName = bSides[bIdx];
      var sW = cs["border" + sName + "Width"];
      var sSt = cs["border" + sName + "Style"];
      if (parseFloat(sW) > 0 && sSt && sSt !== "none") {
        activeBWidth = sW;
        activeBColor = cs["border" + sName + "Color"];
        activeBStyle = sSt;
        break;
      }
    }
    var rect = el.getBoundingClientRect();
    var positionReference = buildPositionReference(el, cs, rect);
    var computedStyles = {
      display: cs.display,
      parentDisplay: parentComputed ? parentComputed.display : "none",
      parentFlexDirection: parentComputed ? parentComputed.flexDirection : "row",
      parentDirection: parentComputed ? parentComputed.direction : "ltr",
      parentWritingMode: parentComputed ? parentComputed.writingMode : "horizontal-tb",
      parentAlignItems: parentComputed ? parentComputed.alignItems : "normal",
      parentJustifyContent: parentComputed ? parentComputed.justifyContent : "normal",
      parentJustifyItems: parentComputed ? parentComputed.justifyItems : "normal",
      parentClientWidth: el.parentElement ? String(el.parentElement.clientWidth) : "0",
      flexDirection: cs.flexDirection,
      justifyContent: cs.justifyContent,
      alignItems: cs.alignItems,
      gap: cs.gap,
      width: cs.width,
      height: cs.height,
      paddingTop: cs.paddingTop,
      paddingRight: cs.paddingRight,
      paddingBottom: cs.paddingBottom,
      paddingLeft: cs.paddingLeft,
      marginTop: cs.marginTop,
      marginRight: cs.marginRight,
      marginBottom: cs.marginBottom,
      marginLeft: cs.marginLeft,
      alignSelf: cs.alignSelf,
      justifySelf: cs.justifySelf,
      color: cs.color,
      fontFamily: cs.fontFamily,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      lineHeight: cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      textAlign: cs.textAlign,
      textTransform: cs.textTransform,
      textDecorationLine: cs.textDecorationLine,
      backgroundColor: cs.backgroundColor,
      borderRadius: cs.borderRadius,
      borderTopLeftRadius: cs.borderTopLeftRadius,
      borderTopRightRadius: cs.borderTopRightRadius,
      borderBottomRightRadius: cs.borderBottomRightRadius,
      borderBottomLeftRadius: cs.borderBottomLeftRadius,
      borderWidth: activeBWidth,
      borderColor: activeBColor,
      borderStyle: activeBStyle,
      outline: cs.outline,
      boxSizing: cs.boxSizing,
      position: cs.position,
      left: cs.left,
      top: cs.top,
      right: cs.right,
      bottom: cs.bottom,
      zIndex: cs.zIndex,
      overflow: cs.overflow,
      rotate: cs.rotate,
      transform: cs.transform,
      opacity: cs.opacity,
      boxShadow: cs.boxShadow,
      filter: cs.filter,
      backdropFilter: cs.backdropFilter,
      rectWidth: String(Math.round(rect.width)),
      rectHeight: String(Math.round(rect.height)),
      rectX: String(Number((rect.left + window.scrollX).toFixed(2))),
      rectY: String(Number((rect.top + window.scrollY).toFixed(2)))
    };
    var hasTextNode = false;
    for (var j = 0; j < el.childNodes.length; j++) {
      if (el.childNodes[j].nodeType === 3 && el.childNodes[j].textContent.trim()) {
        hasTextNode = true;
        break;
      }
    }
    var veId = el.getAttribute("data-ve-id") || "";
    var matchIndex = 0;
    if (veId) {
      var sameNodes = document.querySelectorAll('[data-ve-id="' + CSS.escape(veId) + '"]');
      var idx = Array.prototype.indexOf.call(sameNodes, el);
      if (idx >= 0) matchIndex = idx;
    }
    return {
      veId: veId,
      matchIndex: matchIndex,
      tag: el.tagName.toLowerCase(),
      idAttr: el.getAttribute("id") || "",
      className: typeof el.className === "string" ? el.className : "",
      directText: directTextOf(el),
      hasOnlyText: el.children.length === 0 || hasTextNode,
      placeholder: el.getAttribute("placeholder") || "",
      href: el.getAttribute("href") || "",
      src: el.getAttribute("src") || "",
      alt: el.getAttribute("alt") || "",
      lucideIcon: el.getAttribute("data-lucide") || "",
      dataGoto: el.getAttribute("data-goto") || "",
      hidden: el.hasAttribute("hidden") || el.style.display === "none",
      inlineStyles: inlineStyles,
      computedStyles: computedStyles,
      positionReference: positionReference,
      scrollY: window.scrollY || 0
    };
  }

  function selectElement(el, notify) {
    if (selectedEl && selectedEl !== el) {
      selectedEl.removeAttribute("draggable");
    }
    selectedEl = el;
    selectedVeId = el ? (el.getAttribute("data-ve-id") || "") : "";
    if (selectedEl) {
      selectedEl.setAttribute("draggable", "true");
    }
    hoverBox.style.display = "none";
    clearMeasureGuides();
    updateSelectedOverlay();
    if (notify && selectedEl) {
      post("select", buildSnapshot(selectedEl));
    }
  }

  function parseTransform(str) {
    if (!str || str === "none") return { deg: 0, flipX: false, flipY: false };
    var m = str.match(/rotate\(\s*(-?\d+(?:\.\d+)?)deg\s*\)/i);
    return {
      deg: m ? Math.round(parseFloat(m[1])) : 0,
      flipX: /scaleX\(\s*-1\s*\)/i.test(str),
      flipY: /scaleY\(\s*-1\s*\)/i.test(str)
    };
  }

  function buildTransform(deg, flipX, flipY) {
    var parts = [];
    var norm = ((Math.round(deg) % 360) + 360) % 360;
    if (norm !== 0) parts.push("rotate(" + norm + "deg)");
    if (flipX) parts.push("scaleX(-1)");
    if (flipY) parts.push("scaleY(-1)");
    return parts.join(" ");
  }

  overlayRoot.addEventListener("mousedown", function (e) {
    if (isPreviewClean() || !selectedEl || !selectedVeId) return;
    var handle = e.target && e.target.closest ? e.target.closest(".ve-resize-handle") : null;
    if (handle) {
      e.preventDefault();
      e.stopPropagation();
      var rect = selectedEl.getBoundingClientRect();
      selectedEl.removeAttribute("draggable");
      resizing = {
        axis: handle.getAttribute("data-ve-resize") || "se",
        startX: e.clientX,
        startY: e.clientY,
        startW: rect.width,
        startH: rect.height,
        width: "",
        height: ""
      };
      hoverBox.style.display = "none";
      clearMeasureGuides();
      return;
    }
    var rotHandle = e.target && e.target.closest ? e.target.closest(".ve-rotate-handle") : null;
    if (rotHandle) {
      e.preventDefault();
      e.stopPropagation();
      var rRect = selectedEl.getBoundingClientRect();
      var cx = rRect.left + rRect.width / 2;
      var cy = rRect.top + rRect.height / 2;
      var parsedT = parseTransform(selectedEl.style.transform);
      selectedEl.removeAttribute("draggable");
      rotating = {
        cx: cx,
        cy: cy,
        startAngle: Math.atan2(e.clientY - cy, e.clientX - cx) * (180 / Math.PI),
        startDeg: parsedT.deg,
        lastDeg: parsedT.deg,
        flipX: parsedT.flipX,
        flipY: parsedT.flipY,
        transform: selectedEl.style.transform || ""
      };
      hoverBox.style.display = "none";
      clearMeasureGuides();
    }
  }, true);

  document.addEventListener("mousemove", function (e) {
    if (rotating && selectedEl) {
      var curAngle = Math.atan2(e.clientY - rotating.cy, e.clientX - rotating.cx) * (180 / Math.PI);
      var rawDeg = rotating.startDeg + (curAngle - rotating.startAngle);
      if (e.shiftKey) rawDeg = Math.round(rawDeg / 15) * 15;
      var normDeg = ((Math.round(rawDeg) % 360) + 360) % 360;
      rotating.transform = buildTransform(normDeg, rotating.flipX, rotating.flipY);
      selectedEl.style.transform = rotating.transform;
      updateSelectedOverlay();
      if (sizeBadge) {
        sizeBadge.style.display = "inline-block";
        sizeBadge.textContent = normDeg + "°";
      }
      if (normDeg !== rotating.lastDeg) {
        rotating.lastDeg = normDeg;
        post("rotate-preview", { veId: selectedVeId, transform: rotating.transform });
      }
      return;
    }
    if (resizing && selectedEl) {
      var dx = e.clientX - resizing.startX;
      var dy = e.clientY - resizing.startY;
      var nextW = Math.round(resizing.startW);
      var nextH = Math.round(resizing.startH);
      if (resizing.axis.indexOf("e") !== -1) {
        nextW = Math.max(16, Math.round(resizing.startW + dx));
        resizing.width = nextW + "px";
        selectedEl.style.width = resizing.width;
      } else if (resizing.axis.indexOf("w") !== -1) {
        nextW = Math.max(16, Math.round(resizing.startW - dx));
        resizing.width = nextW + "px";
        selectedEl.style.width = resizing.width;
      }
      if (resizing.axis.indexOf("s") !== -1) {
        nextH = Math.max(16, Math.round(resizing.startH + dy));
        resizing.height = nextH + "px";
        selectedEl.style.height = resizing.height;
      } else if (resizing.axis.indexOf("n") !== -1) {
        nextH = Math.max(16, Math.round(resizing.startH - dy));
        resizing.height = nextH + "px";
        selectedEl.style.height = resizing.height;
      }
      updateSelectedOverlay();
      if (sizeBadge) {
        sizeBadge.style.display = "inline-block";
        sizeBadge.textContent = nextW + " × " + nextH;
      }
      return;
    }
    if (isPreviewClean() || editingEl || draggingVeId) {
      hoverBox.style.display = "none";
      clearMeasureGuides();
      return;
    }
    var el = resolveVeElement(e.target);
    if (!el || el === selectedEl) {
      hoverBox.style.display = "none";
      clearMeasureGuides();
      return;
    }
    positionBox(hoverBox, el.getBoundingClientRect());
    if (e.altKey && selectedEl) {
      renderMeasureGuides(selectedEl.getBoundingClientRect(), el.getBoundingClientRect());
    } else {
      clearMeasureGuides();
    }
  }, true);

  window.addEventListener("mouseup", function () {
    if (rotating && selectedEl) {
      var finishedRot = rotating;
      rotating = null;
      justResized = true;
      setTimeout(function () { justResized = false; }, 0);
      selectedEl.setAttribute("draggable", "true");
      updateSelectedOverlay();
      post("rotate-commit", {
        veId: selectedVeId,
        transform: finishedRot.transform,
        scrollY: window.scrollY || 0
      });
      post("select", buildSnapshot(selectedEl));
      return;
    }
    if (!resizing || !selectedEl) return;
    var finished = resizing;
    resizing = null;
    justResized = true;
    setTimeout(function () { justResized = false; }, 0);
    if (sizeBadge && selectedEl) {
      var r = selectedEl.getBoundingClientRect();
      sizeBadge.style.display = "inline-block";
      sizeBadge.textContent = Math.round(r.width) + " × " + Math.round(r.height);
    }
    selectedEl.setAttribute("draggable", "true");
    updateSelectedOverlay();
    if (finished.width || finished.height) {
      post("resize-commit", {
        veId: selectedVeId,
        width: finished.width,
        height: finished.height,
        scrollY: window.scrollY || 0
      });
      post("select", buildSnapshot(selectedEl));
    }
  }, true);

  window.addEventListener("keyup", function (e) {
    if (e.key === "Alt") clearMeasureGuides();
  });

  document.addEventListener("mouseleave", function () {
    hoverBox.style.display = "none";
    clearMeasureGuides();
  });

  window.addEventListener("click", function (e) {
    if (isPreviewClean()) return;
    if (justResized) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (overlayRoot.contains(e.target)) {
      var btn = e.target.closest("button[data-ve-action]");
      if (btn && selectedVeId) {
        e.preventDefault();
        e.stopImmediatePropagation();
        var action = btn.getAttribute("data-ve-action");
        if (action && action !== "drag") {
          post("quick-action", { veId: selectedVeId, action: action, scrollY: window.scrollY || 0 });
        }
      }
      return;
    }
    var el = resolveVeElement(e.target);
    if (editingEl && el === editingEl) return;

    e.preventDefault();
    e.stopImmediatePropagation();
    if (el) {
      selectElement(el, true);
    }
  }, true);

  document.addEventListener("submit", function (e) {
    if (!isPreviewClean()) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  function commitInlineEdit(el, originalText) {
    if (!el) return;
    el.removeAttribute("contenteditable");
    el.removeAttribute("data-ve-editing");
    editingEl = null;
    var nextText = directTextOf(el);
    if (el.children.length === 0) {
      nextText = (el.textContent || "").trim();
    }
    var veId = el.getAttribute("data-ve-id") || "";
    if (veId && nextText !== originalText) {
      post("inline-text", { veId: veId, text: nextText });
    }
    updateSelectedOverlay();
  }

  document.addEventListener("dblclick", function (e) {
    if (isPreviewClean() || overlayRoot.contains(e.target)) return;
    var el = resolveVeElement(e.target);
    if (!el) return;
    var tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "input" || tag === "textarea" || tag === "select" || tag === "svg" || tag === "hr") {
      return;
    }
    if (el.children.length > 0 && !directTextOf(el)) return;

    e.preventDefault();
    e.stopPropagation();
    var originalText = el.children.length === 0 ? (el.textContent || "").trim() : directTextOf(el);
    editingEl = el;
    el.setAttribute("data-ve-editing", "1");
    el.setAttribute("contenteditable", "true");
    el.focus();

    function onBlur() {
      el.removeEventListener("blur", onBlur);
      el.removeEventListener("keydown", onKeyDown);
      commitInlineEdit(el, originalText);
    }
    function onKeyDown(ev) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        if (el.children.length === 0) el.textContent = originalText;
        el.blur();
      } else if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        el.blur();
      }
    }
    el.addEventListener("blur", onBlur);
    el.addEventListener("keydown", onKeyDown);
  }, true);

  // Drag & Drop (reordering existing nodes & dropping blocks from parent panel)
  document.addEventListener("dragstart", function (e) {
    if (isPreviewClean() || resizing || rotating) {
      e.preventDefault();
      return;
    }
    var fromHandle = e.target && e.target.closest && e.target.closest('button[data-ve-action="drag"]');
    var veId = fromHandle ? selectedVeId : "";
    if (!veId) {
      var el = resolveVeElement(e.target);
      if (el) veId = el.getAttribute("data-ve-id") || "";
    }
    if (!veId) {
      e.preventDefault();
      return;
    }
    draggingVeId = veId;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-vi-move", veId);
      e.dataTransfer.setData("text/plain", veId);
    }
  });

  function hideDropIndicator() {
    dropIndicator.style.display = "none";
    lastDrop = null;
  }

  document.addEventListener("dragover", function (e) {
    if (isPreviewClean()) return;
    var types = e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [];
    var isBlock = types.indexOf("application/x-vi-block") !== -1;
    var isMove = Boolean(draggingVeId) || types.indexOf("application/x-vi-move") !== -1;
    if (!isBlock && !isMove) return;

    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = isBlock ? "copy" : "move";
    }

    var el = resolveVeElement(e.target);
    if (!el) {
      hideDropIndicator();
      return;
    }
    var targetVeId = el.getAttribute("data-ve-id") || "";
    if (draggingVeId && targetVeId === draggingVeId) {
      hideDropIndicator();
      return;
    }

    var rect = el.getBoundingClientRect();
    var relY = e.clientY - rect.top;
    var tag = el.tagName.toLowerCase();
    var canDropInside = Boolean(CONTAINER_TAGS[tag]);
    var pos = "after";

    if (canDropInside && rect.height >= 28) {
      if (relY < rect.height * 0.25) pos = "before";
      else if (relY > rect.height * 0.75) pos = "after";
      else pos = "inside";
    } else {
      pos = relY < rect.height * 0.5 ? "before" : "after";
    }

    lastDrop = { targetVeId: targetVeId, position: pos };
    dropIndicator.style.display = "block";
    if (pos === "inside") {
      dropIndicator.className = "box";
      dropIndicator.style.left = rect.left + "px";
      dropIndicator.style.top = rect.top + "px";
      dropIndicator.style.width = rect.width + "px";
      dropIndicator.style.height = rect.height + "px";
    } else {
      dropIndicator.className = "line";
      dropIndicator.style.left = rect.left + "px";
      dropIndicator.style.width = Math.max(rect.width, 20) + "px";
      dropIndicator.style.height = "3px";
      dropIndicator.style.top = (pos === "before" ? rect.top - 1 : rect.bottom - 2) + "px";
    }
  }, true);

  document.addEventListener("drop", function (e) {
    if (isPreviewClean()) return;
    var blockHtml = e.dataTransfer ? e.dataTransfer.getData("application/x-vi-block") : "";
    var moveVeId = (e.dataTransfer ? e.dataTransfer.getData("application/x-vi-move") : "") || draggingVeId;
    var dropTarget = lastDrop;
    hideDropIndicator();
    draggingVeId = "";

    if (!blockHtml && !moveVeId) return;
    e.preventDefault();
    e.stopPropagation();

    if (blockHtml) {
      post("drop-block", {
        blockHtml: blockHtml,
        targetVeId: dropTarget ? dropTarget.targetVeId : "",
        position: dropTarget ? dropTarget.position : "inside",
        scrollY: window.scrollY || 0
      });
    } else if (moveVeId && dropTarget) {
      post("drop-move", {
        sourceVeId: moveVeId,
        targetVeId: dropTarget.targetVeId,
        position: dropTarget.position,
        scrollY: window.scrollY || 0
      });
    }
  }, true);

  document.addEventListener("dragend", function () {
    draggingVeId = "";
    hideDropIndicator();
  });

  window.addEventListener("scroll", updateSelectedOverlay, true);
  window.addEventListener("resize", updateSelectedOverlay);

  window.addEventListener("message", function (e) {
    var msg = e.data;
    if (!msg || msg.source !== "vi-parent") return;
    var payload = msg.payload || {};

    if (msg.type === "set-outlines") {
      document.documentElement.setAttribute("data-ve-outlines", payload.enabled ? "1" : "0");
    } else if (msg.type === "set-preview") {
      document.documentElement.setAttribute("data-ve-preview-clean", payload.enabled ? "1" : "0");
      hoverBox.style.display = "none";
      updateSelectedOverlay();
    } else if (msg.type === "select-ve") {
      var target = payload.veId ? document.querySelector('[data-ve-id="' + CSS.escape(payload.veId) + '"]') : null;
      if (target) {
        if (payload.scrollIntoView) {
          target.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        selectElement(target, true);
      } else {
        selectElement(null, false);
      }
    } else if (msg.type === "patch-style") {
      var matches = document.querySelectorAll('[data-ve-id="' + CSS.escape(payload.veId) + '"]');
      matches.forEach(function (node) {
        if (payload.value) node.style.setProperty(payload.prop, payload.value);
        else node.style.removeProperty(payload.prop);
      });
      if (selectedEl && selectedVeId === payload.veId) {
        updateSelectedOverlay();
        post("select", buildSnapshot(selectedEl));
      }
    } else if (msg.type === "patch-styles") {
      var styleMatches = document.querySelectorAll('[data-ve-id="' + CSS.escape(payload.veId) + '"]');
      var updates = payload.updates || {};
      styleMatches.forEach(function (node) {
        Object.keys(updates).forEach(function (prop) {
          var value = updates[prop];
          if (value) node.style.setProperty(prop, value);
          else node.style.removeProperty(prop);
        });
      });
      if (selectedEl && selectedVeId === payload.veId) {
        updateSelectedOverlay();
        post("select", buildSnapshot(selectedEl));
      }
    } else if (msg.type === "patch-text") {
      var tMatches = document.querySelectorAll('[data-ve-id="' + CSS.escape(payload.veId) + '"]');
      tMatches.forEach(function (node) {
        if (node.children.length === 0) {
          node.textContent = payload.text;
        } else {
          var firstTxt = null;
          for (var i = 0; i < node.childNodes.length; i++) {
            var ch = node.childNodes[i];
            if (ch.nodeType === 3 && ch.textContent && ch.textContent.trim()) {
              if (!firstTxt) firstTxt = ch;
              else ch.textContent = "";
            }
          }
          if (firstTxt) firstTxt.textContent = payload.text;
          else node.insertBefore(document.createTextNode(payload.text), node.firstChild);
        }
      });
      if (selectedEl && selectedVeId === payload.veId) {
        updateSelectedOverlay();
      }
    } else if (msg.type === "patch-attr") {
      var aMatches = document.querySelectorAll('[data-ve-id="' + CSS.escape(payload.veId) + '"]');
      aMatches.forEach(function (node) {
        if (payload.value) node.setAttribute(payload.attr, payload.value);
        else node.removeAttribute(payload.attr);
      });
      if (selectedEl && selectedVeId === payload.veId) {
        updateSelectedOverlay();
      }
    } else if (msg.type === "restore-state") {
      if (typeof payload.scrollY === "number") {
        window.scrollTo(0, payload.scrollY);
      }
      if (payload.veId) {
        var rMatches = document.querySelectorAll('[data-ve-id="' + CSS.escape(payload.veId) + '"]');
        var targetIdx = typeof payload.matchIndex === "number" && payload.matchIndex >= 0 ? payload.matchIndex : 0;
        var found = rMatches[targetIdx] || rMatches[0];
        if (found) selectElement(found, true);
      }
    } else if (msg.type === "load-font") {
      var fontFamily = String(payload.family || "").trim().toLowerCase();
      var fontUrl = String(payload.url || "").trim();
      if (fontFamily && fontUrl.indexOf("https://fonts.googleapis.com/") === 0 && document.head) {
        var existingFontLink = document.head.querySelector('link[data-vi-font="' + CSS.escape(fontFamily) + '"]');
        if (!existingFontLink) {
          var fontLink = document.createElement("link");
          fontLink.rel = "stylesheet";
          fontLink.href = fontUrl;
          fontLink.setAttribute("data-vi-font", fontFamily);
          document.head.appendChild(fontLink);
        }
      }
    }
  });

  window.addEventListener("keydown", function (e) {
    if (editingEl) return;
    var t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) {
      return;
    }
    var ctrl = e.ctrlKey || e.metaKey;
    var key = (e.key || "").toLowerCase();
    var action = "";
    if (ctrl && key === "z") {
      action = e.shiftKey ? "redo" : "undo";
    } else if (ctrl && key === "y") {
      action = "redo";
    } else if (ctrl && key === "d") {
      action = "duplicate";
    } else if (ctrl && key === "c") {
      action = "copy";
    } else if (ctrl && key === "v") {
      action = "paste";
    } else if (ctrl && key === "g") {
      action = "wrap-group";
    } else if (!ctrl && !e.altKey && (e.key === "Delete" || e.key === "Backspace")) {
      action = "delete";
    } else if (!ctrl && !e.altKey && e.key === "Escape") {
      action = "select-parent";
    } else if (!ctrl && !e.altKey && !e.shiftKey && key === "v") {
      action = "tool-select";
    } else if (!ctrl && !e.altKey && !e.shiftKey && key === "h") {
      action = "tool-hand";
    }
    if (action) {
      e.preventDefault();
      post("shortcut", { action: action, veId: selectedVeId, scrollY: window.scrollY || 0 });
    }
  });

  window.addEventListener("wheel", function (e) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      post("wheel-zoom", { deltaY: e.deltaY });
    }
  }, { passive: false });

  function notifyHeight() {
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    post("ready", { height: h });
  }

  if (document.readyState === "complete") {
    notifyHeight();
    setTimeout(notifyHeight, 150);
    setTimeout(notifyHeight, 450);
  } else {
    window.addEventListener("load", function () {
      notifyHeight();
      setTimeout(notifyHeight, 150);
      setTimeout(notifyHeight, 450);
    });
  }
})();
`;
