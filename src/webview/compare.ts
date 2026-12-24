import type { FileMenuContext, Hunk, MessageFromPage, MessageToPage, PageCount, PageFile, PagePatch, PageRepo, PageSection, PageSettings, Target } from '../compare/protocol';
import { CompareForm } from './compareForm.js';
import { DiffView, Layout } from './diffTable.js';
import { element } from './dom.js';
import { fileTree, statusBadge } from './fileTree.js';
import { ScrollHold } from './scrollHold.js';

declare function acquireVsCodeApi(): { postMessage(message: MessageFromPage): void };

interface FileView {
	repo: number;
	index: number;
	file: PageFile;
	box: HTMLElement;
	/** Its row in the tree. / Dòng của nó trong cây file. */
	row: HTMLElement;
	stat: HTMLElement;
	body: HTMLElement;
	count?: PageCount;
	requested: boolean;
	/** Asked for and not answered yet. / Đã yêu cầu mà chưa có trả lời. */
	loading: boolean;
	patch?: PagePatch;
	/** The user asked to load this large diff. / Người dùng đã bấm tải diff lớn này. */
	forced: boolean;
	diff?: DiffView;
	/** What the body shows now; empty until something is drawn. / Phần thân đang hiện gì; trống khi chưa vẽ. */
	shown?: Layout | 'load' | 'open';
	/** The body still holds the diff from before a refresh. / Phần thân còn giữ diff của trước lần refresh. */
	outdated: boolean;
}

interface RepoView {
	section: PageSection;
	box: HTMLElement;
	name: HTMLElement;
	summary: HTMLElement;
	edit: HTMLButtonElement;
	fetch: HTMLButtonElement;
	form?: CompareForm;
	content: HTMLElement;
	tree: HTMLElement;
	files: FileView[];
}

interface Place {
	view: FileView;
	line?: number;
	rowOffset: number;
	boxOffset: number;
}

// How far outside the screen a diff starts loading / Diff cách màn hình bao xa thì bắt đầu tải
const PRELOAD = '1500px 0px';
// Enough to keep git busy, few enough that a clicked file does not wait long / Đủ để git không rảnh, đủ ít để file vừa bấm không phải chờ lâu
const MAX_LOADING = 8;
// Rough numbers for a diff that is not loaded yet: context lines per hunk, changed lines per hunk
// Con số ước chừng cho diff chưa tải: số dòng ngữ cảnh mỗi hunk, số dòng thay đổi mỗi hunk
const HUNK_EXTRA_LINES = 7;
const HUNK_CHANGED_LINES = 6;
const MAX_GUESSED_HUNKS = 6;

const vscode = acquireVsCodeApi();
const tree = document.getElementById('tree')!;
const scroller = document.getElementById('diffs')!;
const hold = new ScrollHold(scroller);
const lineHeight = parseFloat(getComputedStyle(document.body).lineHeight);
const headerHeight = parseFloat(getComputedStyle(document.body).getPropertyValue('--header-height'));
const views = new Map<Element, FileView>();
/** Files on screen or close to it. / Các file trên màn hình hoặc gần đó. */
const near = new Set<FileView>();
/** Files near the screen whose diff is not requested yet. / Các file gần màn hình chưa được yêu cầu tải diff. */
const waiting = new Set<FileView>();
let loading = 0;
const repos: RepoView[] = [];
/** Repos the form may offer, before leaving out the ones on the page. / Các repo form được đưa ra, chưa bỏ repo đã có trong trang. */
let openRepos: PageRepo[] = [];
/** The form for one more repo, with the box around it. / Form thêm repo, kèm khung bao quanh. */
let adding: { form: CompareForm; box: HTMLElement } | undefined;
let selectedRow: HTMLElement | undefined;
let refreshing = false;
/** Repos being fetched, by path. / Các repo đang fetch, theo đường dẫn. */
const fetching = new Set<string>();
let settings: PageSettings = { sideBySide: false, inlineWidth: 0 };
let layout: Layout = 'inline';

