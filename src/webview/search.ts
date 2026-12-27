import type { DiffRow, Hunk } from '../compare/protocol';

export interface Match {
	row: DiffRow;
	/** Position in the text of the row. / Vị trí trong chữ của dòng. */
	start: number;
	length: number;
}

/**
 * Find text in the added, removed and unchanged lines of a diff, in the order they are shown inline. Ignores case.
 * Stops after `limit` matches.
 * Tìm chữ trong các dòng thêm, dòng xoá và dòng không đổi của một diff, theo thứ tự khi hiện một cột. Không phân biệt hoa thường.
 * Dừng khi đủ `limit` kết quả.
 */
export function findIn(hunks: Hunk[], query: string, limit = Infinity): Match[] {
	const found: Match[] = [];
	if (query === '') {
		return found;
	}
	// Lowercasing both sides can change the length of the text, which would shift the positions
	// Đổi cả hai vế sang chữ thường có thể làm đổi độ dài chữ, khiến vị trí bị lệch
	const pattern = new RegExp(query.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'giu');
	for (const { rows } of hunks) {
		for (const row of rows) {
			for (const match of row.text.matchAll(pattern)) {
				if (found.length >= limit) {
					return found;
				}
				found.push({ row, start: match.index!, length: match[0].length });
			}
		}
	}
	return found;
}

/**
 * The same match after the diff was read again: same text on the same kind of line, as close to the old line as possible.
 * Đúng kết quả đó sau khi diff được đọc lại: cùng chữ, cùng loại dòng, gần dòng cũ nhất.
 */
export function sameMatch(matches: Match[], { row, start }: Match): Match | undefined {
	const lineOf = ({ newLine, oldLine }: DiffRow) => newLine ?? oldLine ?? 0;
	const distance = (match: Match) => Math.abs(lineOf(match.row) - lineOf(row));
	return matches
		.filter((match) => match.start === start && match.row.kind === row.kind && match.row.text === row.text)
		.reduce<Match | undefined>((best, match) => best && distance(best) <= distance(match) ? best : match, undefined);
}
