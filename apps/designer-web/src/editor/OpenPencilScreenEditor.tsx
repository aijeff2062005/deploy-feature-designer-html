import { useCallback, useEffect, useRef, useState } from "react";
import {
    AlertTriangle,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Eye,
    Lock,
    Plus,
    Redo2,
    Save,
    ShieldCheck,
    SquareDashedMousePointer,
    Trash2,
    Undo2,
    X,
} from "lucide-react";
import { api, type BaConstraintsResponse, type BaViolation } from "../api";
import type { Screen } from "../types";
import { BRIDGE_SCRIPT_JS, BRIDGE_STYLE_CSS } from "./iframeBridge";
import { OpenPencilPanelHost } from "./OpenPencilPanelHost";
import {
    VISUAL_BLOCKS,
    buildBreadcrumb,
    buildLayerTree,
    buildLockedMap,
    cloneSourceState,
    composePreviewDocument,
    deleteElement,
    duplicateElement,
    insertBlock,
    moveElement,
    moveElementStep,
    parseSourceHtml,
    serializeCleanHtml,
    serializeWithVeIds,
    setElementText,
    type DropPosition,
    type ElementSelectionPayload,
    type LayerNode,
    type SourceDocumentState,
} from "./visualDomEngine";
import "./open-pencil-screen-editor.css";

interface Props {
    sessionId: string;
    screen: Screen;
    documentHtml?: string;
    onSaved: (saved: Screen) => void;
    onClose: () => void;
}

const MAX_UNDO_HISTORY = 40;
const MOBILE_BASE_HEIGHT = 844;
type OpenPencilTransformActions = {
    previewTransform: (veId: string, values: { rotation?: number }) => boolean;
    cancelTransform: (veId: string) => boolean;
    transform: (veId: string, values: { x?: number; y?: number; deltaX?: number; deltaY?: number; width?: number; height?: number; rotation?: number }) => boolean;
};
function LayerTreeItem({
    node,
    depth,
    selectedVeId,
    onSelect,
    onDropMove,
}: {
    node: LayerNode;
    depth: number;
    selectedVeId: string;
    onSelect: (veId: string) => void;
    onDropMove: (sourceVeId: string, targetVeId: string, pos: DropPosition) => void;
}) {
    const [expanded, setExpanded] = useState(depth < 3);
    const [dropPos, setDropPos] = useState<DropPosition | null>(null);
    const hasChildren = node.children.length > 0;

    return (
        <div>
            <div
                className={`vi-layer-item ${selectedVeId === node.veId ? "selected" : ""} ${dropPos ? `drop-${dropPos}` : ""}`}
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
                    aria-label={expanded ? "Thu gọn" : "Mở rộng"}
                >
                    {hasChildren ? expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}
                </button>
                <span className="vi-layer-label" title={node.label}>
                    {node.label}
                </span>
                {node.lockedByBa && (
                    <span title={`BA Guard: ${node.lockedByBa}`} style={{ color: "#16a34a", flexShrink: 0 }}>
                        <Lock size={11} />
                    </span>
                )}
            </div>
            {hasChildren &&
                expanded &&
                node.children.map((child) => (
                    <LayerTreeItem
                        key={child.veId}
                        node={child}
                        depth={depth + 1}
                        selectedVeId={selectedVeId}
                        onSelect={onSelect}
                        onDropMove={onDropMove}
                    />
                ))}
        </div>
    );
}

