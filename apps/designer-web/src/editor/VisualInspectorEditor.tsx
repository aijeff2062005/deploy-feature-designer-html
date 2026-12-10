import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    AlertTriangle,
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    Box,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Copy,
    Eye,
    EyeOff,
    FormInput,
    GitCompareArrows,
    Group,
    Hand,
    Image,
    Layers,
    Lock,
    Minus,
    MousePointer2,
    PanelLeft,
    Plus,
    Redo2,
    Repeat,
    RotateCcw,
    Save,
    Search,
    ShieldCheck,
    SquareDashedMousePointer,
    Trash2,
    Type,
    Undo2,
    Upload,
    X,
} from "lucide-react";
import { api, type BaConstraintsResponse, type BaViolation } from "../api";
import type { Screen } from "../types";
import { BRIDGE_SCRIPT_JS, BRIDGE_STYLE_CSS } from "./iframeBridge";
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
const DOCK_RESERVED_HEIGHT = 56;
const MIN_ZOOM_PERCENT = 35;
const MAX_ZOOM_PERCENT = 200;
const ZOOM_STEP_PERCENT = 10;
const DEFAULT_LEFT_PANEL_WIDTH = 252;
const MIN_LEFT_PANEL_WIDTH = 200;
const MAX_LEFT_PANEL_WIDTH = 380;
const DEFAULT_RIGHT_PANEL_WIDTH = 344;
const MIN_RIGHT_PANEL_WIDTH = 280;
const MAX_RIGHT_PANEL_WIDTH = 480;
const ZOOM_PRESETS = [50, 75, 85, 100, 125, 150] as const;
const ALIGN_STEPS = ["flex-start", "center", "flex-end"] as const;
const COMPACT_TOKEN_SWATCH_COUNT = 8;
const PRIORITY_COLOR_TOKEN_NAMES = [
    "primary",
    "secondary",
    "background",
    "foreground",
    "muted",
    "accent",
    "destructive",
    "success",
    "warning",
    "border",
    "card",
] as const;
const BORDER_SIDES = [
    { id: "all", label: "Tất cả" },
    { id: "top", label: "Trên" },
    { id: "right", label: "Phải" },
    { id: "bottom", label: "Dưới" },
    { id: "left", label: "Trái" },
] as const;
const BLUR_PRESETS = [
    { label: "Không", value: "" },
    { label: "Nhẹ (4px)", value: "blur(4px)" },
    { label: "Vừa (8px)", value: "blur(8px)" },
    { label: "Mạnh (16px)", value: "blur(16px)" },
] as const;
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
const SHADOW_PRESETS = [
    { label: "Mặc định", value: "" },
    { label: "Không bóng", value: "none" },
    { label: "Nhẹ (SM)", value: "0 1px 2px rgba(0,0,0,0.06)" },
    { label: "Vừa (MD)", value: "0 4px 12px rgba(0,0,0,0.10)" },
    { label: "Nổi (LG)", value: "0 12px 28px rgba(0,0,0,0.16)" },
];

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

function resolveCssColor(raw: string | undefined, tokens: ThemeToken[]): string {
    if (!raw) return "#000000";
    const varMatch = raw.trim().match(/^var\(\s*(--color-[a-z0-9-]+)\s*\)$/i);
    if (varMatch) {
        const matched = tokens.find((t) => t.cssVar.toLowerCase() === varMatch[1].toLowerCase());
        if (matched) return cssColorToHex(matched.value);
    }
    return cssColorToHex(raw);
}

