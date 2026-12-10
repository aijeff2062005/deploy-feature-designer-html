import { browserTailwindHTMLToDesignDocument } from "@open-pencil/dom-css/browser";
import { designDocumentToSceneGraph } from "@open-pencil/dom-css/scene-graph";
import type { SceneGraph, SceneNode } from "@open-pencil/scene-graph";
import tailwindDefaultCss from "tailwindcss/index.css?raw";

const PERSISTED_KEYS = [
    "x", "y", "width", "height", "rotation", "visible", "locked", "opacity", "blendMode",
    "cornerRadius", "topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius",
    "independentCorners", "clipsContent", "flipX", "flipY", "fills", "strokes", "effects",
    "layoutMode", "layoutDirection", "layoutWrap", "itemSpacing", "counterAxisSpacing",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "primaryAxisAlign", "counterAxisAlign",
    "primaryAxisSizing", "counterAxisSizing", "layoutPositioning", "layoutGrow", "layoutAlignSelf",
    "gridTemplateColumns", "gridTemplateRows", "gridColumnGap", "gridRowGap", "gridPosition",
    "horizontalConstraint", "verticalConstraint", "fontFamily", "fontSize", "fontWeight", "italic",
    "letterSpacing", "lineHeight", "text", "textAlignHorizontal", "textAlignVertical", "textDecoration",
    "textDecorationStyle", "textCase", "textDirection", "textAutoResize", "textParagraphs", "paragraphSpacing",
    "paragraphIndent", "listSpacing", "hangingList", "textTruncation", "maxLines", "exportSettings",
] as const;

function persistedNodeState(node: SceneNode): Record<string, unknown> {
    const values = node as unknown as Record<string, unknown>;
    return Object.fromEntries(PERSISTED_KEYS.flatMap((key) => values[key] === undefined ? [] : [[key, values[key]]]));
}

