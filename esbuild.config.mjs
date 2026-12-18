import esbuild from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { builtinModules } from "node:module";

// Build straight into the vault's plugin folder.
const outdir = "../../vault/.obsidian/plugins/all-files";
const prod = process.argv[2] === "production";

mkdirSync(outdir, { recursive: true });
const copyStatic = () => {
	copyFileSync("manifest.json", `${outdir}/manifest.json`);
	copyFileSync("styles.css", `${outdir}/styles.css`);
};

const ctx = await esbuild.context({
	entryPoints: ["src/main.ts"],
	bundle: true,
	// Obsidian supplies these at runtime; bundling our own copies would break CodeMirror.
	external: [
		"obsidian", "electron",
		"@codemirror/autocomplete", "@codemirror/collab", "@codemirror/commands",
		"@codemirror/language", "@codemirror/lint", "@codemirror/search",
		"@codemirror/state", "@codemirror/view",
		"@lezer/common", "@lezer/highlight", "@lezer/lr",
		...builtinModules,
	],
	format: "cjs",
	target: "es2020",
	logLevel: "info",
	sourcemap: prod ? false : "inline",
	minify: prod,
	treeShaking: true,
	outfile: `${outdir}/main.js`,
	plugins: [{ name: "copy-static", setup: (b) => b.onEnd(copyStatic) }],
});

if (prod) {
	await ctx.rebuild();
	await ctx.dispose();
} else {
	await ctx.watch();
}
