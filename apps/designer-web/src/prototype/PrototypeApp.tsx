import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    Columns3,
    ExternalLink,
    GitBranch,
    Maximize2,
    Minus,
    Moon,
    PanelLeftClose,
    PanelLeftOpen,
    Play,
    Plus,
    RotateCcw,
    Rows3,
    Sparkles,
    Sun,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    api,
    canvasUrl,
    type ProjectPrototype,
    type PrototypeArchitecture,
    type PrototypeEdge,
    type PrototypeFeature,
    type PrototypeScreen,
} from "../api";
import { projectId as platformProjectId } from "../platform";
import { useTheme } from "../theme";

type Mode = "player" | "map";
type MapView = "swimlanes" | "board";
type BoardLayout = "columns" | "hub_spoke" | "layered" | "tabbed";

const ARCHITECTURE_META: Record<
    PrototypeArchitecture,
    { label: string; defaultLayout: BoardLayout; toggleWireLabel: string }
> = {
    linear: { label: "Tuyến tính", defaultLayout: "columns", toggleWireLabel: "dây quay lại" },
    hub_and_spoke: { label: "Hub-and-Spoke", defaultLayout: "hub_spoke", toggleWireLabel: "dây về Hub" },
    hierarchical: { label: "Phân cấp", defaultLayout: "layered", toggleWireLabel: "dây quay lại" },
    tabbed: { label: "Đa Tab", defaultLayout: "tabbed", toggleWireLabel: "dây chuyển Tab" },
    network: { label: "Mạng lưới", defaultLayout: "columns", toggleWireLabel: "dây quay lại" },
};

const ADJACENT_PAIR_OFFSET_PX = 12;
const GUTTER_OFFSET_PX = 24;
const HUB_PORT_MIN_RATIO = 0.16;
const HUB_PORT_MAX_RATIO = 0.84;

type EdgeCoord = {
    id: string;
    d: string;
    kind: PrototypeEdge["kind"];
    fromKey: string;
    toKey: string;
    isBack: boolean;
};

function resolvedProjectId(): string {
    const q = new URLSearchParams(window.location.search).get("project") || "";
    return (q || platformProjectId || "").trim();
}

