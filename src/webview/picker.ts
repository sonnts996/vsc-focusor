import { element } from './dom.js';

export interface PickerItem {
	value: string;
	label: string;
	/** Shown dimmed after the label, not searched. / Hiện mờ sau tên, không dùng để lọc. */
	detail?: string;
	/** Also finds the item when typed from its start, never shown. / Gõ từ đầu chuỗi này cũng tìm ra mục, không bao giờ hiện. */
	search?: string;
	/** Items of one group must be next to each other; they are shown under this name. / Các mục cùng nhóm phải nằm liền nhau; chúng hiện dưới tên này. */
	group?: string;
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
// Before anything is typed, so that a long group leaves the next ones within reach / Khi chưa gõ gì, để nhóm dài không đẩy các nhóm sau ra quá xa
const MAX_PER_GROUP = 50;
let nextId = 1;

function startsWith({ search }: PickerItem, text: string): boolean {
	return !!search?.startsWith(text);
}

function isNamed({ label }: PickerItem, text: string): boolean {
	return label.toLowerCase() === text.trim().toLowerCase();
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
	/** Value to choose once it is in the list, while a part of the list is still loading. / Giá trị sẽ được chọn khi có trong danh sách, lúc một phần danh sách còn đang tải. */
	private wanted?: string;
	private loading = false;
	private shown: PickerItem[] = [];
	/** The elements of `shown`, in the same order. / Các phần tử của `shown`, cùng thứ tự. */
	private options: HTMLElement[] = [];
	private active = -1;
	/** What the open list is filtered by. / Chữ đang dùng để lọc danh sách đang mở. */
	private query = '';
	/** The user moved the mark with the arrow keys. / Người dùng đã dời dấu chọn bằng phím mũi tên. */
	private moved = false;
	/** A hash was asked for and no new list has come yet. / Đã hỏi một mã commit và chưa có danh sách mới. */
	private asking = false;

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

		input.addEventListener('mousedown', () => {
			if (list.hidden) {
				// A click on selected text clears the selection after `open` has made it, and typing would then add to the old name
				// Bấm lên chữ đang bôi chọn sẽ bỏ chọn sau khi `open` đã bôi, khi đó chữ gõ vào bị nối với tên cũ
				input.setSelectionRange(0, 0);
			}
		});
		input.addEventListener('click', () => {
			if (list.hidden) {
				this.open();
			}
		});
		input.addEventListener('input', () => {
			// Only after typing: a new list also opens again, and would ask forever / Chỉ khi gõ: danh sách mới cũng mở lại, nếu hỏi cả lúc đó thì sẽ hỏi mãi
			const query = input.value.trim();
			this.asking = this.isMissing(query);
			this.open(input.value);
			if (this.asking) {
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

	/** Like `value`, but also tells what is still to be found in a list that is loading. / Như `value`, nhưng cho biết cả giá trị còn đang chờ trong danh sách đang tải. */
	get choice(): string | undefined {
		return this.value ?? this.wanted;
	}

	/**
	 * Replace the list. A chosen value that is gone is cleared, but with `loading` it is kept until the rest of the list is here.
	 * Thay danh sách. Giá trị đang chọn mà không còn thì bị bỏ, nhưng khi `loading` thì được giữ tới lúc có đủ danh sách.
	 */
	setItems(items: PickerItem[], placeholder: string, value = this.choice, loading = false): void {
		this.items = items;
		this.loading = loading;
		this.asking = false;
		this.find(value);
		this.input.placeholder = this.wanted === undefined ? placeholder : 'Loading…';
		if (this.list.hidden) {
			this.close();
			return;
		}
		const marked = this.moved ? this.shown[this.active]?.value : undefined;
		this.open(this.query);
		// The next part of the list must not move the mark away from what the user went to / Phần danh sách về sau không được dời dấu khỏi mục người dùng đã chuyển tới
		const index = this.shown.findIndex((item) => item.value === marked);
		if (index >= 0) {
			this.moved = true;
			this.setActive(index);
		}
	}

	/** Choose an item of the list, or nothing. Does not call `onChange`. / Chọn một mục trong danh sách, hoặc bỏ chọn. Không gọi `onChange`. */
	select(value: string | undefined): void {
		this.find(value);
		this.close();
	}

	focus(): void {
		this.input.focus({ preventScroll: true });
	}

	private find(value: string | undefined): void {
		this.chosen = this.items.find((item) => item.value === value);
		this.wanted = this.loading && !this.chosen ? value : undefined;
	}

	private open(query = ''): void {
		this.query = query;
		this.moved = false;
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const groups = new Map<string, PickerItem[]>();
		for (const item of this.items) {
			const { label, search = '', group = '' } = item;
			if (words.every((word) => label.toLowerCase().includes(word) || search.startsWith(word))) {
				const members = groups.get(group);
				if (members) {
					members.push(item);
				} else {
					groups.set(group, [item]);
				}
			}
		}
		// Every group gets a share, so a long one cannot push the others out / Nhóm nào cũng có phần, để nhóm dài không đẩy nhóm khác ra ngoài
		const share = words.length > 0 || groups.size === 1 ? Math.floor(MAX_SHOWN / groups.size) : MAX_PER_GROUP;
		this.shown = [];
		this.options = [];
		this.list.replaceChildren();
		for (const [name, found] of groups) {
			// The exact name goes first, so it is drawn however long the group is. Then the commit with that hash, because a label can mention another commit, as "Revert abc1234" does
			// Tên trùng hẳn đứng đầu để luôn được vẽ dù nhóm dài đến đâu. Rồi tới commit có mã đó, vì tên có thể nhắc tới commit khác, như "Revert abc1234"
			const ranks: PickerItem[][] = [[], [], []];
			for (const item of found) {
				ranks[words.length > 0 && isNamed(item, query) ? 0 : words.length === 1 && startsWith(item, words[0]) ? 1 : 2].push(item);
			}
			const matches = ranks.flat();
			this.drawGroup(name, matches, Math.min(share, MAX_SHOWN - this.shown.length));
		}
		if (this.loading) {
			this.list.append(element('div', 'more', 'Loading…'));
		} else if (groups.size === 0) {
			this.list.append(element('div', 'more', this.items.length === 0 ? 'Nothing to choose.' : 'No match.'));
		}
		if (this.list.hidden) {
			this.list.hidden = false;
			this.input.setAttribute('aria-expanded', 'true');
			if (!query) {
				// Typing replaces the old choice. Text just typed must not be selected, or the next key would replace it
				// Gõ vào thì thay lựa chọn cũ. Chữ vừa gõ thì không được bôi chọn, nếu không phím kế tiếp sẽ thay mất nó
				this.input.select();
			}
		}
		this.setActive(this.firstActive(query.trim()));
	}

	private drawGroup(name: string, matches: PickerItem[], limit: number): void {
		const box = element('div');
		if (name) {
			box.setAttribute('role', 'group');
			box.setAttribute('aria-label', name);
			const caption = element('div', 'group-name', name);
			// The group already has this name / Nhóm đã mang tên này rồi
			caption.setAttribute('aria-hidden', 'true');
			box.append(caption);
		}
		for (const item of matches.slice(0, limit)) {
			const option = element('div', 'option');
			option.id = `${this.list.id}-${this.shown.length}`;
			option.title = item.detail ? `${item.label} (${item.detail})` : item.label;
			option.setAttribute('role', 'option');
			option.append(element('span', '', item.label), element('span', 'detail', item.detail));
			option.addEventListener('click', () => this.pick(item));
			box.append(option);
			this.shown.push(item);
			this.options.push(option);
		}
		if (matches.length > limit) {
			box.append(element('div', 'more', `${matches.length - limit} more. Type to narrow the list.`));
		}
		this.list.append(box);
	}

	/** The item that Enter takes when the user has not moved, or -1. / Mục mà Enter sẽ chọn khi người dùng chưa di chuyển, hoặc -1. */
	private firstActive(query: string): number {
		if (!query) {
			// A choice that is not drawn must not be replaced by the first item / Lựa chọn không được vẽ ra thì không được bị thay bằng mục đầu tiên
			return this.choice === undefined ? 0 : this.shown.findIndex(({ value }) => value === this.choice);
		}
		const sameCase = this.shown.findIndex(({ label }) => label === query);
		const exact = sameCase >= 0 ? sameCase : this.shown.findIndex((item) => isNamed(item, query));
		if (exact >= 0) {
			return exact;
		}
		if (this.lookup?.test.test(query)) {
			const commit = this.shown.findIndex((item) => startsWith(item, query.toLowerCase()));
			// Enter must not take an item that only mentions the hash: not while its commit may still come, and never another commit
			// Enter không được chọn mục chỉ nhắc tới mã đó: khi commit của mã còn có thể về thì chưa chọn, còn commit khác thì không bao giờ
			if (commit >= 0 || this.asking || this.loading || this.shown[0]?.search !== undefined) {
				return commit;
			}
		}
		return 0;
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
		this.wanted = undefined;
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
		const option = this.options[index];
		option.setAttribute('aria-selected', 'true');
		this.input.setAttribute('aria-activedescendant', option.id);
		// `scrollIntoView` could also move the page / `scrollIntoView` có thể làm cuộn cả trang
		const caption = option.previousElementSibling as HTMLElement | null;
		// The first item of a group brings the name of the group along / Mục đầu nhóm kéo theo cả tên nhóm
		const top = caption?.className === 'group-name' ? caption.offsetTop : option.offsetTop;
		this.list.scrollTop = Math.min(top, Math.max(this.list.scrollTop, option.offsetTop + option.offsetHeight - this.list.clientHeight));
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
				this.moved = true;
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
