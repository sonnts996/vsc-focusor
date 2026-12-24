import type { DiffRow, Hunk } from '../compare/protocol';
import { element } from './dom.js';

export type Layout = 'inline' | 'split';

const COLUMNS: Record<Layout, string[]> = {
	inline: ['number', 'number', 'text'],
	split: ['number', 'text', 'number', 'text'],
};
const NO_NEWLINE = 'No newline at end of file';

// Rows in one table. Tables off screen are not laid out, so a long diff needs several
// Số dòng trong một bảng. Bảng ngoài màn hình không được layout, nên diff dài cần chia nhiều bảng
const PART_ROWS = 500;
// Long lines wrap into many, so they fill a table sooner / Dòng dài bị xuống dòng nhiều lần, nên làm đầy bảng sớm hơn
const PART_CHARS = 100_000;
// Rough number of characters before a line wraps / Con số ước chừng số ký tự trước khi một dòng bị xuống dòng
const WRAP_CHARS = 100;
// Time spent drawing in one frame, which leaves room for scrolling / Thời gian vẽ trong một khung hình, chừa chỗ cho việc cuộn
const FRAME_MS = 8;

/**
 * Draws hunks in one column (removed lines above added lines) or two (old left, new right).
 * The first rows are there right away; the rest of a long diff follows frame by frame.
 * Vẽ các hunk trên một cột (dòng xoá nằm trên dòng thêm) hoặc hai cột (cũ bên trái, mới bên phải).
 * Các dòng đầu có ngay; phần còn lại của diff dài được vẽ dần theo từng khung hình.
 */
export class DiffView {
	readonly root = element('div');
	private readonly rows: Generator<HTMLTableRowElement>;
	private done = false;
	/** Last line of the new file drawn so far. / Dòng cuối của file mới đã vẽ tới. */
	private lastLine = 0;

	constructor(hunks: Hunk[], private readonly layout: Layout, private readonly lineHeight: number) {
		this.rows = diffRows(hunks, layout);
		this.addPart();
		this.continueLater();
	}

	/**
	 * The row of a line of the new file, or the nearest one when the diff does not show that line.
	 * Draws up to there right away.
	 * Dòng trên bảng của một dòng trong file mới, hoặc dòng gần nhất khi diff không hiện dòng đó.
	 * Vẽ ngay tới chỗ đó.
	 */
	rowAt(line: number): HTMLElement | undefined {
		while (!this.done && this.lastLine < line) {
			this.addPart();
		}
		const rows = [...this.root.querySelectorAll<HTMLElement>('[data-line]')];
		return rows.find((row) => Number(row.dataset.line) >= line) ?? rows[rows.length - 1];
	}

	private continueLater(): void {
		if (this.done) {
			return;
		}
		requestAnimationFrame(() => {
			// Replaced by another layout or another run / Đã bị thay bởi kiểu hiển thị khác hoặc lần chạy khác
			if (!this.root.isConnected) {
				return;
			}
			const end = performance.now() + FRAME_MS;
			do {
				this.addPart();
			} while (!this.done && performance.now() < end);
			this.continueLater();
		});
	}

	private addPart(): void {
		const body = element('tbody');
		let chars = 0;
		while (body.childElementCount < PART_ROWS && chars < PART_CHARS && !this.done) {
			const { value, done } = this.rows.next();
			if (done) {
				this.done = true;
			} else {
				body.append(value);
				chars += value.textContent?.length ?? 0;
				this.lastLine = Number(value.dataset.line ?? this.lastLine);
			}
		}
		if (body.childElementCount === 0) {
			return;
		}
		const columns = element('colgroup');
		columns.append(...COLUMNS[this.layout].map((name) => element('col', name)));
		const table = element('table', `diff ${this.layout}`);
		table.append(columns, body);
		const part = element('div', 'part');
		// Guessed too low, every table would seem to be on screen / Đoán thấp quá thì bảng nào cũng như đang nằm trên màn hình
		const lines = Math.max(body.childElementCount, chars / WRAP_CHARS);
		part.style.containIntrinsicHeight = `auto ${lines * this.lineHeight}px`;
		part.append(table);
		this.root.append(part);
	}
}

function* diffRows(hunks: Hunk[], layout: Layout): Generator<HTMLTableRowElement> {
	for (const hunk of hunks) {
		const title = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.heading}`;
		yield wideRow('hunk', title, COLUMNS[layout].length);
		yield* (layout === 'split' ? splitRows : inlineRows)(hunk.rows);
	}
}

function* inlineRows(rows: DiffRow[]): Generator<HTMLTableRowElement> {
	for (const { kind, text, oldLine, newLine, noNewline } of rows) {
		const row = lineRow(kind, newLine);
		row.append(
			element('td', 'number', oldLine?.toString()),
			element('td', 'number', newLine?.toString()),
			element('td', 'text', text)
		);
		yield row;
		if (noNewline) {
			yield wideRow('no-newline', NO_NEWLINE, COLUMNS.inline.length);
		}
	}
}

function* splitRows(rows: DiffRow[]): Generator<HTMLTableRowElement> {
	for (let i = 0; i < rows.length;) {
		if (rows[i].kind === 'context') {
			yield* pairRows(rows[i], rows[i]);
			i++;
			continue;
		}
		// Removed lines sit next to the added lines that follow them / Dòng xoá nằm cạnh các dòng thêm ngay sau nó
		const removed: DiffRow[] = [];
		const added: DiffRow[] = [];
		while (rows[i]?.kind === 'delete') {
			removed.push(rows[i++]);
		}
		while (rows[i]?.kind === 'add') {
			added.push(rows[i++]);
		}
		for (let k = 0; k < Math.max(removed.length, added.length); k++) {
			yield* pairRows(removed[k], added[k]);
		}
	}
}

function* pairRows(left: DiffRow | undefined, right: DiffRow | undefined): Generator<HTMLTableRowElement> {
	const row = lineRow('', right?.newLine);
	row.append(...sideCells(left, left?.oldLine), ...sideCells(right, right?.newLine));
	yield row;
	if (left?.noNewline || right?.noNewline) {
		const note = element('tr', 'no-newline');
		for (const side of [left, right]) {
			note.append(element('td', 'number'), element('td', '', side?.noNewline ? NO_NEWLINE : ''));
		}
		yield note;
	}
}

function sideCells(side: DiffRow | undefined, line: number | undefined): HTMLElement[] {
	const kind = side?.kind ?? 'gap';
	return [element('td', `number ${kind}`, line?.toString()), element('td', `text ${kind}`, side?.text)];
}

/** `data-line` finds the same line again after the layout changes. / `data-line` để tìm lại đúng dòng sau khi đổi kiểu hiển thị. */
function lineRow(className: string, newLine: number | undefined): HTMLTableRowElement {
	const row = element('tr', className);
	if (newLine !== undefined) {
		row.dataset.line = String(newLine);
	}
	return row;
}

function wideRow(className: string, text: string, columns: number): HTMLTableRowElement {
	const row = element('tr', className);
	const cell = element('td', '', text);
	cell.colSpan = columns;
	row.append(cell);
	return row;
}
