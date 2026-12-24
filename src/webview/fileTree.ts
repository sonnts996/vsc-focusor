import type { PageFile } from '../compare/protocol';
import { element } from './dom.js';

interface Folder {
	folders: Map<string, Folder>;
	/** Positions in the file list. / Vị trí trong danh sách file. */
	files: number[];
}

/**
 * Build the rows of one repo. `order` lists the files from top to bottom, folders first like the Changes view.
 * Dựng các dòng của một repo. `order` là thứ tự file từ trên xuống, thư mục trước như tab Changes.
 */
export function fileTree(files: PageFile[]): { nodes: HTMLElement[]; rows: HTMLElement[]; order: number[] } {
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

	const rows: HTMLElement[] = [];
	const order: number[] = [];
	const build = (folder: Folder, depth: number): HTMLElement[] => {
		const nodes: HTMLElement[] = [];
		for (let [name, child] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
			// Folders that only hold one folder share a row / Thư mục chỉ chứa một thư mục thì gộp chung dòng
			while (child.files.length === 0 && child.folders.size === 1) {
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
			const { path, status } = files[index];
			const row = element('button', 'row');
			row.title = path;
			row.style.setProperty('--depth', String(depth));
			row.append(statusBadge(status), element('span', 'name', names.get(index)));
			rows[index] = row;
			order.push(index);
			nodes.push(row);
		}
		return nodes;
	};
	return { nodes: build(root, 1), rows, order };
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
