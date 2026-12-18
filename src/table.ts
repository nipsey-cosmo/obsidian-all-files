/** Rows shown before the table stops rendering (the rest stay editable as text). */
const MAX_ROWS = 5000;

export const TABLE_EXTENSIONS = new Set(["csv", "tsv"]);

/** RFC 4180 parser: quoted fields, doubled quotes, line breaks inside quotes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i++;
				} else quoted = false;
			} else field += ch;
		} else if (ch === '"' && field === "") quoted = true;
		else if (ch === delimiter) {
			row.push(field);
			field = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else field += ch;
	}
	if (field !== "" || row.length) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}

function compare(a: string, b: string): number {
	const na = Number(a);
	const nb = Number(b);
	if (a.trim() !== "" && b.trim() !== "" && !isNaN(na) && !isNaN(nb)) return na - nb;
	return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function renderTable(parent: HTMLElement, text: string, extension: string) {
	const rows = parseDelimited(text, extension.toLowerCase() === "tsv" ? "\t" : ",");
	const wrap = parent.createDiv({ cls: "all-files-table-wrap" });
	if (!rows.length) {
		wrap.createDiv({ cls: "all-files-notice", text: "This file is empty." });
		return;
	}
	const [header, ...body] = rows;
	const width = Math.max(...rows.map((r) => r.length));
	let sortCol = -1;
	let ascending = true;

	const table = wrap.createEl("table", { cls: "all-files-table" });
	const headRow = table.createEl("thead").createEl("tr");
	const tbody = table.createEl("tbody");
	headRow.createEl("th", { cls: "all-files-rownum", text: "#" });
	for (let c = 0; c < width; c++) {
		const th = headRow.createEl("th", { text: header[c] ?? "" });
		th.title = "Click to sort";
		th.onclick = () => {
			ascending = sortCol === c ? !ascending : true;
			sortCol = c;
			headRow.querySelectorAll("th").forEach((el) => el.removeAttribute("data-sort"));
			th.setAttribute("data-sort", ascending ? "asc" : "desc");
			fill();
		};
	}

	const indexed = body.map((cells, i) => ({ cells, line: i + 1 }));
	const fill = () => {
		tbody.empty();
		const sorted =
			sortCol < 0
				? indexed
				: [...indexed].sort((x, y) => {
						const d = compare(x.cells[sortCol] ?? "", y.cells[sortCol] ?? "");
						return ascending ? d : -d;
					});
		for (const { cells, line } of sorted.slice(0, MAX_ROWS)) {
			const tr = tbody.createEl("tr");
			tr.createEl("td", { cls: "all-files-rownum", text: String(line) });
			for (let c = 0; c < width; c++) tr.createEl("td", { text: cells[c] ?? "" });
		}
	};
	fill();

	if (body.length > MAX_ROWS) {
		parent.createDiv({
			cls: "all-files-bar",
			text: `Showing ${MAX_ROWS.toLocaleString()} of ${body.length.toLocaleString()} rows. Switch to text to see them all.`,
		});
	}
}
