import type { DiffRow, Hunk } from '../compare/protocol';
import { element } from './dom.js';

export type Layout = 'inline' | 'split';

const COLUMNS: Record<Layout, string[]> = {
	inline: ['number', 'number', 'text'],
	split: ['number', 'text', 'number', 'text'],
};
/** The cells that show the text of each row. / Các ô hiện chữ của từng dòng. */
type RowCells = Map<DiffRow, HTMLElement[]>;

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
	/** Text cells drawn so far. / Các ô chữ đã vẽ tới lúc này. */
	private readonly cells: RowCells = new Map();
	private done = false;
	/** Last line of the new file drawn so far. / Dòng cuối của file mới đã vẽ tới. */
	private lastLine = 0;

	/** `onDraw` runs each time more rows are drawn. / `onDraw` chạy mỗi khi vẽ thêm dòng. */
	constructor(hunks: Hunk[], private readonly layout: Layout, private readonly lineHeight: number, private readonly onDraw: () => void) {
		this.rows = diffRows(hunks, layout, this.cells);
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

	/**
	 * The text cells of a row: two for an unchanged line side by side, otherwise one. Draws up to there right away.
	 * Các ô chữ của một dòng: hai ô khi là dòng không đổi ở kiểu hai cột, còn lại là một. Vẽ ngay tới chỗ đó.
	 */
	cellsOf(row: DiffRow): HTMLElement[] {
		while (!this.done && !this.cells.has(row)) {
			this.addPart();
		}
		return this.drawnCellsOf(row);
	}

	/** Same, but empty when the row is not drawn yet. / Như trên, nhưng trống khi dòng chưa được vẽ. */
	drawnCellsOf(row: DiffRow): HTMLElement[] {
		return this.cells.get(row) ?? [];
	}

	/** The first drawn row that passes a check of its position. / Dòng đã vẽ đầu tiên thoả điều kiện về vị trí. */
	firstRow(isInPlace: (item: HTMLElement) => boolean): DiffRow | undefined {
		// Asking every row would lay out the whole diff / Hỏi từng dòng thì cả diff phải được layout
		const part = ([...this.root.children] as HTMLElement[]).find(isInPlace);
		return [...this.cells].find(([, [cell]]) => part?.contains(cell) && isInPlace(cell))?.[0];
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
		this.onDraw();
	}
}

/**
 * The rows of a diff as they are read on screen: line by line, left before right when side by side.
 * Các dòng của diff theo thứ tự đọc trên màn hình: từng hàng một, ở kiểu hai cột thì trái trước phải sau.
 */
export function readingOrder(hunks: Hunk[], layout: Layout): DiffRow[] {
	return hunks.flatMap(({ rows }) => layout === 'inline' ? rows : [...new Set([...pairs(rows)].flat())].flatMap((row) => row ?? []));
}

function* diffRows(hunks: Hunk[], layout: Layout, cells: RowCells): Generator<HTMLTableRowElement> {
	for (const hunk of hunks) {
		const title = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.heading}`;
		yield wideRow('hunk', title, COLUMNS[layout].length);
		yield* (layout === 'split' ? splitRows : inlineRows)(hunk.rows, cells);
	}
}

function* inlineRows(rows: DiffRow[], cells: RowCells): Generator<HTMLTableRowElement> {
	for (const line of rows) {
		const { kind, text, oldLine, newLine, noNewline } = line;
		const row = lineRow(kind, newLine);
		const cell = element('td', 'text', text);
		cells.set(line, [cell]);
		row.append(
			element('td', 'number', oldLine?.toString()),
			element('td', 'number', newLine?.toString()),
			cell
		);
		yield row;
		if (noNewline) {
			yield wideRow('no-newline', NO_NEWLINE, COLUMNS.inline.length);
		}
	}
}

function* splitRows(rows: DiffRow[], cells: RowCells): Generator<HTMLTableRowElement> {
	for (const [left, right] of pairs(rows)) {
		yield* pairRows(left, right, cells);
	}
}

/** What sits side by side; an unchanged line is on both sides. / Những dòng nằm cạnh nhau; dòng không đổi thì có ở cả hai bên. */
function* pairs(rows: DiffRow[]): Generator<[DiffRow | undefined, DiffRow | undefined]> {
	for (let i = 0; i < rows.length;) {
		if (rows[i].kind === 'context') {
			yield [rows[i], rows[i]];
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
			yield [removed[k], added[k]];
		}
	}
}

function* pairRows(left: DiffRow | undefined, right: DiffRow | undefined, cells: RowCells): Generator<HTMLTableRowElement> {
	const row = lineRow('', right?.newLine);
	row.append(...sideCells(left, left?.oldLine, cells), ...sideCells(right, right?.newLine, cells));
	yield row;
	if (left?.noNewline || right?.noNewline) {
		const note = element('tr', 'no-newline');
		for (const side of [left, right]) {
			note.append(element('td', 'number'), element('td', '', side?.noNewline ? NO_NEWLINE : ''));
		}
		yield note;
	}
}

function sideCells(side: DiffRow | undefined, line: number | undefined, cells: RowCells): HTMLElement[] {
	const kind = side?.kind ?? 'gap';
	const cell = element('td', `text ${kind}`, side?.text);
	if (side) {
		// An unchanged line comes here once for each side / Dòng không đổi vào đây mỗi bên một lần
		cells.set(side, [...cells.get(side) ?? [], cell]);
	}
	return [element('td', `number ${kind}`, line?.toString()), cell];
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