export function OpenPencilScreenEditor({ sessionId, screen, documentHtml, onSaved, onClose }: Props) {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const baseDocRef = useRef<string>("");
    const sourceStateRef = useRef<SourceDocumentState | null>(null);
    const undoStackRef = useRef<SourceDocumentState[]>([]);
    const redoStackRef = useRef<SourceDocumentState[]>([]);
    const pendingRestoreRef = useRef<{ veId: string; scrollY: number } | null>(null);
    const lastScrollYRef = useRef<number>(0);
    const openPencilActionsRef = useRef<OpenPencilTransformActions | null>(null);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [srcDoc, setSrcDoc] = useState("");
    const [frameHeight, setFrameHeight] = useState(MOBILE_BASE_HEIGHT);
    const [inspectorTab, setInspectorTab] = useState<"style" | "blocks" | "layers" | "ba">("style");
    const [showOutlines, setShowOutlines] = useState(true);
    const [previewMode, setPreviewMode] = useState(false);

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
                setError(err instanceof Error ? err.message : "Không thể tải OpenPencil editor.");
                setLoading(false);
            });

        return () => {
            active = false;
        };
    }, [sessionId, screen.id, screen.version, documentHtml, syncDerivedMeta, syncUndoRedoFlags]);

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

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
                e.preventDefault();
                if (e.shiftKey) applyRedo();
                else applyUndo();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
                e.preventDefault();
                applyRedo();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [applyUndo, applyRedo]);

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

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.source !== iframeRef.current?.contentWindow) return;
            const msg = event.data as { source?: string; type?: string; payload?: Record<string, unknown> };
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
            } else if (msg.type === "preview-transform") {
                const veId = String(payload.veId || "");
                const values = payload.values as { rotation?: number } | undefined;
                if (veId && values?.rotation !== undefined && !lockedMap.has(veId)) {
                    openPencilActionsRef.current?.previewTransform(veId, values);
                }
            } else if (msg.type === "cancel-transform") {
                const veId = String(payload.veId || "");
                if (veId) openPencilActionsRef.current?.cancelTransform(veId);
            } else if (msg.type === "transform") {
                const veId = String(payload.veId || "");
                const values = payload.values as { x?: number; y?: number; deltaX?: number; deltaY?: number; width?: number; height?: number; rotation?: number } | undefined;
                if (!veId || !values || !openPencilActionsRef.current) return;
                if (lockedMap.has(veId)) {
                    reloadIframeFromSource(veId, typeof payload.scrollY === "number" ? payload.scrollY : lastScrollYRef.current);
                    return;
                }
                openPencilActionsRef.current.transform(veId, values);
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
            }
        };

        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [
        constraints,
        lockedMap,
        handleDeleteSelected,
        handleDropMove,
        handleDuplicateSelected,
        handleInsertBlock,
        handleMoveStep,
        postToIframe,
        previewMode,
        pushUndoSnapshot,
        reloadIframeFromSource,
        showOutlines,
        syncDerivedMeta,
    ]);

    const handleOpenPencilHtmlChange = useCallback((html: string) => {
        const current = sourceStateRef.current;
        if (!current || serializeWithVeIds(current) === html) return;
        pushUndoSnapshot();
        sourceStateRef.current = parseSourceHtml(html);
        const selectedId = selected?.veId || "";
        syncDerivedMeta(constraints, selectedId);
        reloadIframeFromSource(selectedId, lastScrollYRef.current);
    }, [constraints, pushUndoSnapshot, reloadIframeFromSource, selected?.veId, syncDerivedMeta]);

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
            await commitSave(html, "Chỉnh sửa bằng OpenPencil");
        } catch (err) {
            setError(err instanceof Error ? err.message : "Lỗi kiểm tra BA Package Guard.");
            setSaving(false);
        }
    };

    const totalRules =
        (constraints?.required_fields.length ?? 0) +
        (constraints?.required_actions.length ?? 0) +
        (constraints?.business_rules.length ?? 0);

    const frameWidth = screen.width || 390;

    return (
        <section className="vi-editor-shell" aria-label="OpenPencil screen editor">
            <header className="vi-editor-bar">
                <div className="vi-editor-bar-group">
                    <strong>{screen.name}</strong>
                    <span className="canvas-chip">v{screen.version}</span>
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
                        className={`canvas-tool ${showOutlines ? "active" : ""}`}
                        title="Hiện/ẩn viền khung thành phần"
                        onClick={() => setShowOutlines((v) => !v)}
                    >
                        <SquareDashedMousePointer size={14} /> Viền khung
                    </button>
                    <button
                        type="button"
                        className={`canvas-tool ${previewMode ? "active" : ""}`}
                        title="Xem thử tương tác thật (tạm ẩn khung chọn)"
                        onClick={() => setPreviewMode((v) => !v)}
                    >
                        <Eye size={14} /> {previewMode ? "Thoát xem thử" : "Xem thử"}
                    </button>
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
                    <button type="button" className="canvas-tool" onClick={onClose}>
                        <X size={14} /> Đóng
                    </button>
                </div>
            </header>

            {error && (
                <div style={{ padding: "8px 16px", background: "rgba(220,38,38,0.12)", color: "#dc2626", fontSize: 13 }}>
                    {error}
                </div>
            )}
            {notice && (
                <div style={{ padding: "8px 16px", background: "rgba(22,163,74,0.12)", color: "#16a34a", fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
                    <CheckCircle2 size={15} /> {notice}
                </div>
            )}

            <div className="vi-editor-workspace">
                <div className="vi-canvas-stage">
                    {loading && (
                        <div style={{ padding: 24, fontSize: 13, color: "var(--text-muted)" }}>
                            Đang nạp OpenPencil editor…
                        </div>
                    )}
                    {!loading && srcDoc && (
                        <div className="vi-canvas-scroll">
                            <div
                                className="vi-device-frame"
                                style={{ width: frameWidth, height: frameHeight }}
                            >
                                <iframe
                                    ref={iframeRef}
                                    className="vi-device-iframe"
                                    title={`${screen.name} — OpenPencil`}
                                    sandbox="allow-scripts allow-forms allow-popups"
                                    srcDoc={srcDoc}
                                />
                            </div>
                        </div>
                    )}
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

                <aside className="vi-inspector" aria-label="OpenPencil properties and BA Guard">
                    <div className="vi-inspector-tabs" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={inspectorTab === "style"}
                            className={inspectorTab === "style" ? "active" : ""}
                            onClick={() => setInspectorTab("style")}
                        >
                            Thiết kế
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={inspectorTab === "blocks"}
                            className={inspectorTab === "blocks" ? "active" : ""}
                            onClick={() => setInspectorTab("blocks")}
                        >
                            Khối (Blocks)
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={inspectorTab === "layers"}
                            className={inspectorTab === "layers" ? "active" : ""}
                            onClick={() => setInspectorTab("layers")}
                        >
                            Lớp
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

                    {inspectorTab === "style" && !loading && sourceStateRef.current && srcDoc && (
                        <OpenPencilPanelHost
                            key={`${screen.id}:${screen.version}`}
                            sourceHtml={serializeWithVeIds(sourceStateRef.current)}
                            previewDocument={srcDoc}
                            selectedVeId={selected?.veId}
                            onHtmlChange={handleOpenPencilHtmlChange}
                            onReady={(actions) => { openPencilActionsRef.current = actions; }}
                        />
                    )}
                    {inspectorTab === "blocks" && (
                        <div className="vi-inspector-body">
                            <p className="vi-blocks-hint">
                                Kéo khối thả trực tiếp vào màn hình bên trái, hoặc bấm chèn nhanh quanh phần tử đang chọn
                                {selected ? ` (<${selected.tag}>)` : ""}.
                            </p>
                            {(["Cơ bản", "Bố cục"] as const).map((cat) => (
                                <div key={cat} className="vi-blocks-cat">
                                    <h4>{cat}</h4>
                                    <div className="vi-blocks-grid">
                                        {VISUAL_BLOCKS.filter((b) => b.category === cat).map((blk) => (
                                            <div
                                                key={blk.id}
                                                className="vi-block-card"
                                                draggable
                                                onDragStart={(e) => {
                                                    e.dataTransfer.effectAllowed = "copy";
                                                    e.dataTransfer.setData("application/x-vi-block", blk.html);
                                                }}
                                            >
                                                <div className="vi-block-title">
                                                    <Plus size={13} style={{ color: "var(--violet)" }} />
                                                    <span>{blk.label}</span>
                                                </div>
                                                <div className="vi-block-actions">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleInsertBlock(selected?.veId || null, "before", blk.html)}
                                                    >
                                                        Trước
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleInsertBlock(selected?.veId || null, "inside", blk.html)}
                                                    >
                                                        Trong
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleInsertBlock(selected?.veId || null, "after", blk.html)}
                                                    >
                                                        Sau
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {inspectorTab === "layers" && (
                        <div className="vi-inspector-body">
                            <p className="vi-blocks-hint">
                                Nhấp để chọn phần tử hoặc kéo-thả lớp để sắp xếp lại thứ tự DOM.
                            </p>
                            {layers.map((node) => (
                                <LayerTreeItem
                                    key={node.veId}
                                    node={node}
                                    depth={0}
                                    selectedVeId={selected?.veId || ""}
                                    onSelect={(veId) => postToIframe("select-ve", { veId, scrollIntoView: true })}
                                    onDropMove={(sourceId, targetId, pos) => handleDropMove(sourceId, targetId, pos)}
                                />
                            ))}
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
                                        "Chỉnh sửa bằng OpenPencil (xác nhận bỏ qua cảnh báo BA)",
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
