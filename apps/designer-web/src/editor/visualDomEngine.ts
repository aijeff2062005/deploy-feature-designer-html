import type { BaConstraintsResponse } from "../api";

export type DropPosition = "before" | "after" | "inside";
export type LayerKind = "text" | "button" | "image" | "input" | "loop" | "container";

export interface LayerNode {
    veId: string;
    tag: string;
    label: string;
    kind: LayerKind;
    hidden: boolean;
    isTemplate: boolean;
    lockedByBa?: string;
    children: LayerNode[];
}

export interface ElementSelectionPayload {
    veId: string;
    matchIndex?: number;
    tag: string;
    idAttr: string;
    className: string;
    directText: string;
    hasOnlyText: boolean;
    placeholder: string;
    href: string;
    src: string;
    alt: string;
    lucideIcon: string;
    dataGoto: string;
    hidden: boolean;
    inlineStyles: Record<string, string>;
    computedStyles: Record<string, string>;
    positionReference?: PositionReferencePayload | null;
    scrollY: number;
}

export interface PositionReferencePayload {
    kind: "viewport" | "element";
    label: string;
    veId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    elementWidth: number;
    elementHeight: number;
    marginTop: number;
    marginRight: number;
    marginBottom: number;
    marginLeft: number;
    coordinateX: number;
    coordinateY: number;
    anchorX: "left" | "right" | "ambiguous";
    anchorY: "top" | "bottom" | "ambiguous";
    editable: boolean;
    reasons: Array<
        "transformed-element" | "transformed-reference" | "dual-horizontal-anchor" | "dual-vertical-anchor"
    >;
}

export interface ThemeToken {
    name: string;
    cssVar: string;
    value: string;
}

export interface ExtractedThemeTokens {
    colors: ThemeToken[];
    radii: ThemeToken[];
}

export const LUCIDE_ICON_CATALOG: { name: string; label: string }[] = [
    { name: "sparkles", label: "Lấp lánh / AI" },
    { name: "home", label: "Trang chủ" },
    { name: "search", label: "Tìm kiếm" },
    { name: "user", label: "Người dùng" },
    { name: "users", label: "Nhóm" },
    { name: "bell", label: "Thông báo" },
    { name: "settings", label: "Cài đặt" },
    { name: "plus", label: "Thêm" },
    { name: "check", label: "Xác nhận" },
    { name: "check-circle-2", label: "Hoàn thành" },
    { name: "x", label: "Đóng" },
    { name: "arrow-left", label: "Quay lại" },
    { name: "arrow-right", label: "Tiếp tục" },
    { name: "chevron-right", label: "Mũi tên phải" },
    { name: "chevron-down", label: "Mở xuống" },
    { name: "calendar", label: "Lịch" },
    { name: "clock", label: "Thời gian" },
    { name: "map-pin", label: "Vị trí" },
    { name: "phone", label: "Điện thoại" },
    { name: "mail", label: "Email" },
    { name: "message-square", label: "Tin nhắn" },
    { name: "heart", label: "Yêu thích" },
    { name: "star", label: "Đánh giá" },
    { name: "bookmark", label: "Lưu" },
    { name: "share-2", label: "Chia sẻ" },
    { name: "filter", label: "Bộ lọc" },
    { name: "sliders-horizontal", label: "Tùy chỉnh" },
    { name: "edit-3", label: "Chỉnh sửa" },
    { name: "trash-2", label: "Xóa" },
    { name: "copy", label: "Sao chép" },
    { name: "download", label: "Tải xuống" },
    { name: "upload", label: "Tải lên" },
    { name: "camera", label: "Camera" },
    { name: "image", label: "Hình ảnh" },
    { name: "file-text", label: "Tài liệu" },
    { name: "folder", label: "Thư mục" },
    { name: "lock", label: "Khóa" },
    { name: "shield-check", label: "Bảo mật" },
    { name: "eye", label: "Xem" },
    { name: "alert-triangle", label: "Cảnh báo" },
    { name: "info", label: "Thông tin" },
    { name: "credit-card", label: "Thanh toán" },
    { name: "shopping-cart", label: "Giỏ hàng" },
    { name: "tag", label: "Nhãn / Giá" },
    { name: "bar-chart-3", label: "Thống kê" },
    { name: "qr-code", label: "Mã QR" },
    { name: "log-out", label: "Đăng xuất" },
    { name: "menu", label: "Menu" },
];

