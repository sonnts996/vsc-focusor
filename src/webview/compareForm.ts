import type { PageBranch, PageCommit, PageRepo, Target } from '../compare/protocol';
import { element, iconButton } from './dom.js';
import { Picker, PickerItem, PickerLookup } from './picker.js';

export interface FormOptions {
	/** Current choice when editing a section. / Lựa chọn hiện tại khi sửa một section. */
	initial?: { path: string; target: Target };
	/** Asks for the branches; `setBranches` gets the answer. / Hỏi danh sách nhánh; `setBranches` nhận câu trả lời. */
	needBranches(path: string): void;
	/** Asks for the commits, and for the one with `hash` too; `setCommits` gets the answer. / Hỏi danh sách commit, kèm commit có mã `hash`; `setCommits` nhận câu trả lời. */
	needCommits(path: string, hash?: string): void;
	onCompare(path: string, target: Target): void;
	/** Left out when there is nothing to go back to. / Bỏ trống khi không có gì để quay lại. */
	onCancel?(): void;
}

/** The boxes for base and compare of one kind. Each kind has its own, so switching keeps what was chosen. / Hai ô base và compare của một kiểu so. Mỗi kiểu có ô riêng nên đổi qua lại không mất lựa chọn. */
interface Sides {
	root: HTMLElement;
	base: Picker;
	head: Picker;
	swap: HTMLButtonElement;
	error: HTMLElement;
	/** Asks for the list of a repo. / Hỏi danh sách của một repo. */
	ask(path: string): void;
	/** The repo whose list is asked for or shown. / Repo đang được hỏi hoặc đã có danh sách. */
	listOf?: string;
}

const KINDS: [Target['kind'], string][] = [
	['all', 'All changes'],
	['staged', 'Staged'],
	['refs', 'Two branches'],
	['commits', 'Two commits'],
];
// Never a ref name, which starts with `refs/` / Không thể trùng tên ref, vì ref bắt đầu bằng `refs/`
const WORKING_TREE: PickerItem = { value: 'working-tree', label: 'Working tree', detail: 'files on disk' };
// What the extension accepts as a full or short hash / Chuỗi mà extension nhận là mã đầy đủ hoặc mã ngắn
const HASH = /^[0-9a-f]{7,64}$/i;
export const SWAP_LABEL = 'Swap base and compare';
/** Why the swap button is off. / Vì sao nút đảo bị tắt. */
export const CANNOT_SWAP = 'Cannot swap: the working tree can only be compared, not used as the base';
let nextId = 1;

/** Chooses one repo and what to compare in it. / Chọn một repo và cách so trong repo đó. */
export class CompareForm {
	readonly root = element('form', 'choice');
	private readonly repo = new Picker('Repository', () => this.onRepoChange());
	private readonly kinds: HTMLInputElement[] = [];
	private readonly sides: Record<'refs' | 'commits', Sides>;
	private readonly submit = element('button', 'button', 'Compare');

	constructor(private readonly options: FormOptions) {
		const kinds = element('fieldset', 'kinds');
		const name = `kind-${nextId++}`;
		kinds.append(element('legend', '', 'Compare'));
		for (const [kind, text] of KINDS) {
			const radio = element('input');
			radio.type = 'radio';
			radio.name = name;
			radio.value = kind;
			radio.checked = kind === (options.initial?.target.kind ?? 'all');
			radio.addEventListener('change', () => this.update());
			const label = element('label');
			label.append(radio, text);
			kinds.append(label);
			this.kinds.push(radio);
		}
		this.sides = {
			refs: this.createSides('Like a pull request from Compare into Base: shows what changed in Compare since it split from Base.', (path) => options.needBranches(path)),
			commits: this.createSides('Like a pull request from Compare into Base: shows what Compare changed since it split from Base.', (path) => options.needCommits(path), {
				test: HASH,
				ask: (query) => {
					// The commit may be older than the list / Commit đó có thể cũ hơn danh sách
					if (this.repo.value !== undefined) {
						options.needCommits(this.repo.value, query);
					}
				},
			}),
		};
		const buttons = element('div', 'buttons');
		buttons.append(this.submit);
		if (options.onCancel) {
			const cancel = element('button', 'button secondary', 'Cancel');
			cancel.type = 'button';
			cancel.addEventListener('click', () => options.onCancel!());
			buttons.append(cancel);
		}
		this.root.append(this.repo.root, kinds, this.sides.refs.root, this.sides.commits.root, buttons);
		this.root.addEventListener('submit', (event) => {
			event.preventDefault();
			const target = this.target;
			if (this.repo.value !== undefined && target) {
				options.onCompare(this.repo.value, target);
			}
		});
	}

