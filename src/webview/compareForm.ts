import type { PageBranch, PageRepo, Target } from '../compare/protocol';
import { element } from './dom.js';
import { Picker, PickerItem } from './picker.js';

export interface FormOptions {
	/** Current choice when editing a section. / Lựa chọn hiện tại khi sửa một section. */
	initial?: { path: string; target: Target };
	/** Asks for the branches; `setBranches` gets the answer. / Hỏi danh sách nhánh; `setBranches` nhận câu trả lời. */
	needBranches(path: string): void;
	onCompare(path: string, target: Target): void;
	/** Left out when there is nothing to go back to. / Bỏ trống khi không có gì để quay lại. */
	onCancel?(): void;
}

const KINDS: [Target['kind'], string][] = [
	['all', 'All changes'],
	['staged', 'Staged'],
	['refs', 'Two branches'],
];
// Never a ref name, which starts with `refs/` / Không thể trùng tên ref, vì ref bắt đầu bằng `refs/`
const WORKING_TREE: PickerItem = { value: 'working-tree', label: 'Working tree', detail: 'files on disk' };
let nextId = 1;

/** Chooses one repo and what to compare in it. / Chọn một repo và cách so trong repo đó. */
export class CompareForm {
	readonly root = element('form', 'choice');
	private readonly repo = new Picker('Repository', () => this.onRepoChange());
	private readonly base = new Picker('A (base)', () => this.update());
	private readonly head = new Picker('B (compared)', () => this.update());
	private readonly kinds: HTMLInputElement[] = [];
	private readonly branches = element('div', 'branches');
	private readonly error = element('p', 'note error');
	private readonly submit = element('button', 'button', 'Compare');
	/** The repo whose branches are asked for or listed. / Repo đang được hỏi hoặc đã có danh sách nhánh. */
	private branchesOf?: string;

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
		this.branches.append(this.base.root, this.head.root, element('p', 'note', 'Shows what changed in B since it split from A.'), this.error);
		const buttons = element('div', 'buttons');
		buttons.append(this.submit);
		if (options.onCancel) {
			const cancel = element('button', 'button secondary', 'Cancel');
			cancel.type = 'button';
			cancel.addEventListener('click', () => options.onCancel!());
			buttons.append(cancel);
		}
		this.root.append(this.repo.root, kinds, this.branches, buttons);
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

	setBranches(path: string, branches: PageBranch[], error = ''): void {
		if (path !== this.branchesOf) {
			return;
		}
		const items = branches.map(({ ref, name, current }) => ({ value: ref, label: name, detail: current ? 'current branch' : undefined }));
		const { initial } = this.options;
		// Fill in the old choice once, only for the repo it came from / Điền lại lựa chọn cũ một lần, chỉ cho đúng repo của nó
		const old = initial?.path === path && initial.target.kind === 'refs' ? initial.target : undefined;
		const placeholder = items.length === 0 ? 'No branches' : 'Choose a branch';
		this.base.setItems(items, placeholder, this.base.value ?? old?.base);
		this.head.setItems([WORKING_TREE, ...items], placeholder, this.head.value ?? old?.head ?? WORKING_TREE.value);
		this.error.textContent = error;
		this.update();
	}

	focus(): void {
		if (this.options.initial) {
			this.kinds.find(({ checked }) => checked)!.focus({ preventScroll: true });
		} else {
			this.repo.focus();
		}
	}

	private get target(): Target | undefined {
		const kind = this.kinds.find(({ checked }) => checked)!.value as Target['kind'];
		if (kind !== 'refs') {
			return { kind };
		}
		const { value: base } = this.base;
		const { value: head } = this.head;
		return base && head ? { kind, base, head: head === WORKING_TREE.value ? null : head } : undefined;
	}

	private onRepoChange(): void {
		// Branches of the old repo mean nothing here / Nhánh của repo cũ không còn ý nghĩa
		this.branchesOf = undefined;
		this.base.setItems([], '');
		this.head.setItems([], '');
		this.error.textContent = '';
		this.update();
	}

	private update(): void {
		const { value: path } = this.repo;
		const byBranch = this.kinds.some(({ checked, value }) => checked && value === 'refs');
		this.branches.hidden = !byBranch;
		if (byBranch && this.branchesOf !== path) {
			this.branchesOf = path;
			if (path !== undefined) {
				this.base.setItems([], 'Loading…');
				this.head.setItems([], 'Loading…');
				this.options.needBranches(path);
			}
		}
		this.submit.disabled = path === undefined || !this.target;
	}
}