const nearScreen = new IntersectionObserver((entries) => {
	for (const { isIntersecting, target } of entries) {
		const view = views.get(target);
		if (!view) {
			// Belongs to a list that Compare just replaced / Thuộc danh sách vừa bị lần Compare sau thay
			continue;
		}
		if (isIntersecting) {
			near.add(view);
			show(view);
		} else {
			// Scrolled past before its turn, so do not load it / Đã cuộn qua trước khi tới lượt thì không tải nữa
			near.delete(view);
			waiting.delete(view);
		}
	}
}, { root: scroller, rootMargin: PRELOAD });

const toolbar = element('div', 'toolbar');
const addButton = element('button', 'button secondary', 'Add Repository');
addButton.addEventListener('click', () => openAddForm());
const refreshButton = element('button', 'button secondary', 'Refresh');
refreshButton.addEventListener('click', () => {
	refreshing = true;
	updateRefreshButton();
	vscode.postMessage({ type: 'refresh' });
	// A disabled button loses the keyboard / Nút bị mờ thì mất bàn phím
	scroller.focus({ preventScroll: true });
});
toolbar.append(addButton, refreshButton);
tree.append(toolbar);

function openPage(list: PageRepo[], sections: PageSection[]): void {
	openRepos = list;
	sections.forEach((section) => addSection(section));
	updateForms();
	if (sections.length === 0) {
		openAddForm();
	} else {
		// Lets the keyboard scroll right away / Để cuộn được bằng bàn phím ngay
		scroller.focus();
	}
}

function addSection(section: PageSection): void {
	const index = repos.length;
	const box = element('section', 'repo');
	const bar = element('div', 'bar');
	const name = element('h2');
	const edit = element('button', 'button secondary', 'Edit');
	edit.addEventListener('click', () => openEditForm(repos[index]));
	const fetch = element('button', 'button secondary');
	fetch.title = 'Fetch all remotes of this repository, then read it again';
	fetch.addEventListener('click', () => {
		const { path } = repos[index].section.repo;
		fetching.add(path);
		updateFetchButton(repos[index]);
		vscode.postMessage({ type: 'fetch', path });
		scroller.focus({ preventScroll: true });
	});
	bar.append(name, edit, fetch);
	const content = element('div');
	box.append(bar, content);
	scroller.append(box);
	hold.watch(box);

	const branch = element('details');
	branch.open = true;
	tree.append(branch);
	repos.push({ section, box, name, summary: element('span', 'summary'), edit, fetch, content, tree: branch, files: [] });
	resetSection(repos[index]);
}

/** Show the choice of a section and wait for its files. / Hiện lựa chọn của một section và chờ danh sách file. */
function resetSection(view: RepoView): void {
	const { section: { repo, target }, name, summary, content, tree: branch } = view;
	summary.textContent = targetName(target);
	name.replaceChildren(repo.name, summary);
	name.title = repo.path;
	const label = element('summary', 'row root', repo.name);
	label.title = repo.path;
	branch.replaceChildren(label);
	content.replaceChildren(element('p', 'note', 'Loading…'));
	updateFetchButton(view);
}

function updateFetchButton({ section, fetch }: RepoView): void {
	fetch.disabled = fetching.has(section.repo.path);
	fetch.textContent = fetch.disabled ? 'Fetching…' : 'Fetch';
}

function updateRefreshButton(): void {
	refreshButton.disabled = refreshing || repos.length === 0;
	refreshButton.textContent = refreshing ? 'Refreshing…' : 'Refresh';
}

/** Compare was pressed: the section starts over, or is new. / Đã bấm Compare: section làm lại từ đầu, hoặc là section mới. */
function showSection(index: number, section: PageSection): void {
	const old = repos[index];
	if (old) {
		forgetFiles(old);
		old.section = section;
		closeEditForm(old);
		resetSection(old);
		requestNext();
	} else {
		closeAddForm();
		addSection(section);
	}
	updateForms();
	hold.hold(repos[index].box, 0);
	scroller.focus({ preventScroll: true });
}

