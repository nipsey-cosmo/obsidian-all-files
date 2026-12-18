import { FileView, TFile, ViewStateResult, WorkspaceLeaf, debounce } from "obsidian";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from "@codemirror/view";
import { Compartment, EditorState, Extension } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { prismHighlighting, prismLanguageFor } from "./languages";
import { TABLE_EXTENSIONS, renderTable } from "./table";
import type AllFilesPlugin from "./main";

export const VIEW_TYPE = "all-files-editor";

/** Files bigger than this ask before loading into the editor. */
const LARGE_FILE_BYTES = 5 * 1024 * 1024;
/** How much of a binary file the hex view shows. */
const HEX_PREVIEW_BYTES = 64 * 1024;

interface Decoded {
	text: string;
	bom: boolean;
	crlf: boolean;
}

/** Returns null when the bytes look binary. */
function decode(bytes: Uint8Array): Decoded | null {
	const head = bytes.subarray(0, 8192);
	if (head.includes(0)) return null;
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return null;
	}
	const bom = text.charCodeAt(0) === 0xfeff;
	if (bom) text = text.slice(1);
	return { text, bom, crlf: text.includes("\r\n") };
}

function forceDecode(bytes: Uint8Array): Decoded {
	let text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes);
	const bom = text.charCodeAt(0) === 0xfeff;
	if (bom) text = text.slice(1);
	return { text, bom, crlf: text.includes("\r\n") };
}

