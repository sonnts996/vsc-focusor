import { element } from './dom.js';

export interface PickerItem {
	value: string;
	label: string;
	/** Shown dimmed after the label, not searched. / Hiện mờ sau tên, không dùng để lọc. */
	detail?: string;
	/** Also finds the item when typed from its start, never shown. / Gõ từ đầu chuỗi này cũng tìm ra mục, không bao giờ hiện. */
	search?: string;
}

/** Finds items that are not in the list yet. / Tìm mục chưa có trong danh sách. */
export interface PickerLookup {
	/** Text that can be the start of a `search`. / Chữ có thể là phần đầu của một `search`. */
	test: RegExp;
	/** Called when no `search` starts with such text; `setItems` gets the answer. / Được gọi khi không `search` nào bắt đầu bằng chữ đó; `setItems` nhận câu trả lời. */
	ask(query: string): void;
}

// Drawing thousands of branches on every key press would be slow / Vẽ hàng nghìn nhánh sau mỗi lần gõ phím sẽ chậm
const MAX_SHOWN = 200;
let nextId = 1;

function startsWith({ search }: PickerItem, text: string): boolean {
	return !!search?.startsWith(text);
}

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

	constructor(label: string, private readonly onChange: () => void, private readonly lookup?: PickerLookup) {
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
		input.addEventListener('input', () => {
			this.open(input.value);
			// Only after typing: a new list also opens again, and would ask forever / Chỉ khi gõ: danh sách mới cũng mở lại, nếu hỏi cả lúc đó thì sẽ hỏi mãi
			const query = input.value.trim();
			if (this.isMissing(query)) {
				this.lookup?.ask(query);
			}
		});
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

	/** Choose an item of the current list, or nothing. Does not call `onChange`. / Chọn một mục trong danh sách hiện có, hoặc bỏ chọn. Không gọi `onChange`. */
	select(value: string | undefined): void {
		this.chosen = this.items.find((item) => item.value === value);
		this.close();
	}

	focus(): void {
		this.input.focus({ preventScroll: true });
	}

	private open(query = ''): void {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const found = this.items.filter(({ label, search = '' }) => words.every((word) => label.toLowerCase().includes(word) || search.startsWith(word)));
		// A label can mention the hash of another commit, as "Revert abc1234" does, so the commit itself goes first
		// Tên có thể nhắc tới mã của commit khác, như "Revert abc1234", nên chính commit đó phải đứng trước
		const matches = words.length === 1
			? [...found.filter((item) => startsWith(item, words[0])), ...found.filter((item) => !startsWith(item, words[0]))]
			: found;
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
		// Enter must not take an item that only mentions the hash / Enter không được chọn mục chỉ nhắc tới mã đó
		this.setActive(this.isMissing(query.trim()) ? -1 : query ? 0 : Math.max(0, this.shown.indexOf(this.chosen!)));
	}

	/** The text looks like a hash, but no item in the list has it. / Chữ có dạng mã nhưng không mục nào trong danh sách có mã đó. */
	private isMissing(query: string): boolean {
		return !!this.lookup?.test.test(query) && !this.items.some((item) => startsWith(item, query.toLowerCase()));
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
			this.list.scrollTop = 0;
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
				// With nothing marked, up goes to the last item / Chưa đánh dấu mục nào thì phím lên tới mục cuối
				const from = this.active < 0 && event.key === 'ArrowUp' ? 0 : this.active;
				this.setActive((from + (event.key === 'ArrowDown' ? 1 : -1) + this.shown.length) % this.shown.length);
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
