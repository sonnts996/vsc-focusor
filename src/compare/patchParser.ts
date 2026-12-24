import type { DiffRow, Hunk } from './protocol';

export interface ParsedPatch {
	hunks: Hunk[];
	binary: boolean;
	/** Number of `diff --git` headers. A type change has two. / Số tiêu đề `diff --git`. File đổi loại có hai. */
	sections: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/s;

/**
 * Parse the patch of one file.
 * Phân tích patch của một file.
 */
export function parsePatch(text: string): ParsedPatch {
	const result: ParsedPatch = { hunks: [], binary: false, sections: 0 };
	let hunk: Hunk | undefined;
	let oldLeft = 0;
	let newLeft = 0;

	for (const line of text.split('\n')) {
		// Trust the hunk's line counts, since content can look like a header ("--- x")
		// Dựa vào số dòng của hunk, vì nội dung có thể trông giống tiêu đề ("--- x")
		if (hunk && (oldLeft > 0 || newLeft > 0) && line[0] !== '\\') {
			const row: DiffRow = { kind: 'context', text: line.slice(1) };
			if (line[0] === '+') {
				row.kind = 'add';
			} else if (line[0] === '-') {
				row.kind = 'delete';
			}
			if (row.kind !== 'add') {
				row.oldLine = hunk.oldStart + hunk.oldLines - oldLeft--;
			}
			if (row.kind !== 'delete') {
				row.newLine = hunk.newStart + hunk.newLines - newLeft--;
			}
			hunk.rows.push(row);
			continue;
		}

		if (line[0] === '\\') {
			// "\ No newline at end of file" describes the row above / Dòng này nói về dòng ngay phía trên
			const last = hunk?.rows[hunk.rows.length - 1];
			if (last) {
				last.noNewline = true;
			}
			continue;
		}

		const header = HUNK_HEADER.exec(line);
		if (header) {
			// A missing count means one line / Không ghi số dòng nghĩa là một dòng
			oldLeft = Number(header[2] ?? 1);
			newLeft = Number(header[4] ?? 1);
			hunk = {
				oldStart: Number(header[1]),
				oldLines: oldLeft,
				newStart: Number(header[3]),
				newLines: newLeft,
				heading: header[5],
				rows: [],
			};
			result.hunks.push(hunk);
		} else if (line.startsWith('diff --git ')) {
			result.sections++;
			hunk = undefined;
		} else if (line.startsWith('Binary files ')) {
			result.binary = true;
		}
	}
	return result;
}
