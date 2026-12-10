import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import IconsResolver from "unplugin-icons/resolver";
import Icons from "unplugin-icons/vite";
import Components from "unplugin-vue-components/vite";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, "..", "");
  const port = Number(env.FRONTEND_PORT);
  if (!Number.isInteger(port) || port <= 0) throw new Error("FRONTEND_PORT is required");
  return {
    envDir: "..",
    // Served under /designer/ by the platform gateway.
    base: env.VITE_BASE || "/designer/",
    plugins: [
      react(),
      tailwindcss(),
      Icons({ compiler: "vue3" }),
      Components({ resolvers: [IconsResolver({ prefix: "icon" })] }),
      {
        name: "open-pencil-markdown-source",
        enforce: "pre",
        load(id) {
          if (!id.endsWith(".md")) return null;
          return `export default ${JSON.stringify(readFileSync(id, "utf8"))};`;
        },
      },
      vue({ script: { fs: { fileExists: existsSync, readFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return undefined; } }, realpath: realpathSync } } }),
      {
        name: "open-pencil-published-worker-paths",
        enforce: "pre",
        transform(code, id) {
          if (!id.includes("@open-pencil/core/dist/")) return null;
          const fixed = code
            .replaceAll('"./export-worker.ts"', '"./export-worker.js"')
            .replaceAll('"./worker.ts"', '"./worker.js"');
          return fixed === code ? null : { code: fixed, map: null };
        },
      },
    ],
    resolve: {
      alias: {
        "@": resolve(fileURLToPath(new URL("./vendor/open-pencil/src", import.meta.url))),
        // @acemir/cssom's browser field points at a global script with no ESM
        // exports; OpenPencil imports its CommonJS module API (`parse`).
        "@acemir/cssom": fileURLToPath(new URL("./node_modules/@acemir/cssom/lib/index.js", import.meta.url)),
      },
    },
    // Studio, design canvas, project prototype, and local run log viewer.
    build: { rollupOptions: { input: { main: "index.html", canvas: "canvas.html", prototype: "prototype.html", logs: "logs.html" } } },
    server: {
      host: "127.0.0.1",
      port,
      proxy: {
        "/api": {
          target: "http://127.0.0.1:8282",
          changeOrigin: true,
        },
      },
    },
  };
});