export function extractThemeTokens(documentHtml: string): ExtractedThemeTokens {
    const colors: ThemeToken[] = [];
    const radii: ThemeToken[] = [];
    if (!documentHtml) return { colors, radii };

    const styleBlocks = Array.from(documentHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)).map((m) => m[1]);
    const cssSource = styleBlocks.length ? styleBlocks.join("\n") : documentHtml;
    const seenColors = new Set<string>();
    const seenRadii = new Set<string>();

    for (const match of cssSource.matchAll(/--color-([a-z0-9-]+)\s*:\s*([^;}\n]+)/gi)) {
        const name = match[1].trim();
        const value = match[2].trim();
        if (!name || !value || seenColors.has(name)) continue;
        seenColors.add(name);
        colors.push({ name, cssVar: `--color-${name}`, value });
    }

    for (const match of cssSource.matchAll(/--radius-([a-z0-9-]+)\s*:\s*([^;}\n]+)/gi)) {
        const name = match[1].trim();
        const value = match[2].trim();
        if (!name || !value || seenRadii.has(name)) continue;
        seenRadii.add(name);
        radii.push({ name, cssVar: `--radius-${name}`, value });
    }

    return { colors, radii };
}

export interface BlockDefinition {
    id: string;
    label: string;
    category: "Cơ bản" | "Biểu mẫu & UI" | "Bố cục";
    html: string;
}

export const VISUAL_BLOCKS: BlockDefinition[] = [
    {
        id: "vi-blk-heading",
        label: "Tiêu đề",
        category: "Cơ bản",
        html: '<h2 class="text-xl font-bold text-foreground">Tiêu đề mới</h2>',
    },
    {
        id: "vi-blk-text",
        label: "Đoạn văn",
        category: "Cơ bản",
        html: '<p class="text-sm text-muted-foreground">Nội dung mô tả...</p>',
    },
    {
        id: "vi-blk-button",
        label: "Nút bấm",
        category: "Cơ bản",
        html: '<button type="button" class="px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold">Thao tác</button>',
    },
    {
        id: "vi-blk-link",
        label: "Liên kết",
        category: "Cơ bản",
        html: '<a href="#" class="text-sm font-medium text-primary underline">Xem chi tiết</a>',
    },
    {
        id: "vi-blk-image",
        label: "Hình ảnh",
        category: "Cơ bản",
        html: '<img src="data:image/svg+xml;utf8,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%27320%27 height=%27160%27 viewBox=%270 0 320 160%27%3E%3Crect width=%27320%27 height=%27160%27 rx=%2712%27 fill=%27%23e2e8f0%27/%3E%3Ctext x=%2750%25%27 y=%2750%25%27 dominant-baseline=%27middle%27 text-anchor=%27middle%27 fill=%27%2364748b%27 font-family=%27sans-serif%27 font-size=%2714%27%3EH%C3%ACnh %E1%BA%A3nh%3C/text%3E%3C/svg%3E" alt="Hình ảnh" class="w-full h-40 object-cover rounded-xl" />',
    },
    {
        id: "vi-blk-icon",
        label: "Biểu tượng",
        category: "Cơ bản",
        html: '<span class="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-secondary text-primary"><i data-lucide="sparkles" class="w-5 h-5"></i></span>',
    },
    {
        id: "vi-blk-input",
        label: "Ô nhập liệu",
        category: "Biểu mẫu & UI",
        html: '<div class="flex flex-col gap-1.5"><label class="text-xs font-medium text-foreground">Nhãn trường</label><input type="text" placeholder="Nhập nội dung..." class="w-full px-3 py-2.5 rounded-xl border border-input bg-background text-sm text-foreground" /></div>',
    },
    {
        id: "vi-blk-select",
        label: "Dropdown",
        category: "Biểu mẫu & UI",
        html: '<div class="flex flex-col gap-1.5"><label class="text-xs font-medium text-foreground">Lựa chọn</label><select class="w-full px-3 py-2.5 rounded-xl border border-input bg-background text-sm text-foreground"><option>Tùy chọn 1</option><option>Tùy chọn 2</option></select></div>',
    },
    {
        id: "vi-blk-checkbox",
        label: "Checkbox",
        category: "Biểu mẫu & UI",
        html: '<label class="flex items-center gap-2.5 text-sm text-foreground"><input type="checkbox" class="w-4 h-4 rounded border-input accent-primary" /><span>Xác nhận tùy chọn</span></label>',
    },
    {
        id: "vi-blk-badge",
        label: "Nhãn (Badge)",
        category: "Biểu mẫu & UI",
        html: '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-secondary text-secondary-foreground">Trạng thái</span>',
    },
    {
        id: "vi-blk-avatar",
        label: "Avatar",
        category: "Biểu mẫu & UI",
        html: '<div class="flex items-center gap-3"><div class="w-10 h-10 rounded-full bg-secondary text-secondary-foreground flex items-center justify-center text-sm font-bold">ND</div><div class="flex flex-col"><span class="text-sm font-semibold text-foreground">Tên hiển thị</span><span class="text-xs text-muted-foreground">Mô tả phụ</span></div></div>',
    },
    {
        id: "vi-blk-alert",
        label: "Thông báo (Alert)",
        category: "Biểu mẫu & UI",
        html: '<div class="flex items-start gap-2.5 p-3 rounded-xl bg-muted border border-border text-sm text-foreground"><i data-lucide="info" class="w-4 h-4 text-primary shrink-0 mt-0.5"></i><span>Nội dung thông báo quan trọng.</span></div>',
    },
    {
        id: "vi-blk-list-item",
        label: "Mục danh sách",
        category: "Biểu mẫu & UI",
        html: '<div class="flex items-center justify-between gap-3 p-3 rounded-xl bg-card border border-border"><div class="flex flex-col gap-0.5"><strong class="text-sm font-semibold text-foreground">Tiêu đề mục</strong><span class="text-xs text-muted-foreground">Chi tiết ngắn gọn</span></div><i data-lucide="chevron-right" class="w-4 h-4 text-muted-foreground"></i></div>',
    },
    {
        id: "vi-blk-card",
        label: "Khối (Card)",
        category: "Bố cục",
        html: '<div class="p-4 rounded-2xl bg-card border border-border flex flex-col gap-3"><p class="text-sm">Nội dung thẻ</p></div>',
    },
    {
        id: "vi-blk-2cols",
        label: "2 Cột",
        category: "Bố cục",
        html: '<div class="grid grid-cols-2 gap-3"><div class="p-3 rounded-xl border border-border">Cột 1</div><div class="p-3 rounded-xl border border-border">Cột 2</div></div>',
    },
    {
        id: "vi-blk-header",
        label: "Thanh tiêu đề",
        category: "Bố cục",
        html: '<header class="flex items-center justify-between px-4 py-3 bg-card border-b border-border"><button type="button" class="p-1.5 rounded-lg text-foreground"><i data-lucide="arrow-left" class="w-5 h-5"></i></button><h1 class="text-base font-bold text-foreground">Tiêu đề màn</h1><button type="button" class="p-1.5 rounded-lg text-foreground"><i data-lucide="bell" class="w-5 h-5"></i></button></header>',
    },
    {
        id: "vi-blk-bottom-nav",
        label: "Thanh điều hướng",
        category: "Bố cục",
        html: '<nav class="grid grid-cols-3 gap-1 px-3 py-2 bg-card border-t border-border"><button type="button" class="flex flex-col items-center gap-1 py-1 text-primary text-xs font-medium"><i data-lucide="home" class="w-4 h-4"></i><span>Trang chủ</span></button><button type="button" class="flex flex-col items-center gap-1 py-1 text-muted-foreground text-xs"><i data-lucide="search" class="w-4 h-4"></i><span>Tìm kiếm</span></button><button type="button" class="flex flex-col items-center gap-1 py-1 text-muted-foreground text-xs"><i data-lucide="user" class="w-4 h-4"></i><span>Tài khoản</span></button></nav>',
    },
    {
        id: "vi-blk-divider",
        label: "Đường kẻ",
        category: "Bố cục",
        html: '<hr class="my-3 border-t border-border" />',
    },
];

