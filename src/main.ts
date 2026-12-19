import { App, Plugin, PluginSettingTab, Setting, SettingDefinitionRender, TAbstractFile, TFile } from "obsidian";
import { AnyFileView, VIEW_TYPE } from "./view";
import { HiddenFiles } from "./hidden";

interface Settings {
	showAllFiles: boolean;
	showHiddenFiles: boolean;
	/** Comma-separated dotfile/dotfolder names that stay hidden. */
	keepHidden: string;
	lineNumbers: boolean;
	wordWrap: boolean;
	/** Comma-separated extensions this plugin should never take over. */
	ignoredExtensions: string;
}

const DEFAULTS: Settings = {
	showAllFiles: true,
	showHiddenFiles: false,
	keepHidden: ".git, .trash, .Trash, .DS_Store, .venv, .cache, .npm-cache",
	lineNumbers: true,
	wordWrap: false,
	ignoredExtensions: "",
};

// Obsidian internals used here. They are not in the public API, so every use is guarded.
interface ViewRegistry {
	isExtensionRegistered?(ext: string): boolean;
	typeByExtension?: Record<string, string>;
}

/** Types Obsidian opens itself. Never taken over, whatever the registry says. */
const NATIVE = new Set([
	"md", "canvas", "base", "pdf",
	"png", "jpg", "jpeg", "gif", "bmp", "svg", "webp", "avif", "heic", "tif", "tiff", "ico",
	"mp3", "wav", "m4a", "ogg", "3gp", "flac", "aac", "opus", "webm",
	"mp4", "ogv", "mov", "mkv",
]);
interface VaultConfig {
	getConfig?(key: string): unknown;
	setConfig?(key: string, value: unknown): void;
}

export default class AllFilesPlugin extends Plugin {
	settings: Settings = { ...DEFAULTS };
	private claimed = new Set<string>();
	hidden = new HiddenFiles(this.app, () => splitList(this.settings.keepHidden));

	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE, (leaf) => new AnyFileView(leaf, this));

		this.app.workspace.onLayoutReady(async () => {
			this.applyShowAllFiles();
			for (const file of this.app.vault.getFiles()) this.claim(file.extension);
			this.releaseStuckTabs();
			if (this.settings.showHiddenFiles) await this.hidden.enable();
		});
		this.registerEvent(
			this.app.vault.on("create", (f) => f instanceof TFile && this.claim(f.extension)),
		);
		this.registerEvent(
			this.app.vault.on("rename", (f) => f instanceof TFile && this.claim(f.extension)),
		);

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file: TAbstractFile) => {
				if (!(file instanceof TFile)) return;
				menu.addItem((item) =>
					item
						.setTitle("Open as plain text")
						.setIcon("file-code")
						.onClick(() => this.openAsText(file)),
				);
			}),
		);

		this.addCommand({
			id: "open-as-plain-text",
			name: "Open current file as plain text",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) void this.openAsText(file, false);
				return true;
			},
		});

		this.addSettingTab(new AllFilesSettingTab(this.app, this));
	}

	onunload() {
		void this.hidden.disable();
	}

	async openAsText(file: TFile, newTab = true) {
		const leaf = this.app.workspace.getLeaf(newTab ? "tab" : false);
		await leaf.setViewState({ type: VIEW_TYPE, state: { file: file.path, forced: true }, active: true });
	}

	/** Whether our editor is the handler for this extension. */
	handles(ext: string): boolean {
		return this.claimed.has(ext) || this.claimed.has(ext.toLowerCase());
	}

	/**
	 * Tabs showing a note (or other native type) in our editor without the user
	 * asking for plain text go back to their normal view.
	 */
	private releaseStuckTabs() {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const vs = leaf.getViewState();
			const state = vs.state as { file?: string; forced?: boolean } | undefined;
			if (vs.type !== VIEW_TYPE || state?.forced || !state?.file) return;
			const file = this.app.vault.getAbstractFileByPath(state.file);
			if (file instanceof TFile && !this.handles(file.extension)) void leaf.openFile(file);
		});
	}

	/** Turn on Obsidian's own "Detect all file extensions" so nothing is filtered out. */
	applyShowAllFiles() {
		const vault = this.app.vault as unknown as VaultConfig;
		if (!vault.getConfig || !vault.setConfig) return;
		if (vault.getConfig("showUnsupportedFiles") !== this.settings.showAllFiles) {
			vault.setConfig("showUnsupportedFiles", this.settings.showAllFiles);
		}
	}

	private ignored(): Set<string> {
		return new Set([...splitList(this.settings.ignoredExtensions)].map((s) => s.replace(/^\./, "")));
	}

	/**
	 * Make our editor the handler for an extension, unless Obsidian or another
	 * plugin already handles it (markdown, images, PDFs, canvas, ...).
	 */
	private claim(ext: string) {
		for (const e of new Set([ext, ext.toLowerCase()])) {
			if (this.claimed.has(e) || NATIVE.has(e.toLowerCase()) || this.ignored().has(e.toLowerCase())) continue;
			const registry = (this.app as unknown as { viewRegistry?: ViewRegistry }).viewRegistry;
			if (!registry) continue; // can't tell what's taken: leave everything alone
			if (registry.isExtensionRegistered?.(e) || registry.typeByExtension?.[e]) continue;
			try {
				this.registerExtensions([e], VIEW_TYPE);
				this.claimed.add(e);
			} catch (err) {
				console.warn(`[all-files] could not register .${e}`, err);
			}
		}
	}

	refreshOpenViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof AnyFileView) leaf.view.applySettings();
		}
	}

	async loadSettings() {
		this.settings = { ...DEFAULTS, ...((await this.loadData()) as Partial<Settings> | null) };
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

function splitList(value: string): Set<string> {
	return new Set(
		value
			.split(",")
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean),
	);
}

class AllFilesSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: AllFilesPlugin) {
		super(app, plugin);
	}

	/** Obsidian 1.13+ renders and searches these itself. */
	getSettingDefinitions(): SettingDefinitionRender[] {
		const s = this.plugin.settings;
		const hiddenSupported = this.plugin.hidden.supported;
		return [
			{
				name: "Show all files in the file explorer",
				desc: "Turns on Obsidian's \"Detect all file extensions\" option.",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(s.showAllFiles).onChange(async (v) => {
							s.showAllFiles = v;
							await this.plugin.saveSettings();
							this.plugin.applyShowAllFiles();
						}),
					);
				},
			},
			{
				name: "Show hidden files",
				desc: hiddenSupported
					? "Off by default. Show files and folders whose names start with a dot, such as .gitignore or .env. Anything in them becomes visible to every plugin in this vault, including sync."
					: "Not available on this device.",
				render: (setting) => {
					setting
						.addToggle((t) =>
							t.setValue(s.showHiddenFiles).onChange(async (v) => {
								s.showHiddenFiles = v;
								await this.plugin.saveSettings();
								if (v) await this.plugin.hidden.enable();
								else await this.plugin.hidden.disable();
							}),
						)
						.setDisabled(!hiddenSupported);
				},
			},
			{
				name: "Keep these hidden",
				desc: `Comma-separated dotfile or dotfolder names to leave out, e.g. ".git". The vault's ${this.app.vault.configDir} folder is always left out.`,
				render: (setting) => {
					setting
						.addText((t) =>
							t.setValue(s.keepHidden).onChange(async (v) => {
								s.keepHidden = v;
								await this.plugin.saveSettings();
							}),
						)
						.addButton((b) =>
							b.setButtonText("Apply").onClick(async () => {
								await this.plugin.hidden.refresh();
							}),
						);
				},
			},
			{
				name: "Line numbers",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(s.lineNumbers).onChange(async (v) => {
							s.lineNumbers = v;
							await this.plugin.saveSettings();
							this.plugin.refreshOpenViews();
						}),
					);
				},
			},
			{
				name: "Wrap long lines",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(s.wordWrap).onChange(async (v) => {
							s.wordWrap = v;
							await this.plugin.saveSettings();
							this.plugin.refreshOpenViews();
						}),
					);
				},
			},
			{
				name: "Extensions to leave alone",
				desc: "Comma-separated, e.g. \"zip, dmg\". These keep opening in your default app. Reload Obsidian after changing.",
				render: (setting) => {
					setting.addText((t) =>
						t.setPlaceholder("zip, dmg").setValue(s.ignoredExtensions).onChange(async (v) => {
							s.ignoredExtensions = v;
							await this.plugin.saveSettings();
						}),
					);
				},
			},
		];
	}

	/** Fallback for Obsidian before 1.13, which ignores getSettingDefinitions(). */
	display() {
		this.containerEl.empty();
		for (const { name, desc, render } of this.getSettingDefinitions()) {
			const setting = new Setting(this.containerEl).setName(name);
			if (desc) setting.setDesc(desc);
			// Our render callbacks ignore the group argument, which older versions don't have.
			(render as (setting: Setting) => void)(setting);
		}
	}
}