export function PrototypeApp() {
    const pid = useMemo(() => resolvedProjectId(), []);
    const { resolvedTheme, toggleTheme } = useTheme();
    const [data, setData] = useState<ProjectPrototype | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [mode, setMode] = useState<Mode>("player");
    const [mapView, setMapView] = useState<MapView>("swimlanes");
    const [sidebarOpen, setSidebarOpen] = useState(true);

    // Interactive Player state
    const [activeKey, setActiveKey] = useState<string>("");
    const [history, setHistory] = useState<string[]>([]);
    const [hotspotsOn, setHotspotsOn] = useState(true);
    const [activeState, setActiveState] = useState("");
    const [docCache, setDocCache] = useState<Record<string, string>>({});
    const [iframeDoc, setIframeDoc] = useState<string>("");
    const iframeRef = useRef<HTMLIFrameElement>(null);

    // Flow Map shared + board pan/zoom state
    const [hoveredKey, setHoveredKey] = useState<string | null>(null);
    const [showReturnWires, setShowReturnWires] = useState(false);
    const [swimZoom, setSwimZoom] = useState(1);
    const [boardZoom, setBoardZoom] = useState(0.85);
    const [pan, setPan] = useState({ x: 28, y: 56 });
    const [panning, setPanning] = useState(false);
    const panOrigin = useRef({ x: 0, y: 0, px: 0, py: 0 });
    const boardStageRef = useRef<HTMLDivElement>(null);
    const boardCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
    const [edgeCoords, setEdgeCoords] = useState<EdgeCoord[]>([]);

    useEffect(() => {
        if (!pid) {
            setLoading(false);
            setError("Thiếu project_id. Hãy mở trang này từ Workspace của dự án.");
            return;
        }
        setLoading(true);
        api.projectPrototype(pid)
            .then((res) => {
                setData(res);
                setActiveKey(res.start_screen_key || res.screens[0]?.key || "");
            })
            .catch((err) => setError((err as Error).message || "Không tải được prototype dự án"))
            .finally(() => setLoading(false));
    }, [pid]);

    const screenByKey = useMemo(() => {
        const map = new Map<string, PrototypeScreen>();
        for (const sc of data?.screens || []) map.set(sc.key, sc);
        return map;
    }, [data]);

    const featureByIndex = useMemo(() => {
        const map = new Map<number, ProjectPrototype["features"][number]>();
        for (const f of data?.features || []) map.set(f.index, f);
        return map;
    }, [data]);

    const activeScreen = activeKey ? screenByKey.get(activeKey) : undefined;

    const navigateTo = useCallback(
        (targetKey: string, pushHistory = true) => {
            if (!targetKey || !screenByKey.has(targetKey)) return;
            setActiveState("");
            setActiveKey((prev) => {
                if (pushHistory && prev && prev !== targetKey) {
                    setHistory((h) => [...h.slice(-29), prev]);
                }
                return targetKey;
            });
        },
        [screenByKey],
    );

    const goBack = useCallback(() => {
        setHistory((h) => {
            if (!h.length) return h;
            const prev = h[h.length - 1];
            setActiveState("");
            setActiveKey(prev);
            return h.slice(0, -1);
        });
    }, []);

    const resetFlow = useCallback(() => {
        if (!data?.start_screen_key) return;
        setHistory([]);
        setActiveState("");
        setActiveKey(data.start_screen_key);
    }, [data?.start_screen_key]);

    // Load screen HTML document into cache when activeScreen changes.
    useEffect(() => {
        if (!activeScreen) {
            setIframeDoc("");
            return;
        }
        const cached = docCache[activeScreen.key];
        if (cached) {
            setIframeDoc(cached);
            return;
        }
        let alive = true;
        api.screenDocument(activeScreen.session_id, activeScreen.id)
            .then((html) => {
                if (!alive) return;
                setDocCache((prev) => ({ ...prev, [activeScreen.key]: html }));
                setIframeDoc(html);
            })
            .catch((err) => {
                if (alive) setError((err as Error).message || "Không tải được HTML màn hình");
            });
        return () => {
            alive = false;
        };
    }, [activeScreen, docCache]);

    const syncIframeFlags = useCallback(() => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage({ type: "designer:hotspots", on: hotspotsOn }, "*");
        win.postMessage({ type: "designer:state", state: activeState }, "*");
    }, [hotspotsOn, activeState]);

    useEffect(() => {
        syncIframeFlags();
    }, [syncIframeFlags, iframeDoc]);

    // Listen to postMessage events from the sandboxed screen iframe.
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.source !== iframeRef.current?.contentWindow) return;
            const msg = event.data;
            if (!msg || msg.source !== "designer-screen" || !data || !activeScreen) return;

            if (msg.type === "ready") {
                syncIframeFlags();
                return;
            }

            const feat = featureByIndex.get(activeScreen.feature_index);
            const handoffEdge = data.edges.find(
                (e) => e.from_key === activeScreen.key && e.kind === "handoff",
            );

            if (msg.type === "goto" && typeof msg.screen === "string") {
                const targetSlug = msg.screen.trim();
                const sameSession = data.screens.find(
                    (s) => s.session_id === activeScreen.session_id && s.id === targetSlug,
                );
                const crossSession = data.screens.find((s) => s.id === targetSlug);
                const resolved = sameSession || crossSession;

                if (msg.isPrimary && !msg.isBack && handoffEdge && resolved && feat) {
                    const currIdx = feat.screen_keys.indexOf(activeScreen.key);
                    const targetIdx = feat.screen_keys.indexOf(resolved.key);
                    if (resolved.session_id === activeScreen.session_id && targetIdx >= 0 && targetIdx <= currIdx) {
                        navigateTo(handoffEdge.to_key, true);
                        return;
                    }
                }
                if (resolved) navigateTo(resolved.key, true);
                return;
            }

            if (msg.type === "primary_cta") {
                if (handoffEdge) {
                    navigateTo(handoffEdge.to_key, true);
                    return;
                }
                if (feat) {
                    const currIdx = feat.screen_keys.indexOf(activeScreen.key);
                    const nextKey = currIdx >= 0 ? feat.screen_keys[currIdx + 1] : undefined;
                    if (nextKey) navigateTo(nextKey, true);
                }
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [data, activeScreen, featureByIndex, navigateTo, syncIframeFlags]);

    const outgoingEdges = useMemo(() => {
        if (!data || !activeScreen) return [];
        return data.edges.filter((e) => e.from_key === activeScreen.key);
    }, [data, activeScreen]);

    const { hoveredTargets, hoveredBackTargets, hoveredSources } = useMemo(() => {
        const targets = new Set<string>();
        const backTargets = new Set<string>();
        const sources = new Set<string>();
        if (!data || !hoveredKey) return { hoveredTargets: targets, hoveredBackTargets: backTargets, hoveredSources: sources };
        for (const e of data.edges) {
            if (e.from_key === hoveredKey) {
                if (e.direction === "back") backTargets.add(e.to_key);
                else targets.add(e.to_key);
            }
            if (e.to_key === hoveredKey && e.direction !== "back") sources.add(e.from_key);
        }
        return { hoveredTargets: targets, hoveredBackTargets: backTargets, hoveredSources: sources };
    }, [data, hoveredKey]);

    const outgoingCountByKey = useMemo(() => {
        const counts = new Map<string, number>();
        for (const e of data?.edges || []) {
            if (e.direction !== "back") counts.set(e.from_key, (counts.get(e.from_key) || 0) + 1);
        }
        return counts;
    }, [data]);

    const hubKeySet = useMemo(() => new Set(data?.hub_screen_keys || []), [data]);
    const tabKeySet = useMemo(() => new Set(data?.tab_screen_keys || []), [data]);
    const architecture: PrototypeArchitecture = data?.architecture ?? "linear";
    const archMeta = ARCHITECTURE_META[architecture];
    const effectiveLayout: BoardLayout =
        archMeta.defaultLayout === "hub_spoke" && hubKeySet.size === 0 ? "columns" : archMeta.defaultLayout;
    const isHubLayout = effectiveLayout === "hub_spoke";
    const hasSecondaryWires = useMemo(
        () =>
            Boolean(
                data?.edges.some(
                    (e) =>
                        (e.kind === "cross_feature" && e.direction === "back") ||
                        (effectiveLayout === "tabbed" && tabKeySet.has(e.from_key) && tabKeySet.has(e.to_key)),
                ),
            ),
        [data, effectiveLayout, tabKeySet],
    );
    const hasHandoffEdges = useMemo(
        () => Boolean(data?.edges.some((e) => e.kind === "handoff")),
        [data],
    );

    // Measure card DOM coordinates for the Board (node-wire) view.
    const measureBoardEdges = useCallback(() => {
        if (mode !== "map" || mapView !== "board" || !data || !boardStageRef.current) return;
        const stage = boardStageRef.current;
        const stageRect = stage.getBoundingClientRect();

        type Box = { left: number; right: number; top: number; bottom: number; cx: number; cy: number; w: number; h: number };
        const boxes = new Map<string, Box>();
        for (const sc of data.screens) {
            const el = boardCardRefs.current[sc.key];
            if (!el) continue;
            const r = el.getBoundingClientRect();
            const left = (r.left - stageRect.left) / boardZoom;
            const right = (r.right - stageRect.left) / boardZoom;
            const top = (r.top - stageRect.top) / boardZoom;
            const bottom = (r.bottom - stageRect.top) / boardZoom;
            boxes.set(sc.key, {
                left,
                right,
                top,
                bottom,
                cx: (left + right) / 2,
                cy: (top + bottom) / 2,
                w: right - left,
                h: bottom - top,
            });
        }

        // Distribute connection ports evenly along each Hub card's right edge, ordered by target Y.
        const hubPortY = new Map<string, number>();
        if (effectiveLayout === "hub_spoke") {
            for (const hubKey of hubKeySet) {
                const hubBox = boxes.get(hubKey);
                if (!hubBox) continue;
                const touching = data.edges
                    .map((edge, idx) => ({ edge, idx }))
                    .filter(({ edge }) => {
                        const other = edge.from_key === hubKey ? edge.to_key : edge.to_key === hubKey ? edge.from_key : "";
                        return Boolean(other && !hubKeySet.has(other) && boxes.has(other));
                    })
                    .sort((a, b) => {
                        const oa = a.edge.from_key === hubKey ? a.edge.to_key : a.edge.from_key;
                        const ob = b.edge.from_key === hubKey ? b.edge.to_key : b.edge.from_key;
                        const ba = boxes.get(oa)!;
                        const bb = boxes.get(ob)!;
                        return ba.cy - bb.cy || ba.cx - bb.cx;
                    });
                const n = touching.length;
                touching.forEach(({ idx }, pos) => {
                    const ratio = n === 1
                        ? 0.5
                        : HUB_PORT_MIN_RATIO + ((HUB_PORT_MAX_RATIO - HUB_PORT_MIN_RATIO) * pos) / (n - 1);
                    hubPortY.set(`${idx}:${hubKey}`, hubBox.top + hubBox.h * ratio);
                });
            }
        }

        const next: EdgeCoord[] = [];
        data.edges.forEach((edge, idx) => {
            const b1 = boxes.get(edge.from_key);
            const b2 = boxes.get(edge.to_key);
            if (!b1 || !b2) return;

            const isBack = edge.direction === "back";
            const useHubRouting = effectiveLayout === "hub_spoke";
            const fromIsHub = useHubRouting && hubKeySet.has(edge.from_key);
            const toIsHub = useHubRouting && hubKeySet.has(edge.to_key);
            const sameColumn = Math.abs(b1.left - b2.left) < 40;
            const sameRow = Math.abs(b1.cy - b2.cy) < 40;
            const rightToLeft = b2.right < b1.left - 16;

            let d: string;
            if (sameColumn) {
                const x = b1.right;
                const bulge = isBack ? 76 : 52;
                d = `M ${x} ${b1.cy} C ${x + bulge} ${b1.cy}, ${x + bulge} ${b2.cy}, ${x} ${b2.cy}`;
            } else if (sameRow && !fromIsHub && !toIsHub) {
                const isAdjacent = Math.abs(Math.min(b1.left, b2.left) + b1.w - Math.max(b1.left, b2.left)) < 56;
                if (isAdjacent) {
                    const offset = isBack ? ADJACENT_PAIR_OFFSET_PX / 2 : -ADJACENT_PAIR_OFFSET_PX / 2;
                    const x1 = rightToLeft ? b1.left : b1.right;
                    const x2 = rightToLeft ? b2.right : b2.left;
                    const y1 = b1.cy + offset;
                    const y2 = b2.cy + offset;
                    const span = Math.max(24, Math.abs(x2 - x1) * 0.45);
                    const c1x = rightToLeft ? x1 - span : x1 + span;
                    const c2x = rightToLeft ? x2 + span : x2 - span;
                    d = `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
                } else {
                    // Non-adjacent skip in same row: route cleanly through the bottom gutter.
                    const sx = b1.cx + (isBack ? 8 : -8);
                    const tx = b2.cx + (isBack ? -8 : 8);
                    const gutterY = Math.max(b1.bottom, b2.bottom) + GUTTER_OFFSET_PX + (isBack ? 10 : 0);
                    d = `M ${sx} ${b1.bottom} C ${sx} ${gutterY}, ${tx} ${gutterY}, ${tx} ${b2.bottom}`;
                }
            } else if (fromIsHub && !toIsHub) {
                const y1 = hubPortY.get(`${idx}:${edge.from_key}`) ?? b1.cy;
                const x1 = b1.right;
                const x2 = b2.left;
                const y2 = b2.cy;
                const span = Math.max(48, Math.abs(x2 - x1) * 0.45);
                d = `M ${x1} ${y1} C ${x1 + span} ${y1}, ${x2 - span} ${y2}, ${x2} ${y2}`;
            } else if (toIsHub && !fromIsHub) {
                const y2 = hubPortY.get(`${idx}:${edge.to_key}`) ?? b2.cy;
                const hubRight = b2.right;
                const isFirstColSpoke = b1.left - hubRight < 110;
                if (isFirstColSpoke) {
                    const x1 = b1.left;
                    const span = Math.max(48, Math.abs(x1 - hubRight) * 0.45);
                    d = `M ${x1} ${b1.cy} C ${x1 - span} ${b1.cy}, ${hubRight + span} ${y2}, ${hubRight} ${y2}`;
                } else {
                    // Return to Hub from column 2+: drop into row bottom gutter so it never crosses Màn 1/2.
                    const sx = b1.cx;
                    const gutterY = b1.bottom + GUTTER_OFFSET_PX;
                    const entryX = hubRight + 36;
                    const bendX = Math.max(entryX, sx - 24);
                    d = `M ${sx} ${b1.bottom} Q ${sx} ${gutterY} ${bendX} ${gutterY} L ${entryX} ${gutterY} C ${entryX - 18} ${gutterY}, ${hubRight + 18} ${y2}, ${hubRight} ${y2}`;
                }
            } else if (rightToLeft) {
                const x1 = b1.left;
                const x2 = b2.right;
                const span = Math.max(54, Math.abs(x1 - x2) * 0.45);
                d = `M ${x1} ${b1.cy} C ${x1 - span} ${b1.cy}, ${x2 + span} ${b2.cy}, ${x2} ${b2.cy}`;
            } else {
                const x1 = b1.right;
                const x2 = b2.left;
                const span = Math.max(48, Math.abs(x2 - x1) * 0.45);
                d = `M ${x1} ${b1.cy} C ${x1 + span} ${b1.cy}, ${x2 - span} ${b2.cy}, ${x2} ${b2.cy}`;
            }

            next.push({
                id: `${idx}:${edge.from_key}->${edge.to_key}`,
                d,
                kind: edge.kind,
                fromKey: edge.from_key,
                toKey: edge.to_key,
                isBack,
            });
        });
        setEdgeCoords(next);
    }, [mode, mapView, data, boardZoom, hubKeySet, effectiveLayout]);

    useEffect(() => {
        if (mode !== "map" || mapView !== "board") return;
        const t = setTimeout(measureBoardEdges, 80);
        window.addEventListener("resize", measureBoardEdges);
        return () => {
            clearTimeout(t);
            window.removeEventListener("resize", measureBoardEdges);
        };
    }, [mode, mapView, measureBoardEdges, data, effectiveLayout]);

    const onBoardWheel = (e: React.WheelEvent) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.08 : 0.92;
        setBoardZoom((z) => Math.min(1.5, Math.max(0.35, Number((z * factor).toFixed(2)))));
    };

    const onBoardPointerDown = (e: React.PointerEvent) => {
        if ((e.target as HTMLElement).closest(".proto-map-card, .proto-map-switch, button, a")) return;
        setPanning(true);
        panOrigin.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    };

    const onBoardPointerMove = (e: React.PointerEvent) => {
        if (!panning) return;
        setPan({
            x: panOrigin.current.px + (e.clientX - panOrigin.current.x),
            y: panOrigin.current.py + (e.clientY - panOrigin.current.y),
        });
    };

    const onBoardPointerUp = () => setPanning(false);

    return (
        <div className="proto-shell">
            <header className="proto-topbar">
                <div className="proto-topbar-left">
                    <a
                        className="proto-btn"
                        href={`${import.meta.env.BASE_URL}${pid ? `?project=${encodeURIComponent(pid)}` : ""}`}
                    >
                        <ArrowLeft size={14} /> Designer Studio
                    </a>
                    <div className="proto-title-wrap">
                        <h1>Prototype toàn dự án</h1>
                        {data && (
                            <span className="proto-badge">
                                {data.features.length} tính năng · {data.screens.length} màn hình
                            </span>
                        )}
                        {data && (
                            <span
                                className={`proto-arch-badge is-${architecture}`}
                                title={data.architecture_reason || undefined}
                            >
                                {archMeta.label}
                            </span>
                        )}
                        {data?.is_multi_flow && (
                            <span
                                className="proto-arch-badge is-multi"
                                title="Dự án có nhiều cụm tính năng tách rời nhau"
                            >
                                Đa luồng
                            </span>
                        )}
                    </div>
                </div>
                <div className="proto-topbar-right">
                    <div className="proto-mode-tabs" role="tablist">
                        <button
                            type="button"
                            className={`proto-mode-btn ${mode === "player" ? "is-active" : ""}`}
                            onClick={() => setMode("player")}
                        >
                            <Play size={13} /> Chạy thử (Player)
                        </button>
                        <button
                            type="button"
                            className={`proto-mode-btn ${mode === "map" ? "is-active" : ""}`}
                            onClick={() => setMode("map")}
                        >
                            <GitBranch size={13} /> Bản đồ luồng (Flow Map)
                        </button>
                    </div>
                    <button
                        type="button"
                        className="proto-btn"
                        onClick={toggleTheme}
                        title={`Đổi giao diện ${resolvedTheme === "dark" ? "Sáng" : "Tối"}`}
                    >
                        {resolvedTheme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
                    </button>
                </div>
            </header>

            {loading ? (
                <div className="proto-empty">Đang tổng hợp toàn bộ màn hình của dự án…</div>
            ) : error ? (
                <div className="proto-empty">{error}</div>
            ) : !data || data.screens.length === 0 ? (
                <div className="proto-empty">Dự án chưa có màn hình nào được thiết kế.</div>
            ) : (
                <main className="proto-main">
                    {mode === "player" && (
                        <>
                            {sidebarOpen && (
                                <aside className="proto-sidebar">
                                    {data.features.map((feat) => (
                                        <div className="proto-feature-group" key={feat.session_id}>
                                            <div className="proto-feature-title" title={feat.title}>
                                                <span className="proto-feature-num">{feat.index}</span>
                                                <span className="proto-feature-name">{feat.title}</span>
                                            </div>
                                            {feat.screen_keys.map((key, sIdx) => {
                                                const sc = screenByKey.get(key);
                                                if (!sc) return null;
                                                return (
                                                    <button
                                                        type="button"
                                                        key={key}
                                                        className={`proto-screen-btn ${key === activeKey ? "is-active" : ""}`}
                                                        onClick={() => navigateTo(key, true)}
                                                    >
                                                        <strong>
                                                            {sIdx + 1}. {sc.name}
                                                        </strong>
                                                        <span>{sc.id}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    ))}
                                </aside>
                            )}

                            <section className="proto-player-stage">
                                <div className="proto-player-bar">
                                    <div className="proto-player-controls">
                                        <button
                                            type="button"
                                            className="proto-btn"
                                            onClick={() => setSidebarOpen((v) => !v)}
                                            title="Ẩn/hiện danh sách màn hình"
                                        >
                                            {sidebarOpen ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
                                        </button>
                                        <button
                                            type="button"
                                            className="proto-btn"
                                            onClick={goBack}
                                            disabled={history.length === 0}
                                        >
                                            <ArrowLeft size={14} /> Quay lại
                                        </button>
                                        <button type="button" className="proto-btn" onClick={resetFlow}>
                                            <RotateCcw size={13} /> Về màn đầu
                                        </button>
                                        {activeScreen && (
                                            <div className="proto-breadcrumb">
                                                <span>Feature {activeScreen.feature_index}</span>
                                                <span>›</span>
                                                <strong>{activeScreen.name}</strong>
                                            </div>
                                        )}
                                    </div>

                                    <div className="proto-player-controls">
                                        <button
                                            type="button"
                                            className={`proto-btn ${hotspotsOn ? "is-active" : ""}`}
                                            onClick={() => setHotspotsOn((v) => !v)}
                                            title="Làm nổi bật các nút bấm chuyển màn hình"
                                        >
                                            <Sparkles size={13} /> Gợi ý vùng bấm
                                        </button>
                                        {activeScreen && activeScreen.states.length > 0 && (
                                            <select
                                                className="proto-select"
                                                value={activeState}
                                                onChange={(e) => setActiveState(e.target.value)}
                                                aria-label="Trạng thái màn hình"
                                            >
                                                <option value="">Trạng thái: Mặc định</option>
                                                {activeScreen.states.map((st) => (
                                                    <option key={st} value={st}>
                                                        {st}
                                                    </option>
                                                ))}
                                            </select>
                                        )}
                                        {activeScreen && (
                                            <a
                                                className="proto-btn"
                                                href={canvasUrl(activeScreen.session_id)}
                                                target="_blank"
                                                rel="noreferrer"
                                            >
                                                <ExternalLink size={13} /> Mở Canvas
                                            </a>
                                        )}
                                    </div>
                                </div>

                                <div className="proto-device-viewport">
                                    {activeScreen && (
                                        <div
                                            className={`proto-device-frame ${activeScreen.platform === "desktop" ? "is-desktop" : ""}`}
                                            style={{ width: Math.min(activeScreen.width || 390, 1180) + 24 }}
                                        >
                                            <iframe
                                                ref={iframeRef}
                                                className="proto-device-iframe"
                                                title={activeScreen.name}
                                                sandbox="allow-scripts"
                                                srcDoc={activeScreen.platform === "desktop" ? iframeDoc : (() => {
                                                    const tag = "<style>*::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}*{scrollbar-width:none!important;-ms-overflow-style:none!important}</style>";
                                                    return iframeDoc.includes("</head>") ? iframeDoc.replace("</head>", `${tag}</head>`) : tag + iframeDoc;
                                                })()}
                                            />
                                        </div>
                                    )}
                                </div>

                                {outgoingEdges.length > 0 && (
                                    <div className="proto-next-strip">
                                        <span className="proto-next-label">Đi tiếp:</span>
                                        {outgoingEdges.map((edge, idx) => {
                                            const target = screenByKey.get(edge.to_key);
                                            if (!target) return null;
                                            const isBack = edge.direction === "back";
                                            const cls = isBack
                                                ? "is-back"
                                                : edge.kind === "handoff"
                                                  ? "is-handoff"
                                                  : edge.kind === "cross_feature"
                                                    ? "is-cross"
                                                    : "";
                                            return (
                                                <button
                                                    type="button"
                                                    key={`${edge.to_key}-${idx}`}
                                                    className={`proto-next-pill ${cls}`}
                                                    onClick={() => navigateTo(target.key, true)}
                                                >
                                                    {isBack ? <ArrowLeft size={12} /> : <ArrowRight size={12} />}
                                                    {edge.kind === "handoff"
                                                        ? `Feature ${target.feature_index}: ${target.name}`
                                                        : target.name}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>
                        </>
                    )}

                    {mode === "map" && (
                        <>
                            <div className="proto-map-switch" role="tablist" aria-label="Kiểu hiển thị bản đồ luồng">
                                <button
                                    type="button"
                                    className={`proto-mode-btn ${mapView === "swimlanes" ? "is-active" : ""}`}
                                    onClick={() => setMapView("swimlanes")}
                                >
                                    <Rows3 size={13} /> Hàng ngang
                                </button>
                                <button
                                    type="button"
                                    className={`proto-mode-btn ${mapView === "board" ? "is-active" : ""}`}
                                    onClick={() => setMapView("board")}
                                >
                                    <Columns3 size={13} /> Sơ đồ nối dây
                                </button>
                            </div>

                            {mapView === "swimlanes" ? (
                                <section className="proto-map-viewport">
                                    <div className="proto-map-stage" style={{ zoom: swimZoom }}>
                                        <div className="proto-map-swimlanes">
                                            {data.features.map((feat, fIdx) => {
                                                const nextFeat = data.features[fIdx + 1];
                                                const exitSc = feat.exit_screen_key ? screenByKey.get(feat.exit_screen_key) : undefined;
                                                const nextEntrySc = nextFeat?.entry_screen_key
                                                    ? screenByKey.get(nextFeat.entry_screen_key)
                                                    : undefined;
                                                const hasExplicitHandoff = Boolean(
                                                    nextFeat &&
                                                        exitSc &&
                                                        nextEntrySc &&
                                                        data.edges.some(
                                                            (e) =>
                                                                e.kind === "handoff" &&
                                                                e.from_key === exitSc.key &&
                                                                e.to_key === nextEntrySc.key,
                                                        ),
                                                );

                                                return (
                                                    <div className="proto-swimlane-wrap" key={feat.session_id}>
                                                        <div className="proto-swimlane">
                                                            <div className="proto-swimlane-head">
                                                                <span className="proto-feature-num">{feat.index}</span>
                                                                <h3>{feat.title}</h3>
                                                                <span className="proto-swimlane-count">
                                                                    {feat.screen_keys.length} màn hình
                                                                </span>
                                                            </div>

                                                            <div className="proto-swimlane-row">
                                                                {feat.screen_keys.map((key, sIdx) => {
                                                                    const sc = screenByKey.get(key);
                                                                    if (!sc) return null;
                                                                    const isHovered = hoveredKey === key;
                                                                    const isTarget = hoveredTargets.has(key);
                                                                    const isBackTarget = hoveredBackTargets.has(key);
                                                                    const isSource = hoveredSources.has(key);
                                                                    const isHubCard = hubKeySet.has(key);
                                                                    const isTabCard = tabKeySet.has(key);
                                                                    const isDimmed = Boolean(hoveredKey && !isHovered && !isTarget && !isBackTarget && !isSource);
                                                                    const outCount = outgoingCountByKey.get(key) || 0;
                                                                    return (
                                                                        <div className="proto-step-slot" key={key}>
                                                                            <div
                                                                                className={`proto-map-card ${key === activeKey ? "is-active" : ""} ${isHubCard ? "is-hub" : ""} ${isTabCard ? "is-tab" : ""} ${isHovered ? "is-hovered" : ""} ${isTarget ? "is-target" : ""} ${isBackTarget ? "is-back-target" : ""} ${isDimmed ? "is-dimmed" : ""}`}
                                                                                onMouseEnter={() => setHoveredKey(key)}
                                                                                onMouseLeave={() => setHoveredKey(null)}
                                                                                onClick={() => {
                                                                                    navigateTo(key, true);
                                                                                    setMode("player");
                                                                                }}
                                                                            >
                                                                                <div className="proto-card-badges">
                                                                                    <span className="proto-card-step">Màn {sIdx + 1}</span>
                                                                                    {isHubCard && <span className="proto-hub-badge">Hub</span>}
                                                                                    {isTabCard && <span className="proto-tab-badge">Tab</span>}
                                                                                    {isBackTarget && <span className="proto-back-badge">Quay lại</span>}
                                                                                    {isTarget && !isBackTarget && <span className="proto-target-badge">Đích đến</span>}
                                                                                    {!isTarget && !isBackTarget && outCount > 0 && (
                                                                                        <span className="proto-link-badge">{outCount} lối đi →</span>
                                                                                    )}
                                                                                </div>
                                                                                <img
                                                                                    className="proto-map-thumb"
                                                                                    src={api.screenshotUrl(sc.session_id, sc.id)}
                                                                                    alt={sc.name}
                                                                                    loading="lazy"
                                                                                />
                                                                                <div className="proto-map-card-meta">
                                                                                    <strong>{sc.name}</strong>
                                                                                    <span>{sc.id}</span>
                                                                                </div>
                                                                            </div>
                                                                            {sIdx < feat.screen_keys.length - 1 && (
                                                                                <div className="proto-step-arrow" aria-hidden="true">
                                                                                    <ArrowRight size={18} />
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        </div>

                                                        {hasExplicitHandoff && nextFeat && exitSc && nextEntrySc && (
                                                            <button
                                                                type="button"
                                                                className="proto-handoff-bridge"
                                                                onClick={() => {
                                                                    navigateTo(nextEntrySc.key, true);
                                                                    setMode("player");
                                                                }}
                                                            >
                                                                <ArrowDown size={14} />
                                                                <span>
                                                                    Chuyển tiếp Feature {feat.index} → {nextFeat.index}:{" "}
                                                                    <strong>{exitSc.name}</strong> → <strong>{nextEntrySc.name}</strong>
                                                                </span>
                                                            </button>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    <div className="proto-legend">
                                        <span className="proto-legend-item">
                                            <ArrowRight size={13} color="#818cf8" /> Điều hướng màn hình
                                        </span>
                                        <span className="proto-legend-item">
                                            <ArrowLeft size={13} color="#ef4444" /> Màn quay lại
                                        </span>
                                        {hasHandoffEdges && (
                                            <span className="proto-legend-item">
                                                <ArrowDown size={13} color="#fbbf24" /> Chuyển sang Feature kế
                                            </span>
                                        )}
                                        <span className="proto-legend-item" style={{ opacity: 0.78 }}>
                                            (Rê chuột lên màn hình để làm nổi bật đích đến)
                                        </span>
                                    </div>

                                    <div className="proto-map-hud">
                                        <button
                                            type="button"
                                            className="proto-btn"
                                            onClick={() => setSwimZoom((z) => Math.max(0.6, Number((z - 0.1).toFixed(2))))}
                                        >
                                            <Minus size={13} />
                                        </button>
                                        <span style={{ fontSize: 12, minWidth: 44, textAlign: "center" }}>
                                            {Math.round(swimZoom * 100)}%
                                        </span>
                                        <button
                                            type="button"
                                            className="proto-btn"
                                            onClick={() => setSwimZoom((z) => Math.min(1.3, Number((z + 0.1).toFixed(2))))}
                                        >
                                            <Plus size={13} />
                                        </button>
                                        <button type="button" className="proto-btn" onClick={() => setSwimZoom(1)} title="Đặt lại 100%">
                                            <Maximize2 size={13} />
                                        </button>
                                    </div>
                                </section>
                            ) : (
                                <section
                                    className={`proto-board-viewport ${panning ? "is-panning" : ""}`}
                                    onWheel={onBoardWheel}
                                    onPointerDown={onBoardPointerDown}
                                    onPointerMove={onBoardPointerMove}
                                    onPointerUp={onBoardPointerUp}
                                    onPointerLeave={onBoardPointerUp}
                                >
                                    <div
                                        ref={boardStageRef}
                                        className="proto-board-stage"
                                        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${boardZoom})` }}
                                    >
                                        <svg className="proto-board-edges" width="1" height="1">
                                            <defs>
                                                <marker id="arrow-internal" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                                                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#818cf8" />
                                                </marker>
                                                <marker id="arrow-cross" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                                                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
                                                </marker>
                                                <marker id="arrow-return" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                                                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#ef4444" />
                                                </marker>
                                                <marker id="arrow-handoff" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                                                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
                                                </marker>
                                            </defs>
                                            {edgeCoords.map((e) => {
                                                if (e.isBack && e.kind === "internal" && hoveredKey !== e.fromKey) return null;
                                                const isTabSwitchWire =
                                                    effectiveLayout === "tabbed" &&
                                                    tabKeySet.has(e.fromKey) &&
                                                    tabKeySet.has(e.toKey);
                                                const isSecondaryWire = (e.kind === "cross_feature" && e.isBack) || isTabSwitchWire;
                                                const related = !hoveredKey || e.fromKey === hoveredKey || e.toKey === hoveredKey;
                                                if (isSecondaryWire && !showReturnWires && hoveredKey !== e.fromKey && hoveredKey !== e.toKey) {
                                                    return null;
                                                }
                                                const stroke =
                                                    e.kind === "handoff"
                                                        ? "#fbbf24"
                                                        : e.isBack
                                                          ? "#ef4444"
                                                          : e.kind === "cross_feature"
                                                            ? "#34d399"
                                                            : "#818cf8";
                                                const marker =
                                                    e.kind === "handoff"
                                                        ? "url(#arrow-handoff)"
                                                        : e.isBack
                                                          ? "url(#arrow-return)"
                                                          : e.kind === "cross_feature"
                                                            ? "url(#arrow-cross)"
                                                            : "url(#arrow-internal)";
                                                return (
                                                    <path
                                                        key={e.id}
                                                        d={e.d}
                                                        fill="none"
                                                        stroke={stroke}
                                                        strokeWidth={related && hoveredKey ? 2.5 : 1.75}
                                                        strokeDasharray={
                                                            e.kind === "handoff" ? "6 4" : e.isBack ? "4 4" : undefined
                                                        }
                                                        opacity={related ? (isSecondaryWire && !hoveredKey ? 0.55 : 0.92) : 0.14}
                                                        markerEnd={marker}
                                                    />
                                                );
                                            })}
                                        </svg>

                                        {(() => {
                                            const renderBoardCard = (key: string, sIdx: number) => {
                                                const sc = screenByKey.get(key);
                                                if (!sc) return null;
                                                const isHubCard = hubKeySet.has(key);
                                                const isTabCard = tabKeySet.has(key);
                                                const isTarget = hoveredTargets.has(key);
                                                const isBackTarget = hoveredBackTargets.has(key);
                                                return (
                                                    <div
                                                        key={key}
                                                        ref={(el) => {
                                                            boardCardRefs.current[key] = el;
                                                        }}
                                                        className={`proto-map-card proto-board-card ${key === activeKey ? "is-active" : ""} ${isHubCard ? "is-hub" : ""} ${isTabCard ? "is-tab" : ""} ${isTarget ? "is-target" : ""} ${isBackTarget ? "is-back-target" : ""}`}
                                                        onMouseEnter={() => setHoveredKey(key)}
                                                        onMouseLeave={() => setHoveredKey(null)}
                                                        onClick={() => {
                                                            navigateTo(key, true);
                                                            setMode("player");
                                                        }}
                                                    >
                                                        <div className="proto-card-badges">
                                                            <span className="proto-card-step">Màn {sIdx + 1}</span>
                                                            {isHubCard && <span className="proto-hub-badge">Hub</span>}
                                                            {isTabCard && <span className="proto-tab-badge">Tab</span>}
                                                            {isBackTarget && <span className="proto-back-badge">Quay lại</span>}
                                                            {isTarget && !isBackTarget && <span className="proto-target-badge">Đích đến</span>}
                                                        </div>
                                                        <img
                                                            className="proto-map-thumb"
                                                            src={api.screenshotUrl(sc.session_id, sc.id)}
                                                            alt={sc.name}
                                                            loading="lazy"
                                                            onLoad={measureBoardEdges}
                                                        />
                                                        <div className="proto-map-card-meta">
                                                            <strong>{sc.name}</strong>
                                                            <span>{sc.id}</span>
                                                        </div>
                                                    </div>
                                                );
                                            };

                                            const renderFeatureLane = (feat: PrototypeFeature, extraClass = "", horizontalRow = false) => (
                                                <div className={`proto-board-lane ${extraClass}`} key={feat.session_id}>
                                                    <div className="proto-board-lane-head">
                                                        <span className="proto-feature-num">{feat.index}</span>
                                                        <h3>{feat.title}</h3>
                                                    </div>
                                                    {horizontalRow ? (
                                                        <div className="proto-board-spoke-row">
                                                            {feat.screen_keys.map((key, sIdx) => renderBoardCard(key, sIdx))}
                                                        </div>
                                                    ) : (
                                                        feat.screen_keys.map((key, sIdx) => renderBoardCard(key, sIdx))
                                                    )}
                                                </div>
                                            );

                                            if (effectiveLayout === "hub_spoke") {
                                                const hubFeatures = data.features.filter((f) =>
                                                    f.screen_keys.some((k) => hubKeySet.has(k)),
                                                );
                                                const spokeFeatures = data.features.filter(
                                                    (f) => !f.screen_keys.some((k) => hubKeySet.has(k)),
                                                );
                                                return (
                                                    <div className="proto-board-lanes is-hub-layout">
                                                        <div className="proto-board-hubs">
                                                            {hubFeatures.map((feat) => renderFeatureLane(feat))}
                                                        </div>
                                                        <div className="proto-board-spokes">
                                                            {spokeFeatures.map((feat) => renderFeatureLane(feat, "is-spoke", true))}
                                                        </div>
                                                    </div>
                                                );
                                            }

                                            if (effectiveLayout === "layered") {
                                                const layerGroups = new Map<number, PrototypeFeature[]>();
                                                data.features.forEach((feat, idx) => {
                                                    const layerIdx = Number(data.feature_layers?.[String(feat.index)] ?? idx);
                                                    const bucket = layerGroups.get(layerIdx) || [];
                                                    bucket.push(feat);
                                                    layerGroups.set(layerIdx, bucket);
                                                });
                                                const sortedLayers = Array.from(layerGroups.entries()).sort((a, b) => a[0] - b[0]);
                                                return (
                                                    <div className="proto-board-lanes is-layered-layout">
                                                        {sortedLayers.map(([layerIdx, feats]) => (
                                                            <div className="proto-board-layer-col" key={layerIdx}>
                                                                <div className="proto-board-layer-head">Tầng {layerIdx + 1}</div>
                                                                {feats.map((feat) => renderFeatureLane(feat))}
                                                            </div>
                                                        ))}
                                                    </div>
                                                );
                                            }

                                            if (effectiveLayout === "tabbed") {
                                                const tabFeatures = data.features.filter((f) =>
                                                    f.screen_keys.some((k) => tabKeySet.has(k)),
                                                );
                                                const auxFeatures = data.features.filter(
                                                    (f) => !f.screen_keys.some((k) => tabKeySet.has(k)),
                                                );
                                                return (
                                                    <div className="proto-board-lanes is-tabbed-layout">
                                                        {tabFeatures.map((feat) => renderFeatureLane(feat, "is-tab-lane"))}
                                                        {auxFeatures.map((feat) => renderFeatureLane(feat))}
                                                    </div>
                                                );
                                            }

                                            return (
                                                <div className="proto-board-lanes">
                                                    {data.features.map((feat) => renderFeatureLane(feat))}
                                                </div>
                                            );
                                        })()}
                                    </div>

                                    <div className="proto-legend">
                                        {!isHubLayout && (
                                            <span className="proto-legend-item">
                                                <span className="proto-legend-line" style={{ background: "#818cf8" }} /> Trong Feature
                                            </span>
                                        )}
                                        <span className="proto-legend-item">
                                            <span className="proto-legend-line" style={{ background: "#34d399" }} />{" "}
                                            {isHubLayout ? "Từ Hub / Liên kết chéo" : "Liên kết chéo"}
                                        </span>
                                        <span className="proto-legend-item">
                                            <span className="proto-legend-line" style={{ borderTop: "2px dashed #ef4444" }} />{" "}
                                            {isHubLayout ? "Quay lại / Về Hub" : "Quay lại"}
                                        </span>
                                        {hasHandoffEdges && (
                                            <span className="proto-legend-item">
                                                <span className="proto-legend-line" style={{ borderTop: "2px dashed #fbbf24" }} /> Nối tiếp Feature
                                            </span>
                                        )}
                                    </div>

                                    <div className="proto-map-hud">
                                        {hasSecondaryWires && (
                                            <button
                                                type="button"
                                                className={`proto-btn ${showReturnWires ? "is-active" : ""}`}
                                                onClick={() => setShowReturnWires((v) => !v)}
                                                title={`Bật/tắt ${archMeta.toggleWireLabel} (mặc định chỉ hiện khi rê chuột)`}
                                            >
                                                {showReturnWires ? `Ẩn ${archMeta.toggleWireLabel}` : `Hiện ${archMeta.toggleWireLabel}`}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            className="proto-btn"
                                            onClick={() => setBoardZoom((z) => Math.max(0.35, Number((z - 0.1).toFixed(2))))}
                                        >
                                            <Minus size={13} />
                                        </button>
                                        <span style={{ fontSize: 12, minWidth: 44, textAlign: "center" }}>
                                            {Math.round(boardZoom * 100)}%
                                        </span>
                                        <button
                                            type="button"
                                            className="proto-btn"
                                            onClick={() => setBoardZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
                                        >
                                            <Plus size={13} />
                                        </button>
                                        <button
                                            type="button"
                                            className="proto-btn"
                                            onClick={() => {
                                                setBoardZoom(0.85);
                                                setPan({ x: 28, y: 56 });
                                            }}
                                            title="Đặt lại góc nhìn"
                                        >
                                            <Maximize2 size={13} />
                                        </button>
                                    </div>
                                </section>
                            )}
                        </>
                    )}
                </main>
            )}
        </div>
    );
}
