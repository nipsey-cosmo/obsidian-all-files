import type { App } from "obsidian";

/**
 * Obsidian drops every path with a segment starting with "." while it indexes
 * the vault, by sending it to the adapter's reconcileDeletion. We intercept that
 * call and index the path instead, the same technique used by the community
 * "Show Hidden Files" plugins. These are private adapter methods, so the feature
 * switches itself off when any of them is missing (for example on mobile).
 */

type Reconcile = (realPath: string, path: string) => Promise<void>;

interface InternalAdapter {
	reconcileDeletion?: Reconcile;
	reconcileFileInternal?: Reconcile;
	listRecursive?(path: string): Promise<void>;
	getRealPath?(path: string): string;
	getFullPath?(path: string): string;
	_exists?(fullPath: string, path: string): Promise<boolean>;
}

export class HiddenFiles {
	private original: Reconcile | null = null;
	private hadOwnMethod = false;
	private shown = new Set<string>();

	constructor(
		private app: App,
		/** Lower-case path segments that stay hidden, e.g. ".git". */
		private excluded: () => Set<string>,
	) {}

	private get adapter(): InternalAdapter {
		return this.app.vault.adapter as unknown as InternalAdapter;
	}

	get supported(): boolean {
		const a = this.adapter;
		return !!(a.reconcileDeletion && a.reconcileFileInternal && a.listRecursive && a.getRealPath && a.getFullPath && a._exists);
	}

	get enabled(): boolean {
		return this.original !== null;
	}

	private wanted(path: string): boolean {
		const segments = path.split("/");
		if (!segments.some((s) => s.startsWith("."))) return false;
		const excluded = this.excluded();
		const configDir = this.app.vault.configDir;
		return !segments.some((s) => s === configDir || excluded.has(s.toLowerCase()));
	}

	async enable(): Promise<boolean> {
		if (this.original) return true;
		if (!this.supported) return false;
		const a = this.adapter;
		this.hadOwnMethod = Object.prototype.hasOwnProperty.call(a, "reconcileDeletion");
		const original = a.reconcileDeletion!;
		this.original = original;
		a.reconcileDeletion = async (realPath: string, path: string) => {
			if (this.original && this.wanted(path)) {
				try {
					if (await a._exists!(a.getFullPath!(path), path)) {
						this.shown.add(path);
						await a.reconcileFileInternal!.call(a, a.getRealPath!(path), path);
						return;
					}
				} catch (err) {
					console.warn(`[all-files] could not show ${path}`, err);
				}
				this.shown.delete(path);
			}
			return original.call(a, realPath, path);
		};
		await a.listRecursive!.call(a, ""); // rescan, so existing dotfiles get indexed
		return true;
	}

	async disable(): Promise<void> {
		const original = this.original;
		if (!original) return;
		const a = this.adapter;
		if (this.hadOwnMethod) a.reconcileDeletion = original;
		else delete a.reconcileDeletion;
		this.original = null;
		// Remove what we revealed from the vault index (files stay on disk).
		const paths = [...this.shown].sort((x, y) => y.length - x.length);
		this.shown.clear();
		for (const path of paths) {
			try {
				await original.call(a, a.getRealPath!(path), path);
			} catch {
				// already gone
			}
		}
	}

	/** Re-apply after the exclusion list changes. */
	async refresh(): Promise<void> {
		if (!this.original) return;
		await this.disable();
		await this.enable();
	}
}
