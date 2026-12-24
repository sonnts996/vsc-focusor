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
