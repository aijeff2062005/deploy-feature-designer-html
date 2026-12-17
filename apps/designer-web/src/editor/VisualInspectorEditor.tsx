import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    AlertTriangle,
    AlignCenter,
    AlignCenterHorizontal,
    AlignCenterVertical,
    AlignEndHorizontal,
    AlignEndVertical,
    AlignLeft,
    AlignRight,
    AlignStartHorizontal,
    AlignStartVertical,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    Box,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Copy,
    Eye,
    EyeOff,
    FlipHorizontal2,
    FlipVertical2,
    FormInput,
    GitCompareArrows,
    Group,
    Hand,
    Image,
    Layers,
    LayoutGrid,
    Link2,
    Lock,
    Minus,
    MoreHorizontal,
    MousePointer2,
    PanelLeft,
    Play,
    Plus,
    Redo2,
    Repeat,
    RotateCcw,
    RotateCw,
    Save,
    Search,
    Settings2,
    ShieldCheck,
    Sparkles,
    SquareDashedMousePointer,
    Trash2,
    Type,
    Undo2,
    Unlock,
    Upload,
    X,
} from "lucide-react";
import { api, type BaConstraintsResponse, type BaViolation } from "../api";
import type { Screen } from "../types";
import { BRIDGE_SCRIPT_JS, BRIDGE_STYLE_CSS } from "./iframeBridge";
import { getFrameAlignmentCoordinate, getPositionCoordinateStyleUpdates } from "./positionGeometry";
import {
    FONT_CATALOG,
    buildGoogleFontUrl,
    ensureDocumentFontsLoaded,
    extractProjectFonts,
    formatFontFamilyCss,
    type FontCategory,
    type FontEntry,
} from "./fontCatalog";
import {
    LUCIDE_ICON_CATALOG,
    VISUAL_BLOCKS,
    buildBreadcrumb,
    buildLayerTree,
    buildLockedMap,
    cloneSourceState,
    composePreviewDocument,
    deleteElement,
    duplicateElement,
    extractThemeTokens,
    getElementCleanHtml,
    getElementDetails,
    getParentVeId,
    insertBlock,
    moveElement,
    moveElementStep,
    parseSourceHtml,
    serializeCleanHtml,
    serializeWithVeIds,
    setElementAttr,
    setElementStyle,
    setElementText,
    wrapElementInContainer,
    type DropPosition,
    type ElementSelectionPayload,
    type ExtractedThemeTokens,
    type LayerKind,
    type LayerNode,
    type PositionReferencePayload,
    type SourceDocumentState,
    type ThemeToken,
} from "./visualDomEngine";
import "./visual-inspector.css";

interface Props {
    sessionId: string;
    screen: Screen;
    screens?: Screen[];
    documentHtml?: string;
    onSelectScreen?: (screenId: string) => void;
    onSaved: (saved: Screen) => void;
    onClose: () => void;
}

const MAX_UNDO_HISTORY = 40;
const MOBILE_BASE_HEIGHT = 844;
const INITIAL_SCREEN_VERSION = 1;
const MIN_FIT_SCALE_SINGLE = 0.45;
const MIN_FIT_SCALE_COMPARE = 0.35;
const COMPARE_COL_GAP = 18;
const COMPARE_COL_HEADER_HEIGHT = 36;
const DOCK_RESERVED_HEIGHT = 60;
const MIN_ZOOM_PERCENT = 35;
const MAX_ZOOM_PERCENT = 200;
const ZOOM_STEP_PERCENT = 10;
const DEFAULT_LEFT_PANEL_WIDTH = 248;
const MIN_LEFT_PANEL_WIDTH = 200;
const MAX_LEFT_PANEL_WIDTH = 360;
const DEFAULT_RIGHT_PANEL_WIDTH = 312;
const MIN_RIGHT_PANEL_WIDTH = 284;
const MAX_RIGHT_PANEL_WIDTH = 440;
const ZOOM_PRESETS = [50, 75, 85, 100, 125, 150] as const;
const ALIGN_STEPS = ["flex-start", "center", "flex-end"] as const;
const BORDER_SIDES = [
    { id: "all", label: "Tất cả" },
    { id: "top", label: "Trên" },
    { id: "right", label: "Phải" },
    { id: "bottom", label: "Dưới" },
    { id: "left", label: "Trái" },
] as const;
const SHADOW_PRESETS = [
    { label: "Nhẹ (SM)", value: "0 1px 2px rgba(0,0,0,0.08)" },
    { label: "Vừa (MD)", value: "0 4px 12px rgba(0,0,0,0.12)" },
    { label: "Nổi (LG)", value: "0 12px 28px rgba(0,0,0,0.18)" },
    { label: "Đổ bóng trong (Inner)", value: "inset 0 2px 6px rgba(0,0,0,0.12)" },
] as const;
const BLUR_PRESETS = [
    { label: "Nhẹ (4px)", value: "blur(4px)" },
    { label: "Vừa (8px)", value: "blur(8px)" },
    { label: "Mạnh (16px)", value: "blur(16px)" },
] as const;
const IMAGE_FILL_MIME_BY_EXT: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
};
const IMAGE_FILL_ACCEPTED_MIMES = new Set<string>(Object.values(IMAGE_FILL_MIME_BY_EXT));
const IMAGE_FILL_ACCEPT = [
    ...Array.from(IMAGE_FILL_ACCEPTED_MIMES),
    ...Object.keys(IMAGE_FILL_MIME_BY_EXT),
].join(",");

/** Resolve a supported Image Fill MIME type from File.type or filename extension. */
function resolveImageFillMime(file: File): string | null {
    const mime = file.type.toLowerCase();
    if (IMAGE_FILL_ACCEPTED_MIMES.has(mime)) return mime;
    const dotIndex = file.name.lastIndexOf(".");
    if (dotIndex < 0) return null;
    const ext = file.name.slice(dotIndex).toLowerCase();
    return IMAGE_FILL_MIME_BY_EXT[ext] ?? null;
}

/** Ensure a FileReader data URL carries an explicit image MIME type when the OS omitted it. */
function normalizeImageDataUrl(dataUrl: string, mime: string): string {
    if (dataUrl.startsWith("data:image/")) return dataUrl;
    return dataUrl.replace(/^data:[^;]*;/, `data:${mime};`);
}
const NO_SCROLL_STYLE_TAG =
    "<style>*::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}*{scrollbar-width:none!important;-ms-overflow-style:none!important}</style>";

function injectNoScrollStyle(doc: string): string {
    return doc.includes("</head>") ? doc.replace("</head>", `${NO_SCROLL_STYLE_TAG}</head>`) : NO_SCROLL_STYLE_TAG + doc;
}

function filterLayerTree(nodes: LayerNode[], query: string): LayerNode[] {
    const q = query.trim().toLowerCase();
    if (!q) return nodes;
    const out: LayerNode[] = [];
    for (const node of nodes) {
        const filteredChildren = filterLayerTree(node.children, q);
        const matchesSelf = node.label.toLowerCase().includes(q) || node.tag.toLowerCase().includes(q);
        if (matchesSelf || filteredChildren.length > 0) {
            out.push({ ...node, children: filteredChildren });
        }
    }
    return out;
}

function LayerKindIcon({ kind }: { kind: LayerKind }) {
    switch (kind) {
        case "text":
            return <Type size={11} className="vi-layer-kind" />;
        case "button":
            return <MousePointer2 size={11} className="vi-layer-kind" />;
        case "image":
            return <Image size={11} className="vi-layer-kind" />;
        case "input":
            return <FormInput size={11} className="vi-layer-kind" />;
        case "loop":
            return <Repeat size={11} className="vi-layer-kind" />;
        default:
            return <Box size={11} className="vi-layer-kind" />;
    }
}

function cssColorToHex(color: string | undefined): string {
    if (!color) return "#000000";
    const trimmed = color.trim();
    if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
        const [, r, g, b] = trimmed.split("");
        return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }
    const m = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return "#000000";
    const hex = [m[1], m[2], m[3]]
        .map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, "0"))
        .join("");
    return `#${hex}`;
}

function parseColorAndAlpha(
    raw: string | undefined,
    tokens: ThemeToken[],
): { hex6: string; displayText: string; alphaPct: number; isToken: boolean } {
    if (!raw || !raw.trim() || raw.trim() === "transparent" || raw.trim() === "rgba(0, 0, 0, 0)") {
        return { hex6: "#000000", displayText: "None", alphaPct: 0, isToken: false };
    }
    const trimmed = raw.trim();
    const varMatch = trimmed.match(/^var\(\s*(--color-[a-z0-9-]+)\s*\)$/i);
    if (varMatch) {
        const matched = tokens.find((t) => t.cssVar.toLowerCase() === varMatch[1].toLowerCase());
        const hex6 = matched ? cssColorToHex(matched.value) : "#000000";
        return {
            hex6,
            displayText: matched ? matched.name : varMatch[1].replace("--color-", ""),
            alphaPct: 100,
            isToken: true,
        };
    }
    const rgbaMatch = trimmed.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/i);
    if (rgbaMatch) {
        const hex6 = cssColorToHex(trimmed);
        const alphaPct = Math.max(0, Math.min(100, Math.round(parseFloat(rgbaMatch[4]) * 100)));
        return { hex6, displayText: hex6.slice(1).toUpperCase(), alphaPct, isToken: false };
    }
    const hex6 = cssColorToHex(trimmed);
    return { hex6, displayText: hex6.slice(1).toUpperCase(), alphaPct: 100, isToken: false };
}

