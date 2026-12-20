import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build, defineConfig, type Plugin } from "vite";
import { checkPubStylesheet, pickPubStylesheet } from "./build/pub-frame.ts";
import { serviceWorker } from "./build/service-worker.ts";
import { diffBuildPruning } from "./diff-build.ts";

// With useWasm disabled, pdf.js imports its JS decoders for CCITT, JBIG2 and JPEG 2000
// scans from a runtime URL. Resolve the pinned worker's import to the local modules so
// the IIFE contains them and the opaque frame can decode without making a request.
function bundlePdfDecoders(): Plugin {
  return {
    name: "pdf-frame-image-decoders",
    transform(source, id) {
      if (!id.endsWith("/pdfjs-dist/legacy/build/pdf.worker.mjs")) return;
      const loader =
        /import\(\s*\/\*webpackIgnore: true\*\/\s*\/\*@vite-ignore\*\/\s*`\$\{WasmImage\.#wasmUrl\}\$\{this\._noWasmFilename\}`\)/;
      if (!loader.test(source)) throw new Error("Check the PDF worker's JavaScript image decoders.");
      return source.replace(
        loader,
        `(this._noWasmFilename === "jbig2_nowasm_fallback.js"
        ? import("pdfjs-dist/wasm/jbig2_nowasm_fallback.js")
        : import("pdfjs-dist/wasm/openjpeg_nowasm_fallback.js"))`,
      );
    },
  };
}

// A sandbox with an opaque origin cannot fetch ESM without CORS permission.
// Bundle this HTML entry's script as one classic asset so the exact frame CSP
// works without widening any response headers or sharing app-origin modules.
function classicFrame(name: "mermaid" | "pdf", globalName: string): Plugin {
  const entry = `${name}-frame`;
  let asset: string;
  return {
    name: entry,
    apply: "build",
    async buildStart() {
      const result = await build({
        configFile: false,
        root: fileURLToPath(new URL(".", import.meta.url)),
        logLevel: "silent",
        plugins: name === "pdf" ? [bundlePdfDecoders()] : [],
        build: {
          write: false,
          minify: true,
          lib: {
            entry: fileURLToPath(new URL(`./${entry}.ts`, import.meta.url)),
            name: globalName,
            formats: ["iife"],
          },
          rolldownOptions: { output: { codeSplitting: false } },
        },
      });
      const output = Array.isArray(result) ? result[0] : result;
      if (!output || !("output" in output)) throw new Error(`The ${entry} bundle was not generated.`);
      const chunk = output.output.find((file) => file.type === "chunk" && file.isEntry);
      if (chunk?.type !== "chunk") throw new Error(`The ${entry} entry was not generated.`);
      let code = chunk.code;
      if (name === "pdf") {
        const source = readFileSync(new URL("./node_modules/pdfjs-dist/legacy/build/pdf.mjs", import.meta.url), "utf8");
        const notice = source.match(/^\/\*\*[\s\S]+?@licend[\s\S]+?\*\//)?.[0];
        if (!notice) throw new Error("Missing pdf.js licence notice.");
        const notices = [
          "cmaps/LICENSE",
          "wasm/LICENSE_PDFJS_JBIG2",
          "wasm/LICENSE_JBIG2",
          "wasm/LICENSE_PDFJS_OPENJPEG",
          "wasm/LICENSE_OPENJPEG",
        ]
          .map((file) => readFileSync(new URL(`./node_modules/pdfjs-dist/${file}`, import.meta.url), "utf8"))
          .join("\n")
          .replace(/^/gm, "// ");
        code = `${notice}\n${notices}\n${code}`;
      }
      asset = this.emitFile({ type: "asset", name: `${entry}.js`, source: code });
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const html = bundle[`${entry}.html`];
        if (html?.type !== "asset") throw new Error(`The ${entry} page was not generated.`);
        html.source = String(html.source).replace(
          "<!--frame-script-->",
          `<script src="/${this.getFileName(asset)}"></script>`,
        );
      },
    },
  };
}

function pubFrame(): Plugin {
  return {
    name: "pub-frame",
    apply: "build",
    async buildStart() {
      const result = await build({
        configFile: false,
        root: fileURLToPath(new URL(".", import.meta.url)),
        publicDir: false,
        logLevel: "silent",
        build: {
          write: false,
          minify: true,
          cssMinify: true,
          assetsInlineLimit: () => true,
          rolldownOptions: { input: fileURLToPath(new URL("./pub-frame.css", import.meta.url)) },
        },
      });
      const output = Array.isArray(result) ? result[0] : result;
      if (!output || !("output" in output)) throw new Error("The pub stylesheet was not generated.");
      const css = pickPubStylesheet(output.output);
      checkPubStylesheet(css);
      this.emitFile({ type: "asset", fileName: "pub-frame.css", source: css });
    },
  };
}

const recensePackage: { version: string } = JSON.parse(
  readFileSync(fileURLToPath(new URL("../recense/package.json", import.meta.url)), "utf8"),
);

export default defineConfig({
  define: { __RECENSE_VERSION__: JSON.stringify(recensePackage.version) },
  plugins: [
    react(),
    tailwindcss(),
    classicFrame("mermaid", "RecenseMermaidFrame"),
    classicFrame("pdf", "RecensePdfFrame"),
    pubFrame(),
    diffBuildPruning(),
    serviceWorker(),
  ],
  worker: { format: "es", plugins: () => [diffBuildPruning(true)] },
  build: {
    manifest: true,
    rolldownOptions: {
      output: {
        // Keep the initial library modules together, including the side effects
        // that migrate storage and configure validation before stores and schemas load.
        // Group the UI shared by App and lazy panes instead of splitting it into a
        // new set of small chunks for each combination of Questions, Diff and Items.
        codeSplitting: {
          groups: [
            { name: "boot", test: /[\\/]lib[\\/](?:legacy-storage|browser-validation)-boot\.ts$/ },
            { name: "startup", tags: ["$initial"], minShareCount: 2 },
            { name: "shared", test: /[\\/]apps[\\/]web[\\/]src[\\/]/, minShareCount: 2 },
          ],
        },
      },
      input: {
        app: fileURLToPath(new URL("./index.html", import.meta.url)),
        pdf: fileURLToPath(new URL("./pdf-frame.html", import.meta.url)),
        mermaid: fileURLToPath(new URL("./mermaid-frame.html", import.meta.url)),
      },
    },
  },
});