const SKIP_TAG_NAMES = new Set(["style", "script", "noscript", "meta", "link"]);
const ALPINE_SRC_BIND_ATTRS = [":src", "x-bind:src"] as const;
const JS_STRING_QUOTES = ["'", '"', "`"] as const;

function escapeJsStringLiteral(value: string, quote: string): string {
    let escaped = value
        .replace(/\\/g, "\\\\")
        .replace(/\r/g, "\\r")
        .replace(/\n/g, "\\n")
        .split(quote)
        .join(`\\${quote}`);
    if (quote === "`") {
        escaped = escaped.replace(/\$\{/g, "\\${");
    }
    return escaped;
}

interface LiteralMatch {
    kind: "x-data" | "script";
    el: Element;
    start: number;
    end: number;
    quote: string;
}

function collectLiteralMatches(
    source: string,
    previousValue: string,
    kind: LiteralMatch["kind"],
    el: Element,
): LiteralMatch[] {
    const found: LiteralMatch[] = [];
    for (const quote of JS_STRING_QUOTES) {
        const needle = `${quote}${escapeJsStringLiteral(previousValue, quote)}${quote}`;
        let offset = 0;
        while (offset < source.length) {
            const idx = source.indexOf(needle, offset);
            if (idx < 0) break;
            found.push({ kind, el, start: idx, end: idx + needle.length, quote });
            offset = idx + needle.length;
        }
    }
    found.sort((a, b) => a.start - b.start);
    return found;
}

/** Update a single string literal in Alpine x-data or inline <script> so x-for items retain separate images. */
function replaceAlpineDataLiteral(
    fragment: DocumentFragment,
    previousValue: string,
    nextValue: string,
    matchIndex: number,
): boolean {
    const matches: LiteralMatch[] = [];
    for (const el of Array.from(fragment.querySelectorAll("[x-data]"))) {
        const raw = el.getAttribute("x-data") || "";
        if (raw) matches.push(...collectLiteralMatches(raw, previousValue, "x-data", el));
    }
    for (const el of Array.from(fragment.querySelectorAll("script"))) {
        const raw = el.textContent || "";
        if (raw) matches.push(...collectLiteralMatches(raw, previousValue, "script", el));
    }
    if (matches.length === 0) return false;
    const target = matches[matchIndex >= 0 && matchIndex < matches.length ? matchIndex : 0];
    const source = target.kind === "x-data" ? target.el.getAttribute("x-data") || "" : target.el.textContent || "";
    const replacement = `${target.quote}${escapeJsStringLiteral(nextValue, target.quote)}${target.quote}`;
    const updated = source.slice(0, target.start) + replacement + source.slice(target.end);
    if (target.kind === "x-data") {
        target.el.setAttribute("x-data", updated);
    } else {
        target.el.textContent = updated;
    }
    return true;
}

export interface SourceDocumentState {
    fragment: DocumentFragment;
    nextId: number;
}

export interface MutationResult {
    ok: boolean;
    structural: boolean;
    newVeId?: string;
    error?: string;
}

function isSkippableTag(el: Element): boolean {
    return SKIP_TAG_NAMES.has(el.tagName.toLowerCase());
}

function assignVeIdsRecursive(node: ParentNode, counter: { value: number }): void {
    const children = Array.from(node.children);
    for (const el of children) {
        if (isSkippableTag(el)) continue;
        if (!el.getAttribute("data-ve-id")) {
            el.setAttribute("data-ve-id", `ve-${counter.value++}`);
        }
        const tag = el.tagName.toLowerCase();
        if (tag === "svg") {
            // Keep vector internals untagged so Layers stays readable and Lucide icons move as a single unit.
            continue;
        }
        if (tag === "template") {
            assignVeIdsRecursive((el as HTMLTemplateElement).content, counter);
            continue;
        }
        assignVeIdsRecursive(el, counter);
    }
}

export function parseSourceHtml(rawHtml: string): SourceDocumentState {
    const tpl = document.createElement("template");
    tpl.innerHTML = (rawHtml || "").trim();
    const counter = { value: 1 };
    assignVeIdsRecursive(tpl.content, counter);
    return {
        fragment: tpl.content,
        nextId: counter.value,
    };
}

export function cloneSourceState(state: SourceDocumentState): SourceDocumentState {
    const frag = document.createDocumentFragment();
    for (const child of Array.from(state.fragment.childNodes)) {
        frag.appendChild(child.cloneNode(true));
    }
    return {
        fragment: frag,
        nextId: state.nextId,
    };
}

function searchParentNode(node: ParentNode, veId: string): Element | null {
    for (const el of Array.from(node.children)) {
        if (el.getAttribute("data-ve-id") === veId) return el;
        const tag = el.tagName.toLowerCase();
        if (tag === "svg") continue;
        if (tag === "template") {
            const inside = searchParentNode((el as HTMLTemplateElement).content, veId);
            if (inside) return inside;
            continue;
        }
        const found = searchParentNode(el, veId);
        if (found) return found;
    }
    return null;
}

export function findElementByVeId(root: DocumentFragment, veId: string): Element | null {
    if (!veId) return null;
    return searchParentNode(root, veId);
}

export function isInsideTemplate(root: DocumentFragment, veId: string): boolean {
    const target = findElementByVeId(root, veId);
    if (!target) return false;
    return target.getRootNode() !== root;
}

function directNodeText(el: Element): string {
    const parts: string[] = [];
    for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
            const txt = child.textContent || "";
            if (txt.trim()) parts.push(txt.trim());
        }
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function buildLockedMap(
    root: DocumentFragment,
    constraints: BaConstraintsResponse | null,
): Map<string, string> {
    const locked = new Map<string, string>();
    if (!constraints) return locked;

    const lockedLabels = [
        ...constraints.required_fields.map((item) => ({
            label: item.label.trim().toLowerCase(),
            rule: item.rule,
        })),
        ...constraints.required_actions.map((item) => ({
            label: item.label.trim().toLowerCase(),
            rule: item.rule,
        })),
    ].filter((item) => item.label.length >= 2);

    if (!lockedLabels.length) return locked;

    const walk = (node: ParentNode) => {
        for (const el of Array.from(node.children)) {
            if (isSkippableTag(el)) continue;
            const veId = el.getAttribute("data-ve-id");
            if (veId) {
                const blob = [
                    directNodeText(el) || el.textContent || "",
                    el.getAttribute("placeholder") || "",
                    el.getAttribute("aria-label") || "",
                    el.getAttribute("value") || "",
                ]
                    .join(" ")
                    .replace(/\s+/g, " ")
                    .trim()
                    .toLowerCase();
                const matched = lockedLabels.find((entry) => blob === entry.label);
                if (matched) {
                    locked.set(veId, matched.rule);
                }
            }
            const tag = el.tagName.toLowerCase();
            if (tag === "svg") continue;
            if (tag === "template") {
                walk((el as HTMLTemplateElement).content);
            } else {
                walk(el);
            }
        }
    };

    walk(root);
    return locked;
}

function summarizeElementLabel(el: Element): string {
    const tag = el.tagName.toLowerCase();
    if (tag === "template") {
        if (el.hasAttribute("x-for")) return "Template (x-for)";
        if (el.hasAttribute("x-if")) return "Template (x-if)";
        return "Template";
    }
    const id = el.getAttribute("id");
    const txt = directNodeText(el);
    const placeholder = el.getAttribute("placeholder");
    const lucide = el.getAttribute("data-lucide");
    if (lucide) return `<i:${lucide}>`;
    if (txt) return `${tag} · "${txt.slice(0, 28)}${txt.length > 28 ? "…" : ""}"`;
    if (placeholder) return `${tag} · [${placeholder.slice(0, 24)}]`;
    if (id) return `${tag}#${id}`;
    return tag;
}

const TEXT_LAYER_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "label", "strong", "small"]);

