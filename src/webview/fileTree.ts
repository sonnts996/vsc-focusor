import type { PageFile, ViewMode } from '../compare/protocol';
import { element } from './dom.js';

interface Folder {
	folders: Map<string, Folder>;
	/** Positions in the file list. / Vị trí trong danh sách file. */
	files: number[];
}

/**
 * Build the tree of one repo. `order` lists the files from top to bottom, folders first like the Changes view.
 * The rows of a tree built before can be passed in, so what was attached to them is kept.
 * Dựng cây của một repo. `order` là thứ tự file từ trên xuống, thư mục trước như tab Changes.
 * Có thể truyền vào các dòng của cây đã dựng trước đó, để giữ những gì đã gắn vào chúng.
 */
export function fileTree(files: PageFile[], mode: ViewMode, rows = files.map(fileRow)): { nodes: HTMLElement[]; rows: HTMLElement[]; order: number[] } {
	for (const [index, row] of rows.entries()) {
		row.querySelector('.detail')?.remove();
		row.style.setProperty('--depth', '1');
		const folder = splitPath(files[index]).slice(0, -1).join('/');
		if (mode === 'list' && folder) {
			row.append(element('span', 'detail', folder));
		}
	}
	if (mode === 'list') {
		return { nodes: [...rows], rows, order: [...files.keys()] };
	}

	const root: Folder = { folders: new Map(), files: [] };
	files.forEach((file, index) => {
		let folder = root;
		for (const name of splitPath(file).slice(0, -1)) {
			let next = folder.folders.get(name);
			if (!next) {
				next = { folders: new Map(), files: [] };
				folder.folders.set(name, next);
			}
			folder = next;
		}
		folder.files.push(index);
	});

	const order: number[] = [];
	const build = (folder: Folder, depth: number): HTMLElement[] => {
		const nodes: HTMLElement[] = [];
		for (let [name, child] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
			// Folders that only hold one folder share a row / Thư mục chỉ chứa một thư mục thì gộp chung dòng
			while (mode === 'compact' && child.files.length === 0 && child.folders.size === 1) {
				const [[childName, grandchild]] = child.folders;
				name += `/${childName}`;
				child = grandchild;
			}
			const node = element('details');
			node.open = true;
			const label = element('summary', 'row', name);
			label.title = name;
			label.style.setProperty('--depth', String(depth));
			node.append(label, ...build(child, depth + 1));
			nodes.push(node);
		}
		const names = new Map(folder.files.map((index) => [index, splitPath(files[index]).pop()!]));
		for (const index of folder.files.sort((a, b) => names.get(a)!.localeCompare(names.get(b)!))) {
			rows[index].style.setProperty('--depth', String(depth));
			order.push(index);
			nodes.push(rows[index]);
		}
		return nodes;
	};
	return { nodes: build(root, 1), rows, order };
}

function fileRow(file: PageFile): HTMLElement {
	const row = element('button', 'row');
	row.title = file.path;
	row.append(statusBadge(file.status), element('span', 'name', splitPath(file).pop()));
	return row;
}

export function statusBadge(status: PageFile['status']): HTMLElement {
	const badge = element('span', 'status', status);
	badge.dataset.status = status;
	return badge;
}

/** A nested repo is listed with a trailing `/`. / Repo lồng được liệt kê có `/` ở cuối. */
function splitPath({ path }: PageFile): string[] {
	return path.replace(/\/$/, '').split('/');
}