function formatSize(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function hexDump(bytes: Uint8Array): string {
	const lines: string[] = [];
	for (let off = 0; off < bytes.length; off += 16) {
		const row = bytes.subarray(off, off + 16);
		const hex = Array.from(row, (b) => b.toString(16).padStart(2, "0")).join(" ");
		const ascii = Array.from(row, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
		lines.push(`${off.toString(16).padStart(8, "0")}  ${hex.padEnd(47, " ")}  ${ascii}`);
	}
	return lines.join("\n");
}

export class AnyFileView extends FileView {
	navigation = true;
	private editor: EditorView | null = null;
	private format: Decoded = { text: "", bom: false, crlf: false };
	/** The exact string last written to (or read from) disk. */
	private lastSaved = "";
	/** The file the open editor belongs to. */
	private editorFile: TFile | null = null;
	private dirty = false;
	/** CSV/TSV files open as a table until switched to text. */
	private mode: "table" | "text" = "table";
	private wrap = new Compartment();
	private gutter = new Compartment();
	private saveSoon = debounce(() => void this.flush(), 400, true);

	constructor(leaf: WorkspaceLeaf, private plugin: AllFilesPlugin) {
		super(leaf);
	}

	getViewType() {
		return VIEW_TYPE;
	}

	getIcon() {
		return "file-code";
	}

	getDisplayText() {
		return this.file ? this.file.name : "No file";
	}

	/**
	 * Obsidian asks this when you click another file while this tab is active.
	 * Only accept types we handle, so notes, images, PDFs etc. switch back to
	 * their normal view.
	 */
	canAcceptExtension(extension: string) {
		return this.plugin.handles(extension);
	}

	/** True when the user chose "Open as plain text" for a type Obsidian handles itself. */
	private forced = false;

	getState(): Record<string, unknown> {
		const state = super.getState();
		if (this.forced) state.forced = true;
		return state;
	}

	async setState(state: unknown, result: ViewStateResult) {
		this.forced = !!(state as { forced?: boolean } | null)?.forced;
		await super.setState(state, result);
	}

	async onOpen() {
		this.contentEl.addClass("all-files-view");
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (!(file instanceof TFile) || file !== this.file) return;
				if (this.editorFile === file) void this.reloadIfChangedOnDisk(file);
				else if (this.isTableFile(file) && this.mode === "table") void this.show(file, false);
			}),
		);
	}

	async onLoadFile(file: TFile) {
		this.mode = "table";
		await this.show(file, false);
	}

	async onUnloadFile(_file: TFile) {
		await this.flush();
		this.teardown();
	}

	async onClose() {
		await this.flush();
		this.teardown();
	}

	/** Re-apply settings (wrap, line numbers) to the open editor. */
	applySettings() {
		this.editor?.dispatch({
			effects: [
				this.wrap.reconfigure(this.plugin.settings.wordWrap ? EditorView.lineWrapping : []),
				this.gutter.reconfigure(this.plugin.settings.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : []),
			],
		});
	}

	private teardown() {
		this.editor?.destroy();
		this.editor = null;
		this.editorFile = null;
		this.dirty = false;
		this.contentEl.empty();
	}

	private async show(file: TFile, forceText: boolean) {
		this.teardown();
		if (file.stat.size > LARGE_FILE_BYTES && !forceText) {
			this.renderNotice(file, `This file is ${formatSize(file.stat.size)}. Large files can make Obsidian slow.`, "Open anyway");
			return;
		}
		const bytes = new Uint8Array(await this.app.vault.readBinary(file));
		if (this.file !== file) return; // switched away while reading
		const decoded = forceText ? forceDecode(bytes) : decode(bytes);
		if (!decoded) return this.renderBinary(file, bytes);
		if (this.isTableFile(file)) this.renderModeBar(file);
		if (this.isTableFile(file) && this.mode === "table") renderTable(this.contentEl, decoded.text, file.extension);
		else this.renderEditor(file, decoded);
	}

	private isTableFile(file: TFile) {
		return TABLE_EXTENSIONS.has(file.extension.toLowerCase());
	}

	private renderModeBar(file: TFile) {
		const bar = this.contentEl.createDiv({ cls: "all-files-bar" });
		bar.createSpan({ text: this.mode === "table" ? "Table view · read-only" : "Text view · editable" });
		const btn = bar.createEl("button", { text: this.mode === "table" ? "Edit as text" : "View as table" });
		btn.onclick = async () => {
			await this.flush();
			this.mode = this.mode === "table" ? "text" : "table";
			await this.show(file, false);
		};
	}

	private renderNotice(file: TFile, message: string, action: string) {
		const box = this.contentEl.createDiv({ cls: "all-files-notice" });
		box.createEl("p", { text: message });
		const btn = box.createEl("button", { text: action, cls: "mod-cta" });
		btn.onclick = () => void this.show(file, true);
	}

	private renderBinary(file: TFile, bytes: Uint8Array) {
		const bar = this.contentEl.createDiv({ cls: "all-files-bar" });
		bar.createSpan({ text: `Binary file · ${formatSize(bytes.length)} · read-only hex view` });
		const btn = bar.createEl("button", { text: "Edit as text anyway" });
		btn.title = "Bytes that are not valid UTF-8 will be replaced when you save.";
		btn.onclick = () => void this.show(file, true);
		const shown = bytes.subarray(0, HEX_PREVIEW_BYTES);
		const pre = this.contentEl.createEl("pre", { cls: "all-files-hex" });
		pre.setText(hexDump(shown));
		if (bytes.length > shown.length) {
			this.contentEl.createDiv({
				cls: "all-files-bar",
				text: `Showing the first ${formatSize(shown.length)} of ${formatSize(bytes.length)}.`,
			});
		}
	}

	private renderEditor(file: TFile, decoded: Decoded) {
		this.format = decoded;
		this.editorFile = file;
		const lang = prismLanguageFor(file.name, file.extension);
		const extensions: Extension[] = [
			this.gutter.of(this.plugin.settings.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : []),
			this.wrap.of(this.plugin.settings.wordWrap ? EditorView.lineWrapping : []),
			highlightActiveLine(),
			drawSelection(),
			history(),
			bracketMatching(),
			indentOnInput(),
			highlightSelectionMatches(),
			lang ? prismHighlighting(lang) : [],
			decoded.crlf ? EditorState.lineSeparator.of("\r\n") : [],
			keymap.of([
				{ key: "Mod-s", run: () => (void this.flush(), true) },
				indentWithTab,
				...defaultKeymap,
				...historyKeymap,
				...searchKeymap,
			]),
			EditorView.updateListener.of((update) => {
				if (update.docChanged) {
					this.dirty = true;
					this.saveSoon();
				}
			}),
		];
		const host = this.contentEl.createDiv({ cls: "all-files-editor" });
		this.editor = new EditorView({
			parent: host,
			state: EditorState.create({ doc: decoded.text, extensions }),
		});
		this.lastSaved = this.serialize();
	}

	private serialize(): string {
		if (!this.editor) return "";
		const body = this.editor.state.sliceDoc();
		return this.format.bom ? "\uFEFF" + body : body;
	}

	/** Write pending edits to disk now. */
	async flush() {
		this.saveSoon.cancel();
		const file = this.editorFile;
		if (!this.editor || !file || !this.dirty) return;
		this.dirty = false;
		const text = this.serialize();
		if (text === this.lastSaved) return;
		this.lastSaved = text;
		await this.app.vault.modify(file, text);
	}

	private async reloadIfChangedOnDisk(file: TFile) {
		if (!this.editor || this.dirty) return;
		const decoded = decode(new Uint8Array(await this.app.vault.readBinary(file)));
		if (!decoded || !this.editor || file !== this.editorFile) return;
		const onDisk = (decoded.bom ? "\uFEFF" : "") + decoded.text;
		if (onDisk === this.lastSaved) return; // our own write
		const view = this.editor;
		const head = Math.min(view.state.selection.main.head, decoded.text.length);
		this.lastSaved = onDisk;
		this.format = decoded;
		view.dispatch({
			changes: { from: 0, to: view.state.doc.length, insert: decoded.text },
			selection: { anchor: head },
		});
		this.dirty = false;
		this.saveSoon.cancel();
	}
}
