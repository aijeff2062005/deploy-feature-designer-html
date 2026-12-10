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

.ve-resize-handle {
  position: absolute;
  pointer-events: auto;
  background: #ffffff;
  border: 1.5px solid #4f46e5;
  box-sizing: border-box;
  z-index: 2;
}

.ve-resize-handle[data-ve-resize="e"] {
  width: 6px;
  height: 18px;
  border-radius: 999px;
  right: -4px;
  top: 50%;
  transform: translateY(-50%);
  cursor: ew-resize;
}

.ve-resize-handle[data-ve-resize="s"] {
  width: 18px;
  height: 6px;
  border-radius: 999px;
  bottom: -4px;
  left: 50%;
  transform: translateX(-50%);
  cursor: ns-resize;
}

.ve-resize-handle[data-ve-resize="se"] {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  right: -5px;
  bottom: -5px;
  cursor: nwse-resize;
}

#ve-size-badge {
  position: absolute;
  bottom: -24px;
  right: 0;
  display: none;
  padding: 2px 6px;
  border-radius: 4px;
  background: #4f46e5;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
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
  var resizing = null;
  var justResized = false;

  var overlayRoot = document.createElement("div");
  overlayRoot.id = "ve-overlay-root";
  overlayRoot.innerHTML =
    '<div id="ve-hover-box"></div>' +
    '<div id="ve-select-box">' +
      '<span id="ve-select-tag"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="e" title="Kéo đổi chiều rộng"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="s" title="Kéo đổi chiều cao"></span>' +
      '<span class="ve-resize-handle" data-ve-resize="se" title="Kéo đổi rộng & cao"></span>' +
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
      lucideIcon: el.getAttribute("data-lucide") || "",
      dataGoto: el.getAttribute("data-goto") || "",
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
    clearMeasureGuides();
    updateSelectedOverlay();
    if (notify && selectedEl) {
      post("select", buildSnapshot(selectedEl));
    }
  }

  overlayRoot.addEventListener("mousedown", function (e) {
    if (isPreviewClean() || !selectedEl || !selectedVeId) return;
    var handle = e.target && e.target.closest ? e.target.closest(".ve-resize-handle") : null;
    if (!handle) return;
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
  }, true);

  document.addEventListener("mousemove", function (e) {
    if (resizing && selectedEl) {
      var dx = e.clientX - resizing.startX;
      var dy = e.clientY - resizing.startY;
      var nextW = Math.round(resizing.startW);
      var nextH = Math.round(resizing.startH);
      if (resizing.axis.indexOf("e") !== -1) {
        nextW = Math.max(16, Math.round(resizing.startW + dx));
        resizing.width = nextW + "px";
        selectedEl.style.width = resizing.width;
      }
      if (resizing.axis.indexOf("s") !== -1) {
        nextH = Math.max(16, Math.round(resizing.startH + dy));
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
    if (!resizing || !selectedEl) return;
    var finished = resizing;
    resizing = null;
    justResized = true;
    setTimeout(function () { justResized = false; }, 0);
    if (sizeBadge) sizeBadge.style.display = "none";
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
    if (isPreviewClean() || resizing) {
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
