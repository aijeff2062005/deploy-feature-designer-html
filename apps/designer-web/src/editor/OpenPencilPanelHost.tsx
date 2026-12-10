import { useEffect, useRef } from "react";
import { createApp } from "vue";
import { createDefaultEditorState, createEditor } from "@open-pencil/core/editor";
import { BUILTIN_IO_FORMATS, findPageId, headlessRenderNodes, IORegistry, type ExportRequest } from "@open-pencil/core/io";
import type { SceneNode } from "@open-pencil/scene-graph";
import { reactive } from "vue";
import OpenPencilDesignPanel from "./OpenPencilDesignPanel.vue";
import { applyOpenPencilNodeToHtml, importHtmlToOpenPencil } from "./openPencilHtmlAdapter";

interface Props {
    sourceHtml: string;
    previewDocument: string;
    selectedVeId?: string;
    onHtmlChange: (html: string) => void;
    onReady?: (actions: {
        previewTransform: (veId: string, values: { rotation?: number }) => boolean;
        cancelTransform: (veId: string) => boolean;
        transform: (veId: string, values: { x?: number; y?: number; deltaX?: number; deltaY?: number; width?: number; height?: number; rotation?: number }) => boolean;
    } | null) => void;
}

export function OpenPencilPanelHost({ sourceHtml, previewDocument, selectedVeId, onHtmlChange, onReady }: Props) {
    const mountRef = useRef<HTMLDivElement>(null);
    const sourceLatest = useRef(sourceHtml);
    const previewLatest = useRef(previewDocument);
    const callbackLatest = useRef(onHtmlChange);
    const readyLatest = useRef(onReady);
    const selectedLatest = useRef(selectedVeId);
    sourceLatest.current = sourceHtml;
    previewLatest.current = previewDocument;
    callbackLatest.current = onHtmlChange;
    readyLatest.current = onReady;
    selectedLatest.current = selectedVeId;

    useEffect(() => {
        const mount = mountRef.current;
        if (!mount) return;
        let disposed = false;
        let disposeGraph: (() => void) | undefined;
        let disposeVue: (() => void) | undefined;
        let disposeEditor: (() => void) | undefined;
        const sourceRef = sourceLatest;
        const callbackRef = callbackLatest;
        const selectedRef = selectedLatest;
        let projection: Awaited<ReturnType<typeof importHtmlToOpenPencil>> | undefined;
        let editor: (ReturnType<typeof createEditor> & {
            exportTargets: (requests: Array<{ target: ExportRequest["target"]; formatId: string; options?: { scale?: number; quality?: number } }>) => Promise<void>;
            renderExportImage: (nodeIds: string[], scale: number, format: "PNG" | "JPG" | "WEBP") => Promise<Uint8Array | null>;
        }) | undefined;
        let pending: number | undefined;
        const previewingNodeIds = new Set<string>();
        const previewBefore = new Map<string, Partial<SceneNode>>();

        const stop = () => {
            disposed = true;
            if (pending !== undefined) window.clearTimeout(pending);
            disposeGraph?.();
            disposeVue?.();
            disposeEditor?.();
            const bridge = mount as HTMLDivElement & { __openPencilSelect?: unknown; __openPencilNodeIds?: unknown };
            delete bridge.__openPencilSelect;
            delete bridge.__openPencilNodeIds;
            readyLatest.current?.(null);
        };

        void importHtmlToOpenPencil(previewLatest.current).then((nextProjection) => {
            if (disposed) return;
            projection = nextProjection;
            const page = projection.graph.getPages()[0];
            if (!page) throw new Error("OpenPencil HTML import did not create a page");
            const engine = createEditor({
                graph: projection.graph,
                state: reactive(createDefaultEditorState(page.id)),
                getViewportSize: () => ({ width: mount.clientWidth, height: mount.clientHeight }),
            });
            const io = new IORegistry(BUILTIN_IO_FORMATS);
            editor = Object.assign(engine, {
                renderExportImage: (nodeIds: string[], scale: number, format: "PNG" | "JPG" | "WEBP") => {
                    const pageId = (nodeIds[0] && findPageId(engine.graph, nodeIds[0])) || engine.state.currentPageId;
                    return headlessRenderNodes(engine.graph, pageId, nodeIds, { scale, format });
                },
                exportTargets: async (requests: Array<{ target: ExportRequest["target"]; formatId: string; options?: { scale?: number; quality?: number } }>) => {
                    for (const request of requests) {
                        const format = io.getFormat(request.formatId);
                        if (!format) throw new Error(`Unknown OpenPencil export format: ${request.formatId}`);
                        const options = format.exportOptions?.scale
                            ? { scale: request.options?.scale ?? 1, quality: request.options?.quality }
                            : undefined;
                        const result = await io.exportContent(request.formatId, { graph: engine.graph, target: request.target }, options,
                            engine.renderer ? { canvasKit: engine.renderer.ck, renderer: engine.renderer } : undefined);
                        const base = request.target.scope === "node" ? engine.graph.getNode(request.target.nodeId)?.name
                            : request.target.scope === "page" ? engine.graph.getNode(request.target.pageId)?.name
                                : request.target.scope === "selection" && request.target.nodeIds.length === 1 ? engine.graph.getNode(request.target.nodeIds[0])?.name
                                    : "Export";
                        const extension = result.extension || "bin";
                        const suffix = format.exportOptions?.scale ? `@${options?.scale ?? 1}x` : "";
                        const filename = `${(base || "Export").replace(/[\\/:*?\"<>|]/g, "_")}${suffix}.${extension}`;
                        const bytes = typeof result.data === "string" ? new TextEncoder().encode(result.data) : new Uint8Array(result.data);
                        const url = URL.createObjectURL(new Blob([bytes], { type: result.mimeType || "application/octet-stream" }));
                        const anchor = document.createElement("a");
                        anchor.href = url;
                        anchor.download = filename;
                        anchor.click();
                        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }
                },
            });
            disposeEditor = () => engine.dispose();
            const app = createApp(OpenPencilDesignPanel, {
                editor,
            });
            app.mount(mount);
            disposeVue = () => app.unmount();
            const bridge = mount as HTMLDivElement & {
                __openPencilSelect?: (veId: string) => void;
                __openPencilNodeIds?: Map<string, string>;
            };
            bridge.__openPencilNodeIds = projection.elementNodeIds;
            bridge.__openPencilSelect = (veId) => {
                const nodeId = projection?.elementNodeIds.get(veId);
                editor?.select(nodeId ? [nodeId] : []);
            };
            const activeProjection = projection;

            const resolveTransform = (veId: string, values: { x?: number; y?: number; deltaX?: number; deltaY?: number; width?: number; height?: number; rotation?: number }) => {
                const nodeId = activeProjection.elementNodeIds.get(veId);
                const node = nodeId ? activeProjection.graph.getNode(nodeId) : undefined;
                if (!node || node.locked) return null;
                const changes: Partial<SceneNode> = {};
                if (typeof values.x === "number" && Number.isFinite(values.x)) changes.x = values.x;
                if (typeof values.y === "number" && Number.isFinite(values.y)) changes.y = values.y;
                if (typeof values.deltaX === "number" && Number.isFinite(values.deltaX)) changes.x = node.x + values.deltaX;
                if (typeof values.deltaY === "number" && Number.isFinite(values.deltaY)) changes.y = node.y + values.deltaY;
                if (typeof values.width === "number" && Number.isFinite(values.width)) changes.width = Math.max(1, values.width);
                if (typeof values.height === "number" && Number.isFinite(values.height)) changes.height = Math.max(1, values.height);
                if (typeof values.rotation === "number" && Number.isFinite(values.rotation)) changes.rotation = values.rotation;
                if (Object.keys(changes).length === 0) return null;
                return { node, changes };
            };

            readyLatest.current?.({
                previewTransform: (veId, values) => {
                    const result = resolveTransform(veId, values);
                    if (!result) return false;
                    const { node, changes } = result;
                    if (!previewBefore.has(node.id)) {
                        previewBefore.set(node.id, { x: node.x, y: node.y, width: node.width, height: node.height, rotation: node.rotation });
                    }
                    previewingNodeIds.add(node.id);
                    editor?.updateNode(node.id, changes);
                    return true;
                },
                cancelTransform: (veId) => {
                    const nodeId = activeProjection.elementNodeIds.get(veId);
                    if (!nodeId) return false;
                    const before = previewBefore.get(nodeId);
                    if (!before) return false;
                    previewingNodeIds.add(nodeId);
                    editor?.updateNode(nodeId, before);
                    previewBefore.delete(nodeId);
                    previewingNodeIds.delete(nodeId);
                    return true;
                },
                transform: (veId, values) => {
                    const result = resolveTransform(veId, values);
                    if (!result) return false;
                    const { node, changes } = result;
                    const before = previewBefore.get(node.id) || { x: node.x, y: node.y, width: node.width, height: node.height, rotation: node.rotation };
                    previewingNodeIds.add(node.id);
                    editor?.updateNode(node.id, changes);
                    editor?.commitNodeUpdate(node.id, before, values.rotation !== undefined ? "Rotate" : "Transform");
                    previewBefore.delete(node.id);
                    previewingNodeIds.delete(node.id);
                    if (pending !== undefined) window.clearTimeout(pending);
                    const updatedNode = activeProjection.graph.getNode(node.id);
                    if (updatedNode) flushNode(node.id, updatedNode, changes);
                    return true;
                },
            });

            const flushNode = (nodeId: string, node: SceneNode, changes: Partial<SceneNode>) => {
                if (!projection) return;
                const veId = Array.from(projection.elementNodeIds.entries()).find(([, id]) => id === nodeId)?.[0];
                const original = veId ? projection.originalBounds.get(veId) : undefined;
                if (!veId || !original) return;
                const nextHtml = applyOpenPencilNodeToHtml(sourceRef.current, veId, node, original, changes);
                if (nextHtml === sourceRef.current) return;
                sourceRef.current = nextHtml;
                callbackRef.current(nextHtml);
            };
            disposeGraph = projection.graph.onNodeEvents({
                updated: (nodeId, changes) => {
                    if (previewingNodeIds.has(nodeId)) return;
                    const node = projection?.graph.getNode(nodeId);
                    if (!node) return;
                    if (pending !== undefined) window.clearTimeout(pending);
                    pending = window.setTimeout(() => flushNode(nodeId, node, changes), 60);
                },
            });
            const selectedId = selectedRef.current ? projection.elementNodeIds.get(selectedRef.current) : undefined;
            if (selectedId) editor.select([selectedId]);
        }).catch((error: unknown) => {
            if (!disposed) mount.textContent = error instanceof Error ? error.message : "OpenPencil could not load this screen.";
        });

        return stop;
    }, []);

    useEffect(() => {
        // Selection changes are sent by the screen bridge; reimporting here would reset edits.
        const root = mountRef.current;
        const bridge = root as (HTMLDivElement & { __openPencilSelect?: (veId: string) => void }) | null;
        bridge?.__openPencilSelect?.(selectedVeId || "");
    }, [selectedVeId]);

    return <div className="op-panel-host" ref={mountRef} />;
}