	setRepos(repos: PageRepo[]): void {
		const before = this.repo.value;
		// With one repo left there is nothing to choose / Chỉ còn một repo thì không cần chọn
		const value = before ?? this.options.initial?.path ?? (repos.length === 1 ? repos[0].path : undefined);
		this.repo.setItems(
			repos.map(({ path, name }) => ({ value: path, label: name, detail: path })),
			repos.length === 0 ? 'No repository is open' : 'Choose a repository',
			value
		);
		if (this.repo.value !== before) {
			this.onRepoChange();
		} else {
			this.update();
		}
	}

	setBranches(path: string, branches: PageBranch[], error?: string): void {
		const items = branches.map(({ ref, name, current }) => ({ value: ref, label: name, detail: current ? 'current branch' : undefined }));
		this.setSides('refs', path, items, items.length === 0 ? 'No branches' : 'Choose a branch', error);
	}

	/** Also called again with a longer list after a hash was looked up. / Cũng được gọi lại với danh sách dài hơn sau khi tìm theo mã. */
	setCommits(path: string, commits: PageCommit[], error?: string): void {
		const items = commits.map(({ hash, short, subject, author, date }) => ({ value: hash, label: `${short} ${subject}`, detail: `${date}, ${author}`, search: hash }));
		this.setSides('commits', path, items, items.length === 0 ? 'No commits' : 'Choose a commit or paste a hash', error);
	}

	focus(): void {
		if (this.options.initial) {
			this.kinds.find(({ checked }) => checked)!.focus({ preventScroll: true });
		} else {
			this.repo.focus();
		}
	}

	private get kind(): Target['kind'] {
		return this.kinds.find(({ checked }) => checked)!.value as Target['kind'];
	}

	private get target(): Target | undefined {
		const { kind } = this;
		if (kind === 'all' || kind === 'staged') {
			return { kind };
		}
		const { base: { value: base }, head: { value: head } } = this.sides[kind];
		if (!base || !head) {
			return undefined;
		}
		return kind === 'refs' ? { kind, base, head: head === WORKING_TREE.value ? null : head } : { kind, base, head };
	}

	private createSides(note: string, ask: Sides['ask'], lookup?: PickerLookup): Sides {
		const root = element('div', 'sides');
		const [base, head] = ['Base', 'Compare'].map((label) => new Picker(label, () => this.update(), lookup));
		const error = element('p', 'note error');
		const swap = iconButton('swap', SWAP_LABEL);
		// Any other type would submit the form / Kiểu khác sẽ gửi form
		swap.type = 'button';
		swap.addEventListener('click', () => {
			const { value } = base;
			base.select(head.value);
			head.select(value);
			this.update();
		});
		root.append(base.root, swap, head.root, element('p', 'note', note), error);
		return { root, base, head, swap, error, ask };
	}

	private setSides(kind: 'refs' | 'commits', path: string, items: PickerItem[], placeholder: string, error = ''): void {
		const sides = this.sides[kind];
		if (path !== sides.listOf) {
			return;
		}
		const { initial } = this.options;
		// Fill in the old choice once, only for the repo it came from / Điền lại lựa chọn cũ một lần, chỉ cho đúng repo của nó
		const old = initial?.path === path && initial.target.kind === kind ? initial.target as Extract<Target, { base: string }> : undefined;
		// Only a branch can be compared with the files on disk / Chỉ nhánh mới so được với file trên ổ đĩa
		const extra = kind === 'refs' ? [WORKING_TREE] : [];
		sides.base.setItems(items, placeholder, sides.base.value ?? old?.base);
		sides.head.setItems([...extra, ...items], placeholder, sides.head.value ?? old?.head ?? extra[0]?.value);
		sides.error.textContent = error;
		this.update();
	}

	private onRepoChange(): void {
		// Branches and commits of the old repo mean nothing here / Nhánh và commit của repo cũ không còn ý nghĩa
		for (const sides of Object.values(this.sides)) {
			sides.listOf = undefined;
			sides.base.setItems([], '');
			sides.head.setItems([], '');
			sides.error.textContent = '';
		}
		this.update();
	}

	private update(): void {
		const { value: path } = this.repo;
		for (const [kind, sides] of Object.entries(this.sides)) {
			const hasWorkingTree = sides.head.value === WORKING_TREE.value;
			sides.swap.disabled = hasWorkingTree || (!sides.base.value && !sides.head.value);
			sides.swap.title = hasWorkingTree ? CANNOT_SWAP : SWAP_LABEL;
			const isChosen = kind === this.kind;
			sides.root.hidden = !isChosen;
			if (isChosen && sides.listOf !== path) {
				sides.listOf = path;
				if (path !== undefined) {
					sides.base.setItems([], 'Loading…');
					sides.head.setItems([], 'Loading…');
					sides.ask(path);
				}
			}
		}
		this.submit.disabled = path === undefined || !this.target;
	}
}
