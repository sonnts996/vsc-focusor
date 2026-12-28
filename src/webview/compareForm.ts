import type { PageCommit, PageHead, PageRef, PageRepo, Side, Target } from '../compare/protocol';
import { element, iconButton } from './dom.js';
import { Picker, PickerItem } from './picker.js';

export interface FormOptions {
	/** Current choice when editing a section. / Lựa chọn hiện tại khi sửa một section. */
	initial?: { path: string; target: Target };
	/** Asks for the refs; `setRefs` gets the answer. / Hỏi danh sách ref; `setRefs` nhận câu trả lời. */
	needRefs(path: string): void;
	/** Asks for the commits, and for the one with `hash` too; `setCommits` gets the answer. / Hỏi danh sách commit, kèm commit có mã `hash`; `setCommits` nhận câu trả lời. */
	needCommits(path: string, hash?: string): void;
	onCompare(path: string, target: Target): void;
	/** Left out when there is nothing to go back to. / Bỏ trống khi không có gì để quay lại. */
	onCancel?(): void;
}

/** One of the two lists that the extension sends separately. / Một trong hai danh sách mà extension gửi riêng. */
interface Part {
	items: PickerItem[];
	loading: boolean;
	error: string;
}

const ALL_CHANGES: Target = { base: 'HEAD', head: ':worktree' };
const QUICK_CHOICES: [name: string, target: Target, tooltip: string][] = [
	['All changes', ALL_CHANGES, 'Compare Working tree with HEAD: everything that is not committed'],
	['Staged', { base: 'HEAD', head: ':index' }, 'Compare Staged with HEAD: what the next commit will contain'],
	['Unstaged', { base: ':index', head: ':worktree' }, 'Compare Working tree with Staged: what is not staged yet'],
];
const REF_GROUPS: [kind: PageRef['kind'], name: string][] = [['branch', 'Branches'], ['remote', 'Remote branches'], ['tag', 'Tags']];
const PLACEHOLDER = 'Branch, tag, commit or hash';
// What the extension accepts as a full or short hash / Chuỗi mà extension nhận là mã đầy đủ hoặc mã ngắn
const HASH = /^[0-9a-f]{7,64}$/i;
export const SWAP_LABEL = 'Swap base and compare';

/** The working tree or the index. As base they are compared directly. / Working tree hoặc index. Khi làm base thì được so thẳng. */
export function isUncommitted(side: Side): boolean {
	return side === ':worktree' || side === ':index';
}

/** Neither the working tree nor the index can be compared with itself. / Working tree và index đều không so được với chính nó. */
function isValid({ base, head }: Target): boolean {
	return base !== head || !isUncommitted(base);
}

