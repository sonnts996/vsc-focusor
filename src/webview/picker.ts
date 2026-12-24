import { element } from './dom.js';

export interface PickerItem {
	value: string;
	label: string;
	/** Shown dimmed after the label, not searched. / Hiện mờ sau tên, không dùng để lọc. */
	detail?: string;
}

// Drawing thousands of branches on every key press would be slow / Vẽ hàng nghìn nhánh sau mỗi lần gõ phím sẽ chậm
const MAX_SHOWN = 200;
let nextId = 1;

/**
 * A text box that filters a list by name and only accepts items of that list.
 * Ô nhập lọc danh sách theo tên và chỉ nhận mục có trong danh sách.
 */
export class Picker {
	readonly root = element('div', 'picker');
	private readonly input = element('input');
	private readonly list = element('div', 'options');
	private items: PickerItem[] = [];
	private chosen?: PickerItem;
	private shown: PickerItem[] = [];
	private active = -1;

	constructor(label: string, private readonly onChange: () => void) {
		const { input, list } = this;
		const id = `picker-${nextId++}`;
		const caption = element('label', '', label);
		caption.htmlFor = id;
		input.id = id;
		input.autocomplete = 'off';
		input.spellcheck = false;
		input.setAttribute('role', 'combobox');
		input.setAttribute('aria-autocomplete', 'list');
		input.setAttribute('aria-controls', `${id}-list`);
		list.id = `${id}-list`;
		list.setAttribute('role', 'listbox');
		list.setAttribute('aria-label', label);
		this.close();

		input.addEventListener('click', () => {
			if (list.hidden) {
				this.open();
			}
		});
		input.addEventListener('input', () => this.open(input.value));
		input.addEventListener('blur', () => this.close());
		input.addEventListener('keydown', (event) => this.onKey(event));
		// Keeps the focus in the text box, so a click is not a blur / Giữ focus ở ô nhập, để bấm chuột không thành rời ô
		list.addEventListener('mousedown', (event) => event.preventDefault());
		const box = element('div', 'box');
		box.append(input, list);
		this.root.append(caption, box);
	}

	get value(): string | undefined {
		return this.chosen?.value;
	}

	/** Replace the list. A chosen value that is gone is cleared. / Thay danh sách. Giá trị đang chọn mà không còn thì bị bỏ. */
	setItems(items: PickerItem[], placeholder: string, value = this.value): void {
		this.items = items;
		this.chosen = items.find((item) => item.value === value);
		this.input.placeholder = placeholder;
		if (this.list.hidden) {
			this.close();
		} else {
			this.open(this.input.value === this.chosen?.label ? '' : this.input.value);
		}
	}

	focus(): void {
		this.input.focus({ preventScroll: true });
	}

	private open(query = ''): void {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const matches = this.items.filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)));
		this.shown = matches.slice(0, MAX_SHOWN);
		this.list.replaceChildren(...this.shown.map((item, index) => {
			const option = element('div', 'option');
			option.id = `${this.list.id}-${index}`;
			option.title = item.detail ? `${item.label} (${item.detail})` : item.label;
			option.setAttribute('role', 'option');
			option.append(element('span', '', item.label), element('span', 'detail', item.detail));
			option.addEventListener('click', () => this.pick(item));
			return option;
		}));
		if (matches.length === 0) {
			this.list.append(element('div', 'more', this.items.length === 0 ? 'Nothing to choose.' : 'No match.'));
		} else if (matches.length > MAX_SHOWN) {
			this.list.append(element('div', 'more', `${matches.length - MAX_SHOWN} more. Type to narrow the list.`));
		}
		if (this.list.hidden) {
			this.list.hidden = false;
			this.input.setAttribute('aria-expanded', 'true');
			// Typing replaces the old choice / Gõ vào thì thay lựa chọn cũ
			this.input.select();
		}
		this.setActive(query ? 0 : Math.max(0, this.shown.indexOf(this.chosen!)));
	}

	/** Also puts back the name of the chosen item. / Đồng thời trả lại tên của mục đang chọn. */
	private close(): void {
		this.list.hidden = true;
		this.input.value = this.chosen?.label ?? '';
		this.input.title = this.input.value;
		this.input.setAttribute('aria-expanded', 'false');
		this.input.removeAttribute('aria-activedescendant');
	}

	private pick(item: PickerItem): void {
		this.chosen = item;
		this.close();
		this.onChange();
	}

	private setActive(index: number): void {
		this.list.querySelector('[aria-selected]')?.removeAttribute('aria-selected');
		this.active = index;
		if (!this.shown[index]) {
			this.input.removeAttribute('aria-activedescendant');
			return;
		}
		const option = this.list.children[index] as HTMLElement;
		option.setAttribute('aria-selected', 'true');
		this.input.setAttribute('aria-activedescendant', option.id);
		// `scrollIntoView` could also move the page / `scrollIntoView` có thể làm cuộn cả trang
		const top = option.offsetTop;
		this.list.scrollTop = Math.min(top, Math.max(this.list.scrollTop, top + option.offsetHeight - this.list.clientHeight));
	}

	private onKey(event: KeyboardEvent): void {
		// Enter that ends typing with an input method is not a choice / Enter để kết thúc gõ bằng bộ gõ không phải là chọn
		if (event.isComposing) {
			return;
		}
		const isOpen = !this.list.hidden;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (!isOpen) {
				this.open();
			} else if (this.shown.length > 0) {
				this.setActive((this.active + (event.key === 'ArrowDown' ? 1 : -1) + this.shown.length) % this.shown.length);
			}
		} else if (isOpen && event.key === 'Enter') {
			event.preventDefault();
			if (this.shown[this.active]) {
				this.pick(this.shown[this.active]);
			}
		} else if (isOpen && event.key === 'Escape') {
			event.preventDefault();
			this.close();
		}
	}
}