function classifyLayerKind(el: Element): LayerKind {
    const tag = el.tagName.toLowerCase();
    if (tag === "template") return "loop";
    if (tag === "img" || tag === "svg" || el.hasAttribute("data-lucide")) return "image";
    if (tag === "button" || tag === "a") return "button";
    if (tag === "input" || tag === "textarea" || tag === "select") return "input";
    if (TEXT_LAYER_TAGS.has(tag)) return "text";
    return "container";
}

export function buildLayerTree(root: DocumentFragment, lockedMap: Map<string, string>): LayerNode[] {
    const walk = (node: ParentNode): LayerNode[] => {
        const result: LayerNode[] = [];
        for (const el of Array.from(node.children)) {
            if (isSkippableTag(el)) continue;
            const veId = el.getAttribute("data-ve-id");
            if (!veId) continue;
            const tag = el.tagName.toLowerCase();
            const isTemplate = tag === "template";
            const hidden = (el as HTMLElement).style?.display === "none" || el.hasAttribute("hidden");
            const children =
                tag === "svg"
                    ? []
                    : isTemplate
                      ? walk((el as HTMLTemplateElement).content)
                      : walk(el);
            result.push({
                veId,
                tag,
                label: summarizeElementLabel(el),
                kind: classifyLayerKind(el),
                hidden,
                isTemplate,
                lockedByBa: lockedMap.get(veId),
                children,
            });
        }
        return result;
    };
    return walk(root);
}

