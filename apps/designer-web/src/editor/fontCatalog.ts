export type FontCategory =
    | "all"
    | "project"
    | "vietnamese"
    | "sans-serif"
    | "serif"
    | "display"
    | "monospace"
    | "system";

export interface FontEntry {
    name: string;
    category: "sans-serif" | "serif" | "display" | "monospace" | "system";
    vietnamese: boolean;
    isGoogle: boolean;
}

const GENERIC_CSS_KEYWORDS = new Set(["system-ui", "sans-serif", "serif", "monospace", "cursive", "fantasy"]);

const SYSTEM_FONT_NAMES = new Set([
    "system-ui",
    "sans-serif",
    "serif",
    "monospace",
    "georgia",
    "arial",
    "helvetica",
    "times new roman",
    "courier new",
    "verdana",
    "tahoma",
    "trebuchet ms",
]);

export const FONT_CATALOG: FontEntry[] = [
    // Sans-serif (Vietnamese-ready first, then popular UI fonts)
    { name: "Inter", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Be Vietnam Pro", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Plus Jakarta Sans", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Lexend", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Manrope", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Roboto", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Open Sans", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Nunito", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Nunito Sans", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Quicksand", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Work Sans", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Montserrat", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "DM Sans", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Poppins", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Source Sans 3", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "IBM Plex Sans", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Space Grotesk", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Noto Sans", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Barlow", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Mulish", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Rubik", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Outfit", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Lato", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Raleway", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Figtree", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Geist", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Sora", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Urbanist", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Bricolage Grotesque", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "PT Sans", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Karla", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Archivo", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Cabin", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Josefin Sans", category: "sans-serif", vietnamese: true, isGoogle: true },
    { name: "Hind", category: "sans-serif", vietnamese: false, isGoogle: true },
    { name: "Readex Pro", category: "sans-serif", vietnamese: true, isGoogle: true },

    // Serif
    { name: "Playfair Display", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Merriweather", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Lora", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Noto Serif", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Roboto Slab", category: "serif", vietnamese: true, isGoogle: true },
    { name: "EB Garamond", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Crimson Pro", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Libre Baskerville", category: "serif", vietnamese: false, isGoogle: true },
    { name: "Bitter", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Fraunces", category: "serif", vietnamese: true, isGoogle: true },
    { name: "Instrument Serif", category: "serif", vietnamese: false, isGoogle: true },
    { name: "Cormorant Garamond", category: "serif", vietnamese: true, isGoogle: true },
    { name: "PT Serif", category: "serif", vietnamese: false, isGoogle: true },
    { name: "Spectral", category: "serif", vietnamese: true, isGoogle: true },

    // Display & Handwriting
    { name: "Oswald", category: "display", vietnamese: true, isGoogle: true },
    { name: "Bebas Neue", category: "display", vietnamese: false, isGoogle: true },
    { name: "Syne", category: "display", vietnamese: false, isGoogle: true },
    { name: "Comfortaa", category: "display", vietnamese: true, isGoogle: true },
    { name: "Righteous", category: "display", vietnamese: false, isGoogle: true },
    { name: "Dancing Script", category: "display", vietnamese: true, isGoogle: true },
    { name: "Pacifico", category: "display", vietnamese: true, isGoogle: true },
    { name: "Caveat", category: "display", vietnamese: false, isGoogle: true },
    { name: "Patrick Hand", category: "display", vietnamese: true, isGoogle: true },

    // Monospace
    { name: "JetBrains Mono", category: "monospace", vietnamese: true, isGoogle: true },
    { name: "Fira Code", category: "monospace", vietnamese: false, isGoogle: true },
    { name: "Source Code Pro", category: "monospace", vietnamese: true, isGoogle: true },
    { name: "IBM Plex Mono", category: "monospace", vietnamese: true, isGoogle: true },
    { name: "Roboto Mono", category: "monospace", vietnamese: true, isGoogle: true },
    { name: "Space Mono", category: "monospace", vietnamese: true, isGoogle: true },
    { name: "Inconsolata", category: "monospace", vietnamese: true, isGoogle: true },

    // System & Generic
    { name: "Georgia", category: "system", vietnamese: true, isGoogle: false },
    { name: "system-ui", category: "system", vietnamese: true, isGoogle: false },
    { name: "sans-serif", category: "system", vietnamese: true, isGoogle: false },
    { name: "serif", category: "system", vietnamese: true, isGoogle: false },
    { name: "monospace", category: "system", vietnamese: true, isGoogle: false },
];

export function extractProjectFonts(docHtml: string): string[] {
    if (!docHtml) return [];
    const seen = new Set<string>();
    const result: string[] = [];

    const addName = (raw: string) => {
        const clean = raw.replace(/["']/g, "").trim();
        if (!clean || clean.startsWith("var(") || GENERIC_CSS_KEYWORDS.has(clean.toLowerCase())) return;
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        result.push(clean);
    };

    for (const m of docHtml.matchAll(/--font-[a-z0-9-]+\s*:\s*([^;}\n]+)/gi)) {
        const first = m[1].split(",")[0] ?? "";
        addName(first);
    }

    for (const m of docHtml.matchAll(/https:\/\/fonts\.googleapis\.com\/css2\?([^"'>\s]+)/gi)) {
        const params = m[1];
        for (const famMatch of params.matchAll(/family=([^&:]+)/gi)) {
            try {
                const decoded = decodeURIComponent(famMatch[1].replace(/\+/g, " "));
                addName(decoded);
            } catch {
                addName(famMatch[1].replace(/\+/g, " "));
            }
        }
    }

    return result;
}

export function formatFontFamilyCss(fontName: string): string {
    const trimmed = fontName.trim();
    if (!trimmed) return "";
    const lower = trimmed.toLowerCase();
    if (GENERIC_CSS_KEYWORDS.has(lower)) return lower;
    const matched = FONT_CATALOG.find((f) => f.name.toLowerCase() === lower);
    if (matched?.category === "serif" || lower === "georgia") return `'${trimmed}', serif`;
    if (matched?.category === "monospace") return `'${trimmed}', monospace`;
    return `'${trimmed}', sans-serif`;
}

export function buildGoogleFontUrl(fontName: string): string | null {
    const trimmed = fontName.trim();
    if (!trimmed) return null;
    if (SYSTEM_FONT_NAMES.has(trimmed.toLowerCase())) return null;
    const encoded = encodeURIComponent(trimmed).replace(/%20/g, "+");
    return `https://fonts.googleapis.com/css2?family=${encoded}:wght@400;500;600;700&display=swap`;
}

const loadedDocumentFonts = new Set<string>();

export function ensureDocumentFontsLoaded(fontNames: string[]): void {
    if (typeof document === "undefined" || !document.head) return;
    const missing: string[] = [];
    for (const name of fontNames) {
        const trimmed = name.trim();
        if (!trimmed || SYSTEM_FONT_NAMES.has(trimmed.toLowerCase())) continue;
        const key = trimmed.toLowerCase();
        if (loadedDocumentFonts.has(key)) continue;
        loadedDocumentFonts.add(key);
        missing.push(trimmed);
    }
    if (!missing.length) return;

    const BATCH_SIZE = 12;
    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
        const batch = missing.slice(i, i + BATCH_SIZE);
        const query = batch
            .map((name) => `family=${encodeURIComponent(name).replace(/%20/g, "+")}:wght@400;500;600;700`)
            .join("&");
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = `https://fonts.googleapis.com/css2?${query}&display=swap`;
        link.setAttribute("data-vi-font-batch", "1");
        document.head.appendChild(link);
    }
}