function TokenColorSwatches({
    tokens,
    currentValue,
    onPick,
}: {
    tokens: ThemeToken[];
    currentValue: string;
    onPick: (cssVarValue: string) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const [search, setSearch] = useState("");

    const orderedTokens = useMemo(() => {
        const rank = (name: string): number => {
            const lower = name.toLowerCase();
            const exact = PRIORITY_COLOR_TOKEN_NAMES.indexOf(lower as (typeof PRIORITY_COLOR_TOKEN_NAMES)[number]);
            if (exact !== -1) return exact;
            const pref = PRIORITY_COLOR_TOKEN_NAMES.findIndex((p) => lower.startsWith(p));
            return pref !== -1 ? PRIORITY_COLOR_TOKEN_NAMES.length + pref : PRIORITY_COLOR_TOKEN_NAMES.length * 2;
        };
        return [...tokens].sort((a, b) => rank(a.name) - rank(b.name));
    }, [tokens]);

    if (!orderedTokens.length) return null;
    const normalized = currentValue.trim().toLowerCase();
    const hasMore = orderedTokens.length > COMPACT_TOKEN_SWATCH_COUNT;
    const compactList = orderedTokens.slice(0, COMPACT_TOKEN_SWATCH_COUNT);
    const q = search.trim().toLowerCase();
    const filteredList = q
        ? orderedTokens.filter((t) => t.name.toLowerCase().includes(q) || t.value.toLowerCase().includes(q))
        : orderedTokens;

    const renderSwatch = (token: ThemeToken) => {
        const varExpr = `var(${token.cssVar})`;
        const isActive =
            normalized === varExpr.toLowerCase() || normalized === token.value.trim().toLowerCase();
        return (
            <button
                key={token.cssVar}
                type="button"
                role="listitem"
                className={`vi-token-swatch ${isActive ? "active" : ""}`}
                style={{ backgroundColor: token.value }}
                title={`${token.name} (${token.cssVar}: ${token.value})`}
                aria-label={`Dùng token màu ${token.name}`}
                onClick={() => onPick(varExpr)}
            />
        );
    };

    if (!expanded) {
        return (
            <div className="vi-token-swatches-row" role="list" aria-label="Bảng màu Design System">
                {compactList.map(renderSwatch)}
                {hasMore && (
                    <button
                        type="button"
                        className="vi-token-more-btn"
                        title={`Xem toàn bộ ${orderedTokens.length} token màu`}
                        onClick={() => setExpanded(true)}
                    >
                        +{orderedTokens.length - COMPACT_TOKEN_SWATCH_COUNT}
                    </button>
                )}
            </div>
        );
    }

    return (
        <div className="vi-token-drawer">
            <div className="vi-token-drawer-head">
                <input
                    type="text"
                    className="vi-input"
                    placeholder={`Tìm trong ${orderedTokens.length} màu…`}
                    aria-label="Tìm token màu"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
                <button
                    type="button"
                    className="vi-token-more-btn"
                    onClick={() => {
                        setExpanded(false);
                        setSearch("");
                    }}
                >
                    Thu gọn
                </button>
            </div>
            <div className="vi-token-swatches-expanded" role="list" aria-label="Tất cả token màu">
                {filteredList.map(renderSwatch)}
            </div>
        </div>
    );
}

function ScrubNumberInput({
    prefix,
    value,
    placeholder,
    title,
    onChange,
    onScrubPreview,
    min = 0,
}: {
    prefix: string;
    value: string;
    placeholder: string;
    title?: string;
    onChange: (next: string) => void;
    onScrubPreview?: (next: string) => void;
    min?: number;
}) {
    const [dragValue, setDragValue] = useState<string | null>(null);

    const handleScrubStart = (e: React.MouseEvent<HTMLSpanElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const raw = (value || placeholder || "0").trim();
        const parsed = parseFloat(raw);
        const startNum = Number.isFinite(parsed) ? parsed : 0;
        const startX = e.clientX;
        let latest = `${Math.max(min, Math.round(startNum))}px`;

        const onMove = (ev: MouseEvent) => {
            const step = ev.shiftKey ? 4 : 1;
            const nextNum = Math.max(min, Math.round(startNum + (ev.clientX - startX) * step));
            latest = `${nextNum}px`;
            setDragValue(latest);
            onScrubPreview?.(latest);
        };
        const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            setDragValue(null);
            if (latest !== value) onChange(latest);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
    };

    return (
        <div className="vi-prefix-input" title={title}>
            <span
                className="vi-prefix-label scrub"
                title="Kéo trái/phải để tăng giảm nhanh (giữ Shift = ×4)"
                onMouseDown={handleScrubStart}
            >
                {prefix}
            </span>
            <input
                type="text"
                className="vi-input"
                placeholder={placeholder}
                value={dragValue ?? value}
                onChange={(e) => onChange(e.target.value)}
            />
        </div>
    );
}

function CollapsibleCard({
    title,
    defaultOpen = true,
    autoOpenKey,
    children,
}: {
    title: string;
    defaultOpen?: boolean;
    autoOpenKey?: string;
    children: React.ReactNode;
}) {
    const [open, setOpen] = useState(defaultOpen);
    useEffect(() => {
        setOpen(defaultOpen);
    }, [autoOpenKey, defaultOpen]);
    return (
        <section className="vi-card">
            <button type="button" className="vi-card-head" onClick={() => setOpen((prev) => !prev)}>
                <span>{title}</span>
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
            {open && <div className="vi-card-body">{children}</div>}
        </section>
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
                style={{ paddingLeft: 6 + depth * 12 }}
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
                    {hasChildren ? isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}
                </button>
                <LayerKindIcon kind={node.kind} />
                <span className="vi-layer-label" title={node.label}>
                    {node.label}
                </span>
                {node.lockedByBa && (
                    <span title={`BA Guard: ${node.lockedByBa}`} style={{ color: "#16a34a", flexShrink: 0 }}>
                        <Lock size={11} />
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
            {hasChildren &&
                isExpanded &&
                node.children.map((child) => (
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
    const pendingRestoreRef = useRef<{ veId: string; scrollY: number } | null>(null);
    const lastScrollYRef = useRef<number>(0);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [srcDoc, setSrcDoc] = useState("");
    const [frameHeight, setFrameHeight] = useState(MOBILE_BASE_HEIGHT);
    const [leftPanelOpen, setLeftPanelOpen] = useState(true);
    const [leftPanelWidth, setLeftPanelWidth] = useState(DEFAULT_LEFT_PANEL_WIDTH);
    const [rightPanelWidth, setRightPanelWidth] = useState(DEFAULT_RIGHT_PANEL_WIDTH);
    const [resizingPanel, setResizingPanel] = useState<"left" | "right" | null>(null);
    const [leftTab, setLeftTab] = useState<"layers" | "blocks">("layers");
    const [inspectorTab, setInspectorTab] = useState<"style" | "ba">("style");
    const [borderSide, setBorderSide] = useState<"all" | "top" | "right" | "bottom" | "left">("all");
    const [showOutlines, setShowOutlines] = useState(true);
    const [previewMode, setPreviewMode] = useState(false);
    const [canvasTool, setCanvasTool] = useState<"select" | "hand">("select");
    const [spacePanning, setSpacePanning] = useState(false);
    const [isPanningDrag, setIsPanningDrag] = useState(false);
    const [customZoomPct, setCustomZoomPct] = useState<number | null>(null);
    const [fitScale, setFitScale] = useState(1);
    const [layerSearch, setLayerSearch] = useState("");
    const [blockSearch, setBlockSearch] = useState("");
    const [iconSearch, setIconSearch] = useState("");
    const [themeTokens, setThemeTokens] = useState<ExtractedThemeTokens>({ colors: [], radii: [] });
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

    const [canUndo, setCanUndo] = useState(false);
    const [canRedo, setCanRedo] = useState(false);

    const [constraints, setConstraints] = useState<BaConstraintsResponse | null>(null);
    const [lockedMap, setLockedMap] = useState<Map<string, string>>(new Map());
    const [layers, setLayers] = useState<LayerNode[]>([]);
    const [selected, setSelected] = useState<ElementSelectionPayload | null>(null);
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
        (restoreVeId = "", restoreScrollY = lastScrollYRef.current) => {
            const st = sourceStateRef.current;
            if (!st) return;
            pendingRestoreRef.current = { veId: restoreVeId, scrollY: restoreScrollY };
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
        setBorderSide("all");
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
        const res = setElementAttr(st, selected.veId, attr, value);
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
            reloadIframeFromSource(selected.veId, lastScrollYRef.current);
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
                const availH = Math.max(280, el.clientHeight - 20 - COMPARE_COL_HEADER_HEIGHT - DOCK_RESERVED_HEIGHT);
                const availW = Math.max(240, el.clientWidth - 28 - COMPARE_COL_GAP);
                const targetH = Math.max(frameHeight, v1Height);
                const nextScale = Math.max(
                    MIN_FIT_SCALE_COMPARE,
                    Math.min(1, availH / targetH, availW / (frameWidth * 2)),
                );
                setFitScale(Number(nextScale.toFixed(3)));
            } else {
                const availH = Math.max(300, el.clientHeight - 20 - DOCK_RESERVED_HEIGHT);
                const availW = Math.max(240, el.clientWidth - 28);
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

    const activeDisplay = selected ? selected.inlineStyles.display || selected.computedStyles.display || "" : "";
    const isFlexOrGrid = activeDisplay === "flex" || activeDisplay === "inline-flex" || activeDisplay === "grid";
    const isMediaOrDivider = selected ? selected.tag === "img" || selected.tag === "hr" || selected.tag === "svg" : false;
    const borderWidthProp = borderSide === "all" ? "border-width" : `border-${borderSide}-width`;
    const borderColorProp = borderSide === "all" ? "border-color" : `border-${borderSide}-color`;
    const borderStyleProp = borderSide === "all" ? "border-style" : `border-${borderSide}-style`;

    return (
        <section
            className={`vi-editor-shell ${resizingPanel ? "vi-resizing-panels" : ""}`}
            aria-label="Trình chỉnh sửa trực quan Visual Inspector"
        >
            <header className="vi-editor-bar">
                <div className="vi-editor-bar-group">
                    <button type="button" className="canvas-tool" onClick={onClose} title="Thoát chế độ chỉnh sửa trực quan">
                        <ArrowLeft size={14} /> Đóng
                    </button>
                    {screens && screens.length > 1 && onSelectScreen ? (
                        <select
                            className="vi-screen-select"
                            aria-label="Chọn màn hình đang sửa"
                            value={screen.id}
                            onChange={(e) => onSelectScreen(e.target.value)}
                        >
                            {screens.map((s, idx) => (
                                <option key={s.id} value={s.id}>
                                    #{idx + 1} {s.name}
                                </option>
                            ))}
                        </select>
                    ) : (
                        <strong className="vi-screen-title">{screen.name}</strong>
                    )}
                    <span className="canvas-chip">v{screen.version}</span>
                </div>

                <div className="vi-editor-bar-group">
                    <button
                        type="button"
                        className="canvas-tool"
                        title="Hoàn tác (Ctrl+Z)"
                        disabled={!canUndo}
                        onClick={applyUndo}
                    >
                        <Undo2 size={14} />
                    </button>
                    <button
                        type="button"
                        className="canvas-tool"
                        title="Làm lại (Ctrl+Y)"
                        disabled={!canRedo}
                        onClick={applyRedo}
                    >
                        <Redo2 size={14} />
                    </button>
                    <button
                        type="button"
                        className={`canvas-tool ${leftPanelOpen ? "active" : ""}`}
                        title="Hiện/ẩn bảng Lớp & Khối bên trái"
                        onClick={() => setLeftPanelOpen((v) => !v)}
                    >
                        <PanelLeft size={14} /> Lớp &amp; Khối
                    </button>
                    <button
                        type="button"
                        className={`canvas-tool ${compareV1 ? "active" : ""}`}
                        title="So sánh song song với bản gốc đầu tiên (v1)"
                        onClick={() => {
                            setConfirmRestoreV1(false);
                            setCompareV1((v) => !v);
                        }}
                    >
                        <GitCompareArrows size={14} /> So sánh v{v1Version}
                    </button>
                    {screenStates.length > 0 && (
                        <div className="vi-state-picker" title="Chuyển trạng thái màn hình (data-state)">
                            <Layers size={13} />
                            <select
                                className="vi-zoom-select"
                                aria-label="Trạng thái màn hình"
                                value={activeState}
                                onChange={(e) => setActiveState(e.target.value)}
                            >
                                <option value="">Trạng thái: Mặc định</option>
                                {screenStates.map((stName) => (
                                    <option key={stName} value={stName}>
                                        {stName}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                </div>

                <div className="vi-editor-bar-group">
                    <button
                        type="button"
                        className={`vi-guard-pill ${pendingViolations ? "warn" : ""}`}
                        onClick={() => setInspectorTab("ba")}
                        title="Xem các ràng buộc BA Package đang bảo vệ màn hình này"
                    >
                        {pendingViolations ? <AlertTriangle size={14} /> : <ShieldCheck size={14} />}
                        {pendingViolations
                            ? `BA Guard: ${pendingViolations.violations.length} cảnh báo`
                            : `BA Guard: ${totalRules} quy tắc`}
                    </button>
                    <button
                        type="button"
                        className="primary-button"
                        disabled={loading || saving}
                        onClick={() => void handleSaveClick()}
                    >
                        <Save size={14} /> {saving ? "Đang kiểm tra & lưu..." : "Lưu phiên bản"}
                    </button>
                </div>
            </header>

            {error && (
                <div style={{ padding: "7px 14px", background: "rgba(220,38,38,0.12)", color: "#dc2626", fontSize: 12.5 }}>
                    {error}
                </div>
            )}
            {notice && (
                <div style={{ padding: "7px 14px", background: "rgba(22,163,74,0.12)", color: "#16a34a", fontSize: 12.5, display: "flex", alignItems: "center", gap: 6 }}>
                    <CheckCircle2 size={14} /> {notice}
                </div>
            )}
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
                                className="canvas-tool"
                                disabled={restoringV1 || v1Loading}
                                onClick={() => setConfirmRestoreV1(true)}
                            >
                                <RotateCcw size={13} /> Khôi phục về v{v1Version}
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
                                    className="canvas-tool"
                                    disabled={restoringV1}
                                    onClick={() => setConfirmRestoreV1(false)}
                                >
                                    Hủy
                                </button>
                            </>
                        )}
                        <button
                            type="button"
                            className="canvas-tool"
                            title="Đóng chế độ so sánh"
                            aria-label="Đóng chế độ so sánh"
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

            <div className="vi-editor-workspace">
                {leftPanelOpen && (
                    <>
                        <aside
                            className="vi-left-panel"
                            style={{ width: leftPanelWidth }}
                            aria-label="Bảng Lớp và Khối"
                        >
                        <div className="vi-panel-tabs" role="tablist">
                            <button
                                type="button"
                                role="tab"
                                aria-selected={leftTab === "layers"}
                                className={leftTab === "layers" ? "active" : ""}
                                onClick={() => setLeftTab("layers")}
                            >
                                Lớp
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={leftTab === "blocks"}
                                className={leftTab === "blocks" ? "active" : ""}
                                onClick={() => setLeftTab("blocks")}
                            >
                                Khối (Blocks)
                            </button>
                        </div>

                        {leftTab === "layers" && (
                            <div className="vi-inspector-body">
                                <div className="vi-layer-search-wrap">
                                    <Search size={12} className="vi-layer-search-icon" />
                                    <input
                                        type="text"
                                        className="vi-layer-search-input"
                                        placeholder="Tìm lớp theo thẻ, chữ, id…"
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
                                <p className="vi-blocks-hint">
                                    Nhấp chọn, bấm mắt để ẩn/hiện hoặc kéo-thả sắp xếp thứ tự DOM.
                                </p>
                                {filteredLayers.length === 0 ? (
                                    <div className="vi-empty-selection" style={{ padding: "12px 10px" }}>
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
                        )}

                        {leftTab === "blocks" && (
                            <div className="vi-inspector-body">
                                <div className="vi-layer-search-wrap">
                                    <Search size={12} className="vi-layer-search-icon" />
                                    <input
                                        type="text"
                                        className="vi-layer-search-input"
                                        placeholder="Tìm khối (Input, Badge, Header…)"
                                        aria-label="Tìm khối"
                                        value={blockSearch}
                                        onChange={(e) => setBlockSearch(e.target.value)}
                                    />
                                    {blockSearch && (
                                        <button
                                            type="button"
                                            className="vi-layer-search-clear"
                                            aria-label="Xóa tìm kiếm khối"
                                            onClick={() => setBlockSearch("")}
                                        >
                                            <X size={11} />
                                        </button>
                                    )}
                                </div>
                                <p className="vi-blocks-hint">
                                    Nhấp hoặc kéo khối vào màn hình{selected ? ` (quanh <${selected.tag}>)` : ""}.
                                </p>
                                {filteredBlocks.length === 0 ? (
                                    <div className="vi-empty-selection" style={{ padding: "12px 10px" }}>
                                        Không tìm thấy khối phù hợp.
                                    </div>
                                ) : (
                                    (["Cơ bản", "Biểu mẫu & UI", "Bố cục"] as const).map((cat) => {
                                        const items = filteredBlocks.filter((b) => b.category === cat);
                                        if (!items.length) return null;
                                        return (
                                            <div key={cat} className="vi-blocks-cat">
                                                <h4>{cat}</h4>
                                                <div className="vi-blocks-grid">
                                                    {items.map((blk) => (
                                                        <div
                                                            key={blk.id}
                                                            className="vi-block-card"
                                                            draggable
                                                            title="Nhấp để chèn sau phần tử đang chọn, hoặc kéo-thả vào màn hình"
                                                            onClick={() => handleInsertBlock(selected?.veId || null, "after", blk.html)}
                                                            onDragStart={(e) => {
                                                                e.dataTransfer.effectAllowed = "copy";
                                                                e.dataTransfer.setData("application/x-vi-block", blk.html);
                                                            }}
                                                        >
                                                            <div className="vi-block-title">
                                                                <Plus size={13} style={{ color: "var(--violet)", flexShrink: 0 }} />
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

                <div className="vi-canvas-stage">
                    {loading && (
                        <div style={{ padding: 24, fontSize: 13, color: "var(--text-muted)" }}>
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
                    <div className="vi-floating-dock" role="toolbar" aria-label="Công cụ canvas kiểu Figma">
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
                            className={`vi-dock-btn ${previewMode ? "active" : ""}`}
                            title="Xem thử tương tác thật"
                            onClick={() => setPreviewMode((v) => !v)}
                        >
                            <Eye size={14} />
                        </button>
                        <span className="vi-dock-divider" aria-hidden />
                        <button
                            type="button"
                            className="vi-dock-btn"
                            title="Thu nhỏ (Ctrl + Cuộn xuống)"
                            onClick={() => stepZoom(-ZOOM_STEP_PERCENT)}
                        >
                            <Minus size={13} />
                        </button>
                        <select
                            className="vi-dock-zoom"
                            aria-label="Tỷ lệ zoom canvas"
                            value={customZoomPct === null ? "fit" : String(customZoomPct)}
                            onChange={(e) => {
                                const val = e.target.value;
                                setCustomZoomPct(val === "fit" ? null : Number(val));
                            }}
                        >
                            <option value="fit">Vừa ({Math.round(fitScale * 100)}%)</option>
                            {customZoomPct !== null && !ZOOM_PRESETS.includes(customZoomPct as (typeof ZOOM_PRESETS)[number]) && (
                                <option value={String(customZoomPct)}>{customZoomPct}%</option>
                            )}
                            {ZOOM_PRESETS.map((pct) => (
                                <option key={pct} value={String(pct)}>
                                    {pct}%
                                </option>
                            ))}
                        </select>
                        <button
                            type="button"
                            className="vi-dock-btn"
                            title="Phóng to (Ctrl + Cuộn lên)"
                            onClick={() => stepZoom(ZOOM_STEP_PERCENT)}
                        >
                            <Plus size={13} />
                        </button>
                    </div>
                    {breadcrumb.length > 0 && (
                        <nav className="vi-breadcrumb-bar" aria-label="Cấu trúc phần tử đang chọn">
                            {breadcrumb.map((item, idx) => (
                                <span key={item.veId} className="vi-breadcrumb-seg">
                                    {idx > 0 && <ChevronRight size={12} className="vi-breadcrumb-sep" />}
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
                <aside className="vi-inspector" style={{ width: rightPanelWidth }} aria-label="Bảng thuộc tính & BA Package">
                    <div className="vi-inspector-tabs" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={inspectorTab === "style"}
                            className={inspectorTab === "style" ? "active" : ""}
                            onClick={() => setInspectorTab("style")}
                        >
                            Giao diện
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={inspectorTab === "ba"}
                            className={inspectorTab === "ba" ? "active" : ""}
                            onClick={() => setInspectorTab("ba")}
                        >
                            BA Guard
                        </button>
                    </div>

                    {inspectorTab === "style" && (
                        <div className="vi-inspector-body">
                            {!selected ? (
                                <div className="vi-empty-selection">
                                    Nhấp vào bất kỳ thành phần nào trên màn hình để chỉnh sửa màu sắc, bố cục, chữ, khoảng cách; nhấp đúp để sửa chữ trực tiếp hoặc kéo-thả để đổi vị trí.
                                </div>
                            ) : (
                                <>
                                    <div className="vi-selection-header">
                                        <div className="vi-selection-meta">
                                            <span className="vi-tag-badge">
                                                &lt;{selected.tag}&gt;
                                                {selected.idAttr ? `#${selected.idAttr}` : ""}
                                            </span>
                                            {selectedDetails?.lockedByBa && (
                                                <span className="vi-ba-lock-badge" title={`Khóa bởi BA Guard: ${selectedDetails.lockedByBa}`}>
                                                    <Lock size={11} /> BA: {selectedDetails.lockedByBa}
                                                </span>
                                            )}
                                        </div>
                                        <div className="vi-quick-actions">
                                            <button
                                                type="button"
                                                className="vi-quick-btn"
                                                title="Đưa lên trước"
                                                onClick={() => handleMoveStep(selected.veId, "up")}
                                            >
                                                <ArrowUp size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                className="vi-quick-btn"
                                                title="Đưa xuống sau"
                                                onClick={() => handleMoveStep(selected.veId, "down")}
                                            >
                                                <ArrowDown size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                className="vi-quick-btn"
                                                title="Nhân bản phần tử (Ctrl+D)"
                                                onClick={() => handleDuplicateSelected(selected.veId)}
                                            >
                                                <Copy size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                className="vi-quick-btn"
                                                title="Gom nhóm vào khối Flex (Ctrl+G)"
                                                onClick={() => handleWrapGroupSelected(selected.veId)}
                                            >
                                                <Group size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                className="vi-quick-btn"
                                                title={selected.inlineStyles.display === "none" ? "Hiện lại" : "Ẩn phần tử"}
                                                onClick={() =>
                                                    updateStyleProp(
                                                        "display",
                                                        selected.inlineStyles.display === "none" ? "" : "none",
                                                    )
                                                }
                                            >
                                                {selected.inlineStyles.display === "none" ? <Eye size={13} /> : <EyeOff size={13} />}
                                            </button>
                                            <button
                                                type="button"
                                                className="vi-quick-btn danger"
                                                disabled={Boolean(selectedDetails?.lockedByBa)}
                                                title={
                                                    selectedDetails?.lockedByBa
                                                        ? `BA Guard khóa xóa (${selectedDetails.lockedByBa})`
                                                        : "Xóa phần tử"
                                                }
                                                onClick={() => handleDeleteSelected(selected.veId)}
                                            >
                                                <Trash2 size={13} />
                                            </button>
                                        </div>
                                    </div>

                                    <CollapsibleCard
                                        title="Vị trí (Position)"
                                        defaultOpen={Boolean(selected.inlineStyles.position)}
                                        autoOpenKey={selected.veId}
                                    >
                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Kiểu vị trí</span>
                                                <select
                                                    className="vi-select"
                                                    value={selected.inlineStyles.position || ""}
                                                    onChange={(e) => updateStyleProp("position", e.target.value)}
                                                >
                                                    <option value="">Mặc định</option>
                                                    <option value="relative">relative</option>
                                                    <option value="absolute">absolute</option>
                                                    <option value="sticky">sticky</option>
                                                    <option value="fixed">fixed</option>
                                                </select>
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Z-Index / Tràn</span>
                                                <div className="vi-field-row" style={{ gap: 4 }}>
                                                    <input
                                                        type="text"
                                                        className="vi-input"
                                                        placeholder="z: auto"
                                                        value={selected.inlineStyles["z-index"] || ""}
                                                        onChange={(e) => updateStyleProp("z-index", e.target.value)}
                                                    />
                                                    <select
                                                        className="vi-select"
                                                        aria-label="Overflow"
                                                        value={selected.inlineStyles.overflow || ""}
                                                        onChange={(e) => updateStyleProp("overflow", e.target.value)}
                                                    >
                                                        <option value="">Mặc định</option>
                                                        <option value="hidden">hidden</option>
                                                        <option value="auto">auto</option>
                                                        <option value="visible">visible</option>
                                                    </select>
                                                </div>
                                            </div>
                                        </div>
                                    </CollapsibleCard>

                                    <CollapsibleCard
                                        title="Bố cục (Layout)"
                                        defaultOpen={isFlexOrGrid || isMediaOrDivider}
                                        autoOpenKey={selected.veId}
                                    >
                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <div className="vi-label-row">
                                                    <span className="vi-label">Rộng</span>
                                                    <div className="vi-size-pills">
                                                        {[
                                                            { label: "Fill", val: "100%" },
                                                            { label: "Hug", val: "fit-content" },
                                                            { label: "Auto", val: "" },
                                                        ].map((opt) => (
                                                            <button
                                                                key={opt.label}
                                                                type="button"
                                                                className={`vi-size-pill ${(selected.inlineStyles.width || "") === opt.val && opt.val !== "" ? "active" : ""}`}
                                                                onClick={() => updateStyleProp("width", opt.val)}
                                                            >
                                                                {opt.label}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                                <ScrubNumberInput
                                                    prefix="W"
                                                    placeholder={selected.computedStyles.width || "auto"}
                                                    value={selected.inlineStyles.width || ""}
                                                    onChange={(val) => updateStyleProp("width", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "width", value: val })}
                                                />
                                            </div>
                                            <div className="vi-field">
                                                <div className="vi-label-row">
                                                    <span className="vi-label">Cao</span>
                                                    <div className="vi-size-pills">
                                                        {[
                                                            { label: "Fill", val: "100%" },
                                                            { label: "Hug", val: "fit-content" },
                                                            { label: "Auto", val: "" },
                                                        ].map((opt) => (
                                                            <button
                                                                key={opt.label}
                                                                type="button"
                                                                className={`vi-size-pill ${(selected.inlineStyles.height || "") === opt.val && opt.val !== "" ? "active" : ""}`}
                                                                onClick={() => updateStyleProp("height", opt.val)}
                                                            >
                                                                {opt.label}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                                <ScrubNumberInput
                                                    prefix="H"
                                                    placeholder={selected.computedStyles.height || "auto"}
                                                    value={selected.inlineStyles.height || ""}
                                                    onChange={(val) => updateStyleProp("height", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "height", value: val })}
                                                />
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <div className="vi-label-row">
                                                <span className="vi-label">Kiểu hiển thị (Display)</span>
                                                <button type="button" className="vi-reset-btn" onClick={() => updateStyleProp("display", "")}>
                                                    Đặt lại
                                                </button>
                                            </div>
                                            <select
                                                className="vi-select"
                                                value={selected.inlineStyles.display || selected.computedStyles.display || ""}
                                                onChange={(e) => updateStyleProp("display", e.target.value)}
                                            >
                                                <option value="">Mặc định</option>
                                                <option value="block">block</option>
                                                <option value="flex">flex</option>
                                                <option value="inline-flex">inline-flex</option>
                                                <option value="grid">grid</option>
                                                <option value="inline-block">inline-block</option>
                                                <option value="none">none (ẩn)</option>
                                            </select>
                                        </div>

                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Hướng Flex</span>
                                                <div className="vi-seg-group">
                                                    {[
                                                        { label: "Ngang", val: "row" },
                                                        { label: "Dọc", val: "column" },
                                                    ].map((opt) => (
                                                        <button
                                                            key={opt.val}
                                                            type="button"
                                                            className={`vi-seg-btn ${styleVal("flex-direction", "flexDirection") === opt.val ? "active" : ""}`}
                                                            onClick={() => {
                                                                if (!selected.inlineStyles.display && selected.computedStyles.display !== "flex") {
                                                                    updateStyleProp("display", "flex");
                                                                }
                                                                updateStyleProp("flex-direction", opt.val);
                                                            }}
                                                        >
                                                            {opt.label}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Khoảng cách (Gap)</span>
                                                <ScrubNumberInput
                                                    prefix="G"
                                                    placeholder={selected.computedStyles.gap || "8px"}
                                                    value={selected.inlineStyles.gap || ""}
                                                    onChange={(val) => updateStyleProp("gap", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "gap", value: val })}
                                                />
                                            </div>
                                        </div>

                                        <div className="vi-field">
                                            <span className="vi-label">Căn chỉnh &amp; Phân bổ</span>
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
                                                                    onClick={() => {
                                                                        if (
                                                                            !selected.inlineStyles.display &&
                                                                            selected.computedStyles.display !== "flex"
                                                                        ) {
                                                                            updateStyleProp("display", "flex");
                                                                        }
                                                                        updateStyleProp("justify-content", targetJustify);
                                                                        updateStyleProp("align-items", targetAlign);
                                                                    }}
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
                                                        className={`vi-seg-btn vi-toggle-pill ${styleVal("justify-content", "justifyContent") === "space-between" ? "active" : ""}`}
                                                        onClick={() => {
                                                            if (!selected.inlineStyles.display && selected.computedStyles.display !== "flex") {
                                                                updateStyleProp("display", "flex");
                                                            }
                                                            updateStyleProp(
                                                                "justify-content",
                                                                styleVal("justify-content", "justifyContent") === "space-between"
                                                                    ? "flex-start"
                                                                    : "space-between",
                                                            );
                                                        }}
                                                    >
                                                        Space Between
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-seg-btn vi-toggle-pill ${styleVal("align-items", "alignItems") === "stretch" ? "active" : ""}`}
                                                        onClick={() => {
                                                            if (!selected.inlineStyles.display && selected.computedStyles.display !== "flex") {
                                                                updateStyleProp("display", "flex");
                                                            }
                                                            updateStyleProp(
                                                                "align-items",
                                                                styleVal("align-items", "alignItems") === "stretch" ? "flex-start" : "stretch",
                                                            );
                                                        }}
                                                    >
                                                        Kéo đầy (Stretch)
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vi-seg-btn vi-toggle-pill ${selected.inlineStyles["flex-wrap"] === "wrap" ? "active" : ""}`}
                                                        onClick={() => {
                                                            if (!selected.inlineStyles.display && selected.computedStyles.display !== "flex") {
                                                                updateStyleProp("display", "flex");
                                                            }
                                                            updateStyleProp(
                                                                "flex-wrap",
                                                                selected.inlineStyles["flex-wrap"] === "wrap" ? "nowrap" : "wrap",
                                                            );
                                                        }}
                                                    >
                                                        Xuống dòng (Wrap)
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="vi-box-model">
                                            <div className="vi-box-margin">
                                                <span className="vi-box-tag">MARGIN</span>
                                                <input
                                                    type="text"
                                                    className="vi-box-input top"
                                                    title="margin-top"
                                                    placeholder={selected.computedStyles.marginTop || "0"}
                                                    value={selected.inlineStyles["margin-top"] || ""}
                                                    onChange={(e) => updateStyleProp("margin-top", e.target.value)}
                                                />
                                                <input
                                                    type="text"
                                                    className="vi-box-input right"
                                                    title="margin-right"
                                                    placeholder={selected.computedStyles.marginRight || "0"}
                                                    value={selected.inlineStyles["margin-right"] || ""}
                                                    onChange={(e) => updateStyleProp("margin-right", e.target.value)}
                                                />
                                                <input
                                                    type="text"
                                                    className="vi-box-input bottom"
                                                    title="margin-bottom"
                                                    placeholder={selected.computedStyles.marginBottom || "0"}
                                                    value={selected.inlineStyles["margin-bottom"] || ""}
                                                    onChange={(e) => updateStyleProp("margin-bottom", e.target.value)}
                                                />
                                                <input
                                                    type="text"
                                                    className="vi-box-input left"
                                                    title="margin-left"
                                                    placeholder={selected.computedStyles.marginLeft || "0"}
                                                    value={selected.inlineStyles["margin-left"] || ""}
                                                    onChange={(e) => updateStyleProp("margin-left", e.target.value)}
                                                />
                                                <div className="vi-box-padding">
                                                    <span className="vi-box-tag">PADDING</span>
                                                    <input
                                                        type="text"
                                                        className="vi-box-input top"
                                                        title="padding-top"
                                                        placeholder={selected.computedStyles.paddingTop || "0"}
                                                        value={selected.inlineStyles["padding-top"] || ""}
                                                        onChange={(e) => updateStyleProp("padding-top", e.target.value)}
                                                    />
                                                    <input
                                                        type="text"
                                                        className="vi-box-input right"
                                                        title="padding-right"
                                                        placeholder={selected.computedStyles.paddingRight || "0"}
                                                        value={selected.inlineStyles["padding-right"] || ""}
                                                        onChange={(e) => updateStyleProp("padding-right", e.target.value)}
                                                    />
                                                    <input
                                                        type="text"
                                                        className="vi-box-input bottom"
                                                        title="padding-bottom"
                                                        placeholder={selected.computedStyles.paddingBottom || "0"}
                                                        value={selected.inlineStyles["padding-bottom"] || ""}
                                                        onChange={(e) => updateStyleProp("padding-bottom", e.target.value)}
                                                    />
                                                    <input
                                                        type="text"
                                                        className="vi-box-input left"
                                                        title="padding-left"
                                                        placeholder={selected.computedStyles.paddingLeft || "0"}
                                                        value={selected.inlineStyles["padding-left"] || ""}
                                                        onChange={(e) => updateStyleProp("padding-left", e.target.value)}
                                                    />
                                                    <div className="vi-box-core">Nội dung</div>
                                                </div>
                                            </div>
                                        </div>
                                    </CollapsibleCard>

                                    <CollapsibleCard title="Hiển thị (Appearance)" defaultOpen={false} autoOpenKey={selected.veId}>
                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Độ mờ ({selected.inlineStyles.opacity || selected.computedStyles.opacity || "1"})</span>
                                                <input
                                                    type="range"
                                                    min="0"
                                                    max="1"
                                                    step="0.05"
                                                    value={Number(selected.inlineStyles.opacity ?? selected.computedStyles.opacity ?? 1)}
                                                    onChange={(e) => updateStyleProp("opacity", e.target.value)}
                                                />
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Bo góc (Radius)</span>
                                                <ScrubNumberInput
                                                    prefix="R"
                                                    placeholder={selected.computedStyles.borderRadius || "12px"}
                                                    value={selected.inlineStyles["border-radius"] || ""}
                                                    onChange={(val) => updateStyleProp("border-radius", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "border-radius", value: val })}
                                                />
                                            </div>
                                        </div>
                                        <div className="vi-token-chips">
                                            {themeTokens.radii.map((tok) => {
                                                const val = `var(${tok.cssVar})`;
                                                const active = selected.inlineStyles["border-radius"] === val;
                                                return (
                                                    <button
                                                        key={tok.cssVar}
                                                        type="button"
                                                        className={`vi-token-chip ${active ? "active" : ""}`}
                                                        title={`${tok.cssVar}: ${tok.value}`}
                                                        onClick={() => updateStyleProp("border-radius", val)}
                                                    >
                                                        {tok.name}
                                                    </button>
                                                );
                                            })}
                                            <button
                                                type="button"
                                                className={`vi-token-chip ${selected.inlineStyles["border-radius"] === "9999px" ? "active" : ""}`}
                                                title="Bo tròn viên thuốc (9999px)"
                                                onClick={() => updateStyleProp("border-radius", "9999px")}
                                            >
                                                pill
                                            </button>
                                        </div>
                                    </CollapsibleCard>

                                    <CollapsibleCard
                                        title="Chữ (Typography)"
                                        defaultOpen={selected.hasOnlyText && !isMediaOrDivider}
                                        autoOpenKey={selected.veId}
                                    >
                                        {selected.hasOnlyText && (
                                            <div className="vi-field">
                                                <label className="vi-label">Nội dung chữ (hoặc nhấp đúp trên màn hình)</label>
                                                <textarea
                                                    className="vi-textarea"
                                                    value={selected.directText}
                                                    onChange={(e) => updateTextContent(e.target.value)}
                                                />
                                            </div>
                                        )}
                                        <div className="vi-field">
                                            <div className="vi-label-row">
                                                <span className="vi-label">Màu chữ</span>
                                                <button type="button" className="vi-reset-btn" onClick={() => updateStyleProp("color", "")}>
                                                    Đặt lại
                                                </button>
                                            </div>
                                            <div className="vi-color-row">
                                                <input
                                                    type="color"
                                                    className="vi-color-swatch"
                                                    value={resolveCssColor(styleVal("color", "color"), themeTokens.colors)}
                                                    onChange={(e) => updateStyleProp("color", e.target.value)}
                                                />
                                                <input
                                                    type="text"
                                                    className="vi-input"
                                                    placeholder={cssColorToHex(selected.computedStyles.color)}
                                                    value={selected.inlineStyles.color || ""}
                                                    onChange={(e) => updateStyleProp("color", e.target.value)}
                                                />
                                            </div>
                                            <TokenColorSwatches
                                                tokens={themeTokens.colors}
                                                currentValue={selected.inlineStyles.color || ""}
                                                onPick={(val) => updateStyleProp("color", val)}
                                            />
                                        </div>

                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Cỡ chữ (px/rem)</span>
                                                <ScrubNumberInput
                                                    prefix="S"
                                                    placeholder={selected.computedStyles.fontSize || "14px"}
                                                    value={selected.inlineStyles["font-size"] || ""}
                                                    min={8}
                                                    onChange={(val) => updateStyleProp("font-size", val)}
                                                    onScrubPreview={(val) => postToIframe("patch-style", { veId: selected.veId, prop: "font-size", value: val })}
                                                />
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Độ đậm</span>
                                                <select
                                                    className="vi-select"
                                                    value={styleVal("font-weight", "fontWeight")}
                                                    onChange={(e) => updateStyleProp("font-weight", e.target.value)}
                                                >
                                                    <option value="">Mặc định</option>
                                                    <option value="400">400 (Thường)</option>
                                                    <option value="500">500 (Trung bình)</option>
                                                    <option value="600">600 (SemiBold)</option>
                                                    <option value="700">700 (Đậm)</option>
                                                    <option value="800">800 (Rất đậm)</option>
                                                </select>
                                            </div>
                                        </div>

                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Căn chữ</span>
                                                <div className="vi-seg-group">
                                                    {[
                                                        { label: "Trái", val: "left" },
                                                        { label: "Giữa", val: "center" },
                                                        { label: "Phải", val: "right" },
                                                    ].map((opt) => (
                                                        <button
                                                            key={opt.val}
                                                            type="button"
                                                            className={`vi-seg-btn ${styleVal("text-align", "textAlign") === opt.val ? "active" : ""}`}
                                                            onClick={() => updateStyleProp("text-align", opt.val)}
                                                        >
                                                            {opt.label}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Line height</span>
                                                <input
                                                    type="text"
                                                    className="vi-input"
                                                    placeholder={selected.computedStyles.lineHeight || "normal"}
                                                    value={selected.inlineStyles["line-height"] || ""}
                                                    onChange={(e) => updateStyleProp("line-height", e.target.value)}
                                                />
                                            </div>
                                        </div>
                                    </CollapsibleCard>

                                    <CollapsibleCard
                                        title="Nền (Fill)"
                                        defaultOpen={!isMediaOrDivider || selected.tag === "img" || Boolean(selected.lucideIcon || selected.tag === "i")}
                                        autoOpenKey={selected.veId}
                                    >
                                        <div className="vi-field">
                                            <div className="vi-label-row">
                                                <span className="vi-label">Màu nền</span>
                                                <button
                                                    type="button"
                                                    className="vi-reset-btn"
                                                    onClick={() => updateStyleProp("background-color", "")}
                                                >
                                                    Đặt lại
                                                </button>
                                            </div>
                                            <div className="vi-color-row">
                                                <input
                                                    type="color"
                                                    className="vi-color-swatch"
                                                    value={resolveCssColor(styleVal("background-color", "backgroundColor"), themeTokens.colors)}
                                                    onChange={(e) => updateStyleProp("background-color", e.target.value)}
                                                />
                                                <input
                                                    type="text"
                                                    className="vi-input"
                                                    placeholder={selected.computedStyles.backgroundColor || "transparent"}
                                                    value={selected.inlineStyles["background-color"] || ""}
                                                    onChange={(e) => updateStyleProp("background-color", e.target.value)}
                                                />
                                            </div>
                                            <TokenColorSwatches
                                                tokens={themeTokens.colors}
                                                currentValue={selected.inlineStyles["background-color"] || ""}
                                                onPick={(val) => updateStyleProp("background-color", val)}
                                            />
                                        </div>
                                        {selected.tag === "img" && (
                                            <>
                                                <div className="vi-field">
                                                    <label className="vi-label">Nguồn ảnh (src)</label>
                                                    <input
                                                        type="text"
                                                        className="vi-input"
                                                        value={selected.src}
                                                        onChange={(e) => updateAttribute("src", e.target.value)}
                                                    />
                                                </div>
                                                <label className="canvas-tool" style={{ justifyContent: "center", cursor: "pointer" }}>
                                                    <Upload size={13} /> Tải ảnh từ máy
                                                    <input
                                                        type="file"
                                                        accept="image/*"
                                                        style={{ display: "none" }}
                                                        onChange={(e) => {
                                                            const file = e.target.files?.[0];
                                                            if (!file) return;
                                                            const reader = new FileReader();
                                                            reader.onload = () => {
                                                                if (typeof reader.result === "string") {
                                                                    updateAttribute("src", reader.result);
                                                                }
                                                            };
                                                            reader.readAsDataURL(file);
                                                        }}
                                                    />
                                                </label>
                                            </>
                                        )}
                                        {(selected.lucideIcon || selected.tag === "i") && (
                                            <div className="vi-field">
                                                <label className="vi-label">Biểu tượng Lucide (data-lucide)</label>
                                                <input
                                                    type="text"
                                                    className="vi-input"
                                                    placeholder="vd: sparkles, home, bell"
                                                    value={selected.lucideIcon}
                                                    onChange={(e) => updateAttribute("data-lucide", e.target.value)}
                                                />
                                                <div className="vi-layer-search-wrap" style={{ marginTop: 4, marginBottom: 4 }}>
                                                    <Search size={12} className="vi-layer-search-icon" />
                                                    <input
                                                        type="text"
                                                        className="vi-layer-search-input"
                                                        placeholder="Tìm icon nhanh…"
                                                        aria-label="Tìm icon Lucide"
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
                                    </CollapsibleCard>

                                    <CollapsibleCard title="Viền (Stroke)" defaultOpen={false} autoOpenKey={selected.veId}>
                                        <div className="vi-field">
                                            <span className="vi-label">Cạnh viền đang chỉnh</span>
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
                                        <div className="vi-field">
                                            <span className="vi-label">Độ dày viền</span>
                                            <input
                                                type="text"
                                                className="vi-input"
                                                placeholder={selected.computedStyles.borderWidth || "1px"}
                                                value={selected.inlineStyles[borderWidthProp] || ""}
                                                onChange={(e) => {
                                                    updateStyleProp(borderWidthProp, e.target.value);
                                                    if (e.target.value.trim() && !selected.inlineStyles[borderStyleProp]) {
                                                        updateStyleProp(borderStyleProp, "solid");
                                                    }
                                                }}
                                            />
                                        </div>
                                        <div className="vi-field">
                                            <div className="vi-label-row">
                                                <span className="vi-label">Màu viền</span>
                                                <button
                                                    type="button"
                                                    className="vi-reset-btn"
                                                    onClick={() => updateStyleProp(borderColorProp, "")}
                                                >
                                                    Đặt lại
                                                </button>
                                            </div>
                                            <div className="vi-color-row">
                                                <input
                                                    type="color"
                                                    className="vi-color-swatch"
                                                    value={resolveCssColor(
                                                        selected.inlineStyles[borderColorProp] || selected.computedStyles.borderColor,
                                                        themeTokens.colors,
                                                    )}
                                                    onChange={(e) => {
                                                        if (!selected.inlineStyles[borderStyleProp]) {
                                                            updateStyleProp(borderStyleProp, "solid");
                                                        }
                                                        updateStyleProp(borderColorProp, e.target.value);
                                                    }}
                                                />
                                                <input
                                                    type="text"
                                                    className="vi-input"
                                                    placeholder={cssColorToHex(selected.computedStyles.borderColor)}
                                                    value={selected.inlineStyles[borderColorProp] || ""}
                                                    onChange={(e) => updateStyleProp(borderColorProp, e.target.value)}
                                                />
                                            </div>
                                            <TokenColorSwatches
                                                tokens={themeTokens.colors}
                                                currentValue={selected.inlineStyles[borderColorProp] || ""}
                                                onPick={(val) => {
                                                    if (!selected.inlineStyles[borderStyleProp]) {
                                                        updateStyleProp(borderStyleProp, "solid");
                                                    }
                                                    updateStyleProp(borderColorProp, val);
                                                }}
                                            />
                                        </div>
                                    </CollapsibleCard>

                                    <CollapsibleCard title="Hiệu ứng (Effects)" defaultOpen={false} autoOpenKey={selected.veId}>
                                        <div className="vi-field-row">
                                            <div className="vi-field">
                                                <span className="vi-label">Đổ bóng (Shadow)</span>
                                                <select
                                                    className="vi-select"
                                                    value={selected.inlineStyles["box-shadow"] || ""}
                                                    onChange={(e) => updateStyleProp("box-shadow", e.target.value)}
                                                >
                                                    {SHADOW_PRESETS.map((p) => (
                                                        <option key={p.label} value={p.value}>
                                                            {p.label}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div className="vi-field">
                                                <span className="vi-label">Làm mờ nền (Blur)</span>
                                                <select
                                                    className="vi-select"
                                                    value={selected.inlineStyles["backdrop-filter"] || ""}
                                                    onChange={(e) => updateStyleProp("backdrop-filter", e.target.value)}
                                                >
                                                    {BLUR_PRESETS.map((p) => (
                                                        <option key={p.label} value={p.value}>
                                                            {p.label}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        </div>
                                    </CollapsibleCard>

                                    <CollapsibleCard
                                        title="Thuộc tính &amp; Prototype"
                                        defaultOpen={
                                            selected.tag === "input" ||
                                            selected.tag === "textarea" ||
                                            selected.tag === "a" ||
                                            Boolean(selected.dataGoto)
                                        }
                                        autoOpenKey={selected.veId}
                                    >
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
                                        {(screens?.length || selected.dataGoto) && (
                                            <div className="vi-field">
                                                <label className="vi-label">Điều hướng khi bấm (data-goto)</label>
                                                <select
                                                    className="vi-select"
                                                    value={selected.dataGoto}
                                                    onChange={(e) => updateAttribute("data-goto", e.target.value)}
                                                >
                                                    <option value="">Không điều hướng</option>
                                                    {selected.dataGoto &&
                                                        !(screens ?? []).some((s) => s.id === selected.dataGoto) && (
                                                            <option value={selected.dataGoto}>{selected.dataGoto}</option>
                                                        )}
                                                    {(screens ?? []).map((s, idx) => (
                                                        <option key={s.id} value={s.id}>
                                                            #{idx + 1} {s.name}
                                                            {s.id === screen.id ? " (màn hiện tại)" : ""}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        )}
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
                                    </CollapsibleCard>
                                </>
                            )}
                        </div>
                    )}

                    {inspectorTab === "ba" && (
                        <div className="vi-inspector-body">
                            <div className="vi-ba-panel">
                                <div className="vi-ba-card">
                                    <h4>Cơ chế bảo vệ: Warn &amp; Override</h4>
                                    <span>
                                        Hệ thống kiểm tra BA Package trước khi lưu. Các thành phần bắt buộc được khóa xóa nhầm trên canvas; nếu thay đổi làm thiếu yêu cầu BA, bạn sẽ được cảnh báo trước khi bấm <strong>Vẫn lưu</strong>.
                                    </span>
                                </div>

                                <div className="vi-ba-card">
                                    <h4>Trường / Nội dung bắt buộc ({constraints?.required_fields.length ?? 0})</h4>
                                    {constraints?.required_fields.length ? (
                                        <ul className="vi-ba-list">
                                            {constraints.required_fields.map((item, idx) => (
                                                <li key={`${item.label}-${idx}`}>
                                                    <strong>{item.label}</strong> <small>({item.rule})</small>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <span style={{ color: "var(--text-muted)" }}>Chưa có trường bắt buộc riêng cho màn này.</span>
                                    )}
                                </div>

                                <div className="vi-ba-card">
                                    <h4>Hành động / Nút bắt buộc ({constraints?.required_actions.length ?? 0})</h4>
                                    {constraints?.required_actions.length ? (
                                        <ul className="vi-ba-list">
                                            {constraints.required_actions.map((item, idx) => (
                                                <li key={`${item.label}-${idx}`}>
                                                    <strong>{item.label}</strong> <small>({item.rule})</small>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <span style={{ color: "var(--text-muted)" }}>Chưa có nút bắt buộc riêng cho màn này.</span>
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
                                        <span style={{ color: "var(--text-muted)" }}>Không có rule bổ sung.</span>
                                    )}
                                </div>
                            </div>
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
                                <h3 id="ba-guard-modal-title">Cảnh báo vi phạm BA Package</h3>
                                <p>
                                    Chỉnh sửa hiện tại chưa đáp ứng {pendingViolations.violations.length} ràng buộc đã chốt từ BA Package. Bạn có muốn quay lại chỉnh sửa hay vẫn lưu phiên bản này?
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
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}