function restoreNodeState(element: HTMLElement, node: SceneNode): void {
    const rawState = element.getAttribute("data-openpencil-node");
    if (!rawState) return;
    try {
        const state = JSON.parse(rawState) as Record<string, unknown>;
        const target = node as unknown as Record<string, unknown>;
        for (const key of PERSISTED_KEYS) {
            const value = state[key];
            if (value === undefined) continue;
            if (["x", "y", "width", "height", "rotation", "opacity", "cornerRadius", "topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius", "itemSpacing", "counterAxisSpacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "layoutGrow", "gridColumnGap", "gridRowGap", "fontSize", "fontWeight", "letterSpacing", "lineHeight", "paragraphSpacing", "paragraphIndent", "listSpacing", "maxLines"].includes(key)) {
                if (typeof value === "number" && Number.isFinite(value)) target[key] = value;
            } else if (["visible", "locked", "independentCorners", "clipsContent", "flipX", "flipY", "italic", "hangingList"].includes(key)) {
                if (typeof value === "boolean") target[key] = value;
            } else if (["blendMode", "layoutMode", "layoutDirection", "layoutWrap", "primaryAxisAlign", "counterAxisAlign", "primaryAxisSizing", "counterAxisSizing", "layoutPositioning", "layoutAlignSelf", "horizontalConstraint", "verticalConstraint", "fontFamily", "text", "textAlignHorizontal", "textAlignVertical", "textDecoration", "textDecorationStyle", "textCase", "textDirection", "textAutoResize", "textTruncation"].includes(key)) {
                if (typeof value === "string" && value.length < 500) target[key] = value;
            } else if (key === "gridTemplateColumns" || key === "gridTemplateRows" || key === "gridPosition" || key === "textParagraphs") {
                if ((key === "gridPosition" && value && typeof value === "object" && !Array.isArray(value)) ||
                    (key !== "gridPosition" && Array.isArray(value) && value.length < 100 && value.every((item) => item && typeof item === "object" && !Array.isArray(item)))) target[key] = value;
            } else if (key === "fills" || key === "strokes" || key === "effects" || key === "exportSettings") {
                if (Array.isArray(value) && value.length < 100 && value.every((item) => item && typeof item === "object" && !Array.isArray(item))) target[key] = value;
            }
        }
    } catch {
        // Ignore stale or malformed editor metadata and use the HTML projection.
    }
}

/**
 * OpenPencil's DOM importer is a projection, not an HTML round-trip serializer.
 * Keep the stored HTML canonical and use this graph only as the editing model.
 */
export interface OpenPencilHtmlProjection {
    graph: SceneGraph;
    elementNodeIds: Map<string, string>;
    originalBounds: Map<string, Pick<SceneNode, "x" | "y" | "width" | "height">>;
}

function bodyFragment(source: string): string {
    const parsed = new DOMParser().parseFromString(source, "text/html");
    const body = parsed.body.cloneNode(true) as HTMLBodyElement;
    body.querySelectorAll("script, template, style").forEach((node) => node.remove());
    for (const el of Array.from(body.querySelectorAll("[data-ve-id]"))) {
        // OpenPencil names imported frames from `id`; this gives us a stable bridge
        // back to the original node without changing the canonical document.
        el.setAttribute("id", `op-${el.getAttribute("data-ve-id")}`);
        // Keep every authored DOM node addressable in the scene graph, including
        // text-only inline elements that OpenPencil would otherwise merge away.
    }
    return body.innerHTML;
}

function authoredCss(source: string): string {
    const parsed = new DOMParser().parseFromString(source, "text/html");
    return Array.from(parsed.querySelectorAll("style"))
        .filter((style) => !style.hasAttribute("data-ve-bridge"))
        .map((style) => style.textContent ?? "")
        .join("\n");
}

export async function importHtmlToOpenPencil(source: string): Promise<OpenPencilHtmlProjection> {
    const markup = bodyFragment(source);
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    const candidates = Array.from(parsed.querySelectorAll("[class]"))
        .flatMap((element) => Array.from(element.classList));
    const document = await browserTailwindHTMLToDesignDocument(markup, candidates, {
        css: authoredCss(source),
        sandbox: "iframe",
        loadStylesheet: async (id) => {
            if (id === "tailwindcss" || id === "tailwindcss/index.css") return tailwindDefaultCss;
            throw new Error(`Unsupported Tailwind stylesheet: ${id}`);
        },
    });
    const graph = designDocumentToSceneGraph(document, { pageName: "Screen" });
    const elementNodeIds = new Map<string, string>();
    const originalBounds = new Map<string, Pick<SceneNode, "x" | "y" | "width" | "height">>();

    for (const node of graph.getAllNodes()) {
        if (node.type === "CANVAS") continue;
        const match = node.name.match(/^op-(ve-[\w-]+)$/);
        if (!match) continue;
        const veId = match[1];
        elementNodeIds.set(veId, node.id);
        originalBounds.set(veId, { x: node.x, y: node.y, width: node.width, height: node.height });
    }

    // Text-only elements become OpenPencil TEXT nodes, whose importer names are
    // based on their contents instead of DOM attributes. Match those nodes by
    // their authored text while preventing duplicate labels from reusing an ID.
    const importedTextNodes = Array.from(graph.getAllNodes()).filter((node) => node.type === "TEXT");
    const usedTextNodes = new Set<string>();
    const sourceDom = new DOMParser().parseFromString(source, "text/html");
    for (const element of Array.from(sourceDom.querySelectorAll<HTMLElement>("[data-ve-id]"))) {
        const veId = element.dataset.veId;
        if (!veId) continue;
        const mappedId = elementNodeIds.get(veId);
        const mappedNode = mappedId ? graph.getNode(mappedId) : undefined;
        if (mappedNode) {
            restoreNodeState(element, mappedNode);
            originalBounds.set(veId, { x: mappedNode.x, y: mappedNode.y, width: mappedNode.width, height: mappedNode.height });
            continue;
        }
        const text = (element.innerText || element.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        const textNode = importedTextNodes.find((candidate) => !usedTextNodes.has(candidate.id) && candidate.text.replace(/\s+/g, " ").trim() === text);
        if (!textNode) continue;
        usedTextNodes.add(textNode.id);
        restoreNodeState(element, textNode);
        elementNodeIds.set(veId, textNode.id);
        originalBounds.set(veId, { x: textNode.x, y: textNode.y, width: textNode.width, height: textNode.height });
    }

    return { graph, elementNodeIds, originalBounds };
}

/** Applies edited OpenPencil properties onto a clone of the source fragment. */
export function applyOpenPencilNodeToHtml(
    source: string,
    veId: string,
    node: SceneNode,
    original: Pick<SceneNode, "x" | "y" | "width" | "height">,
    changes: Partial<SceneNode> = {},
): string {
    const template = document.createElement("template");
    template.innerHTML = source;
    const element = template.content.querySelector<HTMLElement>(`[data-ve-id="${CSS.escape(veId)}"]`);
    if (!element) return source;

    if ("width" in changes) element.style.width = `${Math.max(0, node.width)}px`;
    if ("height" in changes) element.style.height = `${Math.max(0, node.height)}px`;
    if ("rotation" in changes) element.style.rotate = `${-node.rotation}deg`;
    if ("opacity" in changes) element.style.opacity = String(node.opacity);
    if (["cornerRadius", "topLeftRadius", "topRightRadius", "bottomLeftRadius", "bottomRightRadius", "independentCorners"].some((key) => key in changes)) {
        element.style.borderRadius = node.independentCorners
            ? `${node.topLeftRadius}px ${node.topRightRadius}px ${node.bottomRightRadius}px ${node.bottomLeftRadius}px`
            : `${node.cornerRadius}px`;
    }

    // Keep flow layout intact: position changes become a delta transform. Absolute
    // layers use left/top, matching the imported scene-graph coordinates.
    if ("x" in changes || "y" in changes) {
        const positionClasses = Array.from(element.classList).map((name) => name.split(":").at(-1)?.replace(/^!/, ""));
        const isPositioned = ["absolute", "fixed"].includes(element.style.position) || positionClasses.some((name) => name === "absolute" || name === "fixed");
        if (isPositioned) {
            if ("x" in changes) element.style.left = `${node.x}px`;
            if ("y" in changes) element.style.top = `${node.y}px`;
        } else {
            element.style.translate = `${node.x - original.x}px ${node.y - original.y}px`;
        }
    }

    if (["layoutMode", "layoutWrap", "itemSpacing", "gridColumnGap", "gridRowGap", "gridTemplateColumns", "gridTemplateRows", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "primaryAxisAlign", "counterAxisAlign"].some((key) => key in changes)) {
        if (node.layoutMode === "HORIZONTAL" || node.layoutMode === "VERTICAL") {
            element.style.display = "flex";
            element.style.flexDirection = node.layoutMode === "HORIZONTAL" ? "row" : "column";
            element.style.flexWrap = node.layoutWrap === "WRAP" ? "wrap" : "nowrap";
            element.style.gap = `${node.itemSpacing}px`;
            element.style.padding = `${node.paddingTop}px ${node.paddingRight}px ${node.paddingBottom}px ${node.paddingLeft}px`;
            element.style.justifyContent = ({ MIN: "flex-start", CENTER: "center", MAX: "flex-end", SPACE_BETWEEN: "space-between" } as Record<string, string>)[node.primaryAxisAlign] || "flex-start";
            element.style.alignItems = ({ MIN: "flex-start", CENTER: "center", MAX: "flex-end", STRETCH: "stretch", BASELINE: "baseline" } as Record<string, string>)[node.counterAxisAlign] || "stretch";
        } else if (node.layoutMode === "GRID") {
            element.style.display = "grid";
            element.style.gridTemplateColumns = node.gridTemplateColumns.map((track) => track.sizing === "FR" ? `minmax(0, ${track.value}fr)` : track.sizing === "AUTO" ? "auto" : `${track.value}px`).join(" ");
            element.style.gridTemplateRows = node.gridTemplateRows.map((track) => track.sizing === "FR" ? `minmax(0, ${track.value}fr)` : track.sizing === "AUTO" ? "auto" : `${track.value}px`).join(" ");
            element.style.columnGap = `${node.gridColumnGap}px`;
            element.style.rowGap = `${node.gridRowGap}px`;
            element.style.padding = `${node.paddingTop}px ${node.paddingRight}px ${node.paddingBottom}px ${node.paddingLeft}px`;
        } else if (node.layoutMode === "NONE") {
            element.style.removeProperty("display");
        }
    }
    if ("clipsContent" in changes) element.style.overflow = node.clipsContent ? "hidden" : "visible";

    const fill = node.fills.find((paint) => paint.visible !== false);
    if ("fills" in changes && fill) {
        const rgba = (color: { r: number; g: number; b: number; a: number }, opacity = 1) =>
            `rgba(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)}, ${color.a * opacity})`;
        if (fill.type === "SOLID") {
            element.style.backgroundImage = "none";
            const color = rgba(fill.color, fill.opacity);
            if (node.type === "TEXT") element.style.color = color;
            else element.style.backgroundColor = color;
        } else if (fill.type.startsWith("GRADIENT") && fill.gradientStops?.length) {
            const stops = [...fill.gradientStops].sort((a, b) => a.position - b.position)
                .map((stop) => `${rgba(stop.color, fill.opacity)} ${Math.round(stop.position * 100)}%`).join(", ");
            const gradient = fill.type === "GRADIENT_RADIAL" ? `radial-gradient(${stops})`
                : fill.type === "GRADIENT_ANGULAR" ? `conic-gradient(${stops})`
                    : fill.type === "GRADIENT_DIAMOND" ? `radial-gradient(closest-side, ${stops})`
                        : `linear-gradient(90deg, ${stops})`;
            if (node.type === "TEXT") {
                element.style.backgroundImage = gradient;
                element.style.backgroundClip = "text";
                element.style.color = "transparent";
                element.style.webkitTextFillColor = "transparent";
            } else element.style.backgroundImage = gradient;
        }
    } else if ("fills" in changes && node.fills.length === 0) {
        element.style.backgroundImage = "none";
        if (node.type === "TEXT") {
            element.style.color = "transparent";
            element.style.webkitTextFillColor = "transparent";
        } else element.style.backgroundColor = "transparent";
    }

    const stroke = node.strokes.find((paint) => paint.type === "SOLID" && paint.visible !== false);
    if ("strokes" in changes && stroke?.type === "SOLID") {
        const { r, g, b, a } = stroke.color;
        const style = stroke.dashPattern?.length ? "dashed" : "solid";
        element.style.border = `${stroke.weight}px ${style} rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a * stroke.opacity})`;
    } else if ("strokes" in changes && node.strokes.length === 0) element.style.border = "none";

    const shadows = node.effects.filter((effect) => effect.visible && (effect.type === "DROP_SHADOW" || effect.type === "INNER_SHADOW"));
    if ("effects" in changes && shadows.length) {
        element.style.boxShadow = shadows.map((effect) => {
            const { r, g, b, a } = effect.color;
            return `${effect.type === "INNER_SHADOW" ? "inset " : ""}${effect.offset.x}px ${effect.offset.y}px ${effect.radius}px ${effect.spread}px rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
        }).join(", ");
    } else if ("effects" in changes) element.style.boxShadow = "none";

    const blur = node.effects.find((effect) => effect.visible && (effect.type === "LAYER_BLUR" || effect.type === "FOREGROUND_BLUR"));
    if ("effects" in changes) {
        if (blur) element.style.filter = `blur(${blur.radius}px)`;
        else element.style.filter = "none";
    }

    if (node.type === "TEXT" && ["text", "fontFamily", "fontSize", "fontWeight", "italic", "letterSpacing", "textAlignHorizontal", "lineHeight", "textDecoration", "textCase", "textDirection", "textAutoResize", "paragraphSpacing"].some((key) => key in changes)) {
        element.textContent = node.text;
        element.style.fontFamily = node.fontFamily;
        element.style.fontSize = `${node.fontSize}px`;
        element.style.fontWeight = String(node.fontWeight);
        element.style.fontStyle = node.italic ? "italic" : "normal";
        element.style.letterSpacing = `${node.letterSpacing}px`;
        element.style.textAlign = node.textAlignHorizontal.toLowerCase();
        if (typeof node.lineHeight === "number") element.style.lineHeight = `${node.lineHeight}px`;
        element.style.textDecoration = node.textDecoration.toLowerCase();
        element.style.textTransform = ({ ORIGINAL: "none", UPPER: "uppercase", LOWER: "lowercase", TITLE: "capitalize" } as Record<string, string>)[node.textCase] || "none";
        element.style.direction = node.textDirection === "AUTO" ? "initial" : node.textDirection.toLowerCase();
        element.style.textOverflow = node.textAutoResize === "TRUNCATE" ? "ellipsis" : "clip";
        if (node.textAutoResize === "WIDTH_AND_HEIGHT") {
            element.style.width = "max-content";
            element.style.height = "auto";
        }
        if ("paragraphSpacing" in changes) element.style.setProperty("--openpencil-paragraph-spacing", `${node.paragraphSpacing}px`);
    }
    if ("blendMode" in changes) element.style.mixBlendMode = node.blendMode === "PASS_THROUGH" ? "normal" : node.blendMode.toLowerCase().replaceAll("_", "-");
    if ("visible" in changes) element.style.visibility = node.visible ? "visible" : "hidden";
    if ("flipX" in changes || "flipY" in changes) element.style.scale = `${node.flipX ? -1 : 1} ${node.flipY ? -1 : 1}`;
    element.setAttribute("data-openpencil-node", JSON.stringify(persistedNodeState(node)));

    return template.innerHTML;
}
