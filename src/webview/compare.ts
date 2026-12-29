import type { DiffRow, EmptyInfo, FileMenuContext, Hunk, MessageFromPage, MessageToPage, PageCommand, PageCount, PageFile, PagePatch, PageRepo, PageSection, PageSettings, Target, ViewMode } from '../compare/protocol';
import { CompareForm, isUncommitted, sideName, SWAP_LABEL } from './compareForm.js';
import { DiffView, Layout, readingOrder } from './diffTable.js';
import { element, iconButton, setIcon } from './dom.js';
import { fileTree, statusBadge } from './fileTree.js';
import { imageView } from './imageView.js';
import { ScrollHold } from './scrollHold.js';
import { findIn, Match, sameMatch } from './search.js';
import { SyntaxColors } from './syntaxColors.js';

declare function acquireVsCodeApi(): { postMessage(message: MessageFromPage): void };

interface FileView {
	repo: number;
	index: number;
	file: PageFile;
	box: HTMLElement;
	/** Its row in the tree. / Dòng của nó trong cây file. */
	row: HTMLElement;
	stat: HTMLElement;
	/** The arrow that collapses the file. / Mũi tên thu gọn file. */
	toggle: HTMLButtonElement;
	body: HTMLElement;
	/** Only the header shows, and nothing is loaded or drawn. / Chỉ hiện tiêu đề, không tải và không vẽ gì. */
	collapsed: boolean;
	/** Height of the whole file before it was collapsed. / Chiều cao cả file trước khi thu gọn. */
	openHeight: number;
	count?: PageCount;
	requested: boolean;
	/** Asked for and not answered yet. / Đã yêu cầu mà chưa có trả lời. */
	loading: boolean;
	patch?: PagePatch;
	/** Loading ended with an error. / Tải bị lỗi. */
	failed: boolean;
	/** What the search found here; missing until the file is searched. / Kết quả tìm trong file này; chưa có khi file chưa được tìm. */
	matches?: Match[];
	/** The user asked to load this large diff. / Người dùng đã bấm tải diff lớn này. */
	forced: boolean;
	diff?: DiffView;
	/** Come after the diff, or never. / Tới sau diff, hoặc không bao giờ tới. */
	colors?: SyntaxColors;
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
	/** Swaps base and compare. / Đảo base và compare. */
	swap: HTMLButtonElement;
	edit: HTMLButtonElement;
	fetch: HTMLButtonElement;
	/** Opens this repo in its own tab. / Mở repo này sang tab riêng. */
	open: HTMLButtonElement;
	form?: CompareForm;
	content: HTMLElement;
	tree: HTMLDetailsElement;
	files: FileView[];
	/** The list of files is still being read. / Danh sách file còn đang được đọc. */
	listing: boolean;
}

interface Place {
	view: FileView;
	line?: number;
	rowOffset: number;
	boxOffset: number;
}

interface Result {
	view: FileView;
	match: Match;
}

/** A place in the text of the page; without `row` it is the top of the file. / Một vị trí trong chữ của trang; không có `row` thì là đầu file. */
interface TextPoint {
	view: FileView;
	row?: DiffRow;
	column: number;
}

// How far outside the screen a diff starts loading / Diff cách màn hình bao xa thì bắt đầu tải
const PRELOAD = '1500px 0px';
// Enough to keep git busy, few enough that a clicked file does not wait long / Đủ để git không rảnh, đủ ít để file vừa bấm không phải chờ lâu
const MAX_LOADING = 8;
// No more than git runs at once, so a diff the user scrolls to never queues behind files that are only searched
// Không quá số lệnh git chạy cùng lúc, để diff người dùng cuộn tới không phải xếp hàng sau các file chỉ tải để tìm
const MAX_SEARCH_LOADING = 4;
// Rough numbers for a diff that is not loaded yet: context lines per hunk, changed lines per hunk
// Con số ước chừng cho diff chưa tải: số dòng ngữ cảnh mỗi hunk, số dòng thay đổi mỗi hunk
const HUNK_EXTRA_LINES = 7;
const HUNK_CHANGED_LINES = 6;
const MAX_GUESSED_HUNKS = 6;
// Room kept for an image that is not drawn yet / Chỗ chừa cho ảnh chưa vẽ
const IMAGE_HEIGHT = 240;
// How long the copy button shows the result / Nút copy hiện kết quả trong bao lâu
const COPY_RESULT_MS = 1500;
// Wait for a pause in typing before searching / Chờ ngừng gõ rồi mới tìm
const TYPING_MS = 200;
// One character is found nearly everywhere, so it waits for Enter / Một ký tự thì gần như đâu cũng có, nên chờ Enter
const MIN_AUTO_SEARCH = 2;
const MAX_RESULTS = 10_000;
/** What the button shows in each mode, and the mode it goes to. / Nút hiện gì ở mỗi kiểu, và bấm thì sang kiểu nào. */
const VIEW_MODES = {
	list: { icon: 'viewList', name: 'list', next: 'tree' },
	tree: { icon: 'viewTree', name: 'tree', next: 'compact' },
	compact: { icon: 'viewCompact', name: 'compact tree', next: 'list' },
} as const;
const IS_MAC = navigator.platform.startsWith('Mac');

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
/** Files to load only for the search, once `waiting` is empty. / Các file chỉ tải để tìm kiếm, khi `waiting` đã trống. */
const wanted = new Set<FileView>();
/** The text being searched for; empty when there is no search. / Chữ đang tìm; trống khi không tìm. */
let query = '';
/** Results found so far in all files. / Số kết quả đã tìm thấy trong mọi file. */
let resultCount = 0;
/** There are more than MAX_RESULTS, so the rest is not searched. / Có hơn MAX_RESULTS kết quả nên phần còn lại không được tìm. */
let hasMoreResults = false;
/** The result the user is at. / Kết quả đang đứng. */
let current: Result | undefined;
/** The result the user was at before a refresh, until its file is searched again. / Kết quả đang đứng trước lần refresh, cho tới khi file của nó được tìm lại. */
let beforeRefresh: Result | undefined;
/** Set while waiting to go to the first result, which is the first one from here on. / Có giá trị khi đang chờ để tới kết quả đầu tiên, tính từ chỗ này trở đi. */
let searchFrom: TextPoint | undefined;
let searchFrame = 0;
let loading = 0;
const repos: RepoView[] = [];
/** Repos the form may offer, before leaving out the ones on the page. / Các repo form được đưa ra, chưa bỏ repo đã có trong trang. */
let openRepos: PageRepo[] = [];
/** The form for one more repo, with the box around it. / Form thêm repo, kèm khung bao quanh. */
let adding: { form: CompareForm; box: HTMLElement } | undefined;
let selectedRow: HTMLElement | undefined;
/** What was on screen before Collapse all, and where the page was scrolled to after it. / Phần đang xem trước khi thu gọn tất cả, và vị trí cuộn ngay sau đó. */
let beforeCollapse: { place: Place; scrollTop: number } | undefined;
let refreshing = false;
/** Repos being fetched, by path. / Các repo đang fetch, theo đường dẫn. */
const fetching = new Set<string>();
let palette: { version: number; colors: string[] } | undefined;
let settings: PageSettings = { viewMode: 'compact', sideBySide: false, inlineWidth: 0 };
let layout: Layout = 'inline';
/** How the tree is built now, which can lag behind the setting while the tab is hidden. / Cây đang được dựng theo kiểu nào, có thể chậm hơn cấu hình khi tab bị che. */
let viewMode: ViewMode = settings.viewMode;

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
			paint(view);
		} else {
			// Scrolled past before its turn, so do not load it / Đã cuộn qua trước khi tới lượt thì không tải nữa
			near.delete(view);
			waiting.delete(view);
			view.colors?.clear();
		}
	}
	// Only results near the screen are colored / Chỉ tô màu kết quả ở gần màn hình
	searchChanged();
	// A new list starts its search here, after the files near the screen / Danh sách mới bắt đầu tìm từ đây, sau các file gần màn hình
	requestNext();
}, { root: scroller, rootMargin: PRELOAD });

