export const BRIDGE_STYLE_CSS = `
*::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
* { scrollbar-width: none !important; -ms-overflow-style: none !important; }

html[data-ve-outlines="1"]:not([data-ve-preview-clean="1"]) [data-ve-id] {
  outline: 1px dashed rgba(99, 102, 241, 0.32) !important;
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
  border: 1.5px dashed #6366f1;
  background: rgba(99, 102, 241, 0.04);
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 3px;
}

#ve-select-box {
  position: fixed;
  display: none;
  border: 2px solid #4f46e5;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 3px;
}

.ve-transform-handle {
  position: absolute;
  width: 9px;
  height: 9px;
  padding: 0;
  border: 1px solid #4f46e5;
  border-radius: 2px;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, .25);
  pointer-events: auto;
  touch-action: none;
  z-index: 2147483646;
}
.ve-transform-handle[data-handle="nw"] { left: -5px; top: -5px; cursor: nwse-resize; }
.ve-transform-handle[data-handle="n"] { left: calc(50% - 4px); top: -5px; cursor: ns-resize; }
.ve-transform-handle[data-handle="ne"] { right: -5px; top: -5px; cursor: nesw-resize; }
.ve-transform-handle[data-handle="e"] { right: -5px; top: calc(50% - 4px); cursor: ew-resize; }
.ve-transform-handle[data-handle="se"] { right: -5px; bottom: -5px; cursor: nwse-resize; }
.ve-transform-handle[data-handle="s"] { left: calc(50% - 4px); bottom: -5px; cursor: ns-resize; }
.ve-transform-handle[data-handle="sw"] { left: -5px; bottom: -5px; cursor: nesw-resize; }
.ve-transform-handle[data-handle="w"] { left: -5px; top: calc(50% - 4px); cursor: ew-resize; }
.ve-transform-handle[data-handle="rotate"] {
  right: -25px; bottom: -25px; width: 20px; height: 20px;
  appearance: none; border: 0; border-radius: 0; background: transparent; box-shadow: none;
  cursor: none !important;
  opacity: 0; color: transparent; font-size: 0;
}
#ve-rotate-cursor {
  position: fixed; display: none; width: 38px; height: 38px;
  pointer-events: none; z-index: 2147483647; transform: translate(-8px, -8px);
  filter: drop-shadow(0 1px 1px rgba(0, 0, 0, .45));
}
#ve-select-box:after {
  position: absolute; content: ""; right: -16px; bottom: -16px; width: 14px; height: 14px;
  border-right: 1px solid #4f46e5; border-bottom: 1px solid #4f46e5; pointer-events: none;
}

#ve-select-tag {
  position: absolute;
  top: -21px;
  left: -2px;
  height: 19px;
  padding: 0 7px;
  border-radius: 4px 4px 0 0;
  background: #4f46e5;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 19px;
  letter-spacing: 0.02em;
  white-space: nowrap;
  pointer-events: none;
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
  background: rgba(99, 102, 241, 0.35);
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
  background: #4f46e5;
  border-radius: 999px;
  box-shadow: 0 0 0 2px rgba(79, 70, 229, 0.25);
}

#ve-drop-indicator.box {
  border: 2px dashed #4f46e5;
  background: rgba(79, 70, 229, 0.12);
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

  var overlayRoot = document.createElement("div");
  overlayRoot.id = "ve-overlay-root";
  overlayRoot.innerHTML =
    '<div id="ve-hover-box"></div>' +
    '<div id="ve-rotate-cursor" aria-hidden="true">' +
    '<svg width="38" height="38" viewBox="0 0 34 34" fill="none" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M8 25C7 17 14 9 24 9M14 23L8 25L9 18M18 8L24 9L22 16" stroke="white" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M8 25C7 17 14 9 24 9M14 23L8 25L9 18M18 8L24 9L22 16" stroke="#18181B" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>' +
    '</div>' +
    '<div id="ve-select-box"><span id="ve-select-tag"></span>' +
      '<button type="button" class="ve-transform-handle" data-handle="nw" aria-label="Resize top left"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="n" aria-label="Resize top"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="ne" aria-label="Resize top right"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="e" aria-label="Resize right"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="se" aria-label="Resize bottom right"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="s" aria-label="Resize bottom"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="sw" aria-label="Resize bottom left"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="w" aria-label="Resize left"></button>' +
      '<button type="button" class="ve-transform-handle" data-handle="rotate" aria-label="Rotate" title="Rê và kéo để xoay"></button>' +
    '</div>' +
    '<div id="ve-quick-bar">' +
      '<button type="button" data-ve-action="drag" draggable="true" title="Kéo để di chuyển">⠿</button>' +
      '<button type="button" data-ve-action="up" title="Đưa lên">↑</button>' +
      '<button type="button" data-ve-action="down" title="Đưa xuống">↓</button>' +
      '<button type="button" data-ve-action="duplicate" title="Nhân bản">⧉</button>' +
      '<button type="button" data-ve-action="delete" title="Xóa">✕</button>' +
    '</div>' +
    '<div id="ve-drop-indicator"></div>';
  document.body.appendChild(overlayRoot);

  var hoverBox = document.getElementById("ve-hover-box");
  var rotateCursor = document.getElementById("ve-rotate-cursor");
  var selectBox = document.getElementById("ve-select-box");
  var selectTag = document.getElementById("ve-select-tag");
  var quickBar = document.getElementById("ve-quick-bar");
  var dropIndicator = document.getElementById("ve-drop-indicator");

  function isPreviewClean() {
    return document.documentElement.getAttribute("data-ve-preview-clean") === "1";
  }

  function updateRotateCursor(event) {
    var handle = event.target && event.target.closest && event.target.closest('.ve-transform-handle[data-handle="rotate"]');
    if (!handle || isPreviewClean()) {
      rotateCursor.style.display = "none";
      return;
    }
    rotateCursor.style.display = "block";
    rotateCursor.style.left = event.clientX + "px";
    rotateCursor.style.top = event.clientY + "px";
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
      rotateCursor.style.display = "none";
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
      selectTag.style.top = "-21px";
      selectTag.style.borderRadius = "4px 4px 0 0";
    }

    quickBar.style.display = "inline-flex";
    var barW = quickBar.offsetWidth || 132;
    var left = Math.min(Math.max(4, rect.right - barW), window.innerWidth - barW - 4);
    var top = rect.top >= 34 ? rect.top - 30 : Math.min(rect.bottom + 4, window.innerHeight - 32);
    quickBar.style.left = left + "px";
    quickBar.style.top = Math.max(4, top) + "px";
  }

  function beginTransform(event) {
    var handle = event.target && event.target.closest && event.target.closest(".ve-transform-handle");
    if (!handle || !selectedEl || isPreviewClean()) return;
    event.preventDefault();
    event.stopPropagation();
    var kind = handle.getAttribute("data-handle") || "";
    var computed = window.getComputedStyle(selectedEl);
    var startWidth = selectedEl.offsetWidth || parseFloat(computed.width) || 1;
    var startHeight = selectedEl.offsetHeight || parseFloat(computed.height) || 1;
    var startRotate = parseFloat(computed.rotate);
    if (!Number.isFinite(startRotate)) startRotate = 0;
    var startBox = selectedEl.getBoundingClientRect();
    var centerX = startBox.left + startBox.width / 2;
    var centerY = startBox.top + startBox.height / 2;
    var startPointerAngle = Math.atan2(event.clientY - centerY, event.clientX - centerX);
    var baseX = startBox.left;
    var baseY = startBox.top;
    try {
      var saved = JSON.parse(selectedEl.getAttribute("data-openpencil-node") || "{}");
      if (Number.isFinite(saved.x)) baseX = saved.x;
      if (Number.isFinite(saved.y)) baseY = saved.y;
      if (Number.isFinite(saved.rotation)) startRotate = -saved.rotation;
    } catch (_) {}
    var startCssWidth = selectedEl.style.width;
    var startCssHeight = selectedEl.style.height;
    var startCssBoxSizing = selectedEl.style.boxSizing;
    var startCssRotate = selectedEl.style.rotate;
    var radians = startRotate * Math.PI / 180;
    var active = true;
    if (typeof handle.setPointerCapture === "function") handle.setPointerCapture(event.pointerId);

    function rotationAt(x, y) {
      var delta = Math.atan2(y - centerY, x - centerX) - startPointerAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      return startRotate + delta * 180 / Math.PI;
    }

    function finish(commit) {
      if (!active) return;
      active = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (!commit) {
        selectedEl.style.width = startCssWidth;
        selectedEl.style.height = startCssHeight;
        selectedEl.style.boxSizing = startCssBoxSizing;
        selectedEl.style.rotate = startCssRotate;
        if (kind === "rotate") post("cancel-transform", { veId: selectedVeId });
        updateSelectedOverlay();
        return;
      }
      var values = {};
      if (kind === "rotate") {
        values.rotation = -rotationAt(lastX, lastY);
      } else {
        var dx = lastX - event.clientX;
        var dy = lastY - event.clientY;
        var localX = dx * Math.cos(radians) + dy * Math.sin(radians);
        var localY = -dx * Math.sin(radians) + dy * Math.cos(radians);
        var west = kind.indexOf("w") !== -1;
        var east = kind.indexOf("e") !== -1;
        var north = kind.indexOf("n") !== -1;
        var south = kind.indexOf("s") !== -1;
        var deltaW = west ? -localX : (east ? localX : 0);
        var deltaH = north ? -localY : (south ? localY : 0);
        values.width = Math.max(1, startWidth + deltaW);
        values.height = Math.max(1, startHeight + deltaH);
        if (west) values.x = baseX - deltaW;
        if (north) values.y = baseY - deltaH;
      }
      post("transform", { veId: selectedVeId, values: values, scrollY: window.scrollY || 0 });
    }

    var lastX = event.clientX;
    var lastY = event.clientY;
    function move(ev) {
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (kind === "rotate") updateRotateCursor(ev);
      if (kind === "rotate") {
        var next = rotationAt(lastX, lastY);
        selectedEl.style.rotate = next + "deg";
        post("preview-transform", { veId: selectedVeId, values: { rotation: -next } });
      } else {
        var dx = lastX - event.clientX;
        var dy = lastY - event.clientY;
        var localX = dx * Math.cos(radians) + dy * Math.sin(radians);
        var localY = -dx * Math.sin(radians) + dy * Math.cos(radians);
        var west = kind.indexOf("w") !== -1;
        var east = kind.indexOf("e") !== -1;
        var north = kind.indexOf("n") !== -1;
        var south = kind.indexOf("s") !== -1;
        var deltaW = west ? -localX : (east ? localX : 0);
        var deltaH = north ? -localY : (south ? localY : 0);
        selectedEl.style.boxSizing = "border-box";
        selectedEl.style.width = Math.max(1, startWidth + deltaW) + "px";
        selectedEl.style.height = Math.max(1, startHeight + deltaH) + "px";
      }
      updateSelectedOverlay();
    }
    function up() { finish(true); }
    function cancel() { finish(false); }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("pointercancel", cancel, { once: true });
  }

  selectBox.addEventListener("pointerdown", beginTransform, true);

  // Move a selected element directly on the canvas with a normal pointer drag.
  // The older HTML drag-and-drop flow only reordered siblings and did not move
  // the selected element freely, which made the canvas feel unlike a design tool.
  document.addEventListener("pointerdown", function (event) {
    if (event.button !== 0 || !selectedEl || isPreviewClean() || overlayRoot.contains(event.target)) return;
    var hitEl = resolveVeElement(event.target);
    var el = selectedEl;
    if (!hitEl || (hitEl !== el && !el.contains(hitEl))) return;
    var veId = selectedVeId;
    var startX = event.clientX;
    var startY = event.clientY;
    var moved = false;
    var startTranslate = el.style.translate;
    var translateParts = startTranslate && startTranslate !== "none" ? startTranslate.split(/\s+/) : [];
    var baseTranslateX = parseFloat(translateParts[0]) || 0;
    var baseTranslateY = parseFloat(translateParts[1]) || 0;
    event.preventDefault();
    if (typeof event.target.setPointerCapture === "function") event.target.setPointerCapture(event.pointerId);

    function cleanup() {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      draggingVeId = "";
    }
    function restore() {
      el.style.translate = startTranslate;
      updateSelectedOverlay();
    }
    function move(ev) {
      var dx = ev.clientX - startX;
      var dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      draggingVeId = veId;
      el.style.translate = (baseTranslateX + dx) + "px " + (baseTranslateY + dy) + "px";
      updateSelectedOverlay();
    }
    function up(ev) {
      cleanup();
      if (!moved) {
        if (hitEl !== el) selectElement(hitEl, true);
        return;
      }
      var dx = ev.clientX - startX;
      var dy = ev.clientY - startY;
      post("transform", { veId: veId, values: { deltaX: dx, deltaY: dy }, scrollY: window.scrollY || 0 });
    }
    function cancel() {
      cleanup();
      if (moved) restore();
    }
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
  }, true);

  function buildSnapshot(el) {
    var cs = window.getComputedStyle(el);
    var inlineStyles = {};
    for (var i = 0; i < el.style.length; i++) {
      var prop = el.style[i];
      inlineStyles[prop] = el.style.getPropertyValue(prop);
    }
    var computedStyles = {
      display: cs.display,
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
      color: cs.color,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      lineHeight: cs.lineHeight,
      textAlign: cs.textAlign,
      backgroundColor: cs.backgroundColor,
      borderRadius: cs.borderRadius,
      borderWidth: cs.borderTopWidth,
      borderColor: cs.borderTopColor,
      borderStyle: cs.borderTopStyle,
      opacity: cs.opacity,
      boxShadow: cs.boxShadow
    };
    var hasTextNode = false;
    for (var j = 0; j < el.childNodes.length; j++) {
      if (el.childNodes[j].nodeType === 3 && el.childNodes[j].textContent.trim()) {
        hasTextNode = true;
        break;
      }
    }
    return {
      veId: el.getAttribute("data-ve-id") || "",
      tag: el.tagName.toLowerCase(),
      idAttr: el.getAttribute("id") || "",
      className: typeof el.className === "string" ? el.className : "",
      directText: directTextOf(el),
      hasOnlyText: el.children.length === 0 || hasTextNode,
      placeholder: el.getAttribute("placeholder") || "",
      href: el.getAttribute("href") || "",
      src: el.getAttribute("src") || "",
      alt: el.getAttribute("alt") || "",
      hidden: el.hasAttribute("hidden") || el.style.display === "none",
      inlineStyles: inlineStyles,
      computedStyles: computedStyles,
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
    updateSelectedOverlay();
    if (notify && selectedEl) {
      post("select", buildSnapshot(selectedEl));
    }
  }

  document.addEventListener("mousemove", function (e) {
    updateRotateCursor(e);
    if (isPreviewClean() || editingEl || draggingVeId) {
      hoverBox.style.display = "none";
      return;
    }
    var el = resolveVeElement(e.target);
    if (!el || el === selectedEl) {
      hoverBox.style.display = "none";
      return;
    }
    positionBox(hoverBox, el.getBoundingClientRect());
  }, true);

  document.addEventListener("mouseleave", function () {
    hoverBox.style.display = "none";
    rotateCursor.style.display = "none";
  });

  window.addEventListener("click", function (e) {
    if (isPreviewClean()) return;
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
    if (isPreviewClean()) return;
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
      rotateCursor.style.display = "none";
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
        var found = document.querySelector('[data-ve-id="' + CSS.escape(payload.veId) + '"]');
        if (found) selectElement(found, true);
      }
    }
  });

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
