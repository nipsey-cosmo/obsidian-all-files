import { loadPrism } from "obsidian";
import { Extension, RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

/**
 * Syntax highlighting uses the Prism build that ships inside Obsidian
 * (the same one that colours code blocks in reading view), so the plugin
 * bundles no grammars of its own.
 */

const BY_EXTENSION: Record<string, string> = {
	js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
	ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx",
	json: "json", jsonc: "json", json5: "json", webmanifest: "json", map: "json", ipynb: "json",
	py: "python", pyw: "python", pyi: "python",
	yml: "yaml", yaml: "yaml", toml: "toml",
	sh: "bash", bash: "bash", zsh: "bash", fish: "bash", ksh: "bash", command: "bash", envrc: "bash",
	zshrc: "bash", bashrc: "bash", profile: "bash", zprofile: "bash",
	css: "css", scss: "scss", sass: "sass", less: "less",
	html: "html", htm: "html", xhtml: "html", vue: "html", svelte: "html",
	xml: "xml", svg: "xml", plist: "xml", xsd: "xml", xsl: "xml", rss: "xml", atom: "xml",
	sql: "sql", graphql: "graphql", gql: "graphql",
	rs: "rust", go: "go", zig: "zig",
	c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp",
	java: "java", cs: "csharp", scala: "scala", kt: "kotlin", kts: "kotlin",
	m: "objectivec", mm: "objectivec", dart: "dart", swift: "swift",
	rb: "ruby", rake: "ruby", gemspec: "ruby",
	php: "php", lua: "lua", pl: "perl", pm: "perl", r: "r", jl: "julia",
	ex: "elixir", exs: "elixir", erl: "erlang", hs: "haskell", clj: "clojure",
	ps1: "powershell", psm1: "powershell", psd1: "powershell", bat: "batch", cmd: "batch",
	ini: "ini", cfg: "ini", conf: "ini", editorconfig: "ini", properties: "properties", env: "bash",
	diff: "diff", patch: "diff",
	dockerfile: "docker", tf: "hcl", hcl: "hcl", nix: "nix",
	gitignore: "ignore", npmignore: "ignore", dockerignore: "ignore", gitattributes: "ignore",
	csv: "csv", tsv: "csv", log: "log", tex: "latex", proto: "protobuf",
};

const BY_NAME: Record<string, string> = {
	dockerfile: "docker", containerfile: "docker",
	makefile: "makefile", gnumakefile: "makefile",
	gemfile: "ruby", rakefile: "ruby", podfile: "ruby", brewfile: "ruby",
	"cmakelists.txt": "cmake",
	".gitignore": "ignore", ".npmignore": "ignore", ".dockerignore": "ignore", ".gitattributes": "ignore",
	".zshrc": "bash", ".bashrc": "bash", ".profile": "bash", ".zprofile": "bash", ".envrc": "bash",
	".editorconfig": "ini", ".npmrc": "ini",
};

export function prismLanguageFor(fileName: string, extension: string): string | null {
	const name = fileName.toLowerCase();
	return BY_NAME[name] ?? BY_EXTENSION[extension.toLowerCase()] ?? (name.startsWith(".env") ? "bash" : null);
}

/** Skip highlighting past this size; the editor stays responsive. */
const MAX_HIGHLIGHT_CHARS = 1_000_000;

const refresh = StateEffect.define<null>();

interface PrismToken {
	type: string;
	alias?: string | string[];
	content: string | PrismToken | (string | PrismToken)[];
}

/** The parts of Prism used here. Obsidian types loadPrism() as Promise<any>. */
interface Prism {
	languages: Record<string, unknown>;
	tokenize(text: string, grammar: unknown): (string | PrismToken)[];
}
let prismPromise: Promise<Prism> | null = null;
const getPrism = () => (prismPromise ??= loadPrism() as Promise<Prism>);

/** Flatten Prism's nested token tree into non-overlapping, ordered marks. */
function addTokens(
	stream: string | PrismToken | (string | PrismToken)[],
	pos: number,
	classes: string[],
	out: RangeSetBuilder<Decoration>,
): number {
	if (typeof stream === "string") {
		if (classes.length && stream.length) {
			out.add(pos, pos + stream.length, Decoration.mark({ class: "token " + classes.join(" ") }));
		}
		return pos + stream.length;
	}
	if (Array.isArray(stream)) {
		for (const part of stream) pos = addTokens(part, pos, classes, out);
		return pos;
	}
	const alias = stream.alias ? (Array.isArray(stream.alias) ? stream.alias : [stream.alias]) : [];
	return addTokens(stream.content, pos, [...classes, stream.type, ...alias], out);
}

export function prismHighlighting(language: string): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet = Decoration.none;
			private timer = 0;
			private dead = false;

			constructor(private view: EditorView) {
				this.schedule(0);
			}

			update(u: ViewUpdate) {
				if (u.docChanged) {
					this.decorations = this.decorations.map(u.changes);
					this.schedule(150);
				}
			}

			private schedule(ms: number) {
				window.clearTimeout(this.timer);
				this.timer = window.setTimeout(() => void this.run(), ms);
			}

			private async run() {
				const prism = await getPrism();
				const grammar = prism.languages[language];
				if (this.dead || !grammar) return;
				const doc = this.view.state.doc;
				if (doc.length > MAX_HIGHLIGHT_CHARS) return;
				const builder = new RangeSetBuilder<Decoration>();
				addTokens(prism.tokenize(doc.toString(), grammar), 0, [], builder);
				if (this.dead || this.view.state.doc !== doc) return; // a newer run is queued
				this.decorations = builder.finish();
				this.view.dispatch({ effects: refresh.of(null) });
			}

			destroy() {
				this.dead = true;
				window.clearTimeout(this.timer);
			}
		},
		{ decorations: (v) => v.decorations },
	);
}