const toolbar = document.getElementById('toolbar')!;
const treeButton = iconButton('sidebar', 'Hide file tree');
treeButton.addEventListener('click', () => {
	const toggle = () => {
		tree.hidden = !tree.hidden;
	};
	if (scroller.scrollTop > 0) {
		// Long lines wrap again in the new width / Dòng dài xuống dòng lại theo bề rộng mới
		keepPlace(toggle);
	} else {
		toggle();
	}
	setIcon(treeButton, 'sidebar', tree.hidden ? 'Show file tree' : 'Hide file tree');
	updateFoldersButton();
	updateViewButton();
});
const foldersButton = iconButton('collapseFolders', 'Collapse all folders');
foldersButton.addEventListener('click', () => {
	const open = !hasOpenFolder();
	// The row of a repo too, like the Changes view / Cả dòng của repo, như tab Changes
	for (const branch of tree.querySelectorAll('details')) {
		branch.open = open;
	}
});
const viewButton = iconButton('viewCompact', '');
viewButton.addEventListener('click', () => vscode.postMessage({ type: 'setViewMode', mode: VIEW_MODES[settings.viewMode].next }));
const filesButton = iconButton('collapseFiles', 'Collapse all files');
filesButton.classList.add('files');
filesButton.addEventListener('click', () => setAllCollapsed(hasOpenFile()));
const addButton = iconButton('add', 'Add Repository');
addButton.addEventListener('click', () => openAddForm());
const refreshButton = iconButton('refresh', 'Refresh');
refreshButton.addEventListener('click', () => {
	refreshing = true;
	updateRefreshButton();
	vscode.postMessage({ type: 'refresh' });
	// A disabled button loses the keyboard / Nút bị mờ thì mất bàn phím
	scroller.focus({ preventScroll: true });
});
const findButton = iconButton('search', `Find in diffs (${IS_MAC ? '⌘F' : 'Ctrl+F'})`);
findButton.addEventListener('click', openFind);
const findBar = element('div', 'find');
findBar.setAttribute('role', 'search');
findBar.hidden = true;
const findInput = element('input');
findInput.type = 'text';
findInput.placeholder = 'Find in diffs';
findInput.setAttribute('aria-label', 'Find in diffs');
findInput.autocomplete = 'off';
findInput.spellcheck = false;
let typing: number | undefined;
// Also while an input method is composing: some keep a whole word open until the next space
// Tính cả lúc bộ gõ đang ghép chữ: có bộ gõ giữ nguyên cả từ cho tới dấu cách kế tiếp
findInput.addEventListener('input', () => {
	clearTimeout(typing);
	if ([...findInput.value].length >= MIN_AUTO_SEARCH) {
		typing = window.setTimeout(searchTyped, TYPING_MS);
	} else {
		// Keep the place, so that typing on continues from there / Giữ chỗ đang đứng để gõ tiếp thì tìm từ đó
		search('');
	}
});
findInput.addEventListener('keydown', (event) => {
	// Enter that ends typing with an input method is not a step / Enter để kết thúc gõ bằng bộ gõ không phải là chuyển kết quả
	if (event.key !== 'Enter' || event.isComposing) {
		return;
	}
	event.preventDefault();
	if (query !== findInput.value) {
		searchTyped();
	} else {
		step(event.shiftKey ? -1 : 1);
	}
});
window.addEventListener('keydown', (event) => {
	// Also from the diffs, but a form has its own use for Escape / Tính cả khi đang ở phần diff, nhưng trong form thì Escape có việc riêng
	const isInForm = (event.target as Element).closest('form') !== null;
	if (event.key === 'Escape' && !event.isComposing && !findBar.hidden && !isInForm) {
		event.preventDefault();
		closeFind();
	}
});
const previousButton = iconButton('up', 'Previous result (Shift+Enter)');
previousButton.addEventListener('click', () => step(-1));
const nextButton = iconButton('down', 'Next result (Enter)');
nextButton.addEventListener('click', () => step(1));
const findCount = element('span');
findCount.setAttribute('role', 'status');
const findProgress = element('span');
const findSkipped = element('span');
const findStatus = element('span', 'status-text');
findStatus.append(findCount, findProgress, findSkipped);
const closeButton = iconButton('close', 'Close (Escape)');
closeButton.addEventListener('click', closeFind);
findBar.append(findInput, previousButton, nextButton, findStatus, closeButton);
window.addEventListener('keydown', (event) => {
	// On a Mac, Ctrl+F moves the text cursor / Trên Mac, Ctrl+F là di chuyển con trỏ chữ
	const isShortcut = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
	if (isShortcut && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
		event.preventDefault();
		openFind();
	}
});
for (const type of ['wheel', 'pointerdown', 'keydown']) {
	window.addEventListener(type, ({ target }) => {
		// The user went on reading, so a result found later must not move the page
		// Người dùng đã xem tiếp chỗ khác, nên kết quả tìm ra sau đó không được làm trang nhảy đi
		if (!findBar.contains(target as Node)) {
			searchFrom = undefined;
		}
	}, { capture: true, passive: true });
}
toolbar.append(treeButton, foldersButton, viewButton, addButton, refreshButton, filesButton, findButton, findBar);
updateFilesButton();
updateFoldersButton();
updateViewButton();
// Folders also change by a click on their row, and with every new list / Thư mục còn đổi khi bấm vào dòng của nó và khi có danh sách mới
new MutationObserver(updateFoldersButton).observe(tree, { subtree: true, childList: true, attributeFilter: ['open'] });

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
	const swap = iconButton('swap', SWAP_LABEL);
	swap.addEventListener('click', () => swapSides(index));
	const edit = iconButton('edit', 'Edit what to compare');
	edit.addEventListener('click', () => openEditForm(repos[index]));
	const fetch = iconButton('fetch', '');
	fetch.addEventListener('click', () => {
		const { path } = repos[index].section.repo;
		fetching.add(path);
		updateFetchButton(repos[index]);
		vscode.postMessage({ type: 'fetch', path });
		scroller.focus({ preventScroll: true });
	});
	const open = iconButton('openTab', 'Open in New Tab: only this repository, with the same choice');
	open.addEventListener('click', () => vscode.postMessage({ type: 'openRepo', repo: index, run: repos[index].section.run }));
	const actions = element('div', 'actions');
	actions.append(swap, edit, fetch, open);
	bar.append(name, actions);
	const content = element('div');
	box.append(bar, content);
	scroller.append(box);
	hold.watch(box);

	const branch = element('details');
	branch.open = true;
	tree.append(branch);
	repos.push({ section, box, name, summary: element('span', 'summary'), swap, edit, fetch, open, content, tree: branch, files: [], listing: true });
	for (const view of repos) {
		// With one repo it would only open this same tab / Chỉ có một repo thì sẽ mở ra chính tab này
		view.open.hidden = repos.length === 1;
	}
	resetSection(repos[index]);
}

/** Show the choice of a section and wait for its files. / Hiện lựa chọn của một section và chờ danh sách file. */
function resetSection(view: RepoView): void {
	const { section: { repo }, name, summary, content, tree: branch } = view;
	setSummary(view);
	name.replaceChildren(repo.name, summary);
	const label = element('summary', 'row root', repo.name);
	label.title = repo.path;
	branch.replaceChildren(label);
	content.replaceChildren(element('p', 'note', 'Loading…'));
	view.listing = true;
	updateSwapButton(view);
	updateFetchButton(view);
	searchChanged();
}