export function getParentVeId(root: DocumentFragment, targetVeId: string): string | null {
    const path = buildBreadcrumb(root, targetVeId);
    return path.length >= 2 ? path[path.length - 2].veId : null;
}

export function getElementCleanHtml(root: DocumentFragment, veId: string): string | null {
    const el = findElementByVeId(root, veId);
    if (!el) return null;
    const clone = el.cloneNode(true) as Element;
    clone.removeAttribute("data-ve-id");
    stripVeIdsRecursive(clone.tagName.toLowerCase() === "template" ? (clone as HTMLTemplateElement).content : clone);
    return clone.outerHTML;
}

export function buildBreadcrumb(
    root: DocumentFragment,
    targetVeId: string,
): { veId: string; label: string }[] {
    const path: { veId: string; label: string }[] = [];

    const walk = (node: ParentNode): boolean => {
        for (const el of Array.from(node.children)) {
            if (isSkippableTag(el)) continue;
            const veId = el.getAttribute("data-ve-id");
            if (!veId) continue;
            path.push({ veId, label: el.tagName.toLowerCase() });
            if (veId === targetVeId) return true;
            const tag = el.tagName.toLowerCase();
            if (tag !== "svg") {
                const sub = tag === "template" ? (el as HTMLTemplateElement).content : el;
                if (walk(sub)) return true;
            }
            path.pop();
        }
        return false;
    };

    walk(root);
    return path;
}