function formatColorWithAlpha(hex6: string, alphaPct: number): string {
    const cleanHex = cssColorToHex(hex6);
    if (alphaPct >= 100) return cleanHex;
    if (alphaPct <= 0) return "transparent";
    const r = parseInt(cleanHex.slice(1, 3), 16);
    const g = parseInt(cleanHex.slice(3, 5), 16);
    const b = parseInt(cleanHex.slice(5, 7), 16);
    const a = Number((alphaPct / 100).toFixed(2));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function parseTransformProps(transformStr: string | undefined, individualRotate: boolean): {
    rotateDeg: number;
    flipX: boolean;
    flipY: boolean;
    operations: string[];
    canEdit: boolean;
} {
    if (!transformStr || transformStr === "none") {
        return { rotateDeg: 0, flipX: false, flipY: false, operations: [], canEdit: !individualRotate };
    }
    const parts = transformStr.match(/[a-zA-Z][a-zA-Z0-9]*\([^)]*\)/g) || [];
    const rotation = parts.find((part) => /^rotate\(/i.test(part));
    const scaleX = parts.find((part) => /^scaleX\(/i.test(part));
    const scaleY = parts.find((part) => /^scaleY\(/i.test(part));
    const rotationValue = rotation?.match(/^rotate\(\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(deg|rad|grad|turn)\s*\)$/i);
    const rawRotation = rotationValue ? Number.parseFloat(rotationValue[1]) : 0;
    const rotationUnit = rotationValue?.[2].toLowerCase();
    const rotateDeg = rotationUnit === "rad"
        ? (rawRotation * 180) / Math.PI
        : rotationUnit === "grad"
            ? rawRotation * 0.9
            : rotationUnit === "turn"
                ? rawRotation * 360
                : rawRotation;
    const flipX = Boolean(scaleX && /-1/.test(scaleX));
    const flipY = Boolean(scaleY && /-1/.test(scaleY));
    const opaqueMatrixOnly = /^(matrix|matrix3d)\(/i.test(transformStr.trim()) && !rotation && !scaleX && !scaleY;
    const unsupportedTransform = parts.some((part) => {
        if (/^rotate(?:X|Y|Z|3d)\(/i.test(part)) return true;
        const scaleAxis = part.match(/^scale[XY]\(\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*\)$/i);
        if (/^scale[XY]\(/i.test(part) && !scaleAxis) return true;
        if (scaleAxis && Number(scaleAxis[1]) < 0 && Number(scaleAxis[1]) !== -1) return true;
        if (/^var\(/i.test(part)) return true;
        return false;
    });
    const hasAmbiguousOperations = Boolean(rotation && !rotationValue) ||
        parts.filter((part) => /^rotate\(/i.test(part)).length > 1 ||
        parts.filter((part) => /^scaleX\(/i.test(part)).length > 1 ||
        parts.filter((part) => /^scaleY\(/i.test(part)).length > 1;
    return {
        rotateDeg,
        flipX,
        flipY,
        operations: parts,
        canEdit: !opaqueMatrixOnly && !unsupportedTransform && !individualRotate && !hasAmbiguousOperations,
    };
}

function buildTransformValue(rotateDeg: number, flipX: boolean, flipY: boolean, operations: string[] = []): string {
    const parts: string[] = [];
    let rotationHandled = false;
    let flipXHandled = false;
    let flipYHandled = false;
    for (const operation of operations) {
        if (/^rotate\(/i.test(operation)) {
            if (!rotationHandled && rotateDeg !== 0) parts.push(`rotate(${rotateDeg}deg)`);
            rotationHandled = true;
        } else if (/^scaleX\(\s*-1\s*\)$/i.test(operation)) {
            if (!flipXHandled && flipX) parts.push("scaleX(-1)");
            flipXHandled = true;
        } else if (/^scaleY\(\s*-1\s*\)$/i.test(operation)) {
            if (!flipYHandled && flipY) parts.push("scaleY(-1)");
            flipYHandled = true;
        } else {
            parts.push(operation);
        }
    }
    if (!rotationHandled && rotateDeg !== 0) parts.push(`rotate(${rotateDeg}deg)`);
    if (!flipXHandled && flipX) parts.push("scaleX(-1)");
    if (!flipYHandled && flipY) parts.push("scaleY(-1)");
    return parts.join(" ");
}

function normalizePixelOffset(raw: string): string | null {
    return normalizeCssOffset("left", raw);
}

function normalizeCssOffset(property: "left" | "right" | "top" | "bottom", raw: string): string | null {
    const value = raw.trim();
    if (!value) return "";
    const simpleValue = value.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i);
    if (simpleValue) return `${Number(simpleValue[1])}px`;
    return CSS.supports(property, value) ? value : null;
}

function normalizeRotation(raw: string): string | null {
    const value = raw.trim().replace(/°|deg$/i, "").trim();
    if (!value) return "";
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value)) return null;
    return `${Number(value)}deg`;
}

function normalizeFrameCoordinate(raw: string): string | null {
    const value = raw.trim();
    if (!value) return "";
    const match = value.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i);
    return match ? `${Number(match[1])}px` : null;
}

function getScreenCoordinateStyleUpdates(
    selected: ElementSelectionPayload,
    prop: "left" | "top",
    rawCoordinate: string,
): Record<string, string> | null {
    const normalized = normalizeFrameCoordinate(rawCoordinate);
    if (!normalized) return null;
    const targetCoordinate = Number.parseFloat(normalized);
    const currentCoordinate = Number.parseFloat(prop === "left"
        ? selected.computedStyles.rectX || "0"
        : selected.computedStyles.rectY || "0");
    if (!Number.isFinite(targetCoordinate) || !Number.isFinite(currentCoordinate)) return null;
    const delta = Math.round((targetCoordinate - currentCoordinate) * 100) / 100;
    if (delta === 0) return null;

    const position = selected.inlineStyles.position || selected.computedStyles.position || "static";
    if (position === "static") return { position: "relative", [prop]: `${delta}px` };

    const currentOffset = selected.inlineStyles[prop] || selected.computedStyles[prop] || "";
    if (!currentOffset || currentOffset === "auto") return { [prop]: `${delta}px` };
    const simpleOffset = currentOffset.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i);
    if (simpleOffset) return { [prop]: `${Math.round((Number(simpleOffset[1]) + delta) * 100) / 100}px` };
    return { [prop]: `calc(${currentOffset} + ${delta}px)` };
}

type AlignmentMode = {
    kind: "frame" | "grid" | "flex-row" | "flex-column" | "block" | "unsupported";
    horizontal: boolean;
    vertical: boolean;
    description: string;
    reverseHorizontal?: boolean;
    reverseVertical?: boolean;
};

function getAlignmentMode(selected: ElementSelectionPayload): AlignmentMode {
    const position = selected.inlineStyles.position || selected.computedStyles.position || "static";
    if (position === "absolute" || position === "fixed") {
        const reference = selected.positionReference;
        const supported = Boolean(reference?.editable);
        return {
            kind: "frame",
            horizontal: supported,
            vertical: supported,
            description: reference ? `Theo khung ${reference.label}` : "Chưa xác định được khung tham chiếu",
        };
    }
    if (selected.computedStyles.parentWritingMode && selected.computedStyles.parentWritingMode !== "horizontal-tb") {
        return { kind: "unsupported", horizontal: false, vertical: false, description: "Writing mode của phần tử cha cần căn chỉnh CSS nâng cao" };
    }
    const parentDisplay = selected.computedStyles.parentDisplay || "";
    if (/^(grid|inline-grid)$/.test(parentDisplay)) {
        return { kind: "grid", horizontal: true, vertical: true, description: "Theo Grid của phần tử cha" };
    }
    if (/^(flex|inline-flex)$/.test(parentDisplay)) {
        const direction = selected.computedStyles.parentFlexDirection || "row";
        const kind = direction.startsWith("column") ? "flex-column" : "flex-row";
        const rowReversed = direction === "row-reverse";
        const rightToLeft = selected.computedStyles.parentDirection === "rtl";
        return {
            kind,
            horizontal: true,
            vertical: true,
            description: `Theo Flex ${direction} của phần tử cha`,
            reverseHorizontal: kind === "flex-row" ? rowReversed !== rightToLeft : rightToLeft,
            reverseVertical: kind === "flex-column" ? direction === "column-reverse" : false,
        };
    }
    if (/^(block|flow-root|list-item)$/.test(parentDisplay) && /^(block|flex|grid|flow-root|list-item)$/.test(selected.computedStyles.display || "")) {
        return { kind: "block", horizontal: true, vertical: false, description: "Theo lề ngang trong luồng bố cục" };
    }
    return { kind: "unsupported", horizontal: false, vertical: false, description: "Bố cục cha không hỗ trợ căn phần tử riêng lẻ" };
}

function alignmentIsActive(
    selected: ElementSelectionPayload,
    mode: AlignmentMode,
    axis: "horizontal" | "vertical",
    alignment: "start" | "center" | "end",
): boolean {
    const styles = selected.computedStyles;
    if (mode.kind === "frame" && selected.positionReference) {
        const reference = selected.positionReference;
        const actual = axis === "horizontal" ? reference.coordinateX : reference.coordinateY;
        const extent = axis === "horizontal" ? reference.width : reference.height;
        const elementSize = axis === "horizontal" ? reference.elementWidth : reference.elementHeight;
        const expected = alignment === "start" ? 0 : alignment === "center" ? (extent - elementSize) / 2 : extent - elementSize;
        return Math.abs(actual - expected) < 1;
    }
    const usesSelfAlignment =
        mode.kind === "grid" ||
        (mode.kind === "flex-row" && axis === "vertical") ||
        (mode.kind === "flex-column" && axis === "horizontal");
    if (usesSelfAlignment) {
        const propertyName = axis === "horizontal" && mode.kind === "grid" ? "justify-self" : "align-self";
        const property = selected.inlineStyles[propertyName] || (propertyName === "justify-self" ? styles.justifySelf : styles.alignSelf);
        const value = property === "auto" || property === "normal" ? "" : property;
        const reverseAxis = propertyName === "justify-self" ? false : axis === "horizontal" ? mode.reverseHorizontal : mode.reverseVertical;
        const effectiveAlignment = reverseAxis ? alignment === "start" ? "end" : alignment === "end" ? "start" : "center" : alignment;
        const expected = propertyName === "justify-self"
            ? effectiveAlignment === "start" ? ["left"] : effectiveAlignment === "center" ? ["center"] : ["right"]
            : effectiveAlignment === "start" ? ["start", "flex-start", "self-start"] : effectiveAlignment === "center" ? ["center"] : ["end", "flex-end", "self-end"];
        const parentValue = axis === "horizontal" ? styles.parentJustifyItems : styles.parentAlignItems;
        const expectedParent = propertyName === "justify-self"
            ? effectiveAlignment === "start" ? ["left", "start"] : effectiveAlignment === "center" ? ["center"] : ["right", "end"]
            : effectiveAlignment === "start" ? ["start", "flex-start", "self-start"] : effectiveAlignment === "center" ? ["center"] : ["end", "flex-end", "self-end"];
        return expected.includes(value || "") || (!value && expectedParent.includes(parentValue || ""));
    }
    const startProperty = axis === "horizontal" ? "margin-left" : "margin-top";
    const endProperty = axis === "horizontal" ? "margin-right" : "margin-bottom";
    const reverseAxis = axis === "horizontal" ? mode.reverseHorizontal : mode.reverseVertical;
    const effectiveAlignment = reverseAxis ? alignment === "start" ? "end" : alignment === "end" ? "start" : "center" : alignment;
    const startProp = selected.inlineStyles[startProperty] || (axis === "horizontal" ? styles.marginLeft : styles.marginTop);
    const endProp = selected.inlineStyles[endProperty] || (axis === "horizontal" ? styles.marginRight : styles.marginBottom);
    const startAuto = startProp === "auto";
    const endAuto = endProp === "auto";
    if (startAuto && endAuto) return effectiveAlignment === "center";
    if (!startAuto && endAuto) return effectiveAlignment === "start";
    if (startAuto && !endAuto) return effectiveAlignment === "end";
    return false;
}

function getFigmaElementLabel(sel: ElementSelectionPayload): string {
    if (sel.tag === "img") return "Image";
    if (sel.tag === "svg" || sel.lucideIcon || sel.tag === "i") return "Icon";
    if (sel.tag === "button") return "Button";
    if (sel.tag === "input" || sel.tag === "textarea" || sel.tag === "select") return "Input";
    if (sel.tag === "a") return "Link";
    if (sel.hasOnlyText && /^(h1|h2|h3|h4|h5|h6|p|span|label|strong|em|small)$/i.test(sel.tag)) return "Text";
    return "Frame";
}

function ScrubNumberInput({
    prefix,
    icon,
    value,
    placeholder,
    title,
    unit = "px",
    min,
    max,
    onChange,
    onScrubPreview,
    onScrubCancel,
    disabled = false,
    normalizeValue,
}: {
    prefix?: string;
    icon?: React.ReactNode;
    value: string;
    placeholder: string;
    title?: string;
    unit?: string;
    min?: number;
    max?: number;
    onChange: (next: string) => void;
    onScrubPreview?: (next: string) => void;
    onScrubCancel?: () => void;
    disabled?: boolean;
    normalizeValue?: (raw: string) => string | null;
}) {
    const [dragValue, setDragValue] = useState<string | null>(null);
    const [draftValue, setDraftValue] = useState<string | null>(null);
    const [invalidDraft, setInvalidDraft] = useState(false);
    const cancelOnBlurRef = useRef(false);
    const dragCleanupRef = useRef<((cancelPreview?: boolean) => void) | null>(null);

    const commitDraft = (raw: string) => {
        const normalized = normalizeValue ? normalizeValue(raw) : raw.trim();
        if (normalized === null) {
            setInvalidDraft(true);
            return false;
        }
        setInvalidDraft(false);
        setDraftValue(null);
        const currentNormalized = normalizeValue ? normalizeValue(value) : value.trim();
        if (normalized !== currentNormalized) onChange(normalized);
        return true;
    };

    useEffect(() => () => {
        dragCleanupRef.current?.(true);
        dragCleanupRef.current = null;
    }, []);

    const scrubSource = (value || placeholder || "0").trim().replace(/°/g, "deg");
    const scrubMatch = scrubSource.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(px|%|rem|em|vw|vh|vmin|vmax|ch|ex|cm|mm|q|in|pt|pc|deg)?$/i);

    const handleScrubStart = (e: React.MouseEvent<HTMLSpanElement>) => {
        if (e.button !== 0 || disabled || !scrubMatch) return;
        e.preventDefault();
        setDraftValue(null);
        setInvalidDraft(false);
        const parsed = Number.parseFloat(scrubMatch[1]);
        const startNum = Number.isFinite(parsed) ? parsed : 0;
        const startX = e.clientX;
        const clamp = (n: number) => {
            let v = Math.round(n);
            if (min !== undefined) v = Math.max(min, v);
            if (max !== undefined) v = Math.min(max, v);
            return v;
        };
        const detectedUnit = scrubMatch[2];
        const scrubUnit = unit === "px" && detectedUnit ? detectedUnit : unit;
        let latest = `${clamp(startNum)}${scrubUnit}`;
        let didMove = false;

        const onMove = (ev: MouseEvent) => {
            didMove = true;
            const step = ev.shiftKey ? 4 : 1;
            const nextNum = clamp(startNum + (ev.clientX - startX) * step);
            latest = `${nextNum}${scrubUnit}`;
            setDragValue(latest);
            onScrubPreview?.(latest);
        };
        const onUp = () => {
            cleanup(false);
            setDragValue(null);
            const currentNormalized = normalizeValue ? normalizeValue(value) : value.trim();
            const nextNormalized = normalizeValue ? normalizeValue(latest) : latest;
            if (didMove && nextNormalized !== null && nextNormalized !== currentNormalized) onChange(nextNormalized);
            else if (didMove) onScrubCancel?.();
        };
        const cleanup = (cancelPreview = false) => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            if (cancelPreview && didMove) onScrubCancel?.();
            if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
        };
        dragCleanupRef.current?.(true);
        dragCleanupRef.current = cleanup;
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
    };

    return (
        <div className="vi-prefix-input" title={title}>
            <span
                className="vi-prefix-label scrub"
                title={scrubMatch ? "Kéo trái/phải để tăng giảm nhanh (giữ Shift = ×4)" : "Giá trị CSS phức tạp; hãy nhập trực tiếp để giữ nguyên đơn vị và phép tính."}
                onMouseDown={handleScrubStart}
            >
                {icon ?? prefix}
            </span>
            <input
                type="text"
                className="vi-input"
                placeholder={placeholder}
                value={dragValue ?? draftValue ?? value}
                disabled={disabled}
                aria-invalid={invalidDraft}
                onFocus={(e) => {
                    setDraftValue(e.currentTarget.value);
                    setInvalidDraft(false);
                }}
                onChange={(e) => {
                    setDraftValue(e.currentTarget.value);
                    setInvalidDraft(false);
                }}
                onBlur={(e) => {
                    if (cancelOnBlurRef.current) {
                        cancelOnBlurRef.current = false;
                        return;
                    }
                    if (draftValue !== null) commitDraft(e.currentTarget.value);
                }}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        if (commitDraft(e.currentTarget.value)) {
                            cancelOnBlurRef.current = true;
                            e.currentTarget.blur();
                        }
                    } else if (e.key === "Escape") {
                        cancelOnBlurRef.current = true;
                        setDraftValue(null);
                        setInvalidDraft(false);
                        e.currentTarget.blur();
                    }
                }}
            />
        </div>
    );
}

function CommitTextInput({
    value,
    placeholder,
    title,
    normalizeValue,
    onCommit,
}: {
    value: string;
    placeholder?: string;
    title?: string;
    normalizeValue?: (raw: string) => string | null;
    onCommit: (value: string) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const [invalid, setInvalid] = useState(false);
    const cancelOnBlurRef = useRef(false);
    const commit = (raw: string) => {
        const trimmed = raw.trim();
        const normalized = normalizeValue ? normalizeValue(trimmed) : (trimmed.toLowerCase() === "auto" ? "auto" : trimmed);
        if (normalized === null || (!normalizeValue && normalized && normalized !== "auto" && !/^[+-]?\d+$/.test(normalized))) {
            setInvalid(true);
            return false;
        }
        setInvalid(false);
        setDraft(null);
        const currentNormalized = normalizeValue ? normalizeValue(value) : (value.trim().toLowerCase() === "auto" ? "auto" : value.trim());
        if (normalized !== currentNormalized) onCommit(normalized);
        return true;
    };
    return (
        <input
            type="text"
            className="vi-input"
            placeholder={placeholder}
            title={title}
            value={draft ?? value}
            aria-invalid={invalid}
            onFocus={(e) => {
                setDraft(e.currentTarget.value);
                setInvalid(false);
            }}
            onChange={(e) => {
                setDraft(e.target.value);
                setInvalid(false);
            }}
            onBlur={(e) => {
                if (cancelOnBlurRef.current) {
                    cancelOnBlurRef.current = false;
                    return;
                }
                if (draft !== null) commit(e.currentTarget.value);
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    if (commit(e.currentTarget.value)) {
                        cancelOnBlurRef.current = true;
                        e.currentTarget.blur();
                    }
                } else if (e.key === "Escape") {
                    cancelOnBlurRef.current = true;
                    setDraft(null);
                    setInvalid(false);
                    e.currentTarget.blur();
                }
            }}
        />
    );
}

function FigmaColorBar({
    rawInline,
    rawComputed,
    tokens,
    hiddenMemory,
    onRememberHidden,
    onChange,
    onClear,
}: {
    rawInline: string;
    rawComputed: string;
    tokens: ThemeToken[];
    hiddenMemory: string | undefined;
    onRememberHidden: (val: string) => void;
    onChange: (nextVal: string) => void;
    onClear: () => void;
}) {
    const activeRaw = rawInline || rawComputed;
    const parsed = parseColorAndAlpha(activeRaw, tokens);
    const isHidden = rawInline === "transparent" || (!rawInline && parsed.alphaPct === 0);
    const [hexDraft, setHexDraft] = useState<string | null>(null);
    const [alphaDraft, setAlphaDraft] = useState<string | null>(null);

    const commitHex = (input: string) => {
        setHexDraft(null);
        const trimmed = input.trim();
        if (!trimmed) {
            onClear();
            return;
        }
        if (trimmed.startsWith("var(")) {
            onChange(trimmed);
            return;
        }
        const normalized = trimmed.startsWith("#") ? trimmed : /^[0-9a-f]{3,6}$/i.test(trimmed) ? `#${trimmed}` : trimmed;
        if (/^#[0-9a-f]{3,6}$/i.test(normalized)) {
            onChange(formatColorWithAlpha(normalized, parsed.alphaPct || 100));
        } else {
            onChange(normalized);
        }
    };

    const commitAlpha = (input: string) => {
        setAlphaDraft(null);
        const num = Math.max(0, Math.min(100, Math.round(parseFloat(input) || 0)));
        onChange(formatColorWithAlpha(parsed.hex6, num));
    };

    const handleToggleEye = () => {
        if (isHidden) {
            onChange(hiddenMemory || parsed.hex6 || "#000000");
        } else {
            onRememberHidden(rawInline || formatColorWithAlpha(parsed.hex6, parsed.alphaPct || 100));
            onChange("transparent");
        }
    };

    return (
        <div className="vi-color-bar">
            <div className="vi-color-pill">
                <div className="vi-color-swatch-wrap" title={activeRaw || "transparent"}>
                    <input
                        type="color"
                        className="vi-color-swatch-input"
                        value={parsed.hex6}
                        onChange={(e) => onChange(formatColorWithAlpha(e.target.value, parsed.alphaPct || 100))}
                    />
                </div>
                <input
                    type="text"
                    className="vi-color-hex"
                    aria-label="Mã màu HEX hoặc CSS"
                    value={hexDraft ?? parsed.displayText}
                    onFocus={(e) => setHexDraft(rawInline || parsed.hex6.slice(1).toUpperCase() || e.target.value)}
                    onChange={(e) => setHexDraft(e.target.value)}
                    onBlur={(e) => commitHex(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                />
                <span className="vi-color-sep" />
                <div className="vi-color-alpha-wrap">
                    <input
                        type="text"
                        className="vi-color-alpha"
                        aria-label="Độ đậm màu (%)"
                        value={alphaDraft ?? String(parsed.alphaPct)}
                        onChange={(e) => setAlphaDraft(e.target.value)}
                        onBlur={(e) => commitAlpha(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                        }}
                    />
                    <span className="vi-color-pct">%</span>
                </div>
            </div>
            <button
                type="button"
                className="vi-icon-btn"
                title={isHidden ? "Hiện lại màu" : "Ẩn tạm màu"}
                onClick={handleToggleEye}
            >
                {isHidden ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
            <button type="button" className="vi-icon-btn" title="Xóa màu" onClick={onClear}>
                <Minus size={13} />
            </button>
        </div>
    );
}

function LayerTreeItem({
    node,
    depth,
    selectedVeId,
    selectedAncestorIds,
    forceExpand,
    onSelect,
    onToggleVisibility,
    onDropMove,
}: {
    node: LayerNode;
    depth: number;
    selectedVeId: string;
    selectedAncestorIds: Set<string>;
    forceExpand: boolean;
    onSelect: (veId: string) => void;
    onToggleVisibility: (veId: string, currentlyHidden: boolean) => void;
    onDropMove: (sourceVeId: string, targetVeId: string, pos: DropPosition) => void;
}) {
    const rowRef = useRef<HTMLDivElement>(null);
    const [expanded, setExpanded] = useState(depth < 3);
    const [dropPos, setDropPos] = useState<DropPosition | null>(null);
    const hasChildren = node.children.length > 0;
    const isExpanded = forceExpand || expanded;

    useEffect(() => {
        if (selectedAncestorIds.has(node.veId) && selectedVeId !== node.veId) {
            setExpanded(true);
        }
    }, [selectedAncestorIds, node.veId, selectedVeId]);

    useEffect(() => {
        if (selectedVeId === node.veId) {
            rowRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }, [selectedVeId, node.veId]);

    return (
        <div>
            <div
                ref={rowRef}
                className={`vi-layer-item ${selectedVeId === node.veId ? "selected" : ""} ${node.hidden ? "is-hidden" : ""} ${dropPos ? `drop-${dropPos}` : ""}`}
                style={{ paddingLeft: 6 }}
                draggable={!node.isTemplate}
                onClick={() => onSelect(node.veId)}
                onDragStart={(e) => {
                    if (node.isTemplate) {
                        e.preventDefault();
                        return;
                    }
                    e.stopPropagation();
                    e.dataTransfer.setData("application/x-vi-layer-move", node.veId);
                }}
                onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes("application/x-vi-layer-move")) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const rel = e.clientY - rect.top;
                    if (rel < rect.height * 0.25) setDropPos("before");
                    else if (rel > rect.height * 0.75) setDropPos("after");
                    else setDropPos("inside");
                }}
                onDragLeave={() => setDropPos(null)}
                onDrop={(e) => {
                    const sourceId = e.dataTransfer.getData("application/x-vi-layer-move");
                    const pos = dropPos || "after";
                    setDropPos(null);
                    if (!sourceId || sourceId === node.veId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onDropMove(sourceId, node.veId, pos);
                }}
            >
                <button
                    type="button"
                    className="vi-layer-toggle"
                    onClick={(e) => {
                        e.stopPropagation();
                        if (hasChildren) setExpanded((v) => !v);
                    }}
                    aria-label={isExpanded ? "Thu gọn" : "Mở rộng"}
                >
                    {hasChildren ? isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} /> : null}
                </button>
                <LayerKindIcon kind={node.kind} />
                <span className="vi-layer-label" title={node.label}>
                    {node.label}
                </span>
                {node.lockedByBa && (
                    <span title={`BA Guard: ${node.lockedByBa}`} style={{ color: "#22c55e", flexShrink: 0 }}>
                        <Lock size={10} />
                    </span>
                )}
                {!node.isTemplate && (
                    <button
                        type="button"
                        className={`vi-layer-eye-btn ${node.hidden ? "is-off" : ""}`}
                        title={node.hidden ? "Hiện phần tử" : "Ẩn phần tử"}
                        aria-label={node.hidden ? "Hiện phần tử" : "Ẩn phần tử"}
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggleVisibility(node.veId, node.hidden);
                        }}
                    >
                        {node.hidden ? <EyeOff size={11} /> : <Eye size={11} />}
                    </button>
                )}
            </div>
            {hasChildren && isExpanded && (
                <div className="vi-layer-children">
                    {node.children.map((child) => (
                        <LayerTreeItem
                            key={child.veId}
                            node={child}
                            depth={depth + 1}
                            selectedVeId={selectedVeId}
                            selectedAncestorIds={selectedAncestorIds}
                            forceExpand={forceExpand}
                            onSelect={onSelect}
                            onToggleVisibility={onToggleVisibility}
                            onDropMove={onDropMove}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

export function VisualInspectorEditor({
    sessionId,
    screen,
    screens,
    documentHtml,
    onSelectScreen,
    onSaved,
    onClose,
}: Props) {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const v1IframeRef = useRef<HTMLIFrameElement>(null);
    const stageScrollRef = useRef<HTMLDivElement>(null);
    const baseDocRef = useRef<string>("");
    const v1LoadedKeyRef = useRef<string>("");
    const clipboardHtmlRef = useRef<string>("");
    const panDragRef = useRef<{ startX: number; startY: number; scrollLeft: number; scrollTop: number } | null>(null);
    const panelResizeRef = useRef<{ panel: "left" | "right"; startX: number; startWidth: number } | null>(null);
    const sourceStateRef = useRef<SourceDocumentState | null>(null);
    const undoStackRef = useRef<SourceDocumentState[]>([]);
    const redoStackRef = useRef<SourceDocumentState[]>([]);
    const pendingRestoreRef = useRef<{ veId: string; scrollY: number; matchIndex?: number } | null>(null);
    const lastScrollYRef = useRef<number>(0);
    const colorMemoryRef = useRef<Record<string, string>>({});

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [srcDoc, setSrcDoc] = useState("");
    const [frameHeight, setFrameHeight] = useState(MOBILE_BASE_HEIGHT);

    // Navigation & Layout state
    const [leftPanelOpen, setLeftPanelOpen] = useState(true);
    const [leftPanelWidth, setLeftPanelWidth] = useState(DEFAULT_LEFT_PANEL_WIDTH);
    const [rightPanelWidth, setRightPanelWidth] = useState(DEFAULT_RIGHT_PANEL_WIDTH);
    const [resizingPanel, setResizingPanel] = useState<"left" | "right" | null>(null);
    const [railTab, setRailTab] = useState<"layers" | "assets" | "variables" | "ba">("layers");
    const [pagesOpen, setPagesOpen] = useState(true);
    const [inspectorTab, setInspectorTab] = useState<"design" | "prototype">("design");

    // Canvas tools & zoom
    const [showOutlines, setShowOutlines] = useState(true);
    const [previewMode, setPreviewMode] = useState(false);
    const [canvasTool, setCanvasTool] = useState<"select" | "hand">("select");
    const [spacePanning, setSpacePanning] = useState(false);
    const [isPanningDrag, setIsPanningDrag] = useState(false);
    const [customZoomPct, setCustomZoomPct] = useState<number | null>(null);
    const [fitScale, setFitScale] = useState(1);

    // Search & theme tokens
    const [layerSearch, setLayerSearch] = useState("");
    const [blockSearch, setBlockSearch] = useState("");
    const [tokenSearch, setTokenSearch] = useState("");
    const [iconSearch, setIconSearch] = useState("");
    const [fontSearch, setFontSearch] = useState("");
    const [fontCategory, setFontCategory] = useState<FontCategory>("all");
    const [themeTokens, setThemeTokens] = useState<ExtractedThemeTokens>({ colors: [], radii: [] });
    const [projectFonts, setProjectFonts] = useState<string[]>([]);

    // Compare v1 & State picker
    const [compareV1, setCompareV1] = useState(false);
    const [v1Doc, setV1Doc] = useState("");
    const [v1Version, setV1Version] = useState(INITIAL_SCREEN_VERSION);
    const [v1Height, setV1Height] = useState(MOBILE_BASE_HEIGHT);
    const [v1Loading, setV1Loading] = useState(false);
    const [v1Error, setV1Error] = useState("");
    const [screenStates, setScreenStates] = useState<string[]>([]);
    const [activeState, setActiveState] = useState("");
    const [restoringV1, setRestoringV1] = useState(false);
    const [confirmRestoreV1, setConfirmRestoreV1] = useState(false);

    // Inspector UI3 popovers & toggles
    const [aspectLocked, setAspectLocked] = useState(false);
    const [cornersExpanded, setCornersExpanded] = useState(false);
    const [autoLayoutExpanded, setAutoLayoutExpanded] = useState(false);
    const [strokeOpenManual, setStrokeOpenManual] = useState(false);
    const [borderSide, setBorderSide] = useState<"all" | "top" | "right" | "bottom" | "left">("all");
    const [activePopover, setActivePopover] = useState<
        null | "attrs" | "pos-opts" | "fonts" | "typo-opts" | "text-tokens" | "fill-tokens" | "stroke-tokens" | "stroke-opts" | "effects-add"
    >(null);

    // Export state
    const [exportScale, setExportScale] = useState<"1" | "2" | "3">("1");
    const [exportFormat, setExportFormat] = useState<"png" | "svg" | "html">("png");
    const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
    const [exporting, setExporting] = useState(false);

    // Undo / Redo / BA / Selection
    const [canUndo, setCanUndo] = useState(false);
    const [canRedo, setCanRedo] = useState(false);
    const [constraints, setConstraints] = useState<BaConstraintsResponse | null>(null);
    const [lockedMap, setLockedMap] = useState<Map<string, string>>(new Map());
    const [layers, setLayers] = useState<LayerNode[]>([]);
    const [selected, setSelected] = useState<ElementSelectionPayload | null>(null);
    const activeInspectorTargetRef = useRef({ screenId: screen.id, veId: "" });
    activeInspectorTargetRef.current = { screenId: screen.id, veId: selected?.veId || "" };
    const [pendingPositionPreview, setPendingPositionPreview] = useState<{
        screenId: string;
        veId: string;
        value: string;
        originalValue: string;
    } | null>(null);
    const [breadcrumb, setBreadcrumb] = useState<{ veId: string; label: string }[]>([]);
    const [pendingViolations, setPendingViolations] = useState<{ html: string; violations: BaViolation[] } | null>(null);

    const postToIframe = useCallback((type: string, payload: Record<string, unknown> = {}) => {
        iframeRef.current?.contentWindow?.postMessage({ source: "vi-parent", type, payload }, "*");
    }, []);

    const syncDerivedMeta = useCallback(
        (activeConstraints: BaConstraintsResponse | null, activeSelectedVeId?: string) => {
            const st = sourceStateRef.current;
            if (!st) return;
            const nextLocked = buildLockedMap(st.fragment, activeConstraints);
            setLockedMap(nextLocked);
            setLayers(buildLayerTree(st.fragment, nextLocked));
            const targetId = activeSelectedVeId ?? "";
            setBreadcrumb(targetId ? buildBreadcrumb(st.fragment, targetId) : []);
        },
        [],
    );

    const syncUndoRedoFlags = useCallback(() => {
        setCanUndo(undoStackRef.current.length > 0);
        setCanRedo(redoStackRef.current.length > 0);
    }, []);

    const pushUndoSnapshot = useCallback(() => {
        if (!sourceStateRef.current) return;
        undoStackRef.current.push(cloneSourceState(sourceStateRef.current));
        if (undoStackRef.current.length > MAX_UNDO_HISTORY) {
            undoStackRef.current.shift();
        }
        redoStackRef.current = [];
        syncUndoRedoFlags();
    }, [syncUndoRedoFlags]);

    const reloadIframeFromSource = useCallback(
        (restoreVeId = "", restoreScrollY = lastScrollYRef.current, restoreMatchIndex?: number) => {
            const st = sourceStateRef.current;
            if (!st) return;
            pendingRestoreRef.current = {
                veId: restoreVeId,
                scrollY: restoreScrollY,
                matchIndex: restoreMatchIndex,
            };
            setFrameHeight(MOBILE_BASE_HEIGHT);
            const fragWithIds = serializeWithVeIds(st);
            setSrcDoc(composePreviewDocument(baseDocRef.current, fragWithIds, BRIDGE_STYLE_CSS, BRIDGE_SCRIPT_JS));
        },
        [],
    );

    useEffect(() => {
        let active = true;
        setLoading(true);
        setError("");
        setNotice("");
        setSelected(null);
        setBreadcrumb([]);
        setPendingViolations(null);
        setPreviewMode(false);
        setShowOutlines(true);
        setActivePopover(null);
        undoStackRef.current = [];
        redoStackRef.current = [];
        syncUndoRedoFlags();

        Promise.all([
            api.getScreen(sessionId, screen.id, screen.version),
            documentHtml ? Promise.resolve(documentHtml) : api.screenDocument(sessionId, screen.id, screen.version),
            api.screenBaConstraints(sessionId, screen.id).catch(() => null),
        ])
            .then(([fullScreen, renderedDoc, baData]) => {
                if (!active) return;
                baseDocRef.current = renderedDoc;
                setThemeTokens(extractThemeTokens(renderedDoc));
                setProjectFonts(extractProjectFonts(renderedDoc));
                const parsed = parseSourceHtml(fullScreen.html ?? "");
                sourceStateRef.current = parsed;
                setConstraints(baData);
                syncDerivedMeta(baData);
                pendingRestoreRef.current = null;
                setFrameHeight(MOBILE_BASE_HEIGHT);
                setSrcDoc(
                    composePreviewDocument(
                        renderedDoc,
                        serializeWithVeIds(parsed),
                        BRIDGE_STYLE_CSS,
                        BRIDGE_SCRIPT_JS,
                    ),
                );
                setLoading(false);
            })
            .catch((err) => {
                if (!active) return;
                setError(err instanceof Error ? err.message : "Không thể tải Visual Inspector.");
                setLoading(false);
            });

        return () => {
            active = false;
        };
    }, [sessionId, screen.id, screen.version, documentHtml, syncDerivedMeta, syncUndoRedoFlags]);

    useEffect(() => {
        v1LoadedKeyRef.current = "";
        setV1Doc("");
        setV1Height(MOBILE_BASE_HEIGHT);
        setV1Error("");
        setV1Version(INITIAL_SCREEN_VERSION);
        setScreenStates([]);
        setActiveState("");
        setConfirmRestoreV1(false);
        setRestoringV1(false);
    }, [sessionId, screen.id]);

    useEffect(() => {
        const pending = pendingPositionPreview;
        if (!pending || (pending.screenId === screen.id && pending.veId === selected?.veId)) return;
        if (pending.screenId === screen.id) {
            postToIframe("patch-style", { veId: pending.veId, prop: "position", value: pending.originalValue });
        }
        setPendingPositionPreview(null);
    }, [pendingPositionPreview, postToIframe, screen.id, selected?.veId]);

    useEffect(() => {
        setBorderSide("all");
        setActivePopover(null);
        setStrokeOpenManual(false);
        setAutoLayoutExpanded(false);
        setCornersExpanded(false);
    }, [selected?.veId]);

    useEffect(() => {
        if (!resizingPanel) return;
        const onMove = (e: MouseEvent) => {
            const drag = panelResizeRef.current;
            if (!drag) return;
            const dx = e.clientX - drag.startX;
            if (drag.panel === "left") {
                setLeftPanelWidth(
                    Math.max(MIN_LEFT_PANEL_WIDTH, Math.min(MAX_LEFT_PANEL_WIDTH, drag.startWidth + dx)),
                );
            } else {
                setRightPanelWidth(
                    Math.max(MIN_RIGHT_PANEL_WIDTH, Math.min(MAX_RIGHT_PANEL_WIDTH, drag.startWidth - dx)),
                );
            }
        };
        const onUp = () => {
            panelResizeRef.current = null;
            setResizingPanel(null);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
        };
    }, [resizingPanel]);

    useEffect(() => {
        iframeRef.current?.contentWindow?.postMessage({ type: "designer:state", state: activeState }, "*");
        if (compareV1) {
            v1IframeRef.current?.contentWindow?.postMessage({ type: "designer:state", state: activeState }, "*");
        }
    }, [activeState, compareV1]);

    useEffect(() => {
        if (!compareV1) return;
        const cacheKey = `${sessionId}:${screen.id}`;
        if (v1LoadedKeyRef.current === cacheKey && v1Doc) return;

        let active = true;
        setV1Loading(true);
        setV1Error("");
        setV1Height(MOBILE_BASE_HEIGHT);

        const loadInitialDoc = async () => {
            try {
                const doc = await api.screenDocument(sessionId, screen.id, INITIAL_SCREEN_VERSION);
                return { version: INITIAL_SCREEN_VERSION, doc };
            } catch {
                const versions = await api.screenVersions(sessionId, screen.id);
                if (!versions.length) {
                    throw new Error("Không tìm thấy lịch sử phiên bản.");
                }
                const earliestVersion = versions.reduce(
                    (min, item) => (item.version < min ? item.version : min),
                    versions[0].version,
                );
                const doc = await api.screenDocument(sessionId, screen.id, earliestVersion);
                return { version: earliestVersion, doc };
            }
        };

        loadInitialDoc()
            .then(({ version, doc }) => {
                if (!active) return;
                v1LoadedKeyRef.current = cacheKey;
                setV1Version(version);
                setV1Doc(injectNoScrollStyle(doc));
                setV1Loading(false);
            })
            .catch((err) => {
                if (!active) return;
                setV1Error(err instanceof Error ? err.message : "Không thể tải bản gốc v1.");
                setV1Loading(false);
            });

        return () => {
            active = false;
        };
    }, [compareV1, sessionId, screen.id, v1Doc]);

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.source !== v1IframeRef.current?.contentWindow) return;
            const data = event.data as { source?: string; type?: string; height?: number };
            if (data?.source !== "designer-screen") return;
            if ((data.type === "ready" || data.type === "resize") && data.height) {
                const h = Number(data.height || 0);
                if (h > 0) setV1Height((prev) => Math.max(prev, h, MOBILE_BASE_HEIGHT));
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, []);

    useEffect(() => {
        postToIframe("set-outlines", { enabled: showOutlines });
    }, [showOutlines, postToIframe]);

    useEffect(() => {
        postToIframe("set-preview", { enabled: previewMode });
    }, [previewMode, postToIframe]);

    const applyUndo = useCallback(() => {
        const prev = undoStackRef.current.pop();
        if (!prev || !sourceStateRef.current) return;
        redoStackRef.current.push(cloneSourceState(sourceStateRef.current));
        sourceStateRef.current = prev;
        syncUndoRedoFlags();
        const keepId = selected?.veId || "";
        syncDerivedMeta(constraints, keepId);
        reloadIframeFromSource(keepId, lastScrollYRef.current);
    }, [constraints, reloadIframeFromSource, selected?.veId, syncDerivedMeta, syncUndoRedoFlags]);

    const applyRedo = useCallback(() => {
        const next = redoStackRef.current.pop();
        if (!next || !sourceStateRef.current) return;
        undoStackRef.current.push(cloneSourceState(sourceStateRef.current));
        sourceStateRef.current = next;
        syncUndoRedoFlags();
        const keepId = selected?.veId || "";
        syncDerivedMeta(constraints, keepId);
        reloadIframeFromSource(keepId, lastScrollYRef.current);
    }, [constraints, reloadIframeFromSource, selected?.veId, syncDerivedMeta, syncUndoRedoFlags]);

    const stepZoom = useCallback(
        (deltaPct: number) => {
            setCustomZoomPct((prev) => {
                const currentPct = prev ?? Math.round(fitScale * 100);
                return Math.max(MIN_ZOOM_PERCENT, Math.min(MAX_ZOOM_PERCENT, currentPct + deltaPct));
            });
        },
        [fitScale],
    );

    const handleToggleLayerVisibility = useCallback(
        (veId: string, currentlyHidden: boolean) => {
            const st = sourceStateRef.current;
            if (!st) return;
            pushUndoSnapshot();
            const nextVal = currentlyHidden ? "" : "none";
            const res = setElementStyle(st, veId, "display", nextVal);
            if (!res.ok) return;
            setError("");
            syncDerivedMeta(constraints, selected?.veId || "");
            if (selected?.veId === veId) {
                setSelected((prev) => {
                    if (!prev) return prev;
                    const nextInline = { ...prev.inlineStyles };
                    if (!nextVal) delete nextInline.display;
                    else nextInline.display = nextVal;
                    return { ...prev, inlineStyles: nextInline, hidden: !currentlyHidden };
                });
            }
            if (res.structural) {
                reloadIframeFromSource(selected?.veId || "", lastScrollYRef.current);
            } else {
                postToIframe("patch-style", { veId, prop: "display", value: nextVal });
            }
        },
        [constraints, postToIframe, pushUndoSnapshot, reloadIframeFromSource, selected?.veId, syncDerivedMeta],
    );

    const handleDeleteSelected = useCallback(
        (targetVeId: string, scrollY = lastScrollYRef.current) => {
            const st = sourceStateRef.current;
            if (!st) return;
            const snapshot = cloneSourceState(st);
            const res = deleteElement(st, targetVeId, lockedMap);
            if (!res.ok) {
                setError(res.error || "Không thể xóa thành phần này.");
                return;
            }
            undoStackRef.current.push(snapshot);
            if (undoStackRef.current.length > MAX_UNDO_HISTORY) undoStackRef.current.shift();
            redoStackRef.current = [];
            syncUndoRedoFlags();
            setError("");
            setSelected(null);
            syncDerivedMeta(constraints, "");
            reloadIframeFromSource("", scrollY);
        },
        [constraints, lockedMap, reloadIframeFromSource, syncDerivedMeta, syncUndoRedoFlags],
    );

    const handleDuplicateSelected = useCallback(
        (targetVeId: string, scrollY = lastScrollYRef.current) => {
            const st = sourceStateRef.current;
            if (!st) return;
            pushUndoSnapshot();
            const res = duplicateElement(st, targetVeId);
            if (!res.ok) return;
            setError("");
            syncDerivedMeta(constraints, res.newVeId || "");
            reloadIframeFromSource(res.newVeId || "", scrollY);
        },
        [constraints, pushUndoSnapshot, reloadIframeFromSource, syncDerivedMeta],
    );

    const handleWrapGroupSelected = useCallback(
        (targetVeId: string, scrollY = lastScrollYRef.current) => {
            const st = sourceStateRef.current;
            if (!st) return;
            const snapshot = cloneSourceState(st);
            const res = wrapElementInContainer(st, targetVeId);
            if (!res.ok) {
                if (res.error) setError(res.error);
                return;
            }
            undoStackRef.current.push(snapshot);
            if (undoStackRef.current.length > MAX_UNDO_HISTORY) undoStackRef.current.shift();
            redoStackRef.current = [];
            syncUndoRedoFlags();
            setError("");
            setNotice("Đã gom nhóm vào khối Flex (Ctrl+G).");
            syncDerivedMeta(constraints, res.newVeId || "");
            reloadIframeFromSource(res.newVeId || "", scrollY);
        },
        [constraints, reloadIframeFromSource, syncDerivedMeta, syncUndoRedoFlags],
    );

    const handleMoveStep = useCallback(
        (targetVeId: string, dir: "up" | "down", scrollY = lastScrollYRef.current) => {
            const st = sourceStateRef.current;
            if (!st) return;
            const snapshot = cloneSourceState(st);
            const res = moveElementStep(st, targetVeId, dir);
            if (!res.ok) return;
            undoStackRef.current.push(snapshot);
            if (undoStackRef.current.length > MAX_UNDO_HISTORY) undoStackRef.current.shift();
            redoStackRef.current = [];
            syncUndoRedoFlags();
            setError("");
            syncDerivedMeta(constraints, targetVeId);
            reloadIframeFromSource(targetVeId, scrollY);
        },
        [constraints, reloadIframeFromSource, syncDerivedMeta, syncUndoRedoFlags],
    );

    const handleDropMove = useCallback(
        (sourceVeId: string, targetVeId: string, pos: DropPosition, scrollY = lastScrollYRef.current) => {
            const st = sourceStateRef.current;
            if (!st) return;
            const snapshot = cloneSourceState(st);
            const res = moveElement(st, sourceVeId, targetVeId, pos);
            if (!res.ok) {
                if (res.error) setError(res.error);
                return;
            }
            undoStackRef.current.push(snapshot);
            if (undoStackRef.current.length > MAX_UNDO_HISTORY) undoStackRef.current.shift();
            redoStackRef.current = [];
            syncUndoRedoFlags();
            setError("");
            syncDerivedMeta(constraints, sourceVeId);
            reloadIframeFromSource(sourceVeId, scrollY);
        },
        [constraints, reloadIframeFromSource, syncDerivedMeta, syncUndoRedoFlags],
    );

    const handleInsertBlock = useCallback(
        (targetVeId: string | null, pos: DropPosition, blockHtml: string, scrollY = lastScrollYRef.current) => {
            const st = sourceStateRef.current;
            if (!st) return;
            pushUndoSnapshot();
            const res = insertBlock(st, targetVeId, pos, blockHtml);
            if (!res.ok) return;
            setError("");
            syncDerivedMeta(constraints, res.newVeId || "");
            reloadIframeFromSource(res.newVeId || "", scrollY);
        },
        [constraints, pushUndoSnapshot, reloadIframeFromSource, syncDerivedMeta],
    );

    const runShortcutAction = useCallback(
        (action: string, targetVeId?: string, scrollY = lastScrollYRef.current) => {
            const activeVeId = targetVeId || selected?.veId || "";
            if (action === "undo") {
                applyUndo();
            } else if (action === "redo") {
                applyRedo();
            } else if (action === "tool-select") {
                setCanvasTool("select");
            } else if (action === "tool-hand") {
                setCanvasTool("hand");
            } else if (action === "delete") {
                if (activeVeId) handleDeleteSelected(activeVeId, scrollY);
            } else if (action === "duplicate") {
                if (activeVeId) handleDuplicateSelected(activeVeId, scrollY);
            } else if (action === "wrap-group") {
                if (activeVeId) handleWrapGroupSelected(activeVeId, scrollY);
            } else if (action === "copy") {
                const st = sourceStateRef.current;
                if (!st || !activeVeId) return;
                const cleanHtml = getElementCleanHtml(st.fragment, activeVeId);
                if (cleanHtml) {
                    clipboardHtmlRef.current = cleanHtml;
                    setNotice("Đã sao chép phần tử (nhấn Ctrl+V để dán).");
                }
            } else if (action === "paste") {
                if (!clipboardHtmlRef.current) return;
                handleInsertBlock(activeVeId || null, activeVeId ? "after" : "inside", clipboardHtmlRef.current, scrollY);
            } else if (action === "select-parent") {
                const st = sourceStateRef.current;
                if (!st || !activeVeId) return;
                const parentId = getParentVeId(st.fragment, activeVeId);
                if (parentId) {
                    postToIframe("select-ve", { veId: parentId, scrollIntoView: true });
                }
            }
        },
        [
            applyRedo,
            applyUndo,
            handleDeleteSelected,
            handleDuplicateSelected,
            handleInsertBlock,
            handleWrapGroupSelected,
            postToIframe,
            selected?.veId,
        ],
    );

    useEffect(() => {
        const isEditableTarget = (target: EventTarget | null): boolean => {
            const el = target as HTMLElement | null;
            if (!el) return false;
            return (
                el.tagName === "INPUT" ||
                el.tagName === "TEXTAREA" ||
                el.tagName === "SELECT" ||
                el.isContentEditable
            );
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (isEditableTarget(e.target)) return;
            if (e.code === "Space" && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                setSpacePanning(true);
                return;
            }
            const ctrl = e.ctrlKey || e.metaKey;
            const key = e.key.toLowerCase();
            let action = "";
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
                runShortcutAction(action);
            }
        };
        const onKeyUp = (e: KeyboardEvent) => {
            if (e.code === "Space") setSpacePanning(false);
        };
        const onBlur = () => setSpacePanning(false);
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            window.removeEventListener("keyup", onKeyUp);
            window.removeEventListener("blur", onBlur);
        };
    }, [runShortcutAction]);

    useEffect(() => {
        const el = stageScrollRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            stepZoom(e.deltaY < 0 ? ZOOM_STEP_PERCENT : -ZOOM_STEP_PERCENT);
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, [stepZoom]);

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.source !== iframeRef.current?.contentWindow) return;
            const raw = event.data as {
                source?: string;
                type?: string;
                states?: unknown[];
                payload?: Record<string, unknown>;
            };
            if (raw?.source === "designer-screen" && raw.type === "ready") {
                const nextStates = Array.isArray(raw.states) ? raw.states.map(String).filter(Boolean) : [];
                setScreenStates(nextStates);
                if (activeState && nextStates.includes(activeState)) {
                    iframeRef.current?.contentWindow?.postMessage({ type: "designer:state", state: activeState }, "*");
                }
                return;
            }
            const msg = raw;
            if (!msg || msg.source !== "vi-bridge") return;
            const payload = msg.payload || {};

            if (msg.type === "ready") {
                const h = Number(payload.height || 0);
                if (h > 0) setFrameHeight((prev) => Math.max(prev, h, MOBILE_BASE_HEIGHT));
                postToIframe("set-outlines", { enabled: showOutlines });
                postToIframe("set-preview", { enabled: previewMode });
                if (pendingRestoreRef.current) {
                    const restore = pendingRestoreRef.current;
                    pendingRestoreRef.current = null;
                    postToIframe("restore-state", restore);
                }
            } else if (msg.type === "select") {
                const snap = payload as unknown as ElementSelectionPayload;
                if (typeof snap.scrollY === "number") lastScrollYRef.current = snap.scrollY;
                setError("");
                setSelected(snap);
                if (sourceStateRef.current) {
                    setBreadcrumb(buildBreadcrumb(sourceStateRef.current.fragment, snap.veId));
                }
            } else if (msg.type === "inline-text") {
                const veId = String(payload.veId || "");
                const text = String(payload.text || "");
                const st = sourceStateRef.current;
                if (!st || !veId) return;
                pushUndoSnapshot();
                const res = setElementText(st, veId, text);
                syncDerivedMeta(constraints, veId);
                setSelected((prev) => (prev && prev.veId === veId ? { ...prev, directText: text } : prev));
                if (res.structural) {
                    reloadIframeFromSource(veId, lastScrollYRef.current);
                }
            } else if (msg.type === "quick-action") {
                const veId = String(payload.veId || "");
                const action = String(payload.action || "");
                const scrollY = typeof payload.scrollY === "number" ? payload.scrollY : lastScrollYRef.current;
                if (!veId) return;
                if (action === "up" || action === "down") handleMoveStep(veId, action, scrollY);
                else if (action === "duplicate") handleDuplicateSelected(veId, scrollY);
                else if (action === "delete") handleDeleteSelected(veId, scrollY);
            } else if (msg.type === "drop-block") {
                const blockHtml = String(payload.blockHtml || "");
                const targetVeId = String(payload.targetVeId || "") || null;
                const pos = (payload.position as DropPosition) || "inside";
                const scrollY = typeof payload.scrollY === "number" ? payload.scrollY : lastScrollYRef.current;
                if (blockHtml) handleInsertBlock(targetVeId, pos, blockHtml, scrollY);
            } else if (msg.type === "drop-move") {
                const sourceVeId = String(payload.sourceVeId || "");
                const targetVeId = String(payload.targetVeId || "");
                const pos = (payload.position as DropPosition) || "after";
                const scrollY = typeof payload.scrollY === "number" ? payload.scrollY : lastScrollYRef.current;
                if (sourceVeId && targetVeId) handleDropMove(sourceVeId, targetVeId, pos, scrollY);
            } else if (msg.type === "shortcut") {
                const action = String(payload.action || "");
                const veId = String(payload.veId || "");
                const scrollY = typeof payload.scrollY === "number" ? payload.scrollY : lastScrollYRef.current;
                if (action) runShortcutAction(action, veId, scrollY);
            } else if (msg.type === "wheel-zoom") {
                const deltaY = Number(payload.deltaY || 0);
                stepZoom(deltaY < 0 ? ZOOM_STEP_PERCENT : -ZOOM_STEP_PERCENT);
            } else if (msg.type === "resize-commit") {
                const veId = String(payload.veId || "");
                const width = String(payload.width || "").trim();
                const height = String(payload.height || "").trim();
                const scrollY = typeof payload.scrollY === "number" ? payload.scrollY : lastScrollYRef.current;
                const st = sourceStateRef.current;
                if (!st || !veId || (!width && !height)) return;
                pushUndoSnapshot();
                let structural = false;
                if (width) {
                    const rW = setElementStyle(st, veId, "width", width);
                    if (rW.structural) structural = true;
                }
                if (height) {
                    const rH = setElementStyle(st, veId, "height", height);
                    if (rH.structural) structural = true;
                }
                setError("");
                setSelected((prev) => {
                    if (!prev || prev.veId !== veId) return prev;
                    const nextInline = { ...prev.inlineStyles };
                    if (width) nextInline.width = width;
                    if (height) nextInline.height = height;
                    return { ...prev, inlineStyles: nextInline };
                });
                if (structural) {
                    reloadIframeFromSource(veId, scrollY);
                }
            } else if (msg.type === "rotate-preview") {
                const veId = String(payload.veId || "");
                const transform = String(payload.transform || "").trim();
                if (!veId) return;
                setSelected((prev) => {
                    if (!prev || prev.veId !== veId) return prev;
                    const nextInline = { ...prev.inlineStyles };
                    if (transform) nextInline.transform = transform;
                    else delete nextInline.transform;
                    return { ...prev, inlineStyles: nextInline };
                });
            } else if (msg.type === "rotate-commit") {
                const veId = String(payload.veId || "");
                const transform = String(payload.transform || "").trim();
                const scrollY = typeof payload.scrollY === "number" ? payload.scrollY : lastScrollYRef.current;
                const st = sourceStateRef.current;
                if (!st || !veId) return;
                pushUndoSnapshot();
                const rT = setElementStyle(st, veId, "transform", transform);
                setError("");
                setSelected((prev) => {
                    if (!prev || prev.veId !== veId) return prev;
                    const nextInline = { ...prev.inlineStyles };
                    if (transform) nextInline.transform = transform;
                    else delete nextInline.transform;
                    return { ...prev, inlineStyles: nextInline };
                });
                if (rT.structural) {
                    reloadIframeFromSource(veId, scrollY);
                }
            }
        };

        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [
        activeState,
        constraints,
        handleDeleteSelected,
        handleDropMove,
        handleDuplicateSelected,
        handleInsertBlock,
        handleMoveStep,
        postToIframe,
        previewMode,
        pushUndoSnapshot,
        reloadIframeFromSource,
        runShortcutAction,
        showOutlines,
        stepZoom,
        syncDerivedMeta,
    ]);

    const updateStyleProp = (prop: string, value: string) => {
        const st = sourceStateRef.current;
        if (!st || !selected) return;
        pushUndoSnapshot();
        const res = setElementStyle(st, selected.veId, prop, value);
        if (!res.ok) return;
        setError("");
        setSelected((prev) => {
            if (!prev) return prev;
            const nextInline = { ...prev.inlineStyles };
            if (!value.trim()) delete nextInline[prop];
            else nextInline[prop] = value.trim();
            return { ...prev, inlineStyles: nextInline };
        });
        if (res.structural) {
            reloadIframeFromSource(selected.veId, lastScrollYRef.current);
        } else {
            postToIframe("patch-style", { veId: selected.veId, prop, value: value.trim() });
        }
    };

    const cancelPositionModePreview = useCallback(() => {
        const pending = pendingPositionPreview;
        if (pending && activeInspectorTargetRef.current.screenId === pending.screenId) {
            postToIframe("patch-style", { veId: pending.veId, prop: "position", value: pending.originalValue });
        }
        setPendingPositionPreview(null);
    }, [pendingPositionPreview, postToIframe]);

    const choosePositionMode = (value: string) => {
        if (!selected) return;
        if (pendingPositionPreview) cancelPositionModePreview();
        if (value === "absolute" || value === "fixed") {
            const pending = {
                screenId: screen.id,
                veId: selected.veId,
                value,
                originalValue: selected.inlineStyles.position || "",
            };
            setPendingPositionPreview(pending);
            postToIframe("patch-style", { veId: selected.veId, prop: "position", value });
            return;
        }
        updateStyleProp("position", value);
    };

    const applyPositionModePreview = () => {
        const pending = pendingPositionPreview;
        if (!pending) return;
        if (activeInspectorTargetRef.current.screenId !== pending.screenId || activeInspectorTargetRef.current.veId !== pending.veId) {
            cancelPositionModePreview();
            return;
        }
        setPendingPositionPreview(null);
        updateStyleProp("position", pending.value);
    };

    const updateMultipleStyleProps = (updates: Record<string, string>) => {
        const st = sourceStateRef.current;
        if (!st || !selected) return;
        const entries = Object.entries(updates).filter(([prop, value]) => (selected.inlineStyles[prop] || "") !== value.trim());
        if (!entries.length) return;
        pushUndoSnapshot();
        let structural = false;
        for (const [prop, value] of entries) {
            const res = setElementStyle(st, selected.veId, prop, value);
            if (res.structural) structural = true;
        }
        setError("");
        setSelected((prev) => {
            if (!prev) return prev;
            const nextInline = { ...prev.inlineStyles };
            for (const [prop, value] of entries) {
                if (!value.trim()) delete nextInline[prop];
                else nextInline[prop] = value.trim();
            }
            return { ...prev, inlineStyles: nextInline };
        });
        if (structural) {
            reloadIframeFromSource(selected.veId, lastScrollYRef.current);
        } else {
            postToIframe("patch-styles", {
                veId: selected.veId,
                updates: Object.fromEntries(entries.map(([prop, value]) => [prop, value.trim()])),
            });
        }
    };

    const updatePositionCoordinate = (axis: "horizontal" | "vertical", rawValue: string) => {
        if (!selected) return;
        const updates = getPositionCoordinateStyleUpdates(selected, axis, rawValue);
        if (updates) updateMultipleStyleProps(updates);
    };

    const updateScreenCoordinate = (prop: "left" | "top", value: string) => {
        if (!selected) return;
        const updates = getScreenCoordinateStyleUpdates(selected, prop, value);
        if (updates) updateMultipleStyleProps(updates);
    };

    const alignSelected = (axis: "horizontal" | "vertical", alignment: "start" | "center" | "end") => {
        if (!selected) return;
        const mode = getAlignmentMode(selected);
        if (mode.kind === "frame") {
            const reference = selected.positionReference;
            if (!reference?.editable) return;
            const coordinate = getFrameAlignmentCoordinate(reference, axis, alignment);
            updatePositionCoordinate(axis, `${coordinate}px`);
            return;
        }

        const startEndMargins = (startProp: string, endProp: string, reverse = false) => {
            const targetAlignment = reverse ? alignment === "start" ? "end" : alignment === "end" ? "start" : "center" : alignment;
            if (targetAlignment === "start") return { [startProp]: "0px", [endProp]: "auto" };
            if (targetAlignment === "center") return { [startProp]: "auto", [endProp]: "auto" };
            return { [startProp]: "auto", [endProp]: "0px" };
        };
        const alignSelfValueForAxis = (axis: "horizontal" | "vertical") => {
            const reverseAxis = axis === "horizontal" ? mode.reverseHorizontal : mode.reverseVertical;
            const targetAlignment = reverseAxis ? alignment === "start" ? "end" : alignment === "end" ? "start" : "center" : alignment;
            return targetAlignment === "start" ? "flex-start" : targetAlignment === "center" ? "center" : "flex-end";
        };
        let updates: Record<string, string> | null = null;
        if (mode.kind === "grid") {
            updates = axis === "horizontal"
                ? { "justify-self": alignment === "start" ? "left" : alignment === "end" ? "right" : "center" }
                : { "align-self": alignment };
        } else if (mode.kind === "flex-row") {
            updates = axis === "horizontal"
                ? startEndMargins("margin-left", "margin-right", mode.reverseHorizontal)
                : { "align-self": alignSelfValueForAxis(axis) };
        } else if (mode.kind === "flex-column") {
            updates = axis === "horizontal"
                ? { "align-self": alignSelfValueForAxis(axis) }
                : startEndMargins("margin-top", "margin-bottom", mode.reverseVertical);
        } else if (mode.kind === "block" && axis === "horizontal") {
            updates = startEndMargins("margin-left", "margin-right");
        }
        if (updates) updateMultipleStyleProps(updates);
    };

    const updateDimensionWithRatio = (axis: "width" | "height", nextRaw: string) => {
        if (!selected) return;
        if (!aspectLocked) {
            updateStyleProp(axis, nextRaw);
            return;
        }
        const curW = parseFloat(selected.inlineStyles.width || selected.computedStyles.width || selected.computedStyles.rectWidth || "0");
        const curH = parseFloat(selected.inlineStyles.height || selected.computedStyles.height || selected.computedStyles.rectHeight || "0");
        const nextNum = parseFloat(nextRaw);
        if (!Number.isFinite(nextNum) || nextNum <= 0 || !curW || !curH) {
            updateStyleProp(axis, nextRaw);
            return;
        }
        const unit = nextRaw.replace(/[0-9.-]/g, "").trim() || "px";
        if (axis === "width") {
            const pairedH = `${Math.max(1, Math.round((nextNum * curH) / curW))}${unit}`;
            updateMultipleStyleProps({ width: nextRaw, height: pairedH });
        } else {
            const pairedW = `${Math.max(1, Math.round((nextNum * curW) / curH))}${unit}`;
            updateMultipleStyleProps({ height: nextRaw, width: pairedW });
        }
    };

    const updateTextContent = (nextText: string) => {
        const st = sourceStateRef.current;
        if (!st || !selected) return;
        pushUndoSnapshot();
        const res = setElementText(st, selected.veId, nextText);
        if (!res.ok) return;
        setSelected((prev) => (prev ? { ...prev, directText: nextText } : prev));
        syncDerivedMeta(constraints, selected.veId);
        if (res.structural) {
            reloadIframeFromSource(selected.veId, lastScrollYRef.current);
        } else {
            postToIframe("patch-text", { veId: selected.veId, text: nextText });
        }
    };

    const updateAttribute = (
        attr: "id" | "placeholder" | "href" | "src" | "alt" | "data-lucide" | "data-goto",
        value: string,
    ) => {
        const st = sourceStateRef.current;
        if (!st || !selected) return;
        pushUndoSnapshot();
        const res = setElementAttr(
            st,
            selected.veId,
            attr,
            value,
            attr === "src" ? { previousValue: selected.src, matchIndex: selected.matchIndex } : undefined,
        );
        if (!res.ok) return;
        setSelected((prev) => {
            if (!prev) return prev;
            if (attr === "id") return { ...prev, idAttr: value };
            if (attr === "data-lucide") return { ...prev, lucideIcon: value };
            if (attr === "data-goto") return { ...prev, dataGoto: value };
            return { ...prev, [attr]: value };
        });
        syncDerivedMeta(constraints, selected.veId);
        if (res.structural) {
            reloadIframeFromSource(selected.veId, lastScrollYRef.current, selected.matchIndex);
        } else {
            postToIframe("patch-attr", { veId: selected.veId, attr, value });
        }
    };

    const handleRestoreV1 = useCallback(async () => {
        if (restoringV1) return;
        setRestoringV1(true);
        setError("");
        try {
            const v1Screen = await api.getScreen(sessionId, screen.id, v1Version);
            if (!sourceStateRef.current) return;
            pushUndoSnapshot();
            sourceStateRef.current = parseSourceHtml(v1Screen.html ?? "");
            setSelected(null);
            syncDerivedMeta(constraints, "");
            reloadIframeFromSource("", 0);
            setConfirmRestoreV1(false);
            setNotice(`Đã khôi phục nội dung từ bản gốc v${v1Version} (nhấn Ctrl+Z để hoàn tác).`);
        } catch (err) {
            setError(err instanceof Error ? err.message : `Không thể khôi phục về v${v1Version}.`);
        } finally {
            setRestoringV1(false);
        }
    }, [
        constraints,
        pushUndoSnapshot,
        reloadIframeFromSource,
        restoringV1,
        screen.id,
        sessionId,
        syncDerivedMeta,
        v1Version,
    ]);

    const selectedDetails = useMemo(() => {
        if (!selected || !sourceStateRef.current) return null;
        return getElementDetails(sourceStateRef.current.fragment, selected.veId, lockedMap);
    }, [selected, lockedMap]);

    const prototypeLinks = useMemo(() => {
        const st = sourceStateRef.current;
        if (!st) return [];
        const links: { veId: string; label: string; targetId: string }[] = [];
        const walk = (root: ParentNode) => {
            for (const el of Array.from(root.children)) {
                const gotoId = el.getAttribute("data-goto");
                const veId = el.getAttribute("data-ve-id");
                if (gotoId && veId) {
                    const text = (el.textContent || "").trim().slice(0, 32);
                    links.push({
                        veId,
                        label: text || `<${el.tagName.toLowerCase()}>`,
                        targetId: gotoId,
                    });
                }
                if (el.tagName.toLowerCase() === "template") {
                    walk((el as HTMLTemplateElement).content);
                } else {
                    walk(el);
                }
            }
        };
        walk(st.fragment);
        return links;
    }, [layers]);

    const commitSave = useCallback(
        async (html: string, note: string) => {
            setSaving(true);
            setError("");
            try {
                const saved = await api.saveScreen(sessionId, screen.id, {
                    name: screen.name,
                    platform: screen.platform,
                    html,
                    note,
                    expected_version: screen.version,
                });
                setPendingViolations(null);
                setNotice(`Đã lưu phiên bản v${saved.version}.`);
                onSaved(saved);
            } catch (err) {
                setError(err instanceof Error ? err.message : "Không thể lưu màn hình.");
            } finally {
                setSaving(false);
            }
        },
        [sessionId, screen.id, screen.name, screen.platform, screen.version, onSaved],
    );

    const handleSaveClick = async () => {
        const st = sourceStateRef.current;
        if (!st || saving) return;
        const html = serializeCleanHtml(st);
        if (!html) {
            setError("Nội dung màn hình đang trống.");
            return;
        }
        setSaving(true);
        setError("");
        setNotice("");
        try {
            const check = await api.validateScreenBa(sessionId, screen.id, html);
            if (!check.valid && check.violations.length > 0) {
                setPendingViolations({ html, violations: check.violations });
                setSaving(false);
                return;
            }
            await commitSave(html, "Chỉnh sửa trực quan (Visual Inspector)");
        } catch (err) {
            setError(err instanceof Error ? err.message : "Lỗi kiểm tra BA Package Guard.");
            setSaving(false);
        }
    };

    const handleExportAsset = async () => {
        const st = sourceStateRef.current;
        if (!st || exporting) return;
        setExporting(true);
        setError("");
        try {
            const rawHtml = selected ? getElementCleanHtml(st.fragment, selected.veId) : serializeCleanHtml(st);
            const cleanHtml = rawHtml || serializeCleanHtml(st);
            const safeSlug = (selected ? `${screen.name}-${selected.tag}` : screen.name)
                .toLowerCase()
                .replace(/[^a-z0-9-_]+/gi, "-")
                .replace(/^-|-$/g, "") || "export";

            const triggerDownload = (blob: Blob, ext: string) => {
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `${safeSlug}.${ext}`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            };

            if (exportFormat === "html") {
                triggerDownload(new Blob([cleanHtml], { type: "text/html;charset=utf-8" }), "html");
                setNotice(`Đã xuất ${safeSlug}.html`);
                return;
            }

            const w = selected
                ? Math.max(40, Math.round(parseFloat(selected.computedStyles.rectWidth || selected.computedStyles.width || "320")))
                : screen.width || 390;
            const h = selected
                ? Math.max(32, Math.round(parseFloat(selected.computedStyles.rectHeight || selected.computedStyles.height || "200")))
                : frameHeight;
            const styleTags = Array.from(baseDocRef.current.matchAll(/<style[^>]*>[\s\S]*?<\/style>/gi))
                .map((m) => m[0])
                .join("\n");
            const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;overflow:hidden;font-family:system-ui,sans-serif;">${styleTags}${cleanHtml}</div></foreignObject></svg>`;

            if (exportFormat === "svg") {
                triggerDownload(new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" }), "svg");
                setNotice(`Đã xuất ${safeSlug}.svg`);
                return;
            }

            const scaleNum = Number(exportScale) || 1;
            const svgBlob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
            const svgUrl = URL.createObjectURL(svgBlob);
            await new Promise<void>((resolve, reject) => {
                const imgEl = new window.Image();
                imgEl.onload = () => {
                    const canvas = document.createElement("canvas");
                    canvas.width = w * scaleNum;
                    canvas.height = h * scaleNum;
                    const ctx = canvas.getContext("2d");
                    if (!ctx) {
                        URL.revokeObjectURL(svgUrl);
                        reject(new Error("Canvas không khả dụng."));
                        return;
                    }
                    ctx.scale(scaleNum, scaleNum);
                    ctx.drawImage(imgEl, 0, 0);
                    canvas.toBlob((pngBlob) => {
                        URL.revokeObjectURL(svgUrl);
                        if (pngBlob) {
                            triggerDownload(pngBlob, "png");
                            setNotice(`Đã xuất ${safeSlug}@${scaleNum}x.png`);
                            resolve();
                        } else {
                            reject(new Error("Không thể tạo ảnh PNG từ DOM này (thử định dạng SVG/HTML)."));
                        }
                    }, "image/png");
                };
                imgEl.onerror = () => {
                    URL.revokeObjectURL(svgUrl);
                    reject(new Error("Không thể kết xuất PNG trực tiếp trên trình duyệt; hãy thử SVG hoặc HTML."));
                };
                imgEl.src = svgUrl;
            });
        } catch (err) {
            setError(err instanceof Error ? err.message : "Xuất tệp thất bại.");
        } finally {
            setExporting(false);
        }
    };

    const styleVal = (prop: string, computedKey?: string): string => {
        if (!selected) return "";
        if (selected.inlineStyles[prop] !== undefined) return selected.inlineStyles[prop];
        if (computedKey && selected.computedStyles[computedKey]) return selected.computedStyles[computedKey];
        return "";
    };

    const filteredLayers = useMemo(() => filterLayerTree(layers, layerSearch), [layers, layerSearch]);
    const selectedAncestorIds = useMemo(() => new Set(breadcrumb.map((b) => b.veId)), [breadcrumb]);

    const filteredBlocks = useMemo(() => {
        const q = blockSearch.trim().toLowerCase();
        if (!q) return VISUAL_BLOCKS;
        return VISUAL_BLOCKS.filter(
            (b) => b.label.toLowerCase().includes(q) || b.category.toLowerCase().includes(q),
        );
    }, [blockSearch]);

    const filteredIcons = useMemo(() => {
        const q = iconSearch.trim().toLowerCase();
        if (!q) return LUCIDE_ICON_CATALOG;
        return LUCIDE_ICON_CATALOG.filter(
            (item) => item.name.toLowerCase().includes(q) || item.label.toLowerCase().includes(q),
        );
    }, [iconSearch]);

    const projectFontKeys = useMemo(() => new Set(projectFonts.map((f) => f.toLowerCase())), [projectFonts]);

    const allFontEntries = useMemo(() => {
        const seen = new Set<string>();
        const list: (FontEntry & { isProject: boolean })[] = [];
        for (const pf of projectFonts) {
            const key = pf.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            const known = FONT_CATALOG.find((c) => c.name.toLowerCase() === key);
            if (known) {
                list.push({ ...known, isProject: true });
            } else {
                list.push({ name: pf, category: "sans-serif", vietnamese: true, isGoogle: true, isProject: true });
            }
        }
        for (const entry of FONT_CATALOG) {
            const key = entry.name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            list.push({ ...entry, isProject: projectFontKeys.has(key) });
        }
        return list;
    }, [projectFonts, projectFontKeys]);

    const filteredFontEntries = useMemo(() => {
        const q = fontSearch.trim().toLowerCase();
        return allFontEntries.filter((entry) => {
            if (fontCategory === "project" && !entry.isProject) return false;
            if (fontCategory === "vietnamese" && !entry.vietnamese) return false;
            if (
                fontCategory !== "all" &&
                fontCategory !== "project" &&
                fontCategory !== "vietnamese" &&
                entry.category !== fontCategory
            ) {
                return false;
            }
            if (q && !entry.name.toLowerCase().includes(q)) return false;
            return true;
        });
    }, [allFontEntries, fontCategory, fontSearch]);

    useEffect(() => {
        if (projectFonts.length) {
            ensureDocumentFontsLoaded(projectFonts);
        }
    }, [projectFonts]);

    useEffect(() => {
        if (activePopover !== "fonts") return;
        const googleNames = filteredFontEntries.filter((f) => f.isGoogle).map((f) => f.name);
        if (googleNames.length) {
            ensureDocumentFontsLoaded(googleNames);
        }
    }, [activePopover, filteredFontEntries]);

    const applyFontFamily = (fontName: string) => {
        const clean = fontName.trim();
        if (!clean) return;
        const url = buildGoogleFontUrl(clean);
        if (url) {
            ensureDocumentFontsLoaded([clean]);
            postToIframe("load-font", { family: clean, url });
        }
        updateStyleProp("font-family", formatFontFamilyCss(clean));
        setActivePopover(null);
    };

    const filteredColorTokens = useMemo(() => {
        const q = tokenSearch.trim().toLowerCase();
        if (!q) return themeTokens.colors;
        return themeTokens.colors.filter(
            (t) => t.name.toLowerCase().includes(q) || t.value.toLowerCase().includes(q),
        );
    }, [themeTokens.colors, tokenSearch]);

    const totalRules =
        (constraints?.required_fields.length ?? 0) +
        (constraints?.required_actions.length ?? 0) +
        (constraints?.business_rules.length ?? 0);

    const frameWidth = screen.width || 390;

    useEffect(() => {
        const el = stageScrollRef.current;
        if (!el) return;
        const measure = () => {
            if (compareV1) {
                const availH = Math.max(280, el.clientHeight - 24 - COMPARE_COL_HEADER_HEIGHT - DOCK_RESERVED_HEIGHT);
                const availW = Math.max(240, el.clientWidth - 32 - COMPARE_COL_GAP);
                const targetH = Math.max(frameHeight, v1Height);
                const nextScale = Math.max(
                    MIN_FIT_SCALE_COMPARE,
                    Math.min(1, availH / targetH, availW / (frameWidth * 2)),
                );
                setFitScale(Number(nextScale.toFixed(3)));
            } else {
                const availH = Math.max(300, el.clientHeight - 28 - DOCK_RESERVED_HEIGHT);
                const availW = Math.max(240, el.clientWidth - 32);
                const nextScale = Math.max(
                    MIN_FIT_SCALE_SINGLE,
                    Math.min(1, availH / frameHeight, availW / frameWidth),
                );
                setFitScale(Number(nextScale.toFixed(3)));
            }
        };
        measure();
        const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
        ro?.observe(el);
        window.addEventListener("resize", measure);
        return () => {
            ro?.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [frameHeight, v1Height, frameWidth, leftPanelOpen, leftPanelWidth, rightPanelWidth, loading, compareV1]);

    const effectiveScale = customZoomPct === null ? fitScale : customZoomPct / 100;
    const isHandActive = canvasTool === "hand" || spacePanning;

    // Derived properties for selected element
    const activeDisplay = selected ? selected.inlineStyles.display || selected.computedStyles.display || "" : "";
    const isFlexOrGrid = activeDisplay === "flex" || activeDisplay === "inline-flex" || activeDisplay === "grid";
    const showAutoLayoutBody = isFlexOrGrid || autoLayoutExpanded;
    const borderWidthProp = borderSide === "all" ? "border-width" : `border-${borderSide}-width`;
    const borderColorProp = borderSide === "all" ? "border-color" : `border-${borderSide}-color`;
    const borderStyleProp = borderSide === "all" ? "border-style" : `border-${borderSide}-style`;

    const strokeIsOutside = Boolean(
        selected && (selected.inlineStyles["outline-width"] || selected.inlineStyles["outline-color"] || selected.inlineStyles["outline-style"]),
    );
    const activeStrokeWidth = selected
        ? strokeIsOutside
            ? selected.inlineStyles["outline-width"] || ""
            : selected.inlineStyles[borderWidthProp] || ""
        : "";
    const activeStrokeColor = selected
        ? strokeIsOutside
            ? selected.inlineStyles["outline-color"] || ""
            : selected.inlineStyles[borderColorProp] || ""
        : "";
    const computedStrokeWidth = selected ? selected.computedStyles.borderWidth || "0px" : "0px";
    const strokeExplicitlyDisabled = Boolean(
        selected &&
            (selected.inlineStyles[borderStyleProp] === "none" || selected.inlineStyles["border-style"] === "none") &&
            !strokeIsOutside,
    );
    const hasActiveStroke = Boolean(
        strokeOpenManual ||
            (!strokeExplicitlyDisabled &&
                (activeStrokeWidth ||
                    activeStrokeColor ||
                    (selected && parseFloat(computedStrokeWidth) > 0 && selected.computedStyles.borderStyle !== "none"))),
    );

    const transformProps = parseTransformProps(
        selected?.inlineStyles.transform || selected?.computedStyles.transform,
        Boolean(selected?.computedStyles.rotate && selected.computedStyles.rotate !== "none"),
    );
    const effectivePosition = selected?.inlineStyles.position || selected?.computedStyles.position || "static";
    const positionReference = selected?.positionReference || null;
    const frameCoordinateMode = effectivePosition === "absolute" || effectivePosition === "fixed";
    const frameCoordinateEditable = Boolean(frameCoordinateMode && positionReference?.editable);
    const positionReferenceReason = !positionReference
        ? "Chưa xác định được khung tham chiếu CSS; hãy chỉnh Offset trong CSS nâng cao."
        : positionReference.reasons.map((reason) => {
              if (reason === "transformed-element") return "Phần tử có transform nên mép hộp và offset không cùng hệ tọa độ.";
              if (reason === "transformed-reference") return "Khung tham chiếu có transform nên không thể đổi chính xác tọa độ sang CSS offset.";
              if (reason === "dual-horizontal-anchor") return "Phần tử đang neo đồng thời left và right; chỉnh qua CSS nâng cao.";
              return "Phần tử đang neo đồng thời top và bottom; chỉnh qua CSS nâng cao.";
          }).join(" ");
    const alignmentMode = selected ? getAlignmentMode(selected) : { kind: "unsupported", horizontal: false, vertical: false, description: "" } as AlignmentMode;
    const positionModePreviewActive = Boolean(
        selected && pendingPositionPreview?.screenId === screen.id && pendingPositionPreview.veId === selected.veId,
    );
    const transformEditTitle = transformProps.canEdit
        ? ""
        : "Transform hiện tại chưa thể tách riêng an toàn; các nút xoay/lật bị khóa để giữ nguyên hình. Hãy chỉnh trong CSS nâng cao.";
    const currentOpacityPct = selected
        ? Math.round(Number(selected.inlineStyles.opacity ?? selected.computedStyles.opacity ?? 1) * 100)
        : 100;
    const currentFontPrimary = selected
        ? (selected.inlineStyles["font-family"] || selected.computedStyles.fontFamily || "Inter")
              .split(",")[0]
              ?.replace(/["']/g, "")
              .trim() || "Inter"
        : "Inter";

    const hasShadow = Boolean(
        selected &&
            ((selected.inlineStyles["box-shadow"] && selected.inlineStyles["box-shadow"] !== "none") ||
                (!selected.inlineStyles["box-shadow"] &&
                    selected.computedStyles.boxShadow &&
                    selected.computedStyles.boxShadow !== "none")),
    );
    const hasLayerBlur = Boolean(
        selected?.inlineStyles.filter && selected.inlineStyles.filter.includes("blur("),
    );
    const hasBackdropBlur = Boolean(
        selected?.inlineStyles["backdrop-filter"] && selected.inlineStyles["backdrop-filter"].includes("blur("),
    );

    const screenList = screens && screens.length ? screens : [screen];
    const hasBlockingNavigationViolation = Boolean(
        pendingViolations?.violations.some((violation) => violation.code === "MISSING_NAVIGATION_TARGET"),
    );

    const renderTokenPopover = (targetProp: string, popoverId: "text-tokens" | "fill-tokens" | "stroke-tokens") => {
        if (activePopover !== popoverId || !selected) return null;
        return (
            <div className="vi-popover">
                <div className="vi-popover-head">
                    <span>Design System Tokens ({themeTokens.colors.length})</span>
                    <button type="button" className="vi-icon-btn" onClick={() => setActivePopover(null)}>
                        <X size={12} />
                    </button>
                </div>
                <input
                    type="text"
                    className="vi-input"
                    placeholder="Tìm token màu…"
                    value={tokenSearch}
                    onChange={(e) => setTokenSearch(e.target.value)}
                />
                <div className="vi-token-swatches-grid">
                    {filteredColorTokens.map((tok) => {
                        const varExpr = `var(${tok.cssVar})`;
                        const isActive = (selected.inlineStyles[targetProp] || "").trim().toLowerCase() === varExpr.toLowerCase();
                        return (
                            <button
                                key={tok.cssVar}
                                type="button"
                                className={`vi-token-swatch ${isActive ? "active" : ""}`}
                                style={{ backgroundColor: tok.value }}
                                title={`${tok.name} (${tok.cssVar}: ${tok.value})`}
                                onClick={() => {
                                    if (popoverId === "stroke-tokens" && !strokeIsOutside && !selected.inlineStyles[borderStyleProp]) {
                                        updateMultipleStyleProps({
                                            [borderStyleProp]: "solid",
                                            [borderWidthProp]: selected.inlineStyles[borderWidthProp] || "1px",
                                            [targetProp]: varExpr,
                                        });
                                    } else {
                                        updateStyleProp(targetProp, varExpr);
                                    }
                                    setActivePopover(null);
                                }}
                            />
                        );
                    })}
                    {!filteredColorTokens.length && (
                        <span className="vi-label">Không tìm thấy token phù hợp.</span>
                    )}
                </div>
            </div>
        );
    };

    return (
        <section
            className={`vi-editor-shell ${resizingPanel ? "vi-resizing-panels" : ""}`}
            aria-label="Trình chỉnh sửa trực quan Figma UI3"
        >
            {error && (
                <div className="vi-status-banner error">
                    <span>{error}</span>
                    <button type="button" className="vi-icon-btn" onClick={() => setError("")}>
                        <X size={13} />
                    </button>
                </div>
            )}
            {notice && (
                <div className="vi-status-banner notice">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <CheckCircle2 size={14} /> {notice}
                    </span>
                    <button type="button" className="vi-icon-btn" onClick={() => setNotice("")}>
                        <X size={13} />
                    </button>
                </div>
            )}

            <div className="vi-editor-workspace">
                {/* Left Tier 1: Figma Icon Rail */}
                <nav className="vi-icon-rail" aria-label="Thanh công cụ bên trái">
                    <div className="vi-rail-group">
                        <button
                            type="button"
                            className={`vi-rail-btn ${leftPanelOpen && railTab === "layers" ? "active" : ""}`}
                            title="Màn hình & Lớp (Pages & Layers)"
                            onClick={() => {
                                if (leftPanelOpen && railTab === "layers") setLeftPanelOpen(false);
                                else {
                                    setRailTab("layers");
                                    setLeftPanelOpen(true);
                                }
                            }}
                        >
                            <Layers size={16} />
                        </button>
                        <button
                            type="button"
                            className={`vi-rail-btn ${leftPanelOpen && railTab === "assets" ? "active" : ""}`}
                            title="Khối UI (Assets / Blocks)"
                            onClick={() => {
                                if (leftPanelOpen && railTab === "assets") setLeftPanelOpen(false);
                                else {
                                    setRailTab("assets");
                                    setLeftPanelOpen(true);
                                }
                            }}
                        >
                            <LayoutGrid size={16} />
                        </button>
                        <button
                            type="button"
                            className={`vi-rail-btn ${leftPanelOpen && railTab === "variables" ? "active" : ""}`}
                            title="Biến thiết kế (Design Tokens)"
                            onClick={() => {
                                if (leftPanelOpen && railTab === "variables") setLeftPanelOpen(false);
                                else {
                                    setRailTab("variables");
                                    setLeftPanelOpen(true);
                                }
                            }}
                        >
                            <Settings2 size={16} />
                        </button>
                        <button
                            type="button"
                            className={`vi-rail-btn ${leftPanelOpen && railTab === "ba" ? "active" : ""}`}
                            title="BA Package Guard"
                            onClick={() => {
                                if (leftPanelOpen && railTab === "ba") setLeftPanelOpen(false);
                                else {
                                    setRailTab("ba");
                                    setLeftPanelOpen(true);
                                }
                            }}
                        >
                            <ShieldCheck size={16} />
                            {pendingViolations && (
                                <span className="vi-rail-badge">{pendingViolations.violations.length}</span>
                            )}
                        </button>
                    </div>
                    <div className="vi-rail-group">
                        <button
                            type="button"
                            className="vi-rail-btn"
                            title={leftPanelOpen ? "Thu gọn bảng trái" : "Mở rộng bảng trái"}
                            onClick={() => setLeftPanelOpen((v) => !v)}
                        >
                            <PanelLeft size={16} />
                        </button>
                        <button
                            type="button"
                            className="vi-rail-btn"
                            title="Thoát Visual Editor"
                            onClick={onClose}
                        >
                            <ArrowLeft size={16} />
                        </button>
                    </div>
                </nav>

                {/* Left Tier 2: Panel Content */}
                {leftPanelOpen && (
                    <>
                        <aside className="vi-left-panel" style={{ width: leftPanelWidth }} aria-label="Bảng điều hướng trái">
                            <div className="vi-left-header">
                                <div className="vi-left-title-wrap">
                                    <span className="vi-left-title" title={screen.name}>
                                        {screen.name}
                                    </span>
                                    <span className="vi-left-sub">
                                        v{screen.version} · {frameWidth}×{frameHeight}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    className="vi-icon-btn"
                                    title="Đóng trình chỉnh sửa"
                                    onClick={onClose}
                                >
                                    <X size={13} />
                                </button>
                            </div>

                            {railTab === "layers" && (
                                <>
                                    <div className="vi-pages-section">
                                        <button
                                            type="button"
                                            className="vi-pages-head"
                                            onClick={() => setPagesOpen((v) => !v)}
                                        >
                                            <span>Pages ({screenList.length})</span>
                                            {pagesOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                        </button>
                                        {pagesOpen && (
                                            <div className="vi-pages-list">
                                                {screenList.map((s, idx) => (
                                                    <button
                                                        key={s.id}
                                                        type="button"
                                                        className={`vi-page-row ${s.id === screen.id ? "active" : ""}`}
                                                        onClick={() => onSelectScreen?.(s.id)}
                                                    >
                                                        <span className="vi-page-row-name">
                                                            #{idx + 1} {s.name}
                                                        </span>
                                                        <span className="vi-page-ver">v{s.version}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    <div className="vi-panel-search-box">
                                        <div className="vi-panel-section-label">
                                            <span>Layers</span>
                                        </div>
                                        <div className="vi-layer-search-wrap">
                                            <Search size={12} className="vi-layer-search-icon" />
                                            <input
                                                type="text"
                                                className="vi-layer-search-input"
                                                placeholder="Tìm lớp…"
                                                aria-label="Tìm lớp"
                                                value={layerSearch}
                                                onChange={(e) => setLayerSearch(e.target.value)}
                                            />
                                            {layerSearch && (
                                                <button
                                                    type="button"
                                                    className="vi-layer-search-clear"
                                                    aria-label="Xóa tìm kiếm lớp"
                                                    onClick={() => setLayerSearch("")}
                                                >
                                                    <X size={11} />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <div className="vi-left-scroll">
                                        {filteredLayers.length === 0 ? (
                                            <div className="vi-empty-selection" style={{ margin: 4, padding: "12px 10px" }}>
                                                Không tìm thấy lớp phù hợp.
                                            </div>
                                        ) : (
                                            filteredLayers.map((node) => (
                                                <LayerTreeItem
                                                    key={node.veId}
                                                    node={node}
                                                    depth={0}
                                                    selectedVeId={selected?.veId || ""}
                                                    selectedAncestorIds={selectedAncestorIds}
                                                    forceExpand={Boolean(layerSearch.trim())}
                                                    onSelect={(veId) => postToIframe("select-ve", { veId, scrollIntoView: true })}
                                                    onToggleVisibility={handleToggleLayerVisibility}
                                                    onDropMove={(sourceId, targetId, pos) => handleDropMove(sourceId, targetId, pos)}
                                                />
                                            ))
                                        )}
                                    </div>
                                </>
                            )}

                            {railTab === "assets" && (
                                <>
                                    <div className="vi-panel-search-box">
                                        <div className="vi-panel-section-label">
                                            <span>Assets / Khối UI</span>
                                            <span className="vi-blocks-count">{filteredBlocks.length}</span>
                                        </div>
                                        <div className="vi-layer-search-wrap">
                                            <Search size={12} className="vi-layer-search-icon" />
                                            <input
                                                type="text"
                                                className="vi-layer-search-input"
                                                placeholder="Tìm khối (Input, Badge…)"
                                                aria-label="Tìm khối"
                                                value={blockSearch}
                                                onChange={(e) => setBlockSearch(e.target.value)}
                                            />
                                            {blockSearch && (
                                                <button
                                                    type="button"
                                                    className="vi-layer-search-clear"
                                                    onClick={() => setBlockSearch("")}
                                                >
                                                    <X size={11} />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <div className="vi-left-scroll">
                                        {filteredBlocks.length === 0 ? (
                                            <div className="vi-empty-selection" style={{ margin: 4, padding: "12px 10px" }}>
                                                Không tìm thấy khối phù hợp.
                                            </div>
                                        ) : (
                                            (["Cơ bản", "Biểu mẫu & UI", "Bố cục"] as const).map((cat) => {
                                                const items = filteredBlocks.filter((b) => b.category === cat);
                                                if (!items.length) return null;
                                                return (
                                                    <div key={cat} className="vi-blocks-cat">
                                                        <div className="vi-blocks-cat-head">
                                                            <h4>{cat}</h4>
                                                            <span className="vi-blocks-count">{items.length}</span>
                                                        </div>
                                                        <div className="vi-blocks-grid">
                                                            {items.map((blk) => (
                                                                <div
                                                                    key={blk.id}
                                                                    className="vi-block-card"
                                                                    draggable
                                                                    title="Nhấp để chèn hoặc kéo-thả vào màn hình"
                                                                    onClick={() => handleInsertBlock(selected?.veId || null, "after", blk.html)}
                                                                    onDragStart={(e) => {
                                                                        e.dataTransfer.effectAllowed = "copy";
                                                                        e.dataTransfer.setData("application/x-vi-block", blk.html);
                                                                    }}
                                                                >
                                                                    <div className="vi-block-title">
                                                                        <Plus size={12} style={{ color: "var(--vi-accent)", flexShrink: 0 }} />
                                                                        <span>{blk.label}</span>
                                                                    </div>
                                                                    <div className="vi-block-actions">
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                handleInsertBlock(selected?.veId || null, "before", blk.html);
                                                                            }}
                                                                        >
                                                                            Trước
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                handleInsertBlock(selected?.veId || null, "inside", blk.html);
                                                                            }}
                                                                        >
                                                                            Trong
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                handleInsertBlock(selected?.veId || null, "after", blk.html);
                                                                            }}
                                                                        >
                                                                            Sau
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>
                                </>
                            )}

                            {railTab === "variables" && (
                                <>
                                    <div className="vi-panel-search-box">
                                        <div className="vi-panel-section-label">
                                            <span>Variables / Design Tokens</span>
                                            <span className="vi-blocks-count">{themeTokens.colors.length}</span>
                                        </div>
                                        <div className="vi-layer-search-wrap">
                                            <Search size={12} className="vi-layer-search-icon" />
                                            <input
                                                type="text"
                                                className="vi-layer-search-input"
                                                placeholder="Tìm token màu…"
                                                value={tokenSearch}
                                                onChange={(e) => setTokenSearch(e.target.value)}
                                            />
                                        </div>
                                    </div>
                                    <div className="vi-left-scroll">
                                        <div className="vi-blocks-cat">
                                            <div className="vi-blocks-cat-head">
                                                <h4>Màu sắc (@theme)</h4>
                                                <span className="vi-blocks-count">{filteredColorTokens.length}</span>
                                            </div>
                                            <div className="vi-token-list">
                                                {filteredColorTokens.map((tok) => {
                                                    const varExpr = `var(${tok.cssVar})`;
                                                    return (
                                                        <div key={tok.cssVar} className="vi-token-row">
                                                            <div className="vi-token-row-info">
                                                                <span
                                                                    className="vi-token-swatch"
                                                                    style={{ backgroundColor: tok.value, flexShrink: 0 }}
                                                                />
                                                                <div style={{ minWidth: 0 }}>
                                                                    <div className="vi-token-row-name">{tok.name}</div>
                                                                    <div className="vi-token-row-val">{tok.value}</div>
                                                                </div>
                                                            </div>
                                                            {selected && (
                                                                <div className="vi-token-apply-btns">
                                                                    <button
                                                                        type="button"
                                                                        className="vi-mini-btn"
                                                                        title="Áp dụng vào Nền (Fill)"
                                                                        onClick={() => updateStyleProp("background-color", varExpr)}
                                                                    >
                                                                        Nền
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        className="vi-mini-btn"
                                                                        title="Áp dụng vào Chữ"
                                                                        onClick={() => updateStyleProp("color", varExpr)}
                                                                    >
                                                                        Chữ
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                        {themeTokens.radii.length > 0 && (
                                            <div className="vi-blocks-cat">
                                                <div className="vi-blocks-cat-head">
                                                    <h4>Bo góc (Radius)</h4>
                                                    <span className="vi-blocks-count">{themeTokens.radii.length}</span>
                                                </div>
                                                <div className="vi-token-chips">
                                                    {themeTokens.radii.map((tok) => (
                                                        <button
                                                            key={tok.cssVar}
                                                            type="button"
                                                            className="vi-token-chip"
                                                            disabled={!selected}
                                                            onClick={() => updateStyleProp("border-radius", `var(${tok.cssVar})`)}
                                                        >
                                                            {tok.name} ({tok.value})
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </>
                            )}

                            {railTab === "ba" && (
                                <div className="vi-left-scroll">
                                    <div className="vi-ba-panel">
                                        <div className="vi-ba-card">
                                            <h4>BA Package Guard: Warn &amp; Override</h4>
                                            <span style={{ color: "var(--vi-text-muted)", lineHeight: 1.45 }}>
                                                Thành phần bắt buộc được khóa xóa nhầm trên canvas; nếu thiếu yêu cầu BA khi lưu, hệ thống sẽ cảnh báo trước khi cho phép xác nhận <strong>Vẫn lưu</strong>.
                                            </span>
                                        </div>

                                        <div className="vi-ba-card">
                                            <h4>Trường bắt buộc ({constraints?.required_fields.length ?? 0})</h4>
                                            {constraints?.required_fields.length ? (
                                                <ul className="vi-ba-list">
                                                    {constraints.required_fields.map((item, idx) => (
                                                        <li key={`${item.label}-${idx}`}>
                                                            <strong>{item.label}</strong> <small>({item.rule})</small>
                                                        </li>
                                                    ))}
                                                </ul>
                                            ) : (
                                                <span style={{ color: "var(--vi-text-subtle)" }}>Chưa có trường bắt buộc riêng.</span>
                                            )}
                                        </div>

                                        <div className="vi-ba-card">
                                            <h4>Hành động bắt buộc ({constraints?.required_actions.length ?? 0})</h4>
                                            {constraints?.required_actions.length ? (
                                                <ul className="vi-ba-list">
                                                    {constraints.required_actions.map((item, idx) => (
                                                        <li key={`${item.label}-${idx}`}>
                                                            <strong>{item.label}</strong> <small>({item.rule})</small>
                                                        </li>
                                                    ))}
                                                </ul>
                                            ) : (
                                                <span style={{ color: "var(--vi-text-subtle)" }}>Chưa có nút bắt buộc riêng.</span>
                                            )}
                                        </div>

                                        <div className="vi-ba-card">
                                            <h4>Business Rules ({constraints?.business_rules.length ?? 0})</h4>
                                            {constraints?.business_rules.length ? (
                                                <ul className="vi-ba-list">
                                                    {constraints.business_rules.map((rule) => (
                                                        <li key={rule.id}>
                                                            <strong>{rule.id}:</strong> {rule.description}
                                                        </li>
                                                    ))}
                                                </ul>
                                            ) : (
                                                <span style={{ color: "var(--vi-text-subtle)" }}>Không có rule bổ sung.</span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </aside>
                        <div
                            className="vi-panel-resizer"
                            role="separator"
                            aria-orientation="vertical"
                            title="Kéo để đổi độ rộng cột trái"
                            onMouseDown={(e) => {
                                e.preventDefault();
                                panelResizeRef.current = { panel: "left", startX: e.clientX, startWidth: leftPanelWidth };
                                setResizingPanel("left");
                            }}
                        />
                    </>
                )}

                {/* Center Canvas Stage */}
                <div className="vi-canvas-stage">
                    {compareV1 && (
                        <div className="vi-compare-bar">
                            <span className="vi-compare-bar-info">
                                So sánh trực tiếp: <strong>Bản gốc v{v1Version}</strong> ↔{" "}
                                <strong>Đang chỉnh sửa v{screen.version}</strong>
                            </span>
                            <div className="vi-compare-bar-actions">
                                {!confirmRestoreV1 ? (
                                    <button
                                        type="button"
                                        className="vi-mini-btn"
                                        disabled={restoringV1 || v1Loading}
                                        onClick={() => setConfirmRestoreV1(true)}
                                    >
                                        <RotateCcw size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                                        Khôi phục v{v1Version}
                                    </button>
                                ) : (
                                    <>
                                        <button
                                            type="button"
                                            className="vi-restore-confirm-btn"
                                            disabled={restoringV1}
                                            onClick={() => void handleRestoreV1()}
                                        >
                                            {restoringV1 ? "Đang khôi phục..." : `Xác nhận khôi phục v${v1Version}`}
                                        </button>
                                        <button
                                            type="button"
                                            className="vi-mini-btn"
                                            disabled={restoringV1}
                                            onClick={() => setConfirmRestoreV1(false)}
                                        >
                                            Hủy
                                        </button>
                                    </>
                                )}
                                <button
                                    type="button"
                                    className="vi-icon-btn"
                                    title="Đóng chế độ so sánh"
                                    onClick={() => {
                                        setConfirmRestoreV1(false);
                                        setCompareV1(false);
                                    }}
                                >
                                    <X size={13} />
                                </button>
                            </div>
                        </div>
                    )}

                    {loading && (
                        <div style={{ padding: 24, fontSize: 12.5, color: "var(--vi-text-muted)" }}>
                            Đang nạp trình chỉnh sửa trực quan…
                        </div>
                    )}

                    <div
                        className={`vi-canvas-scroll ${isHandActive ? "vi-hand-active" : ""} ${isPanningDrag ? "grabbing" : ""}`}
                        ref={stageScrollRef}
                        onMouseDown={(e) => {
                            if (!isHandActive || e.button !== 0 || !stageScrollRef.current) return;
                            e.preventDefault();
                            panDragRef.current = {
                                startX: e.clientX,
                                startY: e.clientY,
                                scrollLeft: stageScrollRef.current.scrollLeft,
                                scrollTop: stageScrollRef.current.scrollTop,
                            };
                            setIsPanningDrag(true);
                        }}
                        onMouseMove={(e) => {
                            if (!panDragRef.current || !stageScrollRef.current) return;
                            stageScrollRef.current.scrollLeft = panDragRef.current.scrollLeft - (e.clientX - panDragRef.current.startX);
                            stageScrollRef.current.scrollTop = panDragRef.current.scrollTop - (e.clientY - panDragRef.current.startY);
                        }}
                        onMouseUp={() => {
                            panDragRef.current = null;
                            setIsPanningDrag(false);
                        }}
                        onMouseLeave={() => {
                            panDragRef.current = null;
                            setIsPanningDrag(false);
                        }}
                    >
                        {!loading && srcDoc && (
                            <div className={`vi-compare-row ${compareV1 ? "comparing" : ""}`}>
                                {compareV1 && (
                                    <div key="v1-ref" className="vi-compare-col">
                                        <div className="vi-compare-col-head">
                                            <strong>Bản gốc · v{v1Version}</strong>
                                            <span className="vi-compare-badge">Chỉ xem</span>
                                        </div>
                                        <div
                                            className="vi-device-scale-box"
                                            style={{
                                                width: Math.round(frameWidth * effectiveScale),
                                                height: Math.round(v1Height * effectiveScale),
                                            }}
                                        >
                                            <div
                                                className="vi-device-frame vi-device-frame-ref"
                                                style={{
                                                    width: frameWidth,
                                                    height: v1Height,
                                                    transform: `scale(${effectiveScale})`,
                                                    transformOrigin: "top left",
                                                }}
                                            >
                                                {v1Loading ? (
                                                    <div className="vi-compare-placeholder">Đang tải bản gốc v{v1Version}…</div>
                                                ) : v1Error ? (
                                                    <div className="vi-compare-placeholder error">{v1Error}</div>
                                                ) : v1Doc ? (
                                                    <iframe
                                                        ref={v1IframeRef}
                                                        className="vi-device-iframe"
                                                        title={`${screen.name} — Bản gốc v${v1Version}`}
                                                        sandbox="allow-scripts allow-forms"
                                                        srcDoc={v1Doc}
                                                    />
                                                ) : null}
                                            </div>
                                        </div>
                                    </div>
                                )}
                                <div key="live-editor" className="vi-compare-col">
                                    {compareV1 && (
                                        <div className="vi-compare-col-head live">
                                            <strong>Đang chỉnh sửa · v{screen.version}</strong>
                                            <span className={`vi-compare-badge ${canUndo ? "dirty" : "live"}`}>
                                                {canUndo ? "Có thay đổi chưa lưu" : "Trực tiếp"}
                                            </span>
                                        </div>
                                    )}
                                    <div
                                        className="vi-device-scale-box"
                                        style={{
                                            width: Math.round(frameWidth * effectiveScale),
                                            height: Math.round(frameHeight * effectiveScale),
                                        }}
                                    >
                                        <div
                                            className="vi-device-frame vi-device-frame-live"
                                            style={{
                                                width: frameWidth,
                                                height: frameHeight,
                                                transform: `scale(${effectiveScale})`,
                                                transformOrigin: "top left",
                                            }}
                                        >
                                            <iframe
                                                ref={iframeRef}
                                                className="vi-device-iframe"
                                                title={`${screen.name} — Visual Inspector`}
                                                sandbox="allow-scripts allow-forms allow-popups"
                                                srcDoc={srcDoc}
                                            />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Figma Floating Bottom Canvas Dock */}
                    <div className="vi-floating-dock" role="toolbar" aria-label="Thanh công cụ Canvas Figma UI3">
                        <button
                            type="button"
                            className={`vi-dock-btn ${canvasTool === "select" && !spacePanning ? "active" : ""}`}
                            title="Chọn & sửa phần tử (V)"
                            onClick={() => setCanvasTool("select")}
                        >
                            <MousePointer2 size={14} />
                        </button>
                        <button
                            type="button"
                            className={`vi-dock-btn ${isHandActive ? "active" : ""}`}
                            title="Kéo trượt vùng nhìn (H hoặc giữ Space)"
                            onClick={() => setCanvasTool("hand")}
                        >
                            <Hand size={14} />
                        </button>
                        <span className="vi-dock-divider" aria-hidden />
                        <button
                            type="button"
                            className={`vi-dock-btn ${showOutlines ? "active" : ""}`}
                            title="Hiện/ẩn viền khung thành phần"
                            onClick={() => setShowOutlines((v) => !v)}
                        >
                            <SquareDashedMousePointer size={14} />
                        </button>
                        <button
                            type="button"
                            className={`vi-dock-btn ${compareV1 ? "active" : ""}`}
                            title={`So sánh song song với bản gốc v${v1Version}`}
                            onClick={() => {
                                setConfirmRestoreV1(false);
                                setCompareV1((v) => !v);
                            }}
                        >
                            <GitCompareArrows size={14} />
                        </button>
                        <button
                            type="button"
                            className={`vi-dock-btn ${previewMode ? "active" : ""}`}
                            title="Xem thử tương tác thật"
                            onClick={() => setPreviewMode((v) => !v)}
                        >
                            <Eye size={14} />
                        </button>
                        {screenStates.length > 0 && (
                            <>
                                <span className="vi-dock-divider" aria-hidden />
                                <select
                                    className="vi-dock-state-select"
                                    aria-label="Trạng thái màn hình"
                                    title="Chuyển trạng thái (data-state)"
                                    value={activeState}
                                    onChange={(e) => setActiveState(e.target.value)}
                                >
                                    <option value="">State: Mặc định</option>
                                    {screenStates.map((stName) => (
                                        <option key={stName} value={stName}>
                                            State: {stName}
                                        </option>
                                    ))}
                                </select>
                            </>
                        )}
                    </div>

                    {breadcrumb.length > 0 && (
                        <nav className="vi-breadcrumb-bar" aria-label="Cấu trúc phần tử đang chọn">
                            {breadcrumb.map((item, idx) => (
                                <span key={item.veId} className="vi-breadcrumb-seg">
                                    {idx > 0 && <ChevronRight size={11} className="vi-breadcrumb-sep" />}
                                    <button
                                        type="button"
                                        className={`vi-breadcrumb-btn ${idx === breadcrumb.length - 1 ? "active" : ""}`}
                                        onClick={() => postToIframe("select-ve", { veId: item.veId, scrollIntoView: true })}
                                    >
                                        {item.label}
                                    </button>
                                </span>
                            ))}
                        </nav>
                    )}
                </div>

                {/* Right Resizer & Right Inspector Sidebar */}
                <div
                    className="vi-panel-resizer"
                    role="separator"
                    aria-orientation="vertical"
                    title="Kéo để đổi độ rộng bảng thuộc tính"
                    onMouseDown={(e) => {
                        e.preventDefault();
                        panelResizeRef.current = { panel: "right", startX: e.clientX, startWidth: rightPanelWidth };
                        setResizingPanel("right");
                    }}
                />

                <aside className="vi-inspector" style={{ width: rightPanelWidth }} aria-label="Bảng thuộc tính Figma UI3">
                    {/* Right Top Bar (Undo/Redo, Preview ▶, BA Guard badge, Lưu) */}
                    <div className="vi-right-topbar">
                        <div className="vi-right-top-left">
                            <button
                                type="button"
                                className="vi-icon-btn"
                                title="Hoàn tác (Ctrl+Z)"
                                disabled={!canUndo}
                                onClick={applyUndo}
                            >
                                <Undo2 size={14} />
                            </button>
                            <button
                                type="button"
                                className="vi-icon-btn"
                                title="Làm lại (Ctrl+Y)"
                                disabled={!canRedo}
                                onClick={applyRedo}
                            >
                                <Redo2 size={14} />
                            </button>
                            <button
                                type="button"
                                className={`vi-icon-btn ${previewMode ? "active" : ""}`}
                                title="Xem thử tương tác thật (Preview)"
                                onClick={() => setPreviewMode((v) => !v)}
                            >
                                <Play size={14} />
                            </button>
                        </div>
                        <div className="vi-right-top-right">
                            <button
                                type="button"
                                className={`vi-guard-pill ${pendingViolations ? "warn" : ""}`}
                                title="Mở danh sách ràng buộc BA Guard"
                                onClick={() => {
                                    setRailTab("ba");
                                    setLeftPanelOpen(true);
                                }}
                            >
                                {pendingViolations ? <AlertTriangle size={12} /> : <ShieldCheck size={12} />}
                                {pendingViolations ? pendingViolations.violations.length : totalRules}
                            </button>
                            <button
                                type="button"
                                className="vi-save-btn"
                                disabled={loading || saving}
                                onClick={() => void handleSaveClick()}
                            >
                                <Save size={13} /> {saving ? "Đang lưu…" : "Lưu"}
                            </button>
                        </div>
                    </div>

                    {/* Right Tab Bar (Design | Prototype + Zoom %) */}
                    <div className="vi-right-tabbar">
                        <div className="vi-tab-pills" role="tablist">
                            <button
                                type="button"
                                role="tab"
                                aria-selected={inspectorTab === "design"}
                                className={`vi-tab-pill ${inspectorTab === "design" ? "active" : ""}`}
                                onClick={() => setInspectorTab("design")}
                            >
                                Design
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={inspectorTab === "prototype"}
                                className={`vi-tab-pill ${inspectorTab === "prototype" ? "active" : ""}`}
                                onClick={() => setInspectorTab("prototype")}
                            >
                                Prototype
                            </button>
                        </div>
                        <select
                            className="vi-zoom-select"
                            aria-label="Tỷ lệ zoom canvas"
                            value={customZoomPct === null ? "fit" : String(customZoomPct)}
                            onChange={(e) => {
                                const val = e.target.value;
                                setCustomZoomPct(val === "fit" ? null : Number(val));
                            }}
                        >
                            <option value="fit">{Math.round(fitScale * 100)}% (Vừa)</option>
                            {customZoomPct !== null && !ZOOM_PRESETS.includes(customZoomPct as (typeof ZOOM_PRESETS)[number]) && (
                                <option value={String(customZoomPct)}>{customZoomPct}%</option>
                            )}
                            {ZOOM_PRESETS.map((pct) => (
                                <option key={pct} value={String(pct)}>
                                    {pct}%
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Design Tab Body */}
                    {inspectorTab === "design" && (
                        <div className="vi-inspector-body">
                            {!selected ? (
                                <>
                                    <div className="vi-empty-selection">
                                        Nhấp chọn bất kỳ thành phần nào trên màn hình để chỉnh Position, Layout, Appearance, Typography, Fill, Stroke, Effects hoặc Export.
                                    </div>
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Export</span>
                                        </div>
                                        <div className="vi-export-row">
                                            <select
                                                className="vi-select"
                                                value={exportScale}
                                                onChange={(e) => setExportScale(e.target.value as "1" | "2" | "3")}
                                            >
                                                <option value="1">1x</option>
                                                <option value="2">2x</option>
                                                <option value="3">3x</option>
                                            </select>
                                            <select
                                                className="vi-select"
                                                value={exportFormat}
                                                onChange={(e) => setExportFormat(e.target.value as "png" | "svg" | "html")}
                                            >
                                                <option value="png">PNG</option>
                                                <option value="svg">SVG</option>
                                                <option value="html">HTML</option>
                                            </select>
                                        </div>
                                        <button
                                            type="button"
                                            className="vi-export-btn"
                                            disabled={exporting || loading}
                                            onClick={() => void handleExportAsset()}
                                        >
                                            {exporting ? "Đang xuất…" : `Export ${screen.name}`}
                                        </button>
                                    </section>
                                </>
                            ) : (
                                <>
                                    {/* Selection Header */}
                                    <div className="vi-sel-header">
                                        <div className="vi-sel-title-group">
                                            <span className="vi-sel-title">{getFigmaElementLabel(selected)}</span>
                                            <span className="vi-tag-badge" title={`<${selected.tag}>${selected.idAttr ? `#${selected.idAttr}` : ""}`}>
                                                &lt;{selected.tag}&gt;{selected.idAttr ? `#${selected.idAttr}` : ""}
                                            </span>
                                            {selectedDetails?.lockedByBa && (
                                                <span className="vi-ba-lock-badge" title={`Khóa xóa bởi BA Guard: ${selectedDetails.lockedByBa}`}>
                                                    <Lock size={10} /> BA
                                                </span>
                                            )}
                                        </div>
                                        <div className="vi-sel-actions">
                                            <button
                                                type="button"
                                                className="vi-icon-btn"
                                                title="Gom nhóm vào Frame Flex (Ctrl+G)"
                                                onClick={() => handleWrapGroupSelected(selected.veId)}
                                            >
                                                <Group size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                className="vi-icon-btn"
                                                title="Nhân bản (Ctrl+D)"
                                                onClick={() => handleDuplicateSelected(selected.veId)}
                                            >
                                                <Copy size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                className="vi-icon-btn danger"
                                                disabled={Boolean(selectedDetails?.lockedByBa)}
                                                title={
                                                    selectedDetails?.lockedByBa
                                                        ? `BA Guard khóa xóa (${selectedDetails.lockedByBa})`
                                                        : "Xóa phần tử (Del)"
                                                }
                                                onClick={() => handleDeleteSelected(selected.veId)}
                                            >
                                                <Trash2 size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                className={`vi-icon-btn ${activePopover === "attrs" ? "active" : ""}`}
                                                title="Thứ tự & Thuộc tính HTML"
                                                onClick={() => setActivePopover((p) => (p === "attrs" ? null : "attrs"))}
                                            >
                                                <MoreHorizontal size={13} />
                                            </button>
                                        </div>
                                    </div>

                                    {activePopover === "attrs" && (
                                        <div className="vi-section" style={{ background: "var(--vi-rail-bg)" }}>
                                            <div className="vi-popover-head">
                                                <span>Thứ tự DOM &amp; Thuộc tính</span>
                                                <button type="button" className="vi-icon-btn" onClick={() => setActivePopover(null)}>
                                                    <X size={12} />
                                                </button>
                                            </div>
                                            <div className="vi-field-row">
                                                <button
                                                    type="button"
                                                    className="vi-export-btn"
                                                    onClick={() => handleMoveStep(selected.veId, "up")}
                                                >
                                                    <ArrowUp size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} /> Đưa lên trước
                                                </button>
                                                <button
                                                    type="button"
                                                    className="vi-export-btn"
                                                    onClick={() => handleMoveStep(selected.veId, "down")}
                                                >
                                                    <ArrowDown size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} /> Đưa xuống sau
                                                </button>
                                            </div>
                                            <div className="vi-field">
                                                <label className="vi-label">HTML ID</label>
                                                <input
                                                    type="text"
                                                    className="vi-input"
                                                    placeholder="vd: btn-submit"
                                                    value={selected.idAttr}
                                                    onChange={(e) => updateAttribute("id", e.target.value)}
                                                />
                                            </div>
                                            {(selected.tag === "input" || selected.tag === "textarea") && (
                                                <div className="vi-field">
                                                    <label className="vi-label">Placeholder</label>
                                                    <input
                                                        type="text"
                                                        className="vi-input"
                                                        value={selected.placeholder}
                                                        onChange={(e) => updateAttribute("placeholder", e.target.value)}
                                                    />
                                                </div>
                                            )}
                                            {selected.tag === "a" && (
                                                <div className="vi-field">
                                                    <label className="vi-label">Liên kết (href)</label>
                                                    <input
                                                        type="text"
                                                        className="vi-input"
                                                        value={selected.href}
                                                        onChange={(e) => updateAttribute("href", e.target.value)}
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* 1. Position */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Position</span>
                                            <div className="vi-section-actions">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${activePopover === "pos-opts" ? "active" : ""}`}
                                                    title="Tùy chọn CSS Position, Z-Index & Overflow"
                                                    onClick={() => setActivePopover((p) => (p === "pos-opts" ? null : "pos-opts"))}
                                                >
                                                    <Settings2 size={13} />
                                                </button>
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <span className="vi-label">Alignment</span>
                                            <span className="vi-label">{alignmentMode.description}</span>
                                            <div className="vi-icon-bar-pair">
                                                <div className="vi-icon-bar">
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${alignmentIsActive(selected, alignmentMode, "horizontal", "start") ? "active" : ""}`}
                                                        title={`Căn trái · ${alignmentMode.description}`}
                                                        disabled={!alignmentMode.horizontal}
                                                        aria-pressed={alignmentIsActive(selected, alignmentMode, "horizontal", "start")}
                                                        onClick={() => alignSelected("horizontal", "start")}
                                                    >
                                                        <AlignStartVertical size={13} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${alignmentIsActive(selected, alignmentMode, "horizontal", "center") ? "active" : ""}`}
                                                        title={`Căn giữa ngang · ${alignmentMode.description}`}
                                                        disabled={!alignmentMode.horizontal}
                                                        aria-pressed={alignmentIsActive(selected, alignmentMode, "horizontal", "center")}
                                                        onClick={() => alignSelected("horizontal", "center")}
                                                    >
                                                        <AlignCenterVertical size={13} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${alignmentIsActive(selected, alignmentMode, "horizontal", "end") ? "active" : ""}`}
                                                        title={`Căn phải · ${alignmentMode.description}`}
                                                        disabled={!alignmentMode.horizontal}
                                                        aria-pressed={alignmentIsActive(selected, alignmentMode, "horizontal", "end")}
                                                        onClick={() => alignSelected("horizontal", "end")}
                                                    >
                                                        <AlignEndVertical size={13} />
                                                    </button>
                                                </div>
                                                <div className="vi-icon-bar">
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${alignmentIsActive(selected, alignmentMode, "vertical", "start") ? "active" : ""}`}
                                                        title={`Căn trên · ${alignmentMode.description}`}
                                                        disabled={!alignmentMode.vertical}
                                                        aria-pressed={alignmentIsActive(selected, alignmentMode, "vertical", "start")}
                                                        onClick={() => alignSelected("vertical", "start")}
                                                    >
                                                        <AlignStartHorizontal size={13} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${alignmentIsActive(selected, alignmentMode, "vertical", "center") ? "active" : ""}`}
                                                        title={`Căn giữa dọc · ${alignmentMode.description}`}
                                                        disabled={!alignmentMode.vertical}
                                                        aria-pressed={alignmentIsActive(selected, alignmentMode, "vertical", "center")}
                                                        onClick={() => alignSelected("vertical", "center")}
                                                    >
                                                        <AlignCenterHorizontal size={13} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${alignmentIsActive(selected, alignmentMode, "vertical", "end") ? "active" : ""}`}
                                                        title={`Căn dưới · ${alignmentMode.description}`}
                                                        disabled={!alignmentMode.vertical}
                                                        aria-pressed={alignmentIsActive(selected, alignmentMode, "vertical", "end")}
                                                        onClick={() => alignSelected("vertical", "end")}
                                                    >
                                                        <AlignEndHorizontal size={13} />
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <div className="vi-field-row">
                                                <ScrubNumberInput
                                                    key={`${screen.id}:${selected.veId}:left:${effectivePosition}:${positionReference?.veId || positionReference?.label || ""}:${positionReference?.anchorX || ""}`}
                                                    prefix="X"
                                                    placeholder="0px"
                                                    value={frameCoordinateMode && positionReference
                                                        ? `${positionReference.coordinateX}px`
                                                        : `${selected.computedStyles.rectX || "0"}px`}
                                                    disabled={positionModePreviewActive || (frameCoordinateMode && !frameCoordinateEditable)}
                                                    normalizeValue={normalizeFrameCoordinate}
                                                    title={frameCoordinateMode
                                                        ? positionReference?.editable ? `Tọa độ theo khung ${positionReference.label}; neo ${positionReference.anchorX}.` : positionReferenceReason
                                                        : positionModePreviewActive ? "Hãy áp dụng hoặc hủy xem trước CSS Position trước khi chỉnh tọa độ." : "Tọa độ X trên màn hình."}
                                                    onChange={(val) => {
                                                        if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                            if (frameCoordinateMode) updatePositionCoordinate("horizontal", val);
                                                            else updateScreenCoordinate("left", val);
                                                        }
                                                    }}
                                                    onScrubPreview={(val) => {
                                                        if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                            const updates = frameCoordinateMode
                                                                ? getPositionCoordinateStyleUpdates(selected, "horizontal", val)
                                                                : getScreenCoordinateStyleUpdates(selected, "left", val);
                                                            if (updates) postToIframe("patch-styles", { veId: selected.veId, updates });
                                                        }
                                                    }}
                                                    onScrubCancel={() => {
                                                        if (activeInspectorTargetRef.current.screenId === screen.id) {
                                                            const prop = frameCoordinateMode && positionReference?.anchorX === "right" ? "right" : "left";
                                                            if (!frameCoordinateMode && effectivePosition === "static") {
                                                                postToIframe("patch-styles", { veId: selected.veId, updates: { position: selected.inlineStyles.position || "", [prop]: selected.inlineStyles[prop] || "" } });
                                                            } else {
                                                                postToIframe("patch-style", { veId: selected.veId, prop, value: selected.inlineStyles[prop] || "" });
                                                            }
                                                        }
                                                    }}
                                                />
                                                <ScrubNumberInput
                                                    key={`${screen.id}:${selected.veId}:top:${effectivePosition}:${positionReference?.veId || positionReference?.label || ""}:${positionReference?.anchorY || ""}`}
                                                    prefix="Y"
                                                    placeholder="0px"
                                                    value={frameCoordinateMode && positionReference
                                                        ? `${positionReference.coordinateY}px`
                                                        : `${selected.computedStyles.rectY || "0"}px`}
                                                    disabled={positionModePreviewActive || (frameCoordinateMode && !frameCoordinateEditable)}
                                                    normalizeValue={normalizeFrameCoordinate}
                                                    title={frameCoordinateMode
                                                        ? positionReference?.editable ? `Tọa độ theo khung ${positionReference.label}; neo ${positionReference.anchorY}.` : positionReferenceReason
                                                        : positionModePreviewActive ? "Hãy áp dụng hoặc hủy xem trước CSS Position trước khi chỉnh tọa độ." : "Tọa độ Y trên màn hình."}
                                                    onChange={(val) => {
                                                        if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                            if (frameCoordinateMode) updatePositionCoordinate("vertical", val);
                                                            else updateScreenCoordinate("top", val);
                                                        }
                                                    }}
                                                    onScrubPreview={(val) => {
                                                        if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                            const updates = frameCoordinateMode
                                                                ? getPositionCoordinateStyleUpdates(selected, "vertical", val)
                                                                : getScreenCoordinateStyleUpdates(selected, "top", val);
                                                            if (updates) postToIframe("patch-styles", { veId: selected.veId, updates });
                                                        }
                                                    }}
                                                    onScrubCancel={() => {
                                                        if (activeInspectorTargetRef.current.screenId === screen.id) {
                                                            const prop = frameCoordinateMode && positionReference?.anchorY === "bottom" ? "bottom" : "top";
                                                            if (!frameCoordinateMode && effectivePosition === "static") {
                                                                postToIframe("patch-styles", { veId: selected.veId, updates: { position: selected.inlineStyles.position || "", [prop]: selected.inlineStyles[prop] || "" } });
                                                            } else {
                                                                postToIframe("patch-style", { veId: selected.veId, prop, value: selected.inlineStyles[prop] || "" });
                                                            }
                                                        }
                                                    }}
                                                />
                                            </div>
                                            {effectivePosition === "sticky" && (
                                                <span className="vi-label">Với sticky, top/left là ngưỡng bám khi cuộn.</span>
                                            )}
                                            {frameCoordinateMode && positionReference?.editable && (
                                                <span className="vi-label">Neo {positionReference.anchorX === "right" ? "phải" : "trái"} / {positionReference.anchorY === "bottom" ? "dưới" : "trên"} được giữ khi đổi tọa độ.</span>
                                            )}
                                            {frameCoordinateMode && !frameCoordinateEditable && (
                                                <span className="vi-label vi-warning-hint">{positionReferenceReason}</span>
                                            )}
                                        </div>

                                        <div className="vi-field">
                                            <span className="vi-label">Rotation</span>
                                            <div className="vi-field-row-rot">
                                                <ScrubNumberInput
                                                    key={`${screen.id}:${selected.veId}:rotation`}
                                                    prefix="∠"
                                                    unit="deg"
                                                    placeholder="0°"
                                                    value={transformProps.rotateDeg ? `${transformProps.rotateDeg}°` : ""}
                                                    disabled={!transformProps.canEdit}
                                                    title={transformEditTitle}
                                                    normalizeValue={normalizeRotation}
                                                    onChange={(val) => {
                                                        if (activeInspectorTargetRef.current.screenId !== screen.id || activeInspectorTargetRef.current.veId !== selected.veId) return;
                                                        const deg = parseFloat(val) || 0;
                                                        updateStyleProp(
                                                            "transform",
                                                            buildTransformValue(deg, transformProps.flipX, transformProps.flipY, transformProps.operations),
                                                        );
                                                    }}
                                                    onScrubPreview={(val) => {
                                                        const deg = parseFloat(val) || 0;
                                                        if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                            postToIframe("patch-style", {
                                                                veId: selected.veId,
                                                                prop: "transform",
                                                                value: buildTransformValue(deg, transformProps.flipX, transformProps.flipY, transformProps.operations),
                                                            });
                                                        }
                                                    }}
                                                    onScrubCancel={() => {
                                                        if (activeInspectorTargetRef.current.screenId === screen.id) {
                                                            postToIframe("patch-style", { veId: selected.veId, prop: "transform", value: selected.inlineStyles.transform || "" });
                                                        }
                                                    }}
                                                />
                                                <div className="vi-icon-bar" style={{ width: 96 }}>
                                                    <button
                                                        type="button"
                                                        className="vi-icon-bar-btn"
                                                        title={transformEditTitle || "Xoay theo chiều kim đồng hồ +90°"}
                                                        disabled={!transformProps.canEdit}
                                                        onClick={() =>
                                                            updateStyleProp(
                                                                "transform",
                                                                buildTransformValue(
                                                                    transformProps.rotateDeg + 90,
                                                                    transformProps.flipX,
                                                                    transformProps.flipY,
                                                                    transformProps.operations,
                                                                ),
                                                            )
                                                        }
                                                    >
                                                        <RotateCw size={12} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${transformProps.flipX ? "active" : ""}`}
                                                        title={transformEditTitle || "Lật ngang"}
                                                        disabled={!transformProps.canEdit}
                                                        aria-pressed={transformProps.flipX}
                                                        onClick={() =>
                                                            updateStyleProp(
                                                                "transform",
                                                                buildTransformValue(
                                                                    transformProps.rotateDeg,
                                                                    !transformProps.flipX,
                                                                    transformProps.flipY,
                                                                    transformProps.operations,
                                                                ),
                                                            )
                                                        }
                                                    >
                                                        <FlipHorizontal2 size={12} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-bar-btn ${transformProps.flipY ? "active" : ""}`}
                                                        title={transformEditTitle || "Lật dọc"}
                                                        disabled={!transformProps.canEdit}
                                                        aria-pressed={transformProps.flipY}
                                                        onClick={() =>
                                                            updateStyleProp(
                                                                "transform",
                                                                buildTransformValue(
                                                                    transformProps.rotateDeg,
                                                                    transformProps.flipX,
                                                                    !transformProps.flipY,
                                                                    transformProps.operations,
                                                                ),
                                                            )
                                                        }
                                                    >
                                                        <FlipVertical2 size={12} />
                                                    </button>
                                                </div>
                                            </div>
                                            {!transformProps.canEdit && <span className="vi-label vi-warning-hint">{transformEditTitle}</span>}
                                        </div>

                                        {activePopover === "pos-opts" && (
                                            <div className="vi-popover">
                                                <div className="vi-popover-head">
                                                    <span>CSS nâng cao · Position &amp; Overflow</span>
                                                    <button type="button" className="vi-icon-btn" onClick={() => setActivePopover(null)}>
                                                        <X size={12} />
                                                    </button>
                                                </div>
                                                <div className="vi-field-row">
                                                    <div className="vi-field">
                                                        <span className="vi-label">CSS Position · hiệu lực: {effectivePosition}</span>
                                                        <span className="vi-label">
                                                            Ghi đè: {selected.inlineStyles.position || "mặc định"}
                                                        </span>
                                                        <select
                                                            className="vi-select"
                                                            value={selected.inlineStyles.position || ""}
                                                            onChange={(e) => choosePositionMode(e.target.value)}
                                                        >
                                                            <option value="">Mặc định · gỡ ghi đè</option>
                                                            <option value="relative">relative</option>
                                                            <option value="absolute">absolute</option>
                                                            <option value="sticky">sticky</option>
                                                            <option value="fixed">fixed</option>
                                                        </select>
                                                    </div>
                                                    <div className="vi-field">
                                                        <span className="vi-label">Z-Index · hiệu lực: {selected.computedStyles.zIndex || "auto"}</span>
                                                        <CommitTextInput
                                                            key={`${screen.id}:${selected.veId}:z-index`}
                                                            placeholder={selected.computedStyles.zIndex || "auto"}
                                                            value={selected.inlineStyles["z-index"] || ""}
                                                            title="Nhập số nguyên hoặc auto. Phạm vi hiển thị còn phụ thuộc stacking context CSS; để trống sẽ gỡ ghi đè inline."
                                                            onCommit={(val) => {
                                                                if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                                    updateStyleProp("z-index", val);
                                                                }
                                                            }}
                                                        />
                                                    </div>
                                                </div>
                                                {pendingPositionPreview?.screenId === screen.id && pendingPositionPreview.veId === selected.veId && (
                                                    <div className="vi-position-preview-actions">
                                                        <span className="vi-label">Đang xem trước {pendingPositionPreview.value}; thay đổi luồng bố cục sẽ được áp dụng khi xác nhận.</span>
                                                        <div>
                                                            <button type="button" className="vi-button-secondary" onClick={cancelPositionModePreview}>
                                                                Hủy
                                                            </button>
                                                            <button type="button" className="vi-button-primary" onClick={applyPositionModePreview}>
                                                                Áp dụng
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}
                                                <div className="vi-field">
                                                    <span className="vi-label">CSS Offset nâng cao · left / right / top / bottom</span>
                                                    <div className="vi-field-row">
                                                        {(["left", "right"] as const).map((prop) => (
                                                            <div className="vi-field" key={`${screen.id}:${selected.veId}:${prop}`}>
                                                                <span className="vi-label">{prop}</span>
                                                                <CommitTextInput
                                                                    key={`${screen.id}:${selected.veId}:advanced:${prop}`}
                                                                    value={selected.inlineStyles[prop] || ""}
                                                                    placeholder={selected.computedStyles[prop] || "auto"}
                                                                    title={`CSS ${prop}; nhập đơn vị hợp lệ hoặc để trống để gỡ ghi đè inline.`}
                                                                    normalizeValue={(raw) => normalizeCssOffset(prop, raw)}
                                                                    onCommit={(val) => {
                                                                        if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                                            updateStyleProp(prop, val);
                                                                        }
                                                                    }}
                                                                />
                                                            </div>
                                                        ))}
                                                    </div>
                                                    <div className="vi-field-row">
                                                        {(["top", "bottom"] as const).map((prop) => (
                                                            <div className="vi-field" key={`${screen.id}:${selected.veId}:${prop}`}>
                                                                <span className="vi-label">{prop}</span>
                                                                <CommitTextInput
                                                                    key={`${screen.id}:${selected.veId}:advanced:${prop}`}
                                                                    value={selected.inlineStyles[prop] || ""}
                                                                    placeholder={selected.computedStyles[prop] || "auto"}
                                                                    title={`CSS ${prop}; nhập đơn vị hợp lệ hoặc để trống để gỡ ghi đè inline.`}
                                                                    normalizeValue={(raw) => normalizeCssOffset(prop, raw)}
                                                                    onCommit={(val) => {
                                                                        if (activeInspectorTargetRef.current.screenId === screen.id && activeInspectorTargetRef.current.veId === selected.veId) {
                                                                            updateStyleProp(prop, val);
                                                                        }
                                                                    }}
                                                                />
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                                <div className="vi-field">
                                                    <span className="vi-label">Overflow · hiệu lực: {selected.computedStyles.overflow || "visible"}</span>
                                                    <select
                                                        className="vi-select"
                                                        value={selected.inlineStyles.overflow || ""}
                                                        onChange={(e) => updateStyleProp("overflow", e.target.value)}
                                                    >
                                                        <option value="">Mặc định</option>
                                                        <option value="hidden">hidden · cắt phần tràn</option>
                                                        <option value="auto">auto · có thể tạo vùng cuộn</option>
                                                        <option value="visible">visible · cho phép tràn</option>
                                                    </select>
                                                </div>
                                            </div>
                                        )}
                                    </section>

                                    {/* 2. Layout */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Layout</span>
                                            <div className="vi-section-actions">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${showAutoLayoutBody ? "active" : ""}`}
                                                    title={isFlexOrGrid ? "Thu gọn/mở Auto Layout" : "Bật Auto Layout (Flex)"}
                                                    onClick={() => {
                                                        if (!isFlexOrGrid) {
                                                            updateMultipleStyleProps({ display: "flex", gap: selected.inlineStyles.gap || "8px" });
                                                            setAutoLayoutExpanded(true);
                                                        } else {
                                                            setAutoLayoutExpanded((v) => !v);
                                                        }
                                                    }}
                                                >
                                                    {showAutoLayoutBody ? <Minus size={13} /> : <Plus size={13} />}
                                                </button>
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <span className="vi-label">Resizing</span>
                                            <div className="vi-icon-bar">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-bar-btn ${selected.inlineStyles.width === "fit-content" ? "active" : ""}`}
                                                    title="Ôm vừa nội dung (Hug)"
                                                    onClick={() => updateMultipleStyleProps({ width: "fit-content", height: "fit-content" })}
                                                >
                                                    Hug
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`vi-icon-bar-btn ${selected.inlineStyles.width === "100%" ? "active" : ""}`}
                                                    title="Lấp đầy vùng chứa (Fill)"
                                                    onClick={() => updateStyleProp("width", "100%")}
                                                >
                                                    Fill
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`vi-icon-bar-btn ${!selected.inlineStyles.width || (selected.inlineStyles.width !== "fit-content" && selected.inlineStyles.width !== "100%") ? "active" : ""}`}
                                                    title="Kích thước cố định / Auto"
                                                    onClick={() => updateMultipleStyleProps({ width: "", height: "" })}
                                                >
                                                    Fixed
                                                </button>
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <span className="vi-label">Dimensions</span>
                                            <div className="vi-field-row-dim">
                                                <ScrubNumberInput
                                                    prefix="W"
                                                    placeholder={selected.computedStyles.rectWidth || selected.computedStyles.width || "auto"}
                                                    value={selected.inlineStyles.width || ""}
                                                    min={0}
                                                    onChange={(val) => updateDimensionWithRatio("width", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "width", value: val })}
                                                />
                                                <ScrubNumberInput
                                                    prefix="H"
                                                    placeholder={selected.computedStyles.rectHeight || selected.computedStyles.height || "auto"}
                                                    value={selected.inlineStyles.height || ""}
                                                    min={0}
                                                    onChange={(val) => updateDimensionWithRatio("height", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "height", value: val })}
                                                />
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${aspectLocked ? "active" : ""}`}
                                                    title={aspectLocked ? "Mở khóa tỷ lệ W/H" : "Khóa tỷ lệ W/H"}
                                                    onClick={() => setAspectLocked((v) => !v)}
                                                >
                                                    {aspectLocked ? <Lock size={12} /> : <Unlock size={12} />}
                                                </button>
                                            </div>
                                        </div>

                                        {showAutoLayoutBody && (
                                            <div className="vi-autolayout-panel">
                                                <div className="vi-field-row">
                                                    <div className="vi-field">
                                                        <span className="vi-label">Display</span>
                                                        <select
                                                            className="vi-select"
                                                            value={selected.inlineStyles.display || selected.computedStyles.display || ""}
                                                            onChange={(e) => updateStyleProp("display", e.target.value)}
                                                        >
                                                            <option value="">Mặc định</option>
                                                            <option value="flex">flex</option>
                                                            <option value="inline-flex">inline-flex</option>
                                                            <option value="grid">grid</option>
                                                            <option value="block">block</option>
                                                        </select>
                                                    </div>
                                                    <div className="vi-field">
                                                        <span className="vi-label">Gap</span>
                                                        <ScrubNumberInput
                                                            prefix="G"
                                                            placeholder={selected.computedStyles.gap || "8px"}
                                                            value={selected.inlineStyles.gap || ""}
                                                            min={0}
                                                            onChange={(val) => updateStyleProp("gap", val)}
                                                            onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "gap", value: val })}
                                                        />
                                                    </div>
                                                </div>

                                                <div className="vi-field">
                                                    <span className="vi-label">Flow</span>
                                                    <div className="vi-icon-bar">
                                                        <button
                                                            type="button"
                                                            className={`vi-icon-bar-btn ${styleVal("flex-direction", "flexDirection") === "row" ? "active" : ""}`}
                                                            onClick={() => updateMultipleStyleProps({ display: "flex", "flex-direction": "row" })}
                                                        >
                                                            <ArrowRight size={12} /> Ngang
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className={`vi-icon-bar-btn ${styleVal("flex-direction", "flexDirection") === "column" ? "active" : ""}`}
                                                            onClick={() => updateMultipleStyleProps({ display: "flex", "flex-direction": "column" })}
                                                        >
                                                            <ArrowDown size={12} /> Dọc
                                                        </button>
                                                    </div>
                                                </div>

                                                <div className="vi-align-row">
                                                    <div className="vi-align-matrix" role="grid" aria-label="Ma trận căn chỉnh 3x3">
                                                        {ALIGN_STEPS.map((rowVal) =>
                                                            ALIGN_STEPS.map((colVal) => {
                                                                const isColDir = styleVal("flex-direction", "flexDirection") === "column";
                                                                const targetJustify = isColDir ? rowVal : colVal;
                                                                const targetAlign = isColDir ? colVal : rowVal;
                                                                const curJustify = styleVal("justify-content", "justifyContent");
                                                                const curAlign = styleVal("align-items", "alignItems");
                                                                const isActive = curJustify === targetJustify && curAlign === targetAlign;
                                                                return (
                                                                    <button
                                                                        key={`${rowVal}-${colVal}`}
                                                                        type="button"
                                                                        className={`vi-align-cell ${isActive ? "active" : ""}`}
                                                                        title={`justify: ${targetJustify}, align: ${targetAlign}`}
                                                                        onClick={() =>
                                                                            updateMultipleStyleProps({
                                                                                display: isFlexOrGrid ? activeDisplay : "flex",
                                                                                "justify-content": targetJustify,
                                                                                "align-items": targetAlign,
                                                                            })
                                                                        }
                                                                    >
                                                                        <span className="vi-align-dot" />
                                                                    </button>
                                                                );
                                                            }),
                                                        )}
                                                    </div>
                                                    <div className="vi-align-toggles">
                                                        <button
                                                            type="button"
                                                            className={`vi-toggle-pill ${styleVal("justify-content", "justifyContent") === "space-between" ? "active" : ""}`}
                                                            onClick={() =>
                                                                updateMultipleStyleProps({
                                                                    display: isFlexOrGrid ? activeDisplay : "flex",
                                                                    "justify-content":
                                                                        styleVal("justify-content", "justifyContent") === "space-between"
                                                                            ? "flex-start"
                                                                            : "space-between",
                                                                })
                                                            }
                                                        >
                                                            Space Between
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className={`vi-toggle-pill ${styleVal("align-items", "alignItems") === "stretch" ? "active" : ""}`}
                                                            onClick={() =>
                                                                updateMultipleStyleProps({
                                                                    display: isFlexOrGrid ? activeDisplay : "flex",
                                                                    "align-items":
                                                                        styleVal("align-items", "alignItems") === "stretch" ? "flex-start" : "stretch",
                                                                })
                                                            }
                                                        >
                                                            Stretch
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className={`vi-toggle-pill ${selected.inlineStyles["flex-wrap"] === "wrap" ? "active" : ""}`}
                                                            onClick={() =>
                                                                updateMultipleStyleProps({
                                                                    display: isFlexOrGrid ? activeDisplay : "flex",
                                                                    "flex-wrap": selected.inlineStyles["flex-wrap"] === "wrap" ? "nowrap" : "wrap",
                                                                })
                                                            }
                                                        >
                                                            Wrap
                                                        </button>
                                                    </div>
                                                </div>

                                                <div className="vi-box-model">
                                                    <div className="vi-box-margin">
                                                        <span className="vi-box-tag">MARGIN</span>
                                                        <input
                                                            type="text"
                                                            className="vi-box-input top"
                                                            placeholder={selected.computedStyles.marginTop || "0"}
                                                            value={selected.inlineStyles["margin-top"] || ""}
                                                            onChange={(e) => updateStyleProp("margin-top", e.target.value)}
                                                        />
                                                        <input
                                                            type="text"
                                                            className="vi-box-input right"
                                                            placeholder={selected.computedStyles.marginRight || "0"}
                                                            value={selected.inlineStyles["margin-right"] || ""}
                                                            onChange={(e) => updateStyleProp("margin-right", e.target.value)}
                                                        />
                                                        <input
                                                            type="text"
                                                            className="vi-box-input bottom"
                                                            placeholder={selected.computedStyles.marginBottom || "0"}
                                                            value={selected.inlineStyles["margin-bottom"] || ""}
                                                            onChange={(e) => updateStyleProp("margin-bottom", e.target.value)}
                                                        />
                                                        <input
                                                            type="text"
                                                            className="vi-box-input left"
                                                            placeholder={selected.computedStyles.marginLeft || "0"}
                                                            value={selected.inlineStyles["margin-left"] || ""}
                                                            onChange={(e) => updateStyleProp("margin-left", e.target.value)}
                                                        />
                                                        <div className="vi-box-padding">
                                                            <span className="vi-box-tag">PADDING</span>
                                                            <input
                                                                type="text"
                                                                className="vi-box-input top"
                                                                placeholder={selected.computedStyles.paddingTop || "0"}
                                                                value={selected.inlineStyles["padding-top"] || ""}
                                                                onChange={(e) => updateStyleProp("padding-top", e.target.value)}
                                                            />
                                                            <input
                                                                type="text"
                                                                className="vi-box-input right"
                                                                placeholder={selected.computedStyles.paddingRight || "0"}
                                                                value={selected.inlineStyles["padding-right"] || ""}
                                                                onChange={(e) => updateStyleProp("padding-right", e.target.value)}
                                                            />
                                                            <input
                                                                type="text"
                                                                className="vi-box-input bottom"
                                                                placeholder={selected.computedStyles.paddingBottom || "0"}
                                                                value={selected.inlineStyles["padding-bottom"] || ""}
                                                                onChange={(e) => updateStyleProp("padding-bottom", e.target.value)}
                                                            />
                                                            <input
                                                                type="text"
                                                                className="vi-box-input left"
                                                                placeholder={selected.computedStyles.paddingLeft || "0"}
                                                                value={selected.inlineStyles["padding-left"] || ""}
                                                                onChange={(e) => updateStyleProp("padding-left", e.target.value)}
                                                            />
                                                            <div className="vi-box-core">Nội dung</div>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </section>

                                    {/* 3. Appearance */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Appearance</span>
                                            <div className="vi-section-actions">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${selected.inlineStyles.display === "none" ? "active" : ""}`}
                                                    title={selected.inlineStyles.display === "none" ? "Hiện phần tử" : "Ẩn phần tử"}
                                                    onClick={() =>
                                                        updateStyleProp("display", selected.inlineStyles.display === "none" ? "" : "none")
                                                    }
                                                >
                                                    {selected.inlineStyles.display === "none" ? <EyeOff size={13} /> : <Eye size={13} />}
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${cornersExpanded ? "active" : ""}`}
                                                    title="Chỉnh riêng từng góc bo (4 góc)"
                                                    onClick={() => setCornersExpanded((v) => !v)}
                                                >
                                                    <SquareDashedMousePointer size={13} />
                                                </button>
                                            </div>
                                        </div>

                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Opacity</span>
                                                <ScrubNumberInput
                                                    prefix="%"
                                                    unit="%"
                                                    min={0}
                                                    max={100}
                                                    placeholder={`${currentOpacityPct}%`}
                                                    value={selected.inlineStyles.opacity ? `${currentOpacityPct}%` : ""}
                                                    onChange={(val) => {
                                                        const pct = Math.max(0, Math.min(100, parseFloat(val) || 0));
                                                        updateStyleProp("opacity", pct === 100 ? "" : String(Number((pct / 100).toFixed(2))));
                                                    }}
                                                    onScrubPreview={(val) => {
                                                        const pct = Math.max(0, Math.min(100, parseFloat(val) || 0));
                                                        postToIframe("patch-style", {
                                                            veId: selected.veId,
                                                            prop: "opacity",
                                                            value: String(Number((pct / 100).toFixed(2))),
                                                        });
                                                    }}
                                                />
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Corner radius</span>
                                                <ScrubNumberInput
                                                    prefix="R"
                                                    min={0}
                                                    placeholder={selected.computedStyles.borderRadius || "0px"}
                                                    value={selected.inlineStyles["border-radius"] || ""}
                                                    onChange={(val) => updateStyleProp("border-radius", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "border-radius", value: val })}
                                                />
                                            </div>
                                        </div>

                                        {cornersExpanded && (
                                            <>
                                                <div className="vi-field-row">
                                                    <ScrubNumberInput
                                                        prefix="TL"
                                                        min={0}
                                                        placeholder={selected.computedStyles.borderTopLeftRadius || "0"}
                                                        value={selected.inlineStyles["border-top-left-radius"] || ""}
                                                        onChange={(val) => updateStyleProp("border-top-left-radius", val)}
                                                    />
                                                    <ScrubNumberInput
                                                        prefix="TR"
                                                        min={0}
                                                        placeholder={selected.computedStyles.borderTopRightRadius || "0"}
                                                        value={selected.inlineStyles["border-top-right-radius"] || ""}
                                                        onChange={(val) => updateStyleProp("border-top-right-radius", val)}
                                                    />
                                                </div>
                                                <div className="vi-field-row">
                                                    <ScrubNumberInput
                                                        prefix="BL"
                                                        min={0}
                                                        placeholder={selected.computedStyles.borderBottomLeftRadius || "0"}
                                                        value={selected.inlineStyles["border-bottom-left-radius"] || ""}
                                                        onChange={(val) => updateStyleProp("border-bottom-left-radius", val)}
                                                    />
                                                    <ScrubNumberInput
                                                        prefix="BR"
                                                        min={0}
                                                        placeholder={selected.computedStyles.borderBottomRightRadius || "0"}
                                                        value={selected.inlineStyles["border-bottom-right-radius"] || ""}
                                                        onChange={(val) => updateStyleProp("border-bottom-right-radius", val)}
                                                    />
                                                </div>
                                                <div className="vi-token-chips">
                                                    {themeTokens.radii.map((tok) => {
                                                        const val = `var(${tok.cssVar})`;
                                                        return (
                                                            <button
                                                                key={tok.cssVar}
                                                                type="button"
                                                                className={`vi-token-chip ${selected.inlineStyles["border-radius"] === val ? "active" : ""}`}
                                                                onClick={() => updateStyleProp("border-radius", val)}
                                                            >
                                                                {tok.name}
                                                            </button>
                                                        );
                                                    })}
                                                    <button
                                                        type="button"
                                                        className={`vi-token-chip ${selected.inlineStyles["border-radius"] === "9999px" ? "active" : ""}`}
                                                        onClick={() => updateStyleProp("border-radius", "9999px")}
                                                    >
                                                        pill
                                                    </button>
                                                </div>
                                            </>
                                        )}
                                    </section>

                                    {/* 4. Typography */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Typography</span>
                                            <div className="vi-section-actions">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${activePopover === "text-tokens" ? "active" : ""}`}
                                                    title="Chọn Token màu chữ (@theme)"
                                                    onClick={() => setActivePopover((p) => (p === "text-tokens" ? null : "text-tokens"))}
                                                >
                                                    <LayoutGrid size={13} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${activePopover === "typo-opts" ? "active" : ""}`}
                                                    title="Tùy chọn chữ nâng cao & Nội dung"
                                                    onClick={() => setActivePopover((p) => (p === "typo-opts" ? null : "typo-opts"))}
                                                >
                                                    <Settings2 size={13} />
                                                </button>
                                            </div>
                                        </div>

                                        <button
                                            type="button"
                                            className="vi-font-trigger"
                                            onClick={() => setActivePopover((p) => (p === "fonts" ? null : "fonts"))}
                                        >
                                            <span style={{ fontFamily: currentFontPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                                {currentFontPrimary}
                                            </span>
                                            <ChevronDown size={13} />
                                        </button>

                                        {activePopover === "fonts" && (
                                            <div className="vi-popover">
                                                <div className="vi-popover-head">
                                                    <span>Fonts ({filteredFontEntries.length})</span>
                                                    <button type="button" className="vi-icon-btn" onClick={() => setActivePopover(null)}>
                                                        <X size={12} />
                                                    </button>
                                                </div>
                                                <div className="vi-layer-search-wrap">
                                                    <Search size={12} className="vi-layer-search-icon" />
                                                    <input
                                                        type="text"
                                                        className="vi-layer-search-input"
                                                        placeholder="Tìm hoặc nhập tên Google Font…"
                                                        value={fontSearch}
                                                        onChange={(e) => setFontSearch(e.target.value)}
                                                    />
                                                </div>
                                                <select
                                                    className="vi-select"
                                                    aria-label="Lọc nhóm font"
                                                    value={fontCategory}
                                                    onChange={(e) => setFontCategory(e.target.value as FontCategory)}
                                                >
                                                    <option value="all">All fonts ({allFontEntries.length})</option>
                                                    <option value="project">Đang dùng trong dự án ({projectFonts.length})</option>
                                                    <option value="vietnamese">Hỗ trợ Tiếng Việt</option>
                                                    <option value="sans-serif">Sans-serif</option>
                                                    <option value="serif">Serif</option>
                                                    <option value="display">Display &amp; Handwriting</option>
                                                    <option value="monospace">Monospace</option>
                                                    <option value="system">System</option>
                                                </select>
                                                <div className="vi-font-list">
                                                    {filteredFontEntries.map((entry) => {
                                                        const isCurrent = currentFontPrimary.toLowerCase() === entry.name.toLowerCase();
                                                        return (
                                                            <button
                                                                key={entry.name}
                                                                type="button"
                                                                className={`vi-font-item ${isCurrent ? "active" : ""}`}
                                                                style={{ fontFamily: entry.name }}
                                                                onClick={() => applyFontFamily(entry.name)}
                                                            >
                                                                <span style={{ width: 14, display: "inline-flex", flexShrink: 0 }}>
                                                                    {isCurrent && <Check size={12} />}
                                                                </span>
                                                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                                                    {entry.name}
                                                                </span>
                                                                {entry.isProject ? (
                                                                    <span className="vi-font-badge project">Dự án</span>
                                                                ) : entry.vietnamese && entry.category !== "system" ? (
                                                                    <span className="vi-font-badge">VN</span>
                                                                ) : null}
                                                            </button>
                                                        );
                                                    })}
                                                    {fontSearch.trim() &&
                                                        !allFontEntries.some(
                                                            (e) => e.name.toLowerCase() === fontSearch.trim().toLowerCase(),
                                                        ) && (
                                                            <button
                                                                type="button"
                                                                className="vi-export-btn"
                                                                style={{ marginTop: 4 }}
                                                                onClick={() => applyFontFamily(fontSearch.trim())}
                                                            >
                                                                Dùng Google Font "{fontSearch.trim()}"
                                                            </button>
                                                        )}
                                                </div>
                                            </div>
                                        )}

                                        <div className="vi-field-row">
                                            <select
                                                className="vi-select"
                                                aria-label="Độ đậm chữ"
                                                value={styleVal("font-weight", "fontWeight")}
                                                onChange={(e) => updateStyleProp("font-weight", e.target.value)}
                                            >
                                                <option value="">Regular</option>
                                                <option value="400">Regular (400)</option>
                                                <option value="500">Medium (500)</option>
                                                <option value="600">SemiBold (600)</option>
                                                <option value="700">Bold (700)</option>
                                                <option value="800">ExtraBold (800)</option>
                                            </select>
                                            <ScrubNumberInput
                                                prefix="S"
                                                min={8}
                                                placeholder={selected.computedStyles.fontSize || "14px"}
                                                value={selected.inlineStyles["font-size"] || ""}
                                                onChange={(val) => updateStyleProp("font-size", val)}
                                                onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "font-size", value: val })}
                                            />
                                        </div>

                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Line height</span>
                                                <ScrubNumberInput
                                                    prefix="A"
                                                    placeholder={selected.computedStyles.lineHeight || "normal"}
                                                    value={selected.inlineStyles["line-height"] || ""}
                                                    onChange={(val) => updateStyleProp("line-height", val)}
                                                />
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Letter spacing</span>
                                                <ScrubNumberInput
                                                    prefix="|A|"
                                                    placeholder={selected.computedStyles.letterSpacing || "0px"}
                                                    value={selected.inlineStyles["letter-spacing"] || ""}
                                                    onChange={(val) => updateStyleProp("letter-spacing", val)}
                                                />
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <span className="vi-label">Alignment</span>
                                            <div className="vi-icon-bar-pair">
                                                <div className="vi-icon-bar">
                                                    {[
                                                        { val: "left", Icon: AlignLeft, label: "Trái" },
                                                        { val: "center", Icon: AlignCenter, label: "Giữa" },
                                                        { val: "right", Icon: AlignRight, label: "Phải" },
                                                    ].map(({ val, Icon, label }) => (
                                                        <button
                                                            key={val}
                                                            type="button"
                                                            className={`vi-icon-bar-btn ${styleVal("text-align", "textAlign") === val ? "active" : ""}`}
                                                            title={`Căn ${label}`}
                                                            onClick={() => updateStyleProp("text-align", val)}
                                                        >
                                                            <Icon size={13} />
                                                        </button>
                                                    ))}
                                                </div>
                                                <div className="vi-icon-bar">
                                                    {[
                                                        { val: "flex-start", Icon: AlignStartHorizontal, label: "Trên" },
                                                        { val: "center", Icon: AlignCenterHorizontal, label: "Giữa dọc" },
                                                        { val: "flex-end", Icon: AlignEndHorizontal, label: "Dưới" },
                                                    ].map(({ val, Icon, label }) => (
                                                        <button
                                                            key={val}
                                                            type="button"
                                                            className={`vi-icon-bar-btn ${selected.inlineStyles["align-items"] === val ? "active" : ""}`}
                                                            title={`Căn dọc: ${label}`}
                                                            onClick={() =>
                                                                updateMultipleStyleProps({
                                                                    display: isFlexOrGrid ? activeDisplay : "inline-flex",
                                                                    "align-items": val,
                                                                })
                                                            }
                                                        >
                                                            <Icon size={13} />
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <span className="vi-label">Màu chữ</span>
                                            <FigmaColorBar
                                                rawInline={selected.inlineStyles.color || ""}
                                                rawComputed={selected.computedStyles.color || ""}
                                                tokens={themeTokens.colors}
                                                hiddenMemory={colorMemoryRef.current[`${selected.veId}:color`]}
                                                onRememberHidden={(val) => {
                                                    colorMemoryRef.current[`${selected.veId}:color`] = val;
                                                }}
                                                onChange={(val) => updateStyleProp("color", val)}
                                                onClear={() => updateStyleProp("color", "")}
                                            />
                                        </div>

                                        {renderTokenPopover("color", "text-tokens")}

                                        {activePopover === "typo-opts" && (
                                            <div className="vi-popover">
                                                <div className="vi-popover-head">
                                                    <span>Tùy chọn chữ &amp; Nội dung</span>
                                                    <button type="button" className="vi-icon-btn" onClick={() => setActivePopover(null)}>
                                                        <X size={12} />
                                                    </button>
                                                </div>
                                                {selected.hasOnlyText && (
                                                    <div className="vi-field">
                                                        <span className="vi-label">Nội dung chữ</span>
                                                        <textarea
                                                            className="vi-textarea"
                                                            value={selected.directText}
                                                            onChange={(e) => updateTextContent(e.target.value)}
                                                        />
                                                    </div>
                                                )}
                                                <div className="vi-field">
                                                    <span className="vi-label">Case (Kiểu chữ)</span>
                                                    <div className="vi-seg-group">
                                                        {[
                                                            { label: "—", val: "none" },
                                                            { label: "AA", val: "uppercase" },
                                                            { label: "aa", val: "lowercase" },
                                                            { label: "Aa", val: "capitalize" },
                                                        ].map((opt) => (
                                                            <button
                                                                key={opt.val}
                                                                type="button"
                                                                className={`vi-seg-btn ${(selected.inlineStyles["text-transform"] || "none") === opt.val ? "active" : ""}`}
                                                                onClick={() => updateStyleProp("text-transform", opt.val === "none" ? "" : opt.val)}
                                                            >
                                                                {opt.label}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                                <div className="vi-field">
                                                    <span className="vi-label">Decoration</span>
                                                    <div className="vi-seg-group">
                                                        {[
                                                            { label: "Thường", val: "none" },
                                                            { label: "Gạch chân", val: "underline" },
                                                            { label: "Gạch ngang", val: "line-through" },
                                                        ].map((opt) => (
                                                            <button
                                                                key={opt.val}
                                                                type="button"
                                                                className={`vi-seg-btn ${(selected.inlineStyles["text-decoration"] || "none") === opt.val ? "active" : ""}`}
                                                                onClick={() => updateStyleProp("text-decoration", opt.val === "none" ? "" : opt.val)}
                                                            >
                                                                {opt.label}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </section>

                                    {/* 5. Fill */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Fill</span>
                                            <div className="vi-section-actions">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${activePopover === "fill-tokens" ? "active" : ""}`}
                                                    title="Chọn Token màu nền (@theme)"
                                                    onClick={() => setActivePopover((p) => (p === "fill-tokens" ? null : "fill-tokens"))}
                                                >
                                                    <LayoutGrid size={13} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="vi-icon-btn"
                                                    title="Thêm màu nền mặc định"
                                                    onClick={() => updateStyleProp("background-color", "#ffffff")}
                                                >
                                                    <Plus size={13} />
                                                </button>
                                            </div>
                                        </div>

                                        <FigmaColorBar
                                            rawInline={selected.inlineStyles["background-color"] || ""}
                                            rawComputed={selected.computedStyles.backgroundColor || ""}
                                            tokens={themeTokens.colors}
                                            hiddenMemory={colorMemoryRef.current[`${selected.veId}:bg`]}
                                            onRememberHidden={(val) => {
                                                colorMemoryRef.current[`${selected.veId}:bg`] = val;
                                            }}
                                            onChange={(val) => updateStyleProp("background-color", val)}
                                            onClear={() => updateStyleProp("background-color", "")}
                                        />

                                        {renderTokenPopover("background-color", "fill-tokens")}

                                        {selected.tag === "img" && (
                                            <div className="vi-field">
                                                <span className="vi-label">Image Fill</span>
                                                <div className="vi-img-thumb-row">
                                                    <img src={selected.src} alt={selected.alt || "preview"} className="vi-img-thumb" />
                                                    <input
                                                        type="text"
                                                        className="vi-input"
                                                        placeholder="URL ảnh (src)"
                                                        value={selected.src}
                                                        onChange={(e) => updateAttribute("src", e.target.value)}
                                                    />
                                                </div>
                                                <label
                                                    className="vi-export-btn"
                                                    title="Hỗ trợ định dạng JPG, PNG, WebP"
                                                    style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, cursor: "pointer" }}
                                                >
                                                    <Upload size={12} /> Tải ảnh từ máy (JPG, PNG, WebP)
                                                    <input
                                                        type="file"
                                                        accept={IMAGE_FILL_ACCEPT}
                                                        style={{ display: "none" }}
                                                        onChange={(e) => {
                                                            const file = e.target.files?.[0];
                                                            e.target.value = "";
                                                            if (!file) return;
                                                            const mime = resolveImageFillMime(file);
                                                            if (!mime) {
                                                                setError("Chỉ hỗ trợ ảnh định dạng JPG, PNG hoặc WebP.");
                                                                return;
                                                            }
                                                            setError("");
                                                            const reader = new FileReader();
                                                            reader.onload = () => {
                                                                if (typeof reader.result === "string") {
                                                                    updateAttribute("src", normalizeImageDataUrl(reader.result, mime));
                                                                }
                                                            };
                                                            reader.onerror = () => {
                                                                setError("Không thể đọc tệp ảnh đã chọn.");
                                                            };
                                                            reader.readAsDataURL(file);
                                                        }}
                                                    />
                                                </label>
                                            </div>
                                        )}

                                        {(selected.lucideIcon || selected.tag === "i") && (
                                            <div className="vi-field">
                                                <span className="vi-label">Icon (data-lucide)</span>
                                                <input
                                                    type="text"
                                                    className="vi-input"
                                                    placeholder="vd: sparkles, home, bell"
                                                    value={selected.lucideIcon}
                                                    onChange={(e) => updateAttribute("data-lucide", e.target.value)}
                                                />
                                                <div className="vi-layer-search-wrap">
                                                    <Search size={12} className="vi-layer-search-icon" />
                                                    <input
                                                        type="text"
                                                        className="vi-layer-search-input"
                                                        placeholder="Tìm icon Lucide…"
                                                        value={iconSearch}
                                                        onChange={(e) => setIconSearch(e.target.value)}
                                                    />
                                                </div>
                                                <div className="vi-icon-picker-grid">
                                                    {filteredIcons.map((item) => (
                                                        <button
                                                            key={item.name}
                                                            type="button"
                                                            className={`vi-icon-chip ${selected.lucideIcon === item.name ? "active" : ""}`}
                                                            title={`${item.label} (${item.name})`}
                                                            onClick={() => updateAttribute("data-lucide", item.name)}
                                                        >
                                                            {item.name}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </section>

                                    {/* 6. Stroke */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Stroke</span>
                                            <div className="vi-section-actions">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${activePopover === "stroke-tokens" ? "active" : ""}`}
                                                    title="Chọn Token màu viền (@theme)"
                                                    onClick={() => {
                                                        setStrokeOpenManual(true);
                                                        setActivePopover((p) => (p === "stroke-tokens" ? null : "stroke-tokens"));
                                                    }}
                                                >
                                                    <LayoutGrid size={13} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="vi-icon-btn"
                                                    title="Thêm viền 1px"
                                                    onClick={() => {
                                                        setStrokeOpenManual(true);
                                                        if (!hasActiveStroke) {
                                                            updateMultipleStyleProps({
                                                                [borderWidthProp]: "1px",
                                                                [borderStyleProp]: "solid",
                                                                [borderColorProp]: "#d4d4d8",
                                                            });
                                                        }
                                                    }}
                                                >
                                                    <Plus size={13} />
                                                </button>
                                            </div>
                                        </div>

                                        {hasActiveStroke && (
                                            <>
                                                <FigmaColorBar
                                                    rawInline={activeStrokeColor}
                                                    rawComputed={selected.computedStyles.borderColor || "#000000"}
                                                    tokens={themeTokens.colors}
                                                    hiddenMemory={colorMemoryRef.current[`${selected.veId}:stroke`]}
                                                    onRememberHidden={(val) => {
                                                        colorMemoryRef.current[`${selected.veId}:stroke`] = val;
                                                    }}
                                                    onChange={(val) => {
                                                        if (strokeIsOutside) {
                                                            updateMultipleStyleProps({
                                                                "outline-style": selected.inlineStyles["outline-style"] || "solid",
                                                                "outline-width": selected.inlineStyles["outline-width"] || "1px",
                                                                "outline-color": val,
                                                            });
                                                        } else {
                                                            updateMultipleStyleProps({
                                                                [borderStyleProp]: selected.inlineStyles[borderStyleProp] || "solid",
                                                                [borderWidthProp]: selected.inlineStyles[borderWidthProp] || "1px",
                                                                [borderColorProp]: val,
                                                            });
                                                        }
                                                    }}
                                                    onClear={() => {
                                                        setStrokeOpenManual(false);
                                                        if (strokeIsOutside) {
                                                            updateMultipleStyleProps({
                                                                "outline-width": "",
                                                                "outline-style": "",
                                                                "outline-color": "",
                                                            });
                                                        } else {
                                                            const hasClassBorder =
                                                                parseFloat(computedStrokeWidth) > 0 &&
                                                                selected.computedStyles.borderStyle !== "none";
                                                            updateMultipleStyleProps(
                                                                hasClassBorder
                                                                    ? {
                                                                          [borderWidthProp]: "0px",
                                                                          [borderStyleProp]: "none",
                                                                          [borderColorProp]: "",
                                                                      }
                                                                    : {
                                                                          [borderWidthProp]: "",
                                                                          [borderStyleProp]: "",
                                                                          [borderColorProp]: "",
                                                                      },
                                                            );
                                                        }
                                                    }}
                                                />

                                                <div className="vi-field-row-dim">
                                                    <div className="vi-field">
                                                        <span className="vi-label">Position</span>
                                                        <select
                                                            className="vi-select"
                                                            value={strokeIsOutside ? "outside" : "inside"}
                                                            onChange={(e) => {
                                                                const mode = e.target.value;
                                                                const w = activeStrokeWidth || "1px";
                                                                const c = activeStrokeColor || cssColorToHex(selected.computedStyles.borderColor);
                                                                if (mode === "outside") {
                                                                    updateMultipleStyleProps({
                                                                        [borderWidthProp]: "",
                                                                        [borderStyleProp]: "",
                                                                        [borderColorProp]: "",
                                                                        "outline-width": w,
                                                                        "outline-style": "solid",
                                                                        "outline-color": c,
                                                                    });
                                                                } else {
                                                                    updateMultipleStyleProps({
                                                                        "outline-width": "",
                                                                        "outline-style": "",
                                                                        "outline-color": "",
                                                                        "box-sizing": "border-box",
                                                                        [borderWidthProp]: w,
                                                                        [borderStyleProp]: "solid",
                                                                        [borderColorProp]: c,
                                                                    });
                                                                }
                                                            }}
                                                        >
                                                            <option value="inside">Inside</option>
                                                            <option value="outside">Outside</option>
                                                        </select>
                                                    </div>
                                                    <div className="vi-field">
                                                        <span className="vi-label">Weight</span>
                                                        <ScrubNumberInput
                                                            prefix="W"
                                                            min={0}
                                                            placeholder={computedStrokeWidth || "1px"}
                                                            value={activeStrokeWidth}
                                                            onChange={(val) => {
                                                                if (strokeIsOutside) {
                                                                    updateMultipleStyleProps({
                                                                        "outline-style": selected.inlineStyles["outline-style"] || "solid",
                                                                        "outline-width": val,
                                                                    });
                                                                } else {
                                                                    updateMultipleStyleProps({
                                                                        [borderStyleProp]: selected.inlineStyles[borderStyleProp] || "solid",
                                                                        [borderWidthProp]: val,
                                                                    });
                                                                }
                                                            }}
                                                            onScrubPreview={(val) => {
                                                                if (strokeIsOutside) {
                                                                    postToIframe("patch-style", {
                                                                        veId: selected.veId,
                                                                        prop: "outline-style",
                                                                        value: selected.inlineStyles["outline-style"] || "solid",
                                                                    });
                                                                    postToIframe("patch-style", {
                                                                        veId: selected.veId,
                                                                        prop: "outline-width",
                                                                        value: val,
                                                                    });
                                                                } else {
                                                                    postToIframe("patch-style", {
                                                                        veId: selected.veId,
                                                                        prop: borderStyleProp,
                                                                        value: selected.inlineStyles[borderStyleProp] || "solid",
                                                                    });
                                                                    postToIframe("patch-style", {
                                                                        veId: selected.veId,
                                                                        prop: borderWidthProp,
                                                                        value: val,
                                                                    });
                                                                }
                                                            }}
                                                        />
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className={`vi-icon-btn ${activePopover === "stroke-opts" ? "active" : ""}`}
                                                        title="Chọn cạnh viền & kiểu nét"
                                                        onClick={() => setActivePopover((p) => (p === "stroke-opts" ? null : "stroke-opts"))}
                                                    >
                                                        <Settings2 size={13} />
                                                    </button>
                                                </div>

                                                {renderTokenPopover(strokeIsOutside ? "outline-color" : borderColorProp, "stroke-tokens")}

                                                {activePopover === "stroke-opts" && (
                                                    <div className="vi-popover">
                                                        <div className="vi-popover-head">
                                                            <span>Cạnh &amp; Kiểu nét</span>
                                                            <button type="button" className="vi-icon-btn" onClick={() => setActivePopover(null)}>
                                                                <X size={12} />
                                                            </button>
                                                        </div>
                                                        {!strokeIsOutside && (
                                                            <div className="vi-field">
                                                                <span className="vi-label">Cạnh viền</span>
                                                                <div className="vi-seg-group">
                                                                    {BORDER_SIDES.map((side) => (
                                                                        <button
                                                                            key={side.id}
                                                                            type="button"
                                                                            className={`vi-seg-btn ${borderSide === side.id ? "active" : ""}`}
                                                                            onClick={() => setBorderSide(side.id)}
                                                                        >
                                                                            {side.label}
                                                                        </button>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        )}
                                                        <div className="vi-field">
                                                            <span className="vi-label">Kiểu nét</span>
                                                            <div className="vi-seg-group">
                                                                {(["solid", "dashed", "dotted"] as const).map((stName) => {
                                                                    const prop = strokeIsOutside ? "outline-style" : borderStyleProp;
                                                                    return (
                                                                        <button
                                                                            key={stName}
                                                                            type="button"
                                                                            className={`vi-seg-btn ${(selected.inlineStyles[prop] || "solid") === stName ? "active" : ""}`}
                                                                            onClick={() => updateStyleProp(prop, stName)}
                                                                        >
                                                                            {stName}
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        </div>
                                                    </div>
                                                )}
                                            </>
                                        )}
                                    </section>

                                    {/* 7. Effects */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Effects</span>
                                            <div className="vi-section-actions">
                                                <button
                                                    type="button"
                                                    className={`vi-icon-btn ${activePopover === "effects-add" ? "active" : ""}`}
                                                    title="Thêm hiệu ứng (Shadow / Blur)"
                                                    onClick={() => setActivePopover((p) => (p === "effects-add" ? null : "effects-add"))}
                                                >
                                                    <Plus size={13} />
                                                </button>
                                            </div>
                                        </div>

                                        {activePopover === "effects-add" && (
                                            <div className="vi-popover">
                                                <div className="vi-popover-head">
                                                    <span>Thêm hiệu ứng</span>
                                                    <button type="button" className="vi-icon-btn" onClick={() => setActivePopover(null)}>
                                                        <X size={12} />
                                                    </button>
                                                </div>
                                                <button
                                                    type="button"
                                                    className="vi-proto-row"
                                                    onClick={() => {
                                                        updateStyleProp("box-shadow", SHADOW_PRESETS[1].value);
                                                        setActivePopover(null);
                                                    }}
                                                >
                                                    <span>Drop shadow</span>
                                                    <Sparkles size={12} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="vi-proto-row"
                                                    onClick={() => {
                                                        updateStyleProp("filter", BLUR_PRESETS[0].value);
                                                        setActivePopover(null);
                                                    }}
                                                >
                                                    <span>Layer blur</span>
                                                    <Sparkles size={12} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="vi-proto-row"
                                                    onClick={() => {
                                                        updateStyleProp("backdrop-filter", BLUR_PRESETS[1].value);
                                                        setActivePopover(null);
                                                    }}
                                                >
                                                    <span>Background blur</span>
                                                    <Sparkles size={12} />
                                                </button>
                                            </div>
                                        )}

                                        {hasShadow && (
                                            <div className="vi-effect-row">
                                                <select
                                                    className="vi-select"
                                                    aria-label="Drop shadow"
                                                    value={selected.inlineStyles["box-shadow"] || ""}
                                                    onChange={(e) => updateStyleProp("box-shadow", e.target.value)}
                                                >
                                                    <option value="">Drop shadow (Mặc định)</option>
                                                    {SHADOW_PRESETS.map((p) => (
                                                        <option key={p.label} value={p.value}>
                                                            {p.label}
                                                        </option>
                                                    ))}
                                                </select>
                                                <button
                                                    type="button"
                                                    className="vi-icon-btn"
                                                    title="Tắt đổ bóng"
                                                    onClick={() => updateStyleProp("box-shadow", "none")}
                                                >
                                                    <Minus size={13} />
                                                </button>
                                            </div>
                                        )}

                                        {hasLayerBlur && (
                                            <div className="vi-effect-row">
                                                <select
                                                    className="vi-select"
                                                    aria-label="Layer blur"
                                                    value={selected.inlineStyles.filter || ""}
                                                    onChange={(e) => updateStyleProp("filter", e.target.value)}
                                                >
                                                    {BLUR_PRESETS.map((p) => (
                                                        <option key={p.label} value={p.value}>
                                                            Layer blur · {p.label}
                                                        </option>
                                                    ))}
                                                </select>
                                                <button
                                                    type="button"
                                                    className="vi-icon-btn"
                                                    title="Xóa Layer blur"
                                                    onClick={() => updateStyleProp("filter", "")}
                                                >
                                                    <Minus size={13} />
                                                </button>
                                            </div>
                                        )}

                                        {hasBackdropBlur && (
                                            <div className="vi-effect-row">
                                                <select
                                                    className="vi-select"
                                                    aria-label="Background blur"
                                                    value={selected.inlineStyles["backdrop-filter"] || ""}
                                                    onChange={(e) => updateStyleProp("backdrop-filter", e.target.value)}
                                                >
                                                    {BLUR_PRESETS.map((p) => (
                                                        <option key={p.label} value={p.value}>
                                                            BG blur · {p.label}
                                                        </option>
                                                    ))}
                                                </select>
                                                <button
                                                    type="button"
                                                    className="vi-icon-btn"
                                                    title="Xóa Background blur"
                                                    onClick={() => updateStyleProp("backdrop-filter", "")}
                                                >
                                                    <Minus size={13} />
                                                </button>
                                            </div>
                                        )}
                                    </section>

                                    {/* 8. Export */}
                                    <section className="vi-section">
                                        <div className="vi-section-head">
                                            <span className="vi-section-title">Export</span>
                                        </div>
                                        <div className="vi-export-row">
                                            <select
                                                className="vi-select"
                                                aria-label="Tỷ lệ xuất"
                                                value={exportScale}
                                                onChange={(e) => setExportScale(e.target.value as "1" | "2" | "3")}
                                            >
                                                <option value="1">1x</option>
                                                <option value="2">2x</option>
                                                <option value="3">3x</option>
                                            </select>
                                            <select
                                                className="vi-select"
                                                aria-label="Định dạng xuất"
                                                value={exportFormat}
                                                onChange={(e) => setExportFormat(e.target.value as "png" | "svg" | "html")}
                                            >
                                                <option value="png">PNG</option>
                                                <option value="svg">SVG</option>
                                                <option value="html">HTML</option>
                                            </select>
                                        </div>
                                        <button
                                            type="button"
                                            className="vi-export-btn"
                                            disabled={exporting}
                                            onClick={() => void handleExportAsset()}
                                        >
                                            {exporting
                                                ? "Đang xuất…"
                                                : `Export ${selected.directText ? selected.directText.slice(0, 24) : `<${selected.tag}>`}`}
                                        </button>
                                        <button
                                            type="button"
                                            className="vi-export-preview-toggle"
                                            onClick={() => setExportPreviewOpen((v) => !v)}
                                        >
                                            {exportPreviewOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                            Preview
                                        </button>
                                        {exportPreviewOpen && (
                                            <div className="vi-export-preview">
                                                <div style={{ textAlign: "center" }}>
                                                    <strong style={{ display: "block", marginBottom: 4 }}>
                                                        {selected.directText || `<${selected.tag}>`}
                                                    </strong>
                                                    <span style={{ fontSize: 10.5, color: "#64748b" }}>
                                                        {selected.computedStyles.rectWidth || "?"} × {selected.computedStyles.rectHeight || "?"}px ·{" "}
                                                        {exportScale}x {exportFormat.toUpperCase()}
                                                    </span>
                                                </div>
                                            </div>
                                        )}
                                    </section>
                                </>
                            )}
                        </div>
                    )}

                    {/* Prototype Tab Body */}
                    {inspectorTab === "prototype" && (
                        <div className="vi-inspector-body">
                            <section className="vi-section">
                                <div className="vi-section-head">
                                    <span className="vi-section-title">Interaction (On Click)</span>
                                </div>
                                {!selected ? (
                                    <span className="vi-label">
                                        Chọn một nút hoặc phần tử trên màn hình để gắn điều hướng <code>data-goto</code>.
                                    </span>
                                ) : (
                                    <>
                                        <div className="vi-field">
                                            <span className="vi-label">
                                                Phần tử: &lt;{selected.tag}&gt;{selected.directText ? ` "${selected.directText.slice(0, 22)}"` : ""}
                                            </span>
                                            <select
                                                className="vi-select"
                                                value={selected.dataGoto}
                                                onChange={(e) => updateAttribute("data-goto", e.target.value)}
                                            >
                                                <option value="">Không điều hướng (None)</option>
                                                {selected.dataGoto &&
                                                    !screenList.some((s) => s.id === selected.dataGoto) && (
                                                        <option value={selected.dataGoto}>{selected.dataGoto}</option>
                                                    )}
                                                {screenList.map((s, idx) => (
                                                    <option key={s.id} value={s.id}>
                                                        Navigate to: #{idx + 1} {s.name}
                                                        {s.id === screen.id ? " (hiện tại)" : ""}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                        {selected.dataGoto && onSelectScreen && (
                                            <button
                                                type="button"
                                                className="vi-export-btn"
                                                onClick={() => onSelectScreen(selected.dataGoto)}
                                            >
                                                <Link2 size={12} style={{ verticalAlign: "-2px", marginRight: 5 }} />
                                                Mở màn hình đích
                                            </button>
                                        )}
                                    </>
                                )}
                            </section>

                            {screenStates.length > 0 && (
                                <section className="vi-section">
                                    <div className="vi-section-head">
                                        <span className="vi-section-title">Screen States (data-state)</span>
                                    </div>
                                    <div className="vi-token-chips">
                                        <button
                                            type="button"
                                            className={`vi-token-chip ${activeState === "" ? "active" : ""}`}
                                            onClick={() => setActiveState("")}
                                        >
                                            Mặc định
                                        </button>
                                        {screenStates.map((stName) => (
                                            <button
                                                key={stName}
                                                type="button"
                                                className={`vi-token-chip ${activeState === stName ? "active" : ""}`}
                                                onClick={() => setActiveState(stName)}
                                            >
                                                {stName}
                                            </button>
                                        ))}
                                    </div>
                                </section>
                            )}

                            <section className="vi-section">
                                <div className="vi-section-head">
                                    <span className="vi-section-title">Liên kết trên màn hình ({prototypeLinks.length})</span>
                                </div>
                                {prototypeLinks.length === 0 ? (
                                    <span className="vi-label">Chưa có phần tử nào gắn data-goto trên màn hình này.</span>
                                ) : (
                                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                        {prototypeLinks.map((lnk) => {
                                            const targetScreen = screenList.find((s) => s.id === lnk.targetId);
                                            return (
                                                <button
                                                    key={lnk.veId}
                                                    type="button"
                                                    className="vi-proto-row"
                                                    onClick={() => postToIframe("select-ve", { veId: lnk.veId, scrollIntoView: true })}
                                                >
                                                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                                        {lnk.label}
                                                    </span>
                                                    <span className="vi-proto-row-sub">
                                                        → {targetScreen ? targetScreen.name : lnk.targetId}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>
                        </div>
                    )}
                </aside>
            </div>

            {pendingViolations && (
                <div className="vi-guard-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="ba-guard-modal-title">
                    <div className="vi-guard-modal">
                        <div className="vi-guard-modal-head">
                            <AlertTriangle size={22} color="#f59e0b" style={{ flexShrink: 0, marginTop: 2 }} />
                            <div>
                                <h3 id="ba-guard-modal-title">
                                    {hasBlockingNavigationViolation ? "Thiếu điều hướng bắt buộc" : "Cảnh báo vi phạm BA Package"}
                                </h3>
                                <p>
                                    {hasBlockingNavigationViolation
                                        ? "Có đích điều hướng bắt buộc trong contract BA chưa được gắn data-goto. Hãy quay lại sửa rồi lưu lại."
                                        : "Chỉnh sửa hiện tại chưa đáp ứng "
                                            + pendingViolations.violations.length
                                            + " ràng buộc đã chốt từ BA Package. Bạn có thể quay lại chỉnh sửa hoặc vẫn lưu phiên bản này."}
                                </p>
                            </div>
                        </div>
                        <ul className="vi-violation-list">
                            {pendingViolations.violations.map((v, idx) => (
                                <li key={`${v.code}-${idx}`}>
                                    <strong>{v.rule}</strong>
                                    <span>{v.message}</span>
                                </li>
                            ))}
                        </ul>
                        <div className="vi-guard-modal-actions">
                            <button
                                type="button"
                                className="secondary-button"
                                disabled={saving}
                                onClick={() => setPendingViolations(null)}
                            >
                                Quay lại sửa
                            </button>
                            {!hasBlockingNavigationViolation && (
                                <button
                                    type="button"
                                    className="primary-button"
                                    disabled={saving}
                                    onClick={() =>
                                        void commitSave(
                                            pendingViolations.html,
                                            "Chỉnh sửa trực quan (xác nhận bỏ qua cảnh báo BA)",
                                        )
                                    }
                                >
                                    {saving ? "Đang lưu..." : "Vẫn lưu"}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}