function updateFetchButton({ section, fetch }: RepoView): void {
	fetch.disabled = fetching.has(section.repo.path);
	setIcon(fetch, fetch.disabled ? 'loading' : 'fetch', fetch.disabled ? 'Fetching…' : 'Fetch all remotes of this repository, then read it again');
}

function updateRefreshButton(): void {
	refreshButton.disabled = refreshing || repos.length === 0;
	setIcon(refreshButton, refreshing ? 'loading' : 'refresh', refreshing ? 'Refreshing…' : 'Refresh every section');
}

/** A disabled button ignores its command too. / Nút đang mờ thì lệnh của nó cũng không có tác dụng. */
function runCommand(command: PageCommand): void {
	switch (command) {
		case 'refresh':
			refreshButton.click();
			break;
		case 'expandAllFiles':
		case 'collapseAllFiles': {
			const collapsed = command === 'collapseAllFiles';
			if ([...views.values()].some((view) => view.collapsed !== collapsed)) {
				setAllCollapsed(collapsed);
			}
			break;
		}
		case 'toggleViewMode':
			viewButton.click();
			break;
	}
}

function hasOpenFile(): boolean {
	return [...views.values()].some((view) => !view.collapsed);
}

/** The row of a repo counts as a folder. / Dòng của repo cũng tính là thư mục. */
function hasOpenFolder(): boolean {
	return tree.querySelector('details[open]') !== null;
}

function updateFilesButton(): void {
	const collapse = views.size === 0 || hasOpenFile();
	setIcon(filesButton, collapse ? 'collapseFiles' : 'expandFiles', collapse ? 'Collapse all files' : 'Expand all files');
	filesButton.disabled = views.size === 0;
}

function updateFoldersButton(): void {
	const isEmpty = tree.querySelector('details') === null;
	const collapse = isEmpty || hasOpenFolder();
	setIcon(foldersButton, collapse ? 'collapseFolders' : 'expandFolders', collapse ? 'Collapse all folders' : 'Expand all folders');
	// The DOM types also allow 'until-found' for hidden, disabled takes only a boolean / Kiểu DOM còn cho hidden giá trị 'until-found', disabled chỉ nhận boolean
	foldersButton.disabled = isEmpty || Boolean(tree.hidden);
}

function updateViewButton(): void {
	const { icon, name, next } = VIEW_MODES[settings.viewMode];
	setIcon(viewButton, icon, `Files shown as ${name}, click for ${VIEW_MODES[next].name}`);
	viewButton.disabled = Boolean(tree.hidden);
}

/** Compare was pressed: the section starts over, or is new. / Đã bấm Compare: section làm lại từ đầu, hoặc là section mới. */
function showSection(index: number, section: PageSection): void {
	const old = repos[index];
	if (old) {
		forgetFiles(old);
		old.section = section;
		closeEditForm(old);
		resetSection(old);
		queueSearch();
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
		wanted.delete(view);
		view.colors?.clear();
		resultCount -= view.matches?.length ?? 0;
		// Its answer will never come / Câu trả lời cho nó sẽ không bao giờ tới
		if (view.loading) {
			loading--;
		}
	}
	if (current?.view.repo === repos.indexOf(repo)) {
		current = undefined;
	}
	if (beforeRefresh?.view.repo === repos.indexOf(repo)) {
		beforeRefresh = undefined;
	}
	repo.files = [];
	updateFilesButton();
	searchChanged();
}

/**
 * Same choice, read again. The file on screen stays where it is, and its old diff stays until the new one comes.
 * Cùng lựa chọn, đọc lại. File đang xem đứng yên, diff cũ của nó còn đó tới khi có diff mới.
 */