export function getElementDetails(
    root: DocumentFragment,
    veId: string,
    lockedMap: Map<string, string>,
): {
    tag: string;
    idAttr: string;
    directText: string;
    hasOnlyText: boolean;
    placeholder: string;
    href: string;
    src: string;
    alt: string;
    hidden: boolean;
    inlineStyles: Record<string, string>;
    lockedByBa?: string;
} | null {
    const el = findElementByVeId(root, veId);
    if (!el) return null;
    const htmlEl = el as HTMLElement;
    const inlineStyles: Record<string, string> = {};
    if (htmlEl.style) {
        for (let i = 0; i < htmlEl.style.length; i++) {
            const prop = htmlEl.style[i];
            inlineStyles[prop] = htmlEl.style.getPropertyValue(prop);
        }
    }
    const textNodes = Array.from(el.childNodes).filter(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent || "").trim().length > 0,
    );
    const hasOnlyText = el.children.length === 0 || textNodes.length > 0;
    return {
        tag: el.tagName.toLowerCase(),
        idAttr: el.getAttribute("id") || "",
        directText: directNodeText(el),
        hasOnlyText,
        placeholder: el.getAttribute("placeholder") || "",
        href: el.getAttribute("href") || "",
        src: el.getAttribute("src") || "",
        alt: el.getAttribute("alt") || "",
        hidden: el.hasAttribute("hidden") || htmlEl.style?.display === "none",
        inlineStyles,
        lockedByBa: lockedMap.get(veId),
    };
}

export function setElementStyle(
    state: SourceDocumentState,
    veId: string,
    prop: string,
    value: string,
): MutationResult {
    const el = findElementByVeId(state.fragment, veId) as HTMLElement | null;
    if (!el || !el.style) return { ok: false, structural: false };
    const trimmed = value.trim();
    if (!trimmed) {
        el.style.removeProperty(prop);
    } else {
        el.style.setProperty(prop, trimmed);
    }
    if (el.getAttribute("style") === "") {
        el.removeAttribute("style");
    }
    return {
        ok: true,
        structural: isInsideTemplate(state.fragment, veId),
    };
}

export function setElementText(
    state: SourceDocumentState,
    veId: string,
    nextText: string,
): MutationResult {
    const el = findElementByVeId(state.fragment, veId);
    if (!el) return { ok: false, structural: false };
    if (el.children.length === 0) {
        el.textContent = nextText;
    } else {
        const textNodes = Array.from(el.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE);
        const nonEmpty = textNodes.find((n) => (n.textContent || "").trim().length > 0);
        if (nonEmpty) {
            nonEmpty.textContent = nextText;
            for (const other of textNodes) {
                if (other !== nonEmpty) other.textContent = "";
            }
        } else {
            el.insertBefore(document.createTextNode(nextText), el.firstChild);
        }
    }
    return {
        ok: true,
        structural: isInsideTemplate(state.fragment, veId),
    };
}

export function setElementAttr(
    state: SourceDocumentState,
    veId: string,
    attr: string,
    value: string,
    options?: { previousValue?: string; matchIndex?: number },
): MutationResult {
    const el = findElementByVeId(state.fragment, veId);
    if (!el) return { ok: false, structural: false };
    const trimmed = value.trim();
    const insideTemplate = isInsideTemplate(state.fragment, veId);
    if (attr === "src") {
        const hasAlpineSrcBinding = ALPINE_SRC_BIND_ATTRS.some((a) => el.hasAttribute(a));
        if (hasAlpineSrcBinding) {
            const prev = options?.previousValue?.trim() || "";
            if (
                trimmed &&
                insideTemplate &&
                prev &&
                replaceAlpineDataLiteral(state.fragment, prev, trimmed, options?.matchIndex ?? 0)
            ) {
                return { ok: true, structural: true };
            }
            for (const bindAttr of ALPINE_SRC_BIND_ATTRS) {
                el.removeAttribute(bindAttr);
            }
        }
    }
    if (!trimmed) {
        el.removeAttribute(attr);
    } else {
        el.setAttribute(attr, trimmed);
    }
    return {
        ok: true,
        structural:
            insideTemplate ||
            attr === "src" ||
            attr === "id" ||
            attr === "data-lucide",
    };
}