/** Short name of a side, the same everywhere on the page. / Tên ngắn của một vế, giống nhau ở mọi chỗ trong trang. */
export function sideName(side: Side): string {
	if (isUncommitted(side)) {
		return side === ':index' ? 'Staged' : 'Working tree';
	}
	// A tag can have the name of a branch / Tag có thể trùng tên với nhánh
	return side.startsWith('refs/tags/') ? `${side.slice('refs/tags/'.length)} (tag)`
		: /^[0-9a-f]{40,64}$/.test(side) ? side.slice(0, 7)
		: side.replace(/^refs\/(heads|remotes)\//, '');
}

/** What the result of this choice means. / Kết quả của lựa chọn này có nghĩa gì. */
function explain(target: Target): string {
	const { base, head } = target;
	if (!isValid(target)) {
		return 'Choose two different sides.';
	}
	if (isUncommitted(base)) {
		return `Shows every difference from ${sideName(base)} to ${sideName(head)}, compared directly.`;
	}
	if (isUncommitted(head)) {
		// These have no commits of their own, so it is the current branch that split / Hai trạng thái này không có commit riêng, nên thứ tách ra là nhánh hiện tại
		const since = base === 'HEAD' ? 'the current commit' : `the current branch split from ${sideName(base)}`;
		return `Shows what ${head === ':index' ? 'the staged files' : 'the files on disk'} changed since ${since}.`;
	}
	return `Shows what ${sideName(head)} changed since it split from ${sideName(base)}.`;
}

/** Chooses one repo and the two sides to compare in it. / Chọn một repo và hai vế cần so trong repo đó. */
export class CompareForm {
	readonly root = element('form', 'choice');
	private readonly repo = new Picker('Repository', () => this.onRepoChange());
	private readonly base: Picker;
	private readonly head: Picker;
	private readonly quick: { button: HTMLButtonElement; target: Target }[];
	private readonly swap = iconButton('swap', SWAP_LABEL);
	private readonly note = element('p', 'note');
	private readonly error = element('p', 'note error');
	private readonly submit = element('button', 'button', 'Compare');
	/** The repo whose lists are asked for or shown. / Repo đang được hỏi hoặc đã có danh sách. */
	private listOf?: string;
	private headDetail?: string;
	private refs: Part = { items: [], loading: false, error: '' };
	private commits: Part = { items: [], loading: false, error: '' };

	constructor(private readonly options: FormOptions) {
		[this.base, this.head] = ['Base', 'Compare'].map((label) => new Picker(label, () => this.update(), {
			test: HASH,
			ask: (query) => {
				// The commit may be older than the list / Commit đó có thể cũ hơn danh sách
				if (this.repo.value !== undefined) {
					options.needCommits(this.repo.value, query);
				}
			},
		}));
		this.quick = QUICK_CHOICES.map(([name, target, tooltip]) => {
			const button = element('button', 'button secondary', name);
			// Any other type would submit the form / Kiểu khác sẽ gửi form
			button.type = 'button';
			button.title = tooltip;
			button.addEventListener('click', () => this.choose(target));
			return { button, target };
		});
		const quick = element('div', 'quick');
		quick.setAttribute('role', 'group');
		quick.setAttribute('aria-label', 'Quick choices');
		quick.append(...this.quick.map(({ button }) => button));
		const quickRow = element('div');
		quickRow.append(element('div', 'caption', 'Quick choices'), quick);

		this.swap.type = 'button';
		this.swap.addEventListener('click', () => this.choose({ base: this.head.choice, head: this.base.choice }));
		const sides = element('div', 'sides');
		// Read out when the choice changes / Được đọc lên khi lựa chọn thay đổi
		this.note.setAttribute('role', 'status');
		sides.append(this.base.root, this.swap, this.head.root, this.note, this.error);

		const buttons = element('div', 'buttons');
		buttons.append(this.submit);
		if (options.onCancel) {
			const cancel = element('button', 'button secondary', 'Cancel');
			cancel.type = 'button';
			cancel.addEventListener('click', () => options.onCancel!());
			buttons.append(cancel);
		}
		this.root.append(this.repo.root, quickRow, sides, buttons);
		this.root.addEventListener('submit', (event) => {
			event.preventDefault();
			const target = this.target;
			if (this.repo.value !== undefined && target) {
				options.onCompare(this.repo.value, target);
			}
		});
		this.showLists(ALL_CHANGES);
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
		}
	}

	setRefs(path: string, refs: PageRef[], head: PageHead, error = ''): void {
		if (path !== this.listOf) {
			return;
		}
		// After an error the list sent before is still valid / Khi lỗi thì danh sách đã gửi trước đó vẫn dùng được
		if (!error || refs.length > 0) {
			this.headDetail = [head.branch, head.short].filter(Boolean).join(', ') || 'no commit yet';
			this.refs.items = REF_GROUPS.flatMap(([kind, group]) => refs
				.filter((ref) => ref.kind === kind)
				.map(({ ref, name, current }) => ({ value: ref, label: name, detail: current ? 'current branch' : undefined, group })));
		}
		this.refs = { ...this.refs, loading: false, error };
		this.showLists();
	}

	/** Also called again with a longer list after a hash was looked up. / Cũng được gọi lại với danh sách dài hơn sau khi tìm theo mã. */
	setCommits(path: string, commits: PageCommit[], error = ''): void {
		if (path !== this.listOf) {
			return;
		}
		// Same as for the refs / Như với danh sách ref
		const items = error ? this.commits.items
			: commits.map(({ hash, short, subject, author, date }) => ({ value: hash, label: `${short} ${subject}`, detail: `${date}, ${author}`, search: hash, group: 'Commits' }));
		this.commits = { items, loading: false, error };
		this.showLists();
	}

	focus(): void {
		(this.options.initial ? this.base : this.repo).focus();
	}

	private get target(): Target | undefined {
		const { base: { value: base }, head: { value: head } } = this;
		return base !== undefined && head !== undefined ? { base, head } : undefined;
	}

	private choose({ base, head }: Partial<Target>): void {
		this.base.select(base);
		this.head.select(head);
		this.update();
	}

	/** Without `choice`, keep what is chosen. / Không có `choice` thì giữ lựa chọn hiện tại. */
	private showLists(choice: Partial<Target> = { base: this.base.choice, head: this.head.choice }): void {
		const group = 'Current state';
		const items: PickerItem[] = [
			{ value: 'HEAD', label: 'HEAD', detail: this.headDetail, group },
			{ value: ':worktree', label: 'Working tree', detail: 'files on disk', group },
			{ value: ':index', label: 'Staged', detail: 'changes in the index', group },
			...this.refs.items,
			...this.commits.items,
		];
		const loading = this.refs.loading || this.commits.loading;
		this.base.setItems(items, PLACEHOLDER, choice.base, loading);
		this.head.setItems(items, PLACEHOLDER, choice.head, loading);
		this.error.textContent = [this.refs.error, this.commits.error].filter(Boolean).join('\n');
		this.update();
	}

	private onRepoChange(): void {
		const { value: path } = this.repo;
		// Choosing the same repo again only reads its lists again / Chọn lại đúng repo đó thì chỉ đọc lại danh sách
		if (path !== this.listOf) {
			this.listOf = path;
			this.headDetail = undefined;
			const loading = path !== undefined;
			this.refs = { items: [], loading, error: '' };
			this.commits = { items: [], loading, error: '' };
			const { initial } = this.options;
			// Branches and commits of the old repo mean nothing here, but every repo has the current states
			// Nhánh và commit của repo cũ không còn ý nghĩa, nhưng repo nào cũng có các trạng thái hiện tại
			const keep = (side?: Side) => side === 'HEAD' || (side !== undefined && isUncommitted(side)) ? side : undefined;
			const choice = initial && initial.path === path ? initial.target : { base: keep(this.base.choice), head: keep(this.head.choice) };
			// Clears both boxes, because `setItems` keeps a choice when it gets none / Xoá cả hai ô, vì `setItems` giữ lựa chọn cũ khi không nhận được giá trị nào
			this.choose({});
			this.showLists(choice);
		}
		if (path !== undefined) {
			this.options.needRefs(path);
			this.options.needCommits(path);
		}
	}

	private update(): void {
		const { target } = this;
		this.swap.disabled = this.base.choice === undefined && this.head.choice === undefined;
		for (const { button, target: { base, head } } of this.quick) {
			button.setAttribute('aria-pressed', String(this.base.choice === base && this.head.choice === head));
		}
		const note = target ? explain(target) : '';
		// Writing the same text again could be read out again / Ghi lại đúng chữ cũ có thể bị đọc lên lần nữa
		if (this.note.textContent !== note) {
			this.note.textContent = note;
		}
		this.submit.disabled = this.repo.value === undefined || !target || !isValid(target);
	}
}
