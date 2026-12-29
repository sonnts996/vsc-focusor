import type { Hunk, LineColors } from '../compare/protocol';
import type { DiffView } from './diffTable.js';

/** Lines that get and lose their colors together. / Các dòng được tô và gỡ màu cùng nhau. */
interface Group {
	cells: Map<Element, LineColors>;
	/** Its cells that are near the screen. / Các ô của nó đang ở gần màn hình. */
	near: Set<Element>;
	/** Set while it has colors. / Có giá trị khi nhóm đang có màu. */
	ranges?: [Highlight, StaticRange][];
}

// Colors are ready before the text scrolls into view / Màu có sẵn trước khi chữ cuộn vào màn hình
const PRELOAD = '1500px 0px';
// Every range slows down each repaint, and every change of the highlights causes one. Coloring the whole diff has too many
// ranges, line by line too many changes
// Mỗi range làm mỗi lần vẽ lại chậm thêm, và mỗi lần đổi highlight là một lần vẽ lại. Tô cả diff thì quá nhiều range, tô
// từng dòng thì đổi quá nhiều lần
const GROUP_CELLS = 100;

/** One highlight per color, shared by every file. / Mỗi màu một highlight, dùng chung cho mọi file. */
const highlights = new Map<string, Highlight>();
// Made in script, because the page's security policy allows no `<style>` / Tạo trong script, vì chính sách bảo mật của trang không cho dùng `<style>`
const sheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

/** Named by color and not by its position, so a new theme leaves the ranges of the old one alone. / Gắn theo màu chứ không theo vị trí, nên theme mới không đụng tới các range của theme cũ. */
function highlightFor(color: string): Highlight | undefined {
	const known = highlights.get(color);
	// Theme files can hold anything / File theme có thể chứa giá trị bất kỳ
	if (known || !/^#[0-9a-f]{3,8}$/i.test(color)) {
		return known;
	}
	const name = `syntax-${highlights.size}`;
	const highlight = new Highlight();
	sheet.insertRule(`::highlight(${name}) { color: ${color}; }`);
	CSS.highlights.set(name, highlight);
	highlights.set(color, highlight);
	return highlight;
}

/**
 * Colors the text of one diff without touching its table, so searching and copying stay the same.
 * Tô màu chữ của một diff mà không đụng vào bảng, nên tìm kiếm và copy vẫn như cũ.
 */
export class SyntaxColors {
	private readonly rows: [Hunk['rows'][number], LineColors][];
	private readonly palette: (Highlight | undefined)[];
	/** The group of each cell, by the table it is in. / Nhóm của từng ô, xếp theo bảng chứa ô đó. */
	private readonly tables = new Map<Element, Map<Element, Group>>();
	private readonly colored = new Set<Group>();
	/** Rows before this one are in `tables`. / Các dòng trước dòng này đã có trong `tables`. */
	private next = 0;
	// Cells are watched only in tables near the screen, since watching thousands of them takes time too. Every cell counts,
	// because one long line can be taller than the screen
	// Chỉ theo dõi ô của các bảng gần màn hình, vì theo dõi hàng nghìn ô cũng tốn thời gian. Ô nào cũng phải xét, vì một dòng
	// dài có thể cao hơn cả màn hình
	private readonly nearScreen = new IntersectionObserver((entries) => {
		for (const { target, isIntersecting } of entries) {
			const table = this.tables.get(target);
			if (!table) {
				const near = this.tables.get(target.closest('.part')!)?.get(target)?.near;
				near?.[isIntersecting ? 'add' : 'delete'](target);
				continue;
			}
			for (const [cell, { near }] of table) {
				if (isIntersecting) {
					this.nearScreen.observe(cell);
				} else {
					this.nearScreen.unobserve(cell);
					near.delete(cell);
				}
			}
		}
		this.colorNear();
	}, { root: document.getElementById('diffs'), rootMargin: PRELOAD });

	constructor(hunks: Hunk[], colors: LineColors[][], palette: string[]) {
		this.rows = hunks.flatMap(({ rows }, i) => rows.map((row, j): [Hunk['rows'][number], LineColors] => [row, colors[i]?.[j] ?? []]))
			.filter(([, line]) => line.length > 0);
		this.palette = palette.map(highlightFor);
	}

	/** Take in the rows drawn since the last call. / Nhận thêm các dòng vừa vẽ từ lần gọi trước. */
	update(diff: DiffView): void {
		const grown = new Set<Element>();
		let group: Group | undefined;
		let table: Element | null = null;
		for (; this.next < this.rows.length; this.next++) {
			const [row, line] = this.rows[this.next];
			const cells = diff.drawnCellsOf(row);
			const current = cells[0]?.closest('.part');
			if (!current) {
				break;
			}
			if (!group || current !== table || group.cells.size >= GROUP_CELLS) {
				group = { cells: new Map(), near: new Set() };
				table = current;
			}
			const known = this.tables.get(current) ?? new Map<Element, Group>();
			this.tables.set(current, known);
			for (const cell of cells) {
				group.cells.set(cell, line);
				known.set(cell, group);
			}
			grown.add(current);
		}
		for (const item of grown) {
			// Observing again reports where the table is, also when it was known already / Theo dõi lại thì được báo vị trí của bảng, kể cả khi đã biết bảng đó
			this.nearScreen.unobserve(item);
			this.nearScreen.observe(item);
		}
	}

	/** Remove the colors of this diff; `update` puts them back. / Gỡ màu của diff này; `update` sẽ tô lại. */
	clear(): void {
		this.nearScreen.disconnect();
		this.colored.forEach((group) => this.removeRanges(group));
		this.tables.clear();
		this.next = 0;
	}

	private colorNear(): void {
		const groups = new Set([...this.tables.values()].flatMap((cells) => [...cells.values()]));
		const missing = [...groups].filter((group) => group.near.size > 0 && !group.ranges);
		if (missing.length === 0) {
			// Removing old colors can wait for the next repaint / Việc gỡ màu cũ có thể chờ tới lần vẽ lại sau
			return;
		}
		this.colored.forEach((group) => group.near.size === 0 && this.removeRanges(group));
		missing.forEach((group) => this.addRanges(group));
	}

	private addRanges(group: Group): void {
		group.ranges = [];
		for (const [{ firstChild: text }, line] of group.cells) {
			for (let i = 0; text && i < line.length; i += 3) {
				const [start, length, color] = line.slice(i, i + 3);
				const highlight = this.palette[color];
				if (highlight) {
					const range = new StaticRange({ startContainer: text, startOffset: start, endContainer: text, endOffset: start + length });
					highlight.add(range);
					group.ranges.push([highlight, range]);
				}
			}
		}
		this.colored.add(group);
	}

	private removeRanges(group: Group): void {
		group.ranges?.forEach(([highlight, range]) => highlight.delete(range));
		group.ranges = undefined;
		this.colored.delete(group);
	}
}