function containsElement(ancestor: Element, candidate: Element): boolean {
    if (ancestor === candidate) return true;
    const tag = ancestor.tagName.toLowerCase();
    if (tag === "template") {
        return (ancestor as HTMLTemplateElement).content.contains(candidate);
    }
    return ancestor.contains(candidate);
}

export function moveElement(
    state: SourceDocumentState,
    sourceVeId: string,
    targetVeId: string,
    position: DropPosition,
): MutationResult {
    if (sourceVeId === targetVeId) return { ok: false, structural: false };
    const source = findElementByVeId(state.fragment, sourceVeId);
    const target = findElementByVeId(state.fragment, targetVeId);
    if (!source || !target) return { ok: false, structural: false };
    if (source.tagName.toLowerCase() === "template") {
        return { ok: false, structural: false, error: "Không thể kéo trực tiếp vỏ <template>." };
    }
    if (containsElement(source, target)) {
        return { ok: false, structural: false, error: "Không thể thả phần tử vào chính bên trong nó." };
    }
    if (position === "inside") {
        const tag = target.tagName.toLowerCase();
        if (tag === "template") {
            (target as HTMLTemplateElement).content.appendChild(source);
        } else {
            target.appendChild(source);
        }
    } else if (position === "before") {
        target.parentNode?.insertBefore(source, target);
    } else {
        target.parentNode?.insertBefore(source, target.nextSibling);
    }
    return { ok: true, structural: true, newVeId: sourceVeId };
}

export function moveElementStep(
    state: SourceDocumentState,
    veId: string,
    direction: "up" | "down",
): MutationResult {
    const el = findElementByVeId(state.fragment, veId);
    if (!el || !el.parentNode) return { ok: false, structural: false };
    if (direction === "up") {
        const prev = el.previousElementSibling;
        if (!prev || isSkippableTag(prev)) return { ok: false, structural: false };
        el.parentNode.insertBefore(el, prev);
        return { ok: true, structural: true, newVeId: veId };
    }
    const next = el.nextElementSibling;
    if (!next || isSkippableTag(next)) return { ok: false, structural: false };
    el.parentNode.insertBefore(next, el);
    return { ok: true, structural: true, newVeId: veId };
}

export function wrapElementInContainer(state: SourceDocumentState, veId: string): MutationResult {
    const el = findElementByVeId(state.fragment, veId);
    if (!el || !el.parentNode) return { ok: false, structural: false };
    if (el.tagName.toLowerCase() === "template") {
        return { ok: false, structural: false, error: "Không thể gom nhóm trực tiếp vỏ <template>." };
    }
    if (
        el.parentNode === state.fragment &&
        Array.from(state.fragment.children).filter((c) => !isSkippableTag(c)).length <= 1
    ) {
        return { ok: false, structural: false, error: "Không thể gom nhóm khung gốc ngoài cùng của màn hình." };
    }
    const wrapper = document.createElement("div");
    wrapper.className = "flex flex-col gap-2";
    const wrapperId = `ve-${state.nextId++}`;
    wrapper.setAttribute("data-ve-id", wrapperId);
    el.parentNode.insertBefore(wrapper, el);
    wrapper.appendChild(el);
    return { ok: true, structural: true, newVeId: wrapperId };
}

export function insertBlock(
    state: SourceDocumentState,
    targetVeId: string | null,
    position: DropPosition,
    blockHtml: string,
): MutationResult {
    const tpl = document.createElement("template");
    tpl.innerHTML = blockHtml.trim();
    const firstEl = tpl.content.firstElementChild;
    if (!firstEl) return { ok: false, structural: false };

    const counter = { value: state.nextId };
    assignVeIdsRecursive(tpl.content, counter);
    state.nextId = counter.value;
    const newVeId = firstEl.getAttribute("data-ve-id") || undefined;

    const target = targetVeId ? findElementByVeId(state.fragment, targetVeId) : null;
    if (!target) {
        const fallbackRoot =
            state.fragment.querySelector("main") ||
            Array.from(state.fragment.children).find((c) => !isSkippableTag(c));
        if (fallbackRoot) {
            fallbackRoot.appendChild(tpl.content);
        } else {
            state.fragment.appendChild(tpl.content);
        }
        return { ok: true, structural: true, newVeId };
    }

    if (position === "inside") {
        const tag = target.tagName.toLowerCase();
        if (tag === "template") {
            (target as HTMLTemplateElement).content.appendChild(tpl.content);
        } else {
            target.appendChild(tpl.content);
        }
    } else if (position === "before") {
        target.parentNode?.insertBefore(tpl.content, target);
    } else {
        target.parentNode?.insertBefore(tpl.content, target.nextSibling);
    }
    return { ok: true, structural: true, newVeId };
}