function forgetFiles(repo: RepoView): void {
	for (const view of repo.files) {
		nearScreen.unobserve(view.box);
		views.delete(view.box);
		near.delete(view);
		waiting.delete(view);
		// Its answer will never come / Câu trả lời cho nó sẽ không bao giờ tới
		if (view.loading) {
			loading--;
		}
	}
	repo.files = [];
}

/**
 * Same choice, read again. The file on screen stays where it is, and its old diff stays until the new one comes.
 * Cùng lựa chọn, đọc lại. File đang xem đứng yên, diff cũ của nó còn đó tới khi có diff mới.
 */
function refreshSection(index: number, section: PageSection, files: PageFile[] | undefined, error = ''): void {
	const repo = repos[index];
	const { content, tree: branch } = repo;
	const place = currentPlace();
	const top = scroller.getBoundingClientRect().top;
	// With no file on screen, keep the section or form that is there / Không có file nào trên màn hình thì giữ section hoặc form đang ở đó
	const part = [...scroller.children].find((item) => item.getBoundingClientRect().bottom > top) as HTMLElement;
	const partOffset = hold.offsetOf(part);
	const old = new Map(repo.files.map((view) => [view.file.path, { view, isNear: near.has(view), height: view.box.offsetHeight }]));
	const order = [...content.children].flatMap((box) => views.get(box) ?? []);
	const closed = new Set(folders(branch).filter(([, folder]) => !folder.open).map(([path]) => path));
	const focused = document.activeElement;
	const hadFocus = content.contains(focused) || branch.contains(focused);

	forgetFiles(repo);
	repo.section = section;
	resetSection(repo);
	if (files) {
		showFiles(index, files);
	} else {
		showError(index, error);
	}
	for (const [path, folder] of folders(branch)) {
		folder.open = !closed.has(path);
	}

	const fresh = new Map(repo.files.map((view) => [view.file.path, view]));
	for (const [path, { view: before, isNear, height }] of old) {
		const view = fresh.get(path);
		if (!view) {
			continue;
		}
		view.forced = before.forced;
		view.body.style.height = `${height - headerHeight}px`;
		view.box.style.containIntrinsicHeight = `auto ${height}px`;
		if (isNear) {
			near.add(view);
			// Only a drawn diff; an old button would act on the old list / Chỉ giữ diff đã vẽ; nút cũ sẽ thao tác trên danh sách cũ
			if (before.diff) {
				setBody(view, before.diff.root);
				view.diff = before.diff;
				view.outdated = true;
			}
		}
		if (before.row === selectedRow) {
			select(view);
		}
		if (before.row === focused) {
			view.row.focus({ preventScroll: true });
		}
	}
	if (hadFocus && !document.activeElement?.matches('#tree .row')) {
		scroller.focus({ preventScroll: true });
	}

	if (!place) {
		hold.hold(part, partOffset);
	} else if (place.view.repo !== index) {
		returnTo(place);
	} else {
		// When the file is gone, stay at the next one that is still there / File không còn thì đứng ở file kế tiếp còn lại
		const at = order.indexOf(place.view);
		const next = [...order.slice(at), ...order.slice(0, at).reverse()].flatMap(({ file }) => fresh.get(file.path) ?? [])[0];
		if (next?.file.path === place.view.file.path) {
			returnTo({ ...place, view: next });
		} else {
			hold.hold(next?.box ?? repo.box, next ? headerHeight : 0);
		}
		if (next) {
			// Before the others, because it is on screen / Trước các file khác, vì nó đang trên màn hình
			show(next);
		}
	}
	requestNext();
}