function refreshSection(index: number, section: PageSection, files: PageFile[] | undefined, empty?: EmptyInfo, error = ''): void {
	const repo = repos[index];
	const { content, tree: branch } = repo;
	const place = currentPlace();
	const top = scroller.getBoundingClientRect().top;
	// With no file on screen, keep the section or form that is there / Không có file nào trên màn hình thì giữ section hoặc form đang ở đó
	const part = [...scroller.children].find((item) => item.getBoundingClientRect().bottom > top) as HTMLElement;
	const partOffset = hold.offsetOf(part);
	const old = new Map(repo.files.map((view) => [view.file.path, { view, isNear: near.has(view), height: view.box.offsetHeight }]));
	const order = [...content.children].flatMap((box) => views.get(box) ?? []);
	const closed = closedFolders(branch);
	const focused = document.activeElement;
	const hadFocus = content.contains(focused) || branch.contains(focused);
	const result = current ?? beforeRefresh;
	const wasSearchingHere = searchFrom?.view.repo === index;

	forgetFiles(repo);
	repo.section = section;
	resetSection(repo);
	if (files) {
		showFiles(index, files, empty);
	} else {
		showError(index, error);
	}
	closeFolders(branch, closed);

	const fresh = new Map(repo.files.map((view) => [view.file.path, view]));
	for (const [path, { view: before, isNear, height }] of old) {
		const view = fresh.get(path);
		if (!view) {
			continue;
		}
		view.forced = before.forced;
		if (isNear) {
			near.add(view);
		}
		if (before.collapsed) {
			applyCollapsed(view, true);
		} else {
			view.body.style.height = `${height - headerHeight}px`;
			view.box.style.containIntrinsicHeight = `auto ${height}px`;
			// Only a drawn diff; an old button would act on the old list / Chỉ giữ diff đã vẽ; nút cũ sẽ thao tác trên danh sách cũ
			if (isNear && before.diff) {
				setBody(view, before.diff.root);
				view.diff = before.diff;
				view.outdated = true;
				view.colors = before.colors;
				paint(view);
			}
		}
		if (before.row === selectedRow) {
			select(view);
		}
		if (before.row === focused) {
			view.row.focus({ preventScroll: true });
		}
	}
	updateFilesButton();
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
	const resultFile = result?.view.repo === index ? fresh.get(result.view.file.path) : undefined;
	if (result && resultFile) {
		beforeRefresh = { view: resultFile, match: result.match };
	}
	if (wasSearchingHere) {
		searchFrom = startPoint();
	}
	queueSearch();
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

function closedFolders(branch: Element): Set<string> {
	return new Set(folders(branch).filter(([, folder]) => !folder.open).map(([path]) => path));
}

function closeFolders(branch: Element, closed: Set<string>): void {
	for (const [path, folder] of folders(branch)) {
		folder.open = !closed.has(path);
	}
}

function openEditForm(view: RepoView): void {
	const back = rememberPlace();
	const { repo, target } = view.section;
	view.form = new CompareForm({
		initial: { path: repo.path, target },
		needRefs,
		needCommits,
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
	updateSwapButton(view);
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
	updateSwapButton(view);
	view.box.classList.remove('choosing');
}

function openAddForm(): void {
	const back = rememberPlace();
	const box = element('section', 'repo choosing');
	const bar = element('div', 'bar');
	bar.append(element('h2', '', repos.length === 0 ? 'Compare Changes' : 'Add Repository'));
	const form = new CompareForm({
		needRefs,
		needCommits,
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
	addButton.title = free.length === 0 && !adding ? 'Add Repository: every open repository is already on this page' : 'Add Repository';
}

function needRefs(path: string): void {
	vscode.postMessage({ type: 'listRefs', path });
}

function needCommits(path: string, hash?: string): void {
	vscode.postMessage({ type: 'listCommits', path, hash });
}

/** Written like a pull request, so the direction is clear. / Viết như pull request để thấy rõ chiều so. */
function targetName({ base, head }: Target): string {
	return `base: ${sideName(base)} ← compare: ${sideName(head)}${isUncommitted(base) ? ' · direct' : ''}`;
}

/** The tooltip repeats the choice, which is cut off when the page is narrow. / Tooltip nhắc lại lựa chọn, vì trang hẹp thì phần đó bị cắt. */
function setSummary({ section: { repo, target }, name, summary }: RepoView, fileCount?: number): void {
	const count = fileCount === undefined ? '' : ` · ${fileCount} file${fileCount === 1 ? '' : 's'}`;
	summary.textContent = targetName(target) + count;
	name.title = `${repo.path}\n${summary.textContent}`;
}

function swapSides(repo: number): void {
	vscode.postMessage({ type: 'swap', repo, run: repos[repo].section.run });
}

function updateSwapButton({ swap, form }: RepoView): void {
	// The form has its own button / Form có nút riêng
	swap.hidden = form !== undefined;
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

function showFiles(repo: number, files: PageFile[], empty?: EmptyInfo): void {
	const { section, content, tree: branch } = repos[repo];
	repos[repo].listing = false;
	setSummary(repos[repo], files.length);
	if (files.length === 0) {
		content.replaceChildren(...emptyContent(repo, empty));
		return;
	}
	const { nodes, rows, order } = fileTree(files, viewMode);
	repos[repo].files = files.map((file, index) => {
		const box = element('article', 'file');
		const header = element('header');
		const stat = element('span', 'stat');
		const toggle = iconButton('chevron', 'Show or hide diff');
		toggle.setAttribute('aria-expanded', 'true');
		toggle.addEventListener('click', () => setCollapsed(view, !view.collapsed));
		header.append(toggle, statusBadge(file.status), element('span', 'path', file.oldPath ? `${file.oldPath} → ${file.path}` : file.path), copyButton(`${section.repo.name}/${file.path}`), stat);
		const body = element('div', 'body');
		box.append(header, body);
		const view: FileView = { repo, index, file, box, row: rows[index], stat, toggle, body, collapsed: false, openHeight: 0, requested: false, loading: false, failed: false, forced: false, outdated: false };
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
	updateFilesButton();
}

/** Says what was compared, why there are no files, and what the user can try. / Nói rõ đã so gì, vì sao không có file nào, và người dùng có thể thử gì. */
function emptyContent(repo: number, info: EmptyInfo = {}): HTMLElement[] {
	const { target } = repos[repo].section;
	const [base, head] = [target.base, target.head].map(sideName);
	const isDirect = isUncommitted(target.base);
	const isHeadUncommitted = isUncommitted(target.head);
	const isStaged = target.head === ':index';
	const isSame = target.base === target.head || (info.base !== undefined && info.base === info.head);
	const isContained = info.head !== undefined && info.split === info.head;
	const hints = leftOutHints(info);
	let reason = 'No changes.';
	if (isDirect) {
		reason = `No changes. ${base} and ${head} have the same ${info.leftOut ? 'tracked files' : 'files'}.`;
	} else if (isHeadUncommitted) {
		// Compared with HEAD, the facts below say it all / So với HEAD thì phần bên dưới đã nói đủ
		if (isContained) {
			reason = `No changes. The current commit is already part of ${base}, and ${isStaged ? 'nothing is staged' : `there are no uncommitted changes${info.leftOut ? ' in tracked files' : ''}`}.`;
		} else if (info.split) {
			reason = `No changes. The ${isStaged ? 'staged files' : info.leftOut ? 'tracked files on disk' : 'files on disk'} are the same as when the current branch split from ${base}.`;
		}
	} else if (isSame) {
		reason = 'No changes. Base and compare are the same commit.';
	} else if (isContained) {
		reason = `No changes. ${head} is already part of ${base}, so it has nothing to add.`;
	} else if (info.split) {
		reason = `No changes. ${head} has commits of its own, but its files are the same as when it split from ${base}.`;
	}
	if (info.swapHelps) {
		const swap = element('button', 'button', SWAP_LABEL);
		swap.addEventListener('click', () => swapSides(repo));
		// The other direction can be compared in another way / Chiều ngược lại có thể được so theo cách khác
		const result = isHeadUncommitted ? `every difference from ${head} to ${base}`
			: isDirect ? `what the ${target.base === ':index' ? 'staged files' : 'files on disk'} changed since the current branch split from ${head}`
			: `what ${base} changed`;
		hints.push([`To see ${result} instead, swap the two sides. `, swap]);
	}
	if (info.newer) {
		const { name, behind, update, folder } = info.newer;
		const text = `${head} is ${behind} commit${behind === 1 ? '' : 's'} behind ${name}. Choose ${name} as Compare`;
		hints.push(update ? [`${text}, or run `, code(update), ...(folder ? [' in ', code(folder)] : []), ' and press Refresh.'] : [`${text}.`]);
	}
	if (info.fetch) {
		const { upstream, lastTime } = info.fetch;
		const time = lastTime === undefined ? 'It is not known when this repository was last fetched.' : `This repository was last fetched on ${new Date(lastTime).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`;
		// Fetching does not move a local branch, it only shows that the branch is behind / Fetch không làm nhánh local tiến lên, chỉ cho thấy nhánh đang chậm hơn
		const why = upstream ? `To check whether ${upstream} has newer commits than ${head}, run ` : `To get newer commits of ${head}, if there are any, run `;
		hints.push([`${time} ${why}`, code('git fetch --all'), ' and press Refresh.']);
	}
	const describe = (side: string, hash?: string) => {
		if (isUncommitted(side)) {
			return `${side === ':index' ? 'staged changes' : 'files on disk'}${hash ? `, on top of commit ${hash.slice(0, 7)}` : ''}`;
		}
		if (!hash) {
			return side === 'HEAD' ? 'no commit yet' : sideName(side);
		}
		return side === hash ? sideName(side) : `${sideName(side)}, commit ${hash.slice(0, 7)}`;
	};
	const facts: [string, string][] = [['Base', describe(target.base, info.base)], ['Compare', describe(target.head, info.head)]];
	if (info.split) {
		facts.push(['Split at', `commit ${info.split.slice(0, 7)}`]);
	}
	return [element('p', 'note', reason), factList(facts), ...hintList(hints)];
}

/** Changes that exist but are not part of this compare. / Những thay đổi có thật nhưng không thuộc kiểu so này. */
function leftOutHints({ leftOut }: EmptyInfo): (string | Node)[][] {
	switch (leftOut) {
		case 'unstaged':
			return [['There are changes that are not staged. Choose Working tree as Compare to see them.']];
		case 'untracked':
			return [['There are untracked files, hidden by the setting ', code('git.untrackedChanges'), '. Change it and press Refresh to see them.']];
		default:
			return [];
	}
}

function code(text: string): HTMLElement {
	return element('code', '', text);
}

function factList(facts: [string, string][]): HTMLElement {
	const list = element('dl', 'note facts');
	list.append(...facts.flatMap(([name, value]) => [element('dt', '', name), element('dd', '', value)]));
	return list;
}

/** Only text to follow by hand; the page runs none of it. / Chỉ là chữ để người dùng tự làm theo; trang không chạy gì trong đó. */
function hintList(hints: (string | Node)[][]): HTMLElement[] {
	if (hints.length === 0) {
		return [];
	}
	const list = element('ul', 'note hints');
	list.append(...hints.map((parts) => {
		const item = element('li');
		item.append(...parts);
		return item;
	}));
	return [element('p', 'note', 'Things to try:'), list];
}

/** Copies a path that starts with the folder name of its repo. / Copy đường dẫn bắt đầu bằng tên thư mục của repo. */
function copyButton(path: string): HTMLButtonElement {
	const label = 'Copy path';
	const button = iconButton('copy', label);
	let timer: number | undefined;
	button.addEventListener('click', async () => {
		let copied = true;
		try {
			await navigator.clipboard.writeText(path);
		} catch {
			// The editor may refuse clipboard access, so do not claim success / Trình soạn thảo có thể từ chối clipboard, nên không báo thành công
			copied = false;
		}
		setIcon(button, copied ? 'check' : 'copy', copied ? 'Copied' : 'Cannot copy');
		clearTimeout(timer);
		timer = window.setTimeout(() => setIcon(button, 'copy', label), COPY_RESULT_MS);
	});
	return button;
}

function showError(repo: number, message: string): void {
	repos[repo].content.replaceChildren(element('p', 'note error', message));
	repos[repo].listing = false;
	// The search no longer waits for this list / Việc tìm không còn phải chờ danh sách này
	searchChanged();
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
		if (skipReason(view)) {
			wanted.delete(view);
		}
		if (buttonFor(view)) {
			show(view);
		} else if (view.body.childElementCount === 0) {
			reserveHeight(view);
		}
	});
	// Some files may turn out to be too large to search / Có thể lộ ra vài file quá lớn nên không tìm
	searchChanged();
}

function select({ row }: FileView): void {
	selectedRow?.removeAttribute('aria-current');
	row.setAttribute('aria-current', 'true');
	selectedRow = row;
}

function jumpTo(view: FileView): void {
	select(view);
	if (view.collapsed) {
		setCollapsed(view, false);
	}
	// Ask for this diff before the ones that scrolling brings near / Yêu cầu diff này trước các diff mà việc cuộn sẽ kéo tới gần
	if (!view.requested && !buttonFor(view)) {
		request(view);
	}
	hold.hold(view.box, headerHeight);
}

/** Collapse or expand one file while its header stays where it is. / Thu gọn hoặc mở một file, tiêu đề của nó đứng yên. */
function setCollapsed(view: FileView, collapsed: boolean): void {
	// Read before the height changes. Inside a long file its top is above the screen, while the header sticks below the repo bar
	// Đọc trước khi chiều cao đổi. Khi đang ở giữa file dài, mép trên file nằm ngoài màn hình còn tiêu đề dính dưới thanh repo
	const offset = Math.max(hold.offsetOf(view.box), headerHeight);
	rememberHeight(view);
	applyCollapsed(view, collapsed);
	if (!collapsed && near.has(view)) {
		show(view);
	}
	hold.hold(view.box, offset);
	beforeCollapse = undefined;
	updateFilesButton();
}

/** Collapse or expand every file of the page while the one on screen stays where it is. / Thu gọn hoặc mở mọi file của trang, file đang xem đứng yên. */
function setAllCollapsed(collapsed: boolean): void {
	const place = collapsed ? currentPlace() : beforeCollapse?.place;
	// Any scrolling means the user moved on to another place / Đã cuộn đi nghĩa là người dùng chuyển sang xem chỗ khác
	const goBack = !collapsed && beforeCollapse?.scrollTop === scroller.scrollTop;
	keepPlace(() => {
		// All reads come before the first change, or each file would lay out the page again
		// Đọc hết rồi mới đổi, nếu không thì cứ mỗi file trang lại phải layout một lần
		views.forEach(rememberHeight);
		for (const view of views.values()) {
			applyCollapsed(view, collapsed);
		}
	});
	beforeCollapse = collapsed && place ? { place, scrollTop: scroller.scrollTop } : undefined;
	if (!collapsed) {
		// A collapsed page can be too short to keep the file in place, so return to it here
		// Trang đã thu gọn có thể quá ngắn để giữ file đứng yên, nên quay lại file đó ở bước này
		if (goBack && place && views.has(place.view.box)) {
			show(place.view);
			returnTo(place);
		}
		// Many collapsed files fit near the screen, but only a few still do once expanded. Observing again reports
		// which ones, so the others are not loaded
		// Khi thu gọn thì rất nhiều file nằm gần màn hình, mở ra chỉ còn vài file. Theo dõi lại từ đầu thì biết đó là
		// file nào, nhờ vậy không tải các file còn lại
		for (const { box } of near) {
			nearScreen.unobserve(box);
			nearScreen.observe(box);
		}
	}
	updateFilesButton();
}

/** Make a change that moves things around, then put what is on screen back in place. / Làm một thay đổi khiến trang xê dịch, rồi đưa phần đang xem về chỗ cũ. */
function keepPlace(change: () => void): void {
	const place = currentPlace();
	const top = scroller.getBoundingClientRect().top + 2 * headerHeight;
	// With no file on screen, keep the section or form that is there / Không có file nào trên màn hình thì giữ section hoặc form đang ở đó
	const part = [...scroller.children].find((item) => item.getBoundingClientRect().bottom > top) as HTMLElement | undefined;
	const offset = part ? hold.offsetOf(part) : 0;
	change();
	if (place) {
		returnTo(place);
	} else if (part) {
		hold.hold(part, offset);
	}
}

/** Call before collapsing, while the file still has its height. / Gọi trước khi thu gọn, lúc file còn nguyên chiều cao. */
function rememberHeight(view: FileView): void {
	if (!view.collapsed) {
		view.openHeight = view.box.offsetHeight;
	}
}

/** Change the state only, without loading or scrolling. / Chỉ đổi trạng thái, không tải và không cuộn. */
function applyCollapsed(view: FileView, collapsed: boolean): void {
	view.collapsed = collapsed;
	view.body.hidden = collapsed;
	view.box.classList.toggle('collapsed', collapsed);
	view.toggle.setAttribute('aria-expanded', String(!collapsed));
	if (collapsed) {
		waiting.delete(view);
	}
	if (collapsed) {
		// Without `auto` the browser forgets the height it kept, or it would use the collapsed one after expanding
		// Không có `auto` thì trình duyệt bỏ chiều cao đã nhớ, nếu không khi mở ra nó sẽ dùng chiều cao lúc thu gọn
		view.box.style.containIntrinsicHeight = 'none';
	} else if (view.body.childElementCount === 0) {
		reserveHeight(view);
	} else {
		view.box.style.containIntrinsicHeight = `auto ${view.openHeight}px`;
	}
}

function request(view: FileView): void {
	waiting.delete(view);
	wanted.delete(view);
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
	for (const view of wanted) {
		if (loading >= MAX_SEARCH_LOADING) {
			return;
		}
		request(view);
	}
}

/** Search every diff of the page, loading the missing ones in the background. Empty text ends the search. / Tìm trong mọi diff của trang, diff chưa có thì tải nền. Chữ trống thì dừng tìm. */
function search(text: string): void {
	query = text;
	clearResults();
	queueSearch();
	requestNext();
}

function clearResults(): void {
	for (const view of views.values()) {
		view.matches = undefined;
	}
	resultCount = 0;
	hasMoreResults = false;
}

/** Search the files that are not searched yet, starting with the one on screen. / Tìm trong các file chưa được tìm, bắt đầu từ file đang xem. */
function queueSearch(): void {
	wanted.clear();
	searchChanged();
	if (query === '') {
		return;
	}
	if (hasMoreResults) {
		// The files changed, so there may be room for other results / Danh sách file đã đổi nên có thể còn chỗ cho kết quả khác
		clearResults();
	}
	for (const view of orderFrom(currentPlace()?.view)) {
		if (!view.matches) {
			searchFile(view);
		}
	}
}

/** Search one file now, or put it in line to load first. / Tìm trong một file ngay, hoặc xếp hàng để tải trước đã. */
function searchFile(view: FileView): void {
	if (query === '' || hasMoreResults || view.file.submodule || skipReason(view)) {
		return;
	}
	if (view.patch) {
		const room = MAX_RESULTS - resultCount;
		// One more than fits, to know whether there are more / Lấy dư một kết quả để biết có còn nữa không
		const matches = findIn(view.patch.hunks, query, room + 1);
		view.matches = matches.slice(0, room);
		resultCount += view.matches.length;
		if (matches.length > room) {
			hasMoreResults = true;
			wanted.clear();
		}
		if (beforeRefresh?.view === view) {
			const match = sameMatch(view.matches, beforeRefresh.match);
			current = match && { view, match };
			beforeRefresh = undefined;
		}
		searchChanged();
	} else if (!view.requested) {
		wanted.add(view);
	}
}

/** Why the search leaves a file out. A submodule has no text of its own, so it is not reported. / Vì sao tìm kiếm bỏ qua một file. Submodule không có chữ của riêng nó nên không cần báo. */
function skipReason(view: FileView): 'large' | 'openOnly' | 'failed' | 'stale' | undefined {
	// An image is shown without a button, but has no text either / Ảnh hiện ra mà không cần nút, nhưng cũng không có chữ
	if (view.count?.openOnly || view.patch?.openOnly) {
		return 'openOnly';
	}
	if (buttonFor(view)) {
		return 'large';
	}
	if (view.failed) {
		return 'failed';
	}
	// The page shows a note instead of this diff / Trang hiện một câu ghi chú thay cho diff này
	return view.patch?.stale ? 'stale' : undefined;
}

/** Every file of the page, from top to bottom. / Mọi file của trang, từ trên xuống. */
function pageOrder(): FileView[] {
	return repos.flatMap(({ content }) => [...content.children]).flatMap((box) => views.get(box) ?? []);
}

/** The same files, but starting with one of them and going around. / Cũng các file đó, nhưng bắt đầu từ một file rồi vòng lại. */
function orderFrom(view: FileView | undefined): FileView[] {
	const order = pageOrder();
	const at = view ? order.indexOf(view) : 0;
	return [...order.slice(at), ...order.slice(0, at)];
}

/** The search will still get to this file. / Việc tìm rồi sẽ tới file này. */
function isPending(view: FileView): boolean {
	return query !== '' && !hasMoreResults && !view.matches && !view.file.submodule && !skipReason(view);
}

/** How far the search is. / Việc tìm đã tới đâu. */
function searchProgress(): { matches: number; searched: number; pending: number; skipped: FileView[] } {
	const files = [...views.values()].filter(({ file }) => !file.submodule);
	return {
		matches: resultCount,
		searched: files.filter((view) => view.matches).length,
		pending: files.filter(isPending).length,
		skipped: files.filter(skipReason),
	};
}

function openFind(): void {
	const wasHidden = findBar.hidden;
	findBar.hidden = false;
	findInput.focus({ preventScroll: true });
	findInput.select();
	if (wasHidden && [...findInput.value].length >= MIN_AUTO_SEARCH) {
		// The text of last time: show its results, but only typing or Enter moves the page
		// Chữ của lần trước: hiện kết quả, nhưng chỉ khi gõ hoặc Enter thì trang mới di chuyển
		search(findInput.value);
	}
	updateFind();
}

function closeFind(): void {
	clearTimeout(typing);
	findBar.hidden = true;
	search('');
	current = beforeRefresh = searchFrom = undefined;
	updateFind();
	scroller.focus({ preventScroll: true });
}

/** Search for the text in the box and go to the first result. / Tìm chữ trong ô rồi tới kết quả đầu tiên. */
function searchTyped(): void {
	clearTimeout(typing);
	// Typing on keeps the same result while it still matches / Gõ tiếp thì vẫn đứng ở kết quả cũ nếu nó còn khớp
	const from = current && isOnScreen(current)
		? { view: current.view, row: current.match.row, column: current.match.start }
		: startPoint();
	current = beforeRefresh = undefined;
	search(findInput.value);
	searchFrom = query === '' ? undefined : from;
	updateFind();
}

/** The first line on screen. / Dòng đầu tiên trên màn hình. */
function startPoint(): TextPoint | undefined {
	const view = currentPlace()?.view ?? pageOrder()[0];
	return view && { view, row: view.collapsed ? undefined : view.diff?.firstRow(belowHeaders()), column: 0 };
}

/**
 * The first result from a place on, going around at the end of the page. `sure` is false while a file before it is
 * not searched yet.
 * Kết quả đầu tiên tính từ một vị trí, hết trang thì vòng lại từ đầu. `sure` là false khi còn file nằm trước nó
 * chưa được tìm.
 */
function firstResult(from: TextPoint): { result?: Result; sure: boolean } {
	const { view: first, row, column } = from;
	// Matches are in inline order, but side by side an added line can be above a removed one that comes first in that order
	// Kết quả xếp theo thứ tự một cột, nhưng ở hai cột thì dòng thêm có thể nằm trên một dòng xoá vốn đứng trước nó
	const places = new Map((row ? readingOrder(first.patch?.hunks ?? [], layout) : []).map((item, index) => [item, index]));
	const start = (row && places.get(row)) ?? 0;
	const placeOf = (match: Match) => places.get(match.row) ?? 0;
	const below = first.matches
		?.filter((match) => placeOf(match) >= start && !(match.row === row && match.start < column))
		.reduce<Match | undefined>((best, match) => best && placeOf(best) <= placeOf(match) ? best : match, undefined);
	let sure = true;
	for (const view of orderFrom(first)) {
		const match = view === first ? below : view.matches?.[0];
		if (match) {
			return { result: { view, match }, sure };
		}
		sure &&= !isPending(view);
	}
	const match = first.matches?.[0];
	return { result: match && { view: first, match }, sure };
}

/** Go to the next or the previous result. / Tới kết quả sau hoặc kết quả trước. */
function step(by: 1 | -1): void {
	const results = pageOrder().flatMap((view) => view.matches?.map((match) => ({ view, match })) ?? []);
	if (results.length === 0) {
		return;
	}
	const indexOf = (result?: Result) => results.findIndex(({ view, match }) => view === result?.view && isSame(match, result.match));
	let next = indexOf(current) + by;
	if (indexOf(current) < 0) {
		const from = searchFrom ?? startPoint();
		const first = from ? indexOf(firstResult(from).result) : 0;
		next = by === 1 ? first : first - 1;
	}
	goTo(results[(next + results.length) % results.length]);
	updateFind();
}

/** Compares the place, because searching again makes new objects. / So theo vị trí, vì tìm lại sẽ tạo object mới. */
function isSame(a: Match, b: Match): boolean {
	return a.row === b.row && a.start === b.start;
}

function goTo(result: Result): void {
	const { view, match } = result;
	current = result;
	beforeRefresh = searchFrom = undefined;
	if (view.collapsed) {
		setCollapsed(view, false);
	}
	// Draws it even when it is far from the screen / Vẽ cả khi file đang ở xa màn hình
	show(view);
	const cell = view.diff?.cellsOf(match.row)[0];
	if (!cell) {
		return;
	}
	const offset = hold.offsetOf(cell);
	// A long line wraps, so the result can be far below the top of its cell / Dòng dài bị xuống dòng, nên kết quả có thể nằm sâu dưới mép trên của ô
	const inCell = textRange(cell, match).getBoundingClientRect().top - cell.getBoundingClientRect().top;
	const top = 2 * headerHeight;
	const { height } = textRange(cell, match).getBoundingClientRect();
	// The headers cover only part of it, so move just enough to show it / Tiêu đề chỉ che một phần, nên cuộn vừa đủ để lộ ra
	const isCut = offset + inCell < top && offset + inCell + height > top;
	hold.hold(cell, isOnScreen(result) ? offset : (isCut ? top : Math.max(top, scroller.clientHeight / 3)) - inCell);
}

/** The result is drawn and not covered by the sticky headers. / Kết quả đã được vẽ và không bị tiêu đề dính che. */
function isOnScreen({ view, match }: Result): boolean {
	const cell = view.collapsed ? undefined : view.diff?.drawnCellsOf(match.row)[0];
	if (!cell?.isConnected) {
		return false;
	}
	const { top, bottom } = textRange(cell, match).getBoundingClientRect();
	const screen = scroller.getBoundingClientRect();
	return top >= screen.top + 2 * headerHeight && bottom <= screen.top + scroller.clientHeight;
}

function textRange(cell: HTMLElement, { start, length }: Match): Range {
	const range = document.createRange();
	range.setStart(cell.firstChild!, start);
	range.setEnd(cell.firstChild!, start + length);
	return range;
}

/** Something the search shows may have changed. Many files can finish in one frame, so update once for all. / Phần tìm kiếm đang hiện có thể đã đổi. Nhiều file có thể xong trong cùng một khung hình nên chỉ cập nhật một lần. */
function searchChanged(): void {
	if (findBar.hidden || searchFrame) {
		return;
	}
	searchFrame = requestAnimationFrame(() => {
		searchFrame = 0;
		updateFind();
	});
}

/** Go to the first result once it is known, then update the status and the colors. / Tới kết quả đầu tiên khi đã biết, rồi cập nhật trạng thái và màu. */
function updateFind(): void {
	if (searchFrom) {
		const { result, sure } = views.has(searchFrom.view.box) ? firstResult(searchFrom) : { result: undefined, sure: true };
		if (sure) {
			searchFrom = undefined;
			if (result) {
				goTo(result);
			}
		}
	}
	showFindStatus();
	colorResults();
}

function showFindStatus(): void {
	const { matches, searched, pending, skipped } = searchProgress();
	const isListing = !hasMoreResults && repos.some((repo) => repo.listing);
	previousButton.disabled = nextButton.disabled = matches === 0;
	if (query === '') {
		findCount.textContent = findInput.value !== '' && [...findInput.value].length < MIN_AUTO_SEARCH ? 'Press Enter to search' : '';
		findProgress.textContent = findSkipped.textContent = '';
		return;
	}
	const total = matches.toLocaleString('en-US') + (hasMoreResults ? '+' : '');
	const position = currentPosition();
	if (matches > 0) {
		findCount.textContent = position ? `${position.toLocaleString('en-US')} of ${total}` : `${total} result${matches === 1 ? '' : 's'}`;
	} else {
		// Not known yet while files or lists of files are still loading / Còn file hoặc danh sách file đang tải thì chưa biết được
		findCount.textContent = pending > 0 || isListing ? '' : 'No results';
	}
	findProgress.textContent = pending > 0 ? `searching ${searched}/${searched + pending} files` : isListing ? 'searching…' : '';
	findSkipped.textContent = skipped.length > 0 ? `${skipped.length} file${skipped.length === 1 ? '' : 's'} not searched` : '';
	findSkipped.title = skippedNote(skipped);
}

/** Place of the current result among all results, from 1. / Thứ tự của kết quả đang đứng trong mọi kết quả, tính từ 1. */
function currentPosition(): number | undefined {
	if (!current) {
		return undefined;
	}
	const { view, match } = current;
	const index = view.matches?.findIndex((item) => isSame(item, match)) ?? -1;
	const order = pageOrder();
	const before = order.slice(0, order.indexOf(view)).reduce((sum, { matches }) => sum + (matches?.length ?? 0), 0);
	return index < 0 ? undefined : before + index + 1;
}

function skippedNote(skipped: FileView[]): string {
	const notes: [ReturnType<typeof skipReason>, string][] = [
		['large', 'large, press Load diff to include'],
		['openOnly', 'image, binary or other file without a text diff'],
		['failed', 'could not be loaded'],
		['stale', 'changed after it was listed, press Refresh to include'],
	];
	return notes.flatMap(([reason, note]) => {
		const count = skipped.filter((view) => skipReason(view) === reason).length;
		return count > 0 ? `${count} ${note}` : [];
	}).join('\n');
}

/** Color the results near the screen without touching the tables. / Tô màu các kết quả gần màn hình mà không đụng vào bảng. */
function colorResults(): void {
	if (query === '') {
		CSS.highlights.delete('find');
		CSS.highlights.delete('find-current');
		return;
	}
	const rangesOf = ({ diff, collapsed }: FileView, match: Match) => (collapsed ? [] : diff?.drawnCellsOf(match.row) ?? []).map((cell) => {
		// Unlike a normal range, it costs nothing when the page changes later / Khác range thường, nó không tốn gì khi trang thay đổi về sau
		const text = cell.firstChild!;
		return new StaticRange({ startContainer: text, startOffset: match.start, endContainer: text, endOffset: match.start + match.length });
	});
	// Above the syntax colors / Nằm trên màu cú pháp
	const others = new Highlight();
	const now = new Highlight(...current ? rangesOf(current.view, current.match) : []);
	others.priority = now.priority = 1;
	for (const view of near) {
		for (const match of view.matches ?? []) {
			if (view !== current?.view || !isSame(match, current.match)) {
				rangesOf(view, match).forEach((range) => others.add(range));
			}
		}
	}
	CSS.highlights.set('find', others);
	CSS.highlights.set('find-current', now);
}

/** Color what is drawn of a file near the screen. / Tô màu phần đã vẽ của một file gần màn hình. */
function paint(view: FileView): void {
	if (view.diff && near.has(view)) {
		view.colors?.update(view.diff);
	}
}

function finishRequest(view: FileView, patch: PagePatch | undefined, error = ''): void {
	view.loading = false;
	loading--;
	if (patch) {
		view.patch = patch;
		// They belong to the diff from before a refresh / Chúng thuộc diff của trước lần refresh
		view.colors?.clear();
		view.colors = undefined;
		searchFile(view);
		// The search loads files far from the screen; they are drawn when they come near
		// Tìm kiếm tải cả file ở xa màn hình; khi tới gần thì mới vẽ
		if (near.has(view)) {
			show(view);
		}
	} else {
		view.failed = true;
		setBody(view, notice('Cannot read this file.', openButton(view), error));
	}
	searchChanged();
	requestNext();
}

/** Bring a file's body up to date: load it, draw it or offer a button. / Cập nhật phần thân của một file: tải, vẽ hoặc đưa ra nút. */
function show(view: FileView): void {
	if (view.collapsed) {
		// Expanding comes back here / Khi mở ra sẽ quay lại đây
		return;
	}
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
	// Its preview loads like a diff / Ảnh xem trước được tải như diff
	if (patch?.image || (!patch && count?.openOnly && file.image)) {
		return undefined;
	}
	const known = patch ?? count;
	if (known?.openOnly) {
		return 'open';
	}
	return known?.large && !forced ? 'load' : undefined;
}

function buttonContent(view: FileView, kind: 'load' | 'open'): HTMLElement {
	const { image } = view.file;
	if (kind === 'open') {
		const limit = view.patch?.limit;
		const text = limit === 'line' ? 'This file has a line that is too long to show here.'
			: limit === 'size' ? `This ${image ? 'image' : 'diff'} is too large to show here.`
			: 'This file type is not supported here.';
		return notice(`${text} Open the file to view it.`, openButton(view));
	}
	const button = element('button', 'button', image ? 'Load preview' : 'Load diff');
	button.addEventListener('click', () => {
		button.disabled = true;
		button.textContent = 'Loading…';
		view.patch = undefined;
		view.forced = true;
		request(view);
		// The button goes away, so keep the keyboard on the page / Nút sẽ biến mất, nên giữ bàn phím ở lại trang
		scroller.focus({ preventScroll: true });
	});
	return notice(image ? 'This image is large, so it is not loaded yet.' : 'This file is large, so its diff is not loaded yet. Press the button to see all of it.', button);
}

function openButton(view: FileView): HTMLButtonElement {
	const button = element('button', 'button', 'Open');
	button.addEventListener('click', () => vscode.postMessage({ type: 'openFile', repo: view.repo, run: repos[view.repo].section.run, file: view.index }));
	return button;
}

/** Says why there is no diff, next to what the user can do. `detail` is an error from git. / Nói vì sao không có diff, cạnh việc người dùng làm được. `detail` là lỗi của git. */
function notice(text: string, button?: HTMLButtonElement, detail = ''): HTMLElement {
	const box = element('div', 'note notice');
	box.append(element('span', '', text), ...(detail ? [element('span', 'error', detail)] : []), ...(button ? [button] : []));
	return box;
}

function patchContent(view: FileView, { hunks, stale, image }: PagePatch, { base, head }: Target): HTMLElement {
	const { file } = view;
	if (stale) {
		return element('p', 'note', 'This file changed after it was listed. Press Refresh to see it.');
	}
	if (image) {
		return imageView(image, layout, openButton(view));
	}
	if (file.submodule) {
		return element('p', 'note', submoduleNote(hunks));
	}
	if (file.status === '!' && hunks.length === 0) {
		return element('p', 'note', base === ':index' || head === ':index' ? 'Conflict, not resolved yet: there is no staged version to show.' : 'Conflict, not resolved yet: no difference from HEAD.');
	}
	if (hunks.length === 0) {
		return element('p', 'note', 'No text changes.');
	}
	view.diff = new DiffView(hunks, layout, lineHeight, () => {
		searchChanged();
		paint(view);
	});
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
	view.colors?.clear();
	if (view.diff?.root !== content) {
		view.diff = undefined;
	}
	view.body.style.height = '';
	view.body.replaceChildren(content);
	paint(view);
	if (place?.view === view) {
		returnTo(place);
	}
}

/** Guess the height so the scrollbar stays about right. / Đoán chiều cao để thanh cuộn gần đúng. */
function reserveHeight({ file, box, body, count, outdated, collapsed }: FileView): void {
	if (collapsed || outdated) {
		// Only a header, or still a diff with a real height / Chỉ có tiêu đề, hoặc vẫn còn diff với chiều cao thật
		return;
	}
	const { added, deleted } = count ?? { added: 1, deleted: 0 };
	const hunks = Math.min(MAX_GUESSED_HUNKS, Math.ceil((added + deleted) / HUNK_CHANGED_LINES));
	const lines = layout === 'split' ? Math.max(added, deleted) : added + deleted;
	const height = file.image ? IMAGE_HEIGHT : (lines + hunks * HUNK_EXTRA_LINES) * lineHeight;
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
		// Also a file that is loaded but not drawn / Tính cả file đã tải mà chưa vẽ
		if (view.body.childElementCount === 0) {
			reserveHeight(view);
		}
	}
	// The others are drawn again when they come near / Các file khác được vẽ lại khi tới gần màn hình
	near.forEach(show);
	if (place) {
		returnTo(place);
	}
}

/** Rebuild the trees from the rows and diffs that are there, so nothing is loaded or drawn again. / Dựng lại cây từ các dòng và diff đang có, nên không phải tải hay vẽ lại gì. */
function updateViewMode(): void {
	// A hidden tab has no positions to keep; it comes back here when it is shown / Tab bị che thì không có vị trí để giữ; khi hiện ra sẽ quay lại đây
	if (viewMode === settings.viewMode || scroller.offsetWidth === 0) {
		return;
	}
	viewMode = settings.viewMode;
	const focused = document.activeElement as HTMLElement | null;
	const { scrollTop } = tree;
	keepPlace(() => repos.forEach(arrangeFiles));
	tree.scrollTop = scrollTop;
	// Moving an element takes the keyboard away from it / Dời một phần tử thì nó mất bàn phím
	if (focused !== document.activeElement) {
		(focused?.isConnected ? focused : scroller).focus({ preventScroll: true });
	}
	// The results are the same, but not their numbers / Kết quả vẫn thế, nhưng số thứ tự thì khác
	searchChanged();
}

function arrangeFiles({ files, tree: branch, content }: RepoView): void {
	if (files.length === 0) {
		return;
	}
	const closed = closedFolders(branch);
	const { nodes, order } = fileTree(files.map(({ file }) => file), viewMode, files.map(({ row }) => row));
	branch.replaceChildren(branch.querySelector('summary')!, ...nodes);
	closeFolders(branch, closed);
	const boxes = order.map((index) => files[index].box);
	if (boxes.every((box, index) => box === content.children[index])) {
		return;
	}
	// The browser forgets the height of a file that is moved / Trình duyệt quên chiều cao của file bị dời chỗ
	files.forEach(rememberHeight);
	for (const { box, body, collapsed, openHeight } of files) {
		if (!collapsed && body.childElementCount > 0) {
			box.style.containIntrinsicHeight = `auto ${openHeight}px`;
		}
	}
	content.replaceChildren(...boxes);
}

function returnTo({ view, line, rowOffset, boxOffset }: Place): void {
	// A row of a collapsed file has no position / Dòng của file đang thu gọn thì không có vị trí
	const row = line === undefined || view.collapsed ? undefined : view.diff?.rowAt(line);
	if (row) {
		hold.hold(row, rowOffset);
		return;
	}
	// The file may be shorter now, but must not end up above the screen / File giờ có thể ngắn hơn, nhưng không được nằm hẳn phía trên màn hình
	const isVisible = boxOffset + view.box.offsetHeight > 2 * headerHeight;
	hold.hold(view.box, isVisible ? boxOffset : headerHeight);
}

/** Returns a check for what is at least partly visible under the sticky headers, or further down. / Trả về hàm kiểm tra phần tử có thò ra dưới các tiêu đề dính, hoặc nằm thấp hơn nữa. */
function belowHeaders(): (item: HTMLElement) => boolean {
	const top = scroller.getBoundingClientRect().top + 2 * headerHeight;
	return (item) => item.getBoundingClientRect().bottom > top;
}

/** The first line under the sticky headers. / Dòng đầu tiên nằm dưới các tiêu đề dính. */
function currentPlace(): Place | undefined {
	// Heights may have changed since the last correction / Chiều cao có thể đã đổi từ lần chỉnh trước
	hold.align();
	const isBelowTop = belowHeaders();
	const view = pageOrder().find((item) => near.has(item) && isBelowTop(item.box));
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
			updateViewButton();
			updateLayout();
			updateViewMode();
			break;
		case 'open':
			openPage(data.repos, data.sections);
			break;
		case 'repos':
			openRepos = data.repos;
			updateForms();
			break;
		case 'refs':
			for (const form of [adding?.form, ...repos.map((view) => view.form)]) {
				form?.setRefs(data.path, data.refs, data.head, data.error);
			}
			break;
		case 'commits':
			for (const form of [adding?.form, ...repos.map((view) => view.form)]) {
				form?.setCommits(data.path, data.commits, data.error);
			}
			break;
		case 'section':
			showSection(data.repo, data.section);
			break;
		case 'refreshed':
			refreshSection(data.repo, data.section, data.files, data.empty, data.error);
			break;
		case 'command':
			runCommand(data.command);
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
			showFiles(data.repo, data.files, data.empty);
			queueSearch();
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
		case 'palette':
			palette = data;
			break;
		case 'colors': {
			const view = repos[data.repo].files[data.file];
			// From before the theme changed; the right ones are on their way / Có từ trước khi đổi theme; màu đúng đang được gửi tới
			if (view.patch && palette?.version === data.version) {
				view.colors?.clear();
				view.colors = new SyntaxColors(view.patch.hunks, data.hunks, palette.colors);
				paint(view);
			}
			break;
		}
	}
});
new ResizeObserver(() => {
	updateLayout();
	updateViewMode();
}).observe(scroller);
vscode.postMessage({ type: 'ready' });