function clearAndReassignVeIds(el: Element, counter: { value: number }): void {
    el.setAttribute("data-ve-id", `ve-${counter.value++}`);
    const tag = el.tagName.toLowerCase();
    if (tag === "svg") return;
    if (tag === "template") {
        for (const child of Array.from((el as HTMLTemplateElement).content.children)) {
            clearAndReassignVeIds(child, counter);
        }
        return;
    }
    for (const child of Array.from(el.children)) {
        if (!isSkippableTag(child)) {
            clearAndReassignVeIds(child, counter);
        }
    }
}

export function duplicateElement(state: SourceDocumentState, veId: string): MutationResult {
    const el = findElementByVeId(state.fragment, veId);
    if (!el || !el.parentNode) return { ok: false, structural: false };
    const clone = el.cloneNode(true) as Element;
    const counter = { value: state.nextId };
    clearAndReassignVeIds(clone, counter);
    state.nextId = counter.value;
    el.parentNode.insertBefore(clone, el.nextSibling);
    return {
        ok: true,
        structural: true,
        newVeId: clone.getAttribute("data-ve-id") || undefined,
    };
}

function hasLockedDescendant(el: Element, lockedMap: Map<string, string>): string | null {
    const ownId = el.getAttribute("data-ve-id");
    if (ownId && lockedMap.has(ownId)) return lockedMap.get(ownId) || ownId;
    const tag = el.tagName.toLowerCase();
    const container: ParentNode = tag === "template" ? (el as HTMLTemplateElement).content : el;
    for (const child of Array.from(container.children)) {
        const found = hasLockedDescendant(child, lockedMap);
        if (found) return found;
    }
    return null;
}

export function deleteElement(
    state: SourceDocumentState,
    veId: string,
    lockedMap: Map<string, string>,
): MutationResult {
    const el = findElementByVeId(state.fragment, veId);
    if (!el || !el.parentNode) return { ok: false, structural: false };
    const lockedRule = hasLockedDescendant(el, lockedMap);
    if (lockedRule) {
        return {
            ok: false,
            structural: false,
            error: `Thành phần này đang được BA Guard bảo vệ (${lockedRule}). Không thể xóa trực tiếp.`,
        };
    }
    // Keep top-level wrapper screen container intact.
    if (el.parentNode === state.fragment && Array.from(state.fragment.children).filter((c) => !isSkippableTag(c)).length <= 1) {
        return {
            ok: false,
            structural: false,
            error: "Không thể xóa khung gốc ngoài cùng của màn hình.",
        };
    }
    el.parentNode.removeChild(el);
    return { ok: true, structural: true };
}

function stripVeIdsRecursive(node: ParentNode): void {
    for (const el of Array.from(node.children)) {
        el.removeAttribute("data-ve-id");
        if (el.tagName.toLowerCase() === "template") {
            stripVeIdsRecursive((el as HTMLTemplateElement).content);
        } else {
            stripVeIdsRecursive(el);
        }
    }
}

export function serializeWithVeIds(state: SourceDocumentState): string {
    const container = document.createElement("div");
    for (const child of Array.from(state.fragment.childNodes)) {
        container.appendChild(child.cloneNode(true));
    }
    return container.innerHTML.trim();
}

export function serializeCleanHtml(state: SourceDocumentState): string {
    const container = document.createElement("div");
    for (const child of Array.from(state.fragment.childNodes)) {
        container.appendChild(child.cloneNode(true));
    }
    stripVeIdsRecursive(container);
    return container.innerHTML.trim();
}

export function composePreviewDocument(
    baseDocumentHtml: string,
    bodyFragmentWithVeIds: string,
    bridgeStyleCss: string,
    bridgeScriptJs: string,
): string {
    const safeCss = bridgeStyleCss.replace(/<\/style>/gi, "<\\/style>");
    const safeJs = bridgeScriptJs.replace(/<\/script>/gi, "<\\/script>");
    const injectedBody =
        `${bodyFragmentWithVeIds}\n` +
        `<style data-ve-bridge="1">\n${safeCss}\n</style>\n` +
        `<script data-ve-bridge="1">\n${safeJs}\n</script>`;

    const bodyMatch = baseDocumentHtml.match(/<body([^>]*)>[\s\S]*<\/body>/i);
    if (bodyMatch) {
        const bodyAttrs = bodyMatch[1] || "";
        return baseDocumentHtml.replace(/<body[^>]*>[\s\S]*<\/body>/i, `<body${bodyAttrs}>\n${injectedBody}\n</body>`);
    }
    return `<!doctype html>
<html lang="vi">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body class="antialiased">
${injectedBody}
</body>
</html>`;
}