/** Every folder of a repo in the tree, with its path. / Mọi thư mục của một repo trong cây file, kèm đường dẫn. */
function folders(parent: Element, prefix = ''): [string, HTMLDetailsElement][] {
	return [...parent.children].flatMap((item) => {
		if (!(item instanceof HTMLDetailsElement)) {
			return [];
		}
		const path = `${prefix}/${item.querySelector('summary')!.textContent}`;
		return [[path, item] as [string, HTMLDetailsElement], ...folders(item, path)];
	});
}

function openEditForm(view: RepoView): void {
	const back = rememberPlace();
	const { repo, target } = view.section;
	view.form = new CompareForm({
		initial: { path: repo.path, target },
		needBranches,
		onCompare: (path, choice) => vscode.postMessage({ type: 'compare', repo: repos.indexOf(view), path, target: choice }),
		onCancel: () => {
			// Go back only when the user stayed at the form / Chỉ quay lại khi người dùng vẫn ở chỗ form
			const stayed = Math.abs(hold.offsetOf(view.box)) < 2;
			closeEditForm(view);
			if (stayed) {
				back();
			}
			view.edit.focus({ preventScroll: true });
		},
	});
	view.edit.hidden = true;
	view.box.classList.add('choosing');
	// The old diffs stay below until Compare is pressed / Diff cũ vẫn nằm bên dưới cho tới khi bấm Compare
	view.box.insertBefore(view.form.root, view.content);
	updateForms();
	hold.hold(view.box, 0);
	view.form.focus();
}

function closeEditForm(view: RepoView): void {
	view.form?.root.remove();
	view.form = undefined;
	view.edit.hidden = false;
	view.box.classList.remove('choosing');
}

function openAddForm(): void {
	const back = rememberPlace();
	const box = element('section', 'repo choosing');
	const bar = element('div', 'bar');
	bar.append(element('h2', '', repos.length === 0 ? 'Compare Changes' : 'Add Repository'));
	const form = new CompareForm({
		needBranches,
		onCompare: (path, target) => vscode.postMessage({ type: 'compare', path, target }),
		onCancel: repos.length === 0 ? undefined : () => {
			closeAddForm();
			updateForms();
			back();
			scroller.focus({ preventScroll: true });
		},
	});
	box.append(bar, form.root);
	scroller.append(box);
	adding = { form, box };
	updateForms();
	hold.hold(box, 0);
	form.focus();
}

function closeAddForm(): void {
	adding?.box.remove();
	adding = undefined;
}

/** Each form only offers repos that no other section has. / Mỗi form chỉ đưa ra repo mà section khác chưa có. */
function updateForms(): void {
	const freeFor = (view?: RepoView) => openRepos.filter(({ path }) => repos.every((other) => other === view || other.section.repo.path !== path));
	for (const view of repos) {
		view.form?.setRepos(freeFor(view));
	}
	const free = freeFor();
	adding?.form.setRepos(free);
	updateRefreshButton();
	addButton.disabled = adding !== undefined || free.length === 0;
	addButton.title = free.length === 0 && !adding ? 'Every open repository is already on this page.' : '';
}

function needBranches(path: string): void {
	vscode.postMessage({ type: 'listBranches', path });
}

