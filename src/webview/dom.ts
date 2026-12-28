/**
 * Create an element. Text goes in as `textContent`, so file content is never read as HTML.
 * Tạo một phần tử. Chữ được đưa vào bằng `textContent`, nên nội dung file không bao giờ bị hiểu là HTML.
 */
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	node.className = className;
	node.textContent = text;
	return node;
}

const SVG = 'http://www.w3.org/2000/svg';
// Lines on a 16x16 grid / Các nét trên lưới 16x16
const ICONS = {
	copy: 'M5.5 5.5h8v8h-8z M10.5 5.5v-3h-8v8h3',
	check: 'M3 8.5l3.5 3.5L13 4.5',
	chevron: 'M4 6l4 4 4-4',
	sidebar: 'M2 3h12v10H2z M6 3v10',
	collapseFolders: 'M1.5 12.5v-9h4l1.5 2h7.5v7z M5.5 9h5',
	expandFolders: 'M1.5 12.5v-9h4l1.5 2h7.5v7z M5.5 9h5 M8 6.5v5',
	viewList: 'M2.5 4h11 M2.5 8h11 M2.5 12h11',
	viewTree: 'M2 3.5h6 M5 8h6 M8 12.5h6 M3 3.5V8h2 M6 8v4.5h2',
	viewCompact: 'M2 5h12 M6 11h8 M3.5 5v6H6',
	collapseFiles: 'M4.5 2.5L8 6l3.5-3.5 M4.5 13.5L8 10l3.5 3.5',
	expandFiles: 'M4.5 5.5L8 2l3.5 3.5 M4.5 10.5L8 14l3.5-3.5',
	search: 'M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9z M10.2 10.2L14 14',
	up: 'M8 13V3 M4 7l4-4 4 4',
	down: 'M8 3v10 M4 9l4 4 4-4',
	close: 'M4 4l8 8 M12 4l-8 8',
	add: 'M8 3v10 M3 8h10',
	edit: 'M3 13l.7-2.8 7.3-7.3 2.1 2.1-7.3 7.3z M9.5 4.4l2.1 2.1',
	fetch: 'M8 2v6.5 M5 5.5l3 3 3-3 M8 10.5a1.7 1.7 0 1 0 0 3.4a1.7 1.7 0 1 0 0-3.4z M2.5 12.2h3.8 M9.7 12.2h3.8',
	loading: 'M8 2.5a5.5 5.5 0 1 1-5.5 5.5',
	openTab: 'M9.5 2.5h4v4 M13.5 2.5l-6 6 M7 3.5H2.5v10h10V9',
	refresh: 'M13 8A5 5 0 1 1 11.5 4.5 M12 1.8V5H8.8',
	swap: 'M2.5 5h10 M9.5 2l3 3-3 3 M13.5 11h-10 M6.5 8l-3 3 3 3',
};

/** Drawn here because the page's security policy allows no image or icon font. / Tự vẽ vì chính sách bảo mật của trang không cho dùng ảnh hay font icon. */
export function icon(name: keyof typeof ICONS): SVGSVGElement {
	const svg = document.createElementNS(SVG, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS(SVG, 'path');
	path.setAttribute('d', ICONS[name]);
	svg.append(path);
	return svg;
}

/** A button that only shows an icon; `label` is its tooltip and its name for screen readers. / Nút chỉ có icon; `label` là tooltip và là tên cho trình đọc màn hình. */
export function iconButton(name: keyof typeof ICONS, label: string): HTMLButtonElement {
	const button = element('button', 'icon');
	setIcon(button, name, label);
	return button;
}

/** Change what an icon button shows and what it is called. / Đổi icon và tên của nút icon. */
export function setIcon(button: HTMLButtonElement, name: keyof typeof ICONS, label: string): void {
	button.title = label;
	button.setAttribute('aria-label', label);
	button.replaceChildren(icon(name));
	button.classList.toggle('busy', name === 'loading');
}