function targetName(target: Target): string {
	if (target.kind !== 'refs') {
		return target.kind === 'all' ? 'All changes' : 'Staged';
	}
	const [base, head] = [target.base, target.head].map((ref) => ref?.replace(/^refs\/(heads|remotes)\//, '') ?? 'Working tree');
	return `${base} ↔ ${head}`;
}

/** Returns a function that scrolls back to where the page is now. / Trả về hàm cuộn lại đúng chỗ trang đang đứng. */
function rememberPlace(): () => void {
	const place = currentPlace();
	const { scrollTop } = scroller;
	return () => {
		if (place?.view.box.isConnected) {
			returnTo(place);
		} else {
			scroller.scrollTop = scrollTop;
		}
	};
}

function showFiles(repo: number, files: PageFile[]): void {
	const { section, summary, content, tree: branch } = repos[repo];
	summary.textContent = `${targetName(section.target)} · ${files.length} file${files.length === 1 ? '' : 's'}`;
	if (files.length === 0) {
		content.replaceChildren(element('p', 'note', 'No changes.'));
		return;
	}
	const { nodes, rows, order } = fileTree(files);
	repos[repo].files = files.map((file, index) => {
		const box = element('article', 'file');
		const header = element('header');
		const stat = element('span', 'stat');
		header.append(statusBadge(file.status), element('span', 'path', file.oldPath ? `${file.oldPath} → ${file.path}` : file.path), stat);
		const body = element('div', 'body');
		box.append(header, body);
		const view: FileView = { repo, index, file, box, row: rows[index], stat, body, requested: false, loading: false, forced: false, outdated: false };
		views.set(box, view);
		reserveHeight(view);

		const menu: FileMenuContext = { compareRepo: repo, compareRun: section.run, compareFile: index, compareLocal: file.local, preventDefaultContextMenuItems: true };
		header.dataset.vscodeContext = rows[index].dataset.vscodeContext = JSON.stringify(menu);
		rows[index].addEventListener('click', () => jumpTo(view));
		return view;
	});
	branch.append(...nodes);
	// Same order as the tree / Cùng thứ tự với cây file
	content.replaceChildren(...order.map((index) => repos[repo].files[index].box));
	for (const { box } of repos[repo].files) {
		nearScreen.observe(box);
	}
}

function showError(repo: number, message: string): void {
	repos[repo].content.replaceChildren(element('p', 'note error', message));
}

function showCounts(repo: number, counts: (PageCount | null)[]): void {
	repos[repo].files.forEach((view, index) => {
		const count = counts[index];
		if (!count) {
			return;
		}
		view.count = count;
		if (!count.unknown) {
			view.stat.replaceChildren(element('span', 'added', `+${count.added}`), element('span', 'deleted', `−${count.deleted}`));
		}
		if (buttonFor(view)) {
			show(view);
		} else if (!view.shown) {
			reserveHeight(view);
		}
	});
}

function select({ row }: FileView): void {
	selectedRow?.removeAttribute('aria-current');
	row.setAttribute('aria-current', 'true');
	selectedRow = row;
}

function jumpTo(view: FileView): void {
	select(view);
	// Ask for this diff before the ones that scrolling brings near / Yêu cầu diff này trước các diff mà việc cuộn sẽ kéo tới gần
	if (!view.requested && !buttonFor(view)) {
		request(view);
	}
	hold.hold(view.box, headerHeight);
}

function request(view: FileView): void {
	waiting.delete(view);
	view.requested = true;
	view.loading = true;
	loading++;
	vscode.postMessage({ type: 'load', repo: view.repo, run: repos[view.repo].section.run, file: view.index, force: view.forced });
}

function requestNext(): void {
	for (const view of waiting) {
		if (loading >= MAX_LOADING) {
			return;
		}
		request(view);
	}
}

function finishRequest(view: FileView, patch: PagePatch | undefined, error = ''): void {
	view.loading = false;
	loading--;
	if (patch) {
		view.patch = patch;
		show(view);
	} else {
		setBody(view, element('p', 'note error', error));
	}
	requestNext();
}

/** Bring a file's body up to date: load it, draw it or offer a button. / Cập nhật phần thân của một file: tải, vẽ hoặc đưa ra nút. */
function show(view: FileView): void {
	if (view.loading) {
		// The answer comes back here / Khi có trả lời sẽ quay lại đây
		return;
	}
	const button = buttonFor(view);
	if (button) {
		waiting.delete(view);
		if (view.shown !== button) {
			view.shown = button;
			setBody(view, buttonContent(view, button));
		}
	} else if (view.patch) {
		if (view.shown !== layout) {
			view.shown = layout;
			setBody(view, patchContent(view, view.patch, repos[view.repo].section.target));
		}
	} else if (!view.requested) {
		waiting.add(view);
		requestNext();
	}
}

/** The button that takes the place of a diff: load a large one, or open a file the page cannot show. / Nút thay cho diff: tải diff lớn, hoặc mở file mà trang không hiển thị được. */
function buttonFor({ patch, count, forced, file }: FileView): 'load' | 'open' | undefined {
	// A submodule is one line however the repo's attributes treat it / Submodule luôn là một dòng, dù attributes của repo đặt thế nào
	if (file.submodule) {
		return undefined;
	}
	const known = patch ?? count;
	if (known?.openOnly) {
		return 'open';
	}
	return known?.large && !forced ? 'load' : undefined;
}

function buttonContent(view: FileView, kind: 'load' | 'open'): HTMLElement {
	const box = element('p', 'note');
	const button = element('button', 'button secondary', kind === 'load' ? 'Load diff' : 'Open');
	button.addEventListener('click', () => {
		if (kind === 'open') {
			vscode.postMessage({ type: 'openFile', repo: view.repo, run: repos[view.repo].section.run, file: view.index });
			return;
		}
		button.disabled = true;
		button.textContent = 'Loading…';
		view.patch = undefined;
		view.forced = true;
		request(view);
		// The button goes away, so keep the keyboard on the page / Nút sẽ biến mất, nên giữ bàn phím ở lại trang
		scroller.focus({ preventScroll: true });
	});
	box.append(button);
	return box;
}

function patchContent(view: FileView, { hunks, stale }: PagePatch, { kind }: Target): HTMLElement {
	const { file } = view;
	if (stale) {
		return element('p', 'note', 'This file changed after it was listed. Press Refresh to see it.');
	}
	if (file.submodule) {
		return element('p', 'note', submoduleNote(hunks));
	}
	if (file.status === '!' && hunks.length === 0) {
		return element('p', 'note', kind === 'staged' ? 'Conflict, not resolved yet: there is no staged version to show.' : 'Conflict, not resolved yet: no difference from HEAD.');
	}
	if (hunks.length === 0) {
		return element('p', 'note', 'No text changes.');
	}
	view.diff = new DiffView(hunks, layout, lineHeight);
	return view.diff.root;
}

function submoduleNote(hunks: Hunk[]): string {
	if (hunks.length === 0) {
		return 'Separate repository inside this one.';
	}
	const rows = hunks.flatMap((hunk) => hunk.rows);
	const [from, to] = ['delete', 'add'].map((side) => {
		for (const { kind, text } of rows) {
			const commit = kind === side && /^Subproject commit ([0-9a-f]{7})[0-9a-f]*(-dirty)?/.exec(text);
			if (commit) {
				return commit[1] + (commit[2] ? ' with local changes' : '');
			}
		}
		return 'none';
	});
	return `Submodule: ${from} → ${to}`;
}

function setBody(view: FileView, content: HTMLElement): void {
	const place = view.outdated ? currentPlace() : undefined;
	view.outdated = false;
	if (view.diff?.root !== content) {
		view.diff = undefined;
	}
	view.body.style.height = '';
	view.body.replaceChildren(content);
	if (place?.view === view) {
		returnTo(place);
	}
}

/** Guess the height so the scrollbar stays about right. / Đoán chiều cao để thanh cuộn gần đúng. */
function reserveHeight({ box, body, count, outdated }: FileView): void {
	if (outdated) {
		// Still has a diff with a real height / Vẫn còn diff với chiều cao thật
		return;
	}
	const { added, deleted } = count ?? { added: 1, deleted: 0 };
	const hunks = Math.min(MAX_GUESSED_HUNKS, Math.ceil((added + deleted) / HUNK_CHANGED_LINES));
	const lines = layout === 'split' ? Math.max(added, deleted) : added + deleted;
	const height = (lines + hunks * HUNK_EXTRA_LINES) * lineHeight;
	body.style.height = `${height}px`;
	// Used while the browser skips this file because it is off screen / Dùng khi trình duyệt bỏ qua file này vì nằm ngoài màn hình
	box.style.containIntrinsicHeight = `auto ${height + headerHeight}px`;
}

/** Follow the VS Code settings and the width, like its own diff editor. / Theo cấu hình VS Code và bề rộng, như diff editor của nó. */
function updateLayout(): void {
	const width = scroller.offsetWidth;
	// A hidden tab has no width / Tab bị che thì không có bề rộng
	if (width === 0) {
		return;
	}
	const next: Layout = settings.sideBySide && width > settings.inlineWidth ? 'split' : 'inline';
	if (next === layout) {
		return;
	}
	const place = scroller.scrollTop > 0 ? currentPlace() : undefined;
	layout = next;
	for (const view of views.values()) {
		if (!view.shown && !view.requested) {
			reserveHeight(view);
		}
	}
	// The others are drawn again when they come near / Các file khác được vẽ lại khi tới gần màn hình
	near.forEach(show);
	if (place) {
		returnTo(place);
	}
}

function returnTo({ view, line, rowOffset, boxOffset }: Place): void {
	const row = line === undefined ? undefined : view.diff?.rowAt(line);
	if (row) {
		hold.hold(row, rowOffset);
		return;
	}
	// The file may be shorter now, but must not end up above the screen / File giờ có thể ngắn hơn, nhưng không được nằm hẳn phía trên màn hình
	const isVisible = boxOffset + view.box.offsetHeight > 2 * headerHeight;
	hold.hold(view.box, isVisible ? boxOffset : headerHeight);
}

/** The first line under the sticky headers. / Dòng đầu tiên nằm dưới các tiêu đề dính. */
function currentPlace(): Place | undefined {
	// Heights may have changed since the last correction / Chiều cao có thể đã đổi từ lần chỉnh trước
	hold.align();
	const top = scroller.getBoundingClientRect().top + 2 * headerHeight;
	const isBelowTop = (item: HTMLElement) => item.getBoundingClientRect().bottom > top;
	const view = repos.flatMap(({ content }) => [...content.children]).map((box) => views.get(box))
		.find((item) => item && near.has(item) && isBelowTop(item.box));
	if (!view) {
		return undefined;
	}
	// Asking every row would lay out the whole diff / Hỏi từng dòng thì cả diff phải được layout
	const part = [...view.body.querySelectorAll<HTMLElement>('.part')].find(isBelowTop);
	const row = [...part?.querySelectorAll<HTMLElement>('[data-line]') ?? []].find(isBelowTop);
	return { view, line: row && Number(row.dataset.line), rowOffset: row ? hold.offsetOf(row) : 0, boxOffset: hold.offsetOf(view.box) };
}

window.addEventListener('message', ({ data }: MessageEvent<MessageToPage>) => {
	switch (data.type) {
		case 'settings':
			settings = data.settings;
			updateLayout();
			break;
		case 'open':
			openPage(data.repos, data.sections);
			break;
		case 'repos':
			openRepos = data.repos;
			updateForms();
			break;
		case 'branches':
			for (const form of [adding?.form, ...repos.map((view) => view.form)]) {
				form?.setBranches(data.path, data.branches, data.error);
			}
			break;
		case 'section':
			showSection(data.repo, data.section);
			break;
		case 'refreshed':
			refreshSection(data.repo, data.section, data.files, data.error);
			break;
		case 'refreshDone':
			refreshing = false;
			updateRefreshButton();
			break;
		case 'fetchDone':
			fetching.delete(data.path);
			repos.forEach(updateFetchButton);
			break;
		case 'files':
			showFiles(data.repo, data.files);
			break;
		case 'counts':
			showCounts(data.repo, data.counts);
			break;
		case 'repoError':
			showError(data.repo, data.message);
			break;
		case 'patch':
			finishRequest(repos[data.repo].files[data.file], data.patch);
			break;
		case 'patchError':
			finishRequest(repos[data.repo].files[data.file], undefined, data.message);
			break;
	}
});
new ResizeObserver(updateLayout).observe(scroller);
vscode.postMessage({ type: 'ready' });
