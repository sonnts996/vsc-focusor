import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CompareCancelledError, CompareFile, flipHunks, GitDiff, isHash, LineCount, MISSING } from './gitDiff';
import type { EmptyInfo, FileMenuContext, Hunk, MessageFromPage, MessageToPage, PageCommand, PageCommit, PageCount, PageFile, PageImage, PagePatch, PageRepo, PageSection, PageSettings, Side, Target, ViewMode } from './protocol';
import { Syntax } from './syntax';

export interface CompareRepo extends PageRepo {
	includeUntracked: boolean;
}

/** What every Compare tab needs from the extension. / Những gì mỗi tab Compare cần từ extension. */
export interface CompareHost {
	extensionUri: vscode.Uri;
	gitDiff: GitDiff;
	/** Repos that are open now. / Các repo đang mở. */
	listRepos(): CompareRepo[];
	/** May fire when nothing changed. / Có thể báo cả khi không có gì đổi. */
	onDidChangeRepos: vscode.Event<void>;
	/** The file as git has it at `ref`; an empty `ref` is the index. / File theo bản git ở `ref`; `ref` trống là index. */
	toGitUri(filePath: string, ref: string): vscode.Uri | undefined;
	/** Fetch all remotes of a repo. / Fetch mọi remote của một repo. */
	fetch(repoPath: string): Promise<void>;
}

/** One repo and what to compare in it. / Một repo và cách so trong repo đó. */
interface Choice {
	repo: CompareRepo;
	target: Target;
}

/** What the page may choose in one repo. / Những gì trang được chọn trong một repo. */
interface Offer {
	repo: CompareRepo;
	refs: Set<string>;
	/** Last list sent. / Danh sách gửi gần nhất. */
	commits?: PageCommit[];
	/** Hashes of commits the page looked up, kept in every later list. / Mã các commit trang đã tìm, giữ lại trong mọi danh sách sau đó. */
	found: Set<string>;
	/** Number of commit lists started; 0 when the page never asked. / Số lần đã lấy danh sách commit; 0 là trang chưa từng hỏi. */
	commitLists: number;
}

/** One run of one repo. Compare, Refresh and Fetch replace the whole object. / Một lần chạy của một repo. Compare, Refresh và Fetch thay cả object. */
interface Section {
	run: number;
	repo: CompareRepo;
	target: Target;
	cancellation: vscode.CancellationTokenSource;
	files?: CompareFile[];
	pageFiles?: PageFile[];
	/** See the `files` message. / Xem tin nhắn `files`. */
	empty?: EmptyInfo;
	counts?: (PageCount | null)[];
	error?: string;
	/** Patches on the page, in git's direction, to color again when the theme changes. / Các patch đang có trên trang, theo chiều của git, để tô lại khi đổi theme. */
	patches: Map<number, Hunk[]>;
	/** Files that have colors on the page. / Các file đang có màu trên trang. */
	colored: Set<number>;
	/** A newer run still reading its list; this one stays in use until then. / Lần chạy mới hơn đang đọc danh sách; tới lúc đó vẫn dùng lần chạy này. */
	next?: Section;
}

// Past either of these, a diff loads only when the user asks / Vượt một trong hai mức này thì diff chỉ tải khi người dùng yêu cầu
const LARGE_DIFF_LINES = 1000;
const LARGE_PATCH_BYTES = 512 * 1024;
// Past this the page cannot show the diff at all / Vượt mức này thì trang không hiển thị diff nữa
const MAX_PATCH_BYTES = 10 * 1024 * 1024;
// One line cannot be drawn in pieces, and a very long one freezes the page / Một dòng không chia ra vẽ dần được, dòng quá dài sẽ làm đơ trang
const MAX_LINE_LENGTH = 200_000;
// Both sides together; past this an image loads only when the user asks / Tính cả hai vế; vượt mức này thì ảnh chỉ tải khi người dùng yêu cầu
const AUTO_IMAGE_BYTES = 2 * 1024 * 1024;
// For one side; past this the page only offers to open it / Tính một vế; vượt mức này thì trang chỉ cho mở file
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
// Past this a side is colored from the diff alone / Vượt mức này thì một vế chỉ được tô màu dựa vào diff
const MAX_COLOR_BYTES = 2 * 1024 * 1024;
/** Images the page can decode, by extension. / Các loại ảnh trang giải mã được, theo đuôi file. */
const IMAGE_TYPES = new Map([
	['.png', 'image/png'],
	['.jpg', 'image/jpeg'],
	['.jpeg', 'image/jpeg'],
	['.gif', 'image/gif'],
	['.webp', 'image/webp'],
	['.bmp', 'image/bmp'],
	['.ico', 'image/x-icon'],
	['.avif', 'image/avif'],
]);
const VIEW_MODES: readonly ViewMode[] = ['list', 'tree', 'compact'];

/**
 * One Compare tab: one section per repo, read-only.
 * Một tab Compare: mỗi repo một section, chỉ đọc.
 */
export class ComparePanel {
	private static readonly panels = new Map<number, ComparePanel>();
	private static nextId = 1;
	/** Shared by all tabs, and gone with the last one. / Dùng chung cho mọi tab, và mất cùng tab cuối cùng. */
	private static syntax: Syntax | undefined;

	private readonly id = ComparePanel.nextId++;
	private readonly syntax: Syntax;
	private readonly sections: Section[] = [];
	private readonly cancellation = new vscode.CancellationTokenSource();
	/** Repos, refs and commits the page may choose, by repo path. / Repo, ref và commit trang được phép chọn, theo đường dẫn repo. */
	private offered = new Map<string, Offer>();
	private nextRun = 1;
	private ready = false;
	private lastRefresh = 0;
	/** Version of the palette the page has. / Version của bảng màu trang đang có. */
	private palette?: number;
	/** Repos being fetched, by path. / Các repo đang fetch, theo đường dẫn. */
	private readonly fetching = new Set<string>();

	/**
	 * Open a tab. Repos passed in are compared right away; without any, the page shows the form.
	 * A tab that already shows the same compare is brought to the front instead, without reloading.
	 * Mở một tab. Repo truyền vào được so ngay; không có repo nào thì trang hiện form.
	 * Nếu có tab đang hiện đúng compare đó thì chỉ đưa tab ấy lên trước, không tải lại.
	 */
	static open(host: CompareHost, choices: Choice[]): void {
		const same = [...ComparePanel.panels.values()].filter((open) => open.shows(choices));
		if (same.length > 0) {
			// Editing can make two tabs equal; do not jump away from the one in front / Edit có thể làm hai tab giống nhau; đừng nhảy khỏi tab đang ở trước
			(same.find(({ panel }) => panel.active) ?? same[0]).panel.reveal();
			return;
		}
		const panel = vscode.window.createWebviewPanel(
			'focusor.compare',
			'Compare',
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				// Loaded diffs and the scroll position survive switching tabs / Giữ diff đã tải và vị trí cuộn khi chuyển tab
				retainContextWhenHidden: true,
				localResourceRoots: [
					vscode.Uri.joinPath(host.extensionUri, 'out', 'webview'),
					vscode.Uri.joinPath(host.extensionUri, 'resources'),
				],
			}
		);
		new ComparePanel(panel, host, choices);
	}

	/**
	 * Open the file a context menu was shown on, in a new tab.
	 * Mở file mà context menu vừa hiện trên đó, trong tab mới.
	 */
	static async openLocalFile(target?: FileMenuContext): Promise<void> {
		const section = ComparePanel.panels.get(target?.comparePage ?? -1)?.sections[target?.compareRepo ?? -1];
		// The section may have been compared again while the menu was open / Section có thể đã được so lại trong lúc menu đang mở
		const file = listedFile(section, target?.compareRun, target?.compareFile);
		if (section && file) {
			await ComparePanel.openFromDisk(section.repo.path, file);
		}
	}

	/** Pass a command to the tab in front, if it is a Compare tab. / Chuyển lệnh cho tab đang ở trước, nếu đó là tab Compare. */
	static runInActive(command: PageCommand): void {
		[...ComparePanel.panels.values()].find(({ panel }) => panel.active)?.post({ type: 'command', command });
	}

	private static async openFromDisk(repoPath: string, file: CompareFile): Promise<void> {
		const uri = vscode.Uri.file(path.join(repoPath, file.path));
		// The list may be old by now / Danh sách lúc này có thể đã cũ
		const stat = await vscode.workspace.fs.stat(uri).then((found) => found, () => undefined);
		if (!stat || !(stat.type & vscode.FileType.File)) {
			vscode.window.showWarningMessage(`Focusor: "${file.path}" is no longer a file on this machine.`);
			return;
		}
		await vscode.commands.executeCommand('vscode.open', uri, { preview: false });
	}

	private constructor(
		private readonly panel: vscode.WebviewPanel,
		private readonly host: CompareHost,
		choices: Choice[]
	) {
		ComparePanel.panels.set(this.id, this);
		this.syntax = ComparePanel.syntax ??= new Syntax();
		const listeners = [
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (event.affectsConfiguration('diffEditor') || event.affectsConfiguration('focusor.compare.viewMode')) {
					this.post({ type: 'settings', settings: readSettings() });
				}
			}),
			// Repos can open late, for example right after VS Code starts / Repo có thể mở muộn, ví dụ ngay sau khi VS Code khởi động
			host.onDidChangeRepos(() => {
				const before = [...this.offered.keys()].join('\0');
				this.offerRepos();
				if ([...this.offered.keys()].join('\0') !== before) {
					this.post({ type: 'repos', repos: this.offeredRepos() });
				}
			}),
			this.syntax.onDidChange(() => {
				for (const section of this.sections) {
					for (const file of section.patches.keys()) {
						void this.sendColors(section, file);
					}
				}
			}),
		];
		panel.onDidDispose(() => {
			ComparePanel.panels.delete(this.id);
			listeners.forEach((listener) => listener.dispose());
			if (ComparePanel.panels.size === 0) {
				ComparePanel.syntax?.dispose();
				ComparePanel.syntax = undefined;
			}
			// Drops git commands that are queued or running for this tab / Bỏ các lệnh git đang chờ hoặc đang chạy cho tab này
			this.cancellation.cancel();
			this.cancellation.dispose();
			this.sections.forEach(dropRun);
		});
		panel.webview.onDidReceiveMessage((message: MessageFromPage) => this.receive(message));
		panel.webview.html = pageHtml(panel.webview, host.extensionUri, this.id);
		this.offerRepos();
		// Start listing while the page is still loading / Lấy danh sách ngay khi trang còn đang nạp
		choices.forEach(({ repo, target }, index) => this.startSection(index, repo, target));
	}

	/** The order of the repos does not matter. / Không xét thứ tự repo. */
	private shows(choices: Choice[]): boolean {
		return this.sections.length === choices.length
			&& this.sections.every(({ repo, target }) => choices.some((choice) => choice.repo.path === repo.path && isSameTarget(choice.target, target)));
	}

	private receive(message: MessageFromPage): void {
		switch (message.type) {
			case 'ready':
				this.sendAll();
				break;
			case 'listRefs':
				void this.sendRefs(message.path);
				break;
			case 'listCommits':
				void this.sendCommits(message.path, message.hash);
				break;
			case 'compare':
				this.compare(message.repo, message.path, message.target);
				break;
			case 'swap':
				this.swap(message.repo, message.run);
				break;
			case 'refresh':
				void this.refresh();
				break;
			case 'fetch':
				void this.fetch(message.path);
				break;
			case 'openRepo':
				this.openRepo(message.repo, message.run);
				break;
			case 'setViewMode':
				void setViewMode(message.mode);
				break;
			case 'load':
				void this.loadPatch(message.repo, message.run, message.file, message.force);
				break;
			case 'openFile':
				void this.openFile(message.repo, message.run, message.file);
				break;
		}
	}

	private offerRepos(): void {
		const before = this.offered;
		this.offered = new Map(this.host.listRepos().map((repo) => [repo.path, { refs: new Set(), found: new Set(), commitLists: 0, ...before.get(repo.path), repo }]));
	}

	private offeredRepos(): PageRepo[] {
		return [...this.offered.values()].map(({ repo }) => ({ name: repo.name, path: repo.path }));
	}

	private async sendRefs(repoPath: string): Promise<void> {
		if (!this.offered.has(repoPath)) {
			return;
		}
		try {
			const { refs, head, tagError } = await this.host.gitDiff.listRefs(repoPath, this.cancellation.token);
			const offer = this.offered.get(repoPath);
			if (offer) {
				offer.refs = new Set(refs.map(({ ref }) => ref));
				this.post({ type: 'refs', path: repoPath, refs, head, error: tagError && `Cannot list tags. ${tagError}` });
			}
		} catch (error) {
			if (!(error instanceof CompareCancelledError)) {
				this.post({ type: 'refs', path: repoPath, refs: [], head: {}, error: `Cannot list branches and tags. ${errorText(error)}` });
			}
		}
	}

	/** With `hash`, look for that commit first. / Có `hash` thì tìm commit đó trước. */
	private async sendCommits(repoPath: string, hash?: string): Promise<void> {
		const { gitDiff } = this.host;
		const { token } = this.cancellation;
		let list: number | undefined;
		// Read again after each wait, because the open repos may have changed / Đọc lại sau mỗi lần chờ, vì các repo đang mở có thể đã đổi
		const offer = () => this.offered.get(repoPath);
		if (!offer()) {
			return;
		}
		try {
			if (hash !== undefined) {
				const commit = await gitDiff.findCommit(repoPath, hash, token);
				const { commits, found } = offer() ?? {};
				if (commits && (!commit || commits.some((known) => known.hash === commit.hash))) {
					// Nothing to add, but the page waits for an answer / Không có gì để thêm, nhưng trang đang chờ trả lời
					this.post({ type: 'commits', path: repoPath, commits });
					return;
				}
				if (commit) {
					found?.add(commit.hash);
				}
			}
			const started = offer();
			if (!started) {
				return;
			}
			list = ++started.commitLists;
			// Edit must be able to show the commits in use, however old / Edit phải hiện lại được các commit đang dùng, dù cũ đến đâu
			const commits = await gitDiff.listCommits(repoPath, [...this.usedCommits(repoPath), ...started.found], token);
			const current = offer();
			// A newer list has everything this one has / Danh sách mới hơn có đủ mọi thứ của danh sách này
			if (current?.commitLists === list) {
				current.commits = commits;
				this.post({ type: 'commits', path: repoPath, commits });
			}
		} catch (error) {
			if (!(error instanceof CompareCancelledError) && (list === undefined || offer()?.commitLists === list)) {
				this.post({ type: 'commits', path: repoPath, commits: [], error: `Cannot list commits. ${errorText(error)}` });
			}
		}
	}

	/** Commits a repo is compared by on this page. / Các commit mà trang này đang dùng để so một repo. */
	private usedCommits(repoPath: string): string[] {
		return this.sections.flatMap(({ repo, target }) => repo.path === repoPath ? [target.base, target.head].filter(isHash) : []);
	}

	/** Only accept what this page was offered. / Chỉ nhận những gì đã gửi cho trang chọn. */
	private compare(index = this.sections.length, repoPath: string, target: Target): void {
		const offer = this.offered.get(repoPath);
		const hasCommit = (hash: string) => offer?.commits?.some((commit) => commit.hash === hash);
		const allows = (side?: Side) => side !== undefined && (side === 'HEAD' || side === ':worktree' || side === ':index' || offer?.refs.has(side) || hasCommit(side));
		const { base, head }: Partial<Target> = target ?? {};
		// The working tree or the index has nothing to compare with itself / Working tree hoặc index không có gì để so với chính nó
		const allowed = allows(base) && allows(head) && !(base === head && base?.startsWith(':'));
		const inUse = this.sections.some(({ repo }, i) => i !== index && repo.path === repoPath);
		if (!offer || !allowed || inUse || (index !== this.sections.length && !this.sections[index])) {
			console.warn('Focusor: ignored a compare request that was not offered');
			return;
		}
		this.startSection(index, offer.repo, target);
	}

	/**
	 * Uses the choice kept here, so it also works in a tab that never asked for the refs or commits.
	 * Dùng lựa chọn đang giữ ở đây, nên chạy được cả ở tab chưa từng hỏi danh sách ref hay commit.
	 */
	private swap(index: number, run: number): void {
		// The section may have been compared again after the click / Section có thể đã được so lại sau khi bấm
		const section = this.sections.find((item, i) => i === index && item.run === run);
		if (!section) {
			return;
		}
		const { base, head } = section.target;
		this.startSection(index, this.currentRepo(section), { base: head, head: base });
	}

	private startSection(index: number, repo: CompareRepo, target: Target): void {
		const old = this.sections[index];
		if (old) {
			dropRun(old);
		}
		this.sections[index] = this.newRun(repo, target);
		this.panel.title = `Compare: ${this.sections.length === 1 ? this.sections[0].repo.name : `${this.sections.length} repositories`}`;
		this.post({ type: 'section', repo: index, section: pageSection(this.sections[index]) });
		void this.loadSection(this.sections[index]);
	}

	private openRepo(index: number, run: number): void {
		// The section may have been compared again after the click / Section có thể đã được so lại sau khi bấm
		const section = this.sections.find((item, i) => i === index && item.run === run);
		if (section) {
			ComparePanel.open(this.host, [{ repo: this.currentRepo(section), target: section.target }]);
		}
	}

	/** Settings such as `git.untrackedChanges` may have changed. / Cấu hình như `git.untrackedChanges` có thể đã đổi. */
	private currentRepo({ repo }: Section): CompareRepo {
		return this.host.listRepos().find(({ path }) => path === repo.path) ?? repo;
	}

	private newRun(repo: CompareRepo, target: Target): Section {
		return { run: this.nextRun++, repo, target, cancellation: new vscode.CancellationTokenSource(), patches: new Map(), colored: new Set() };
	}

	private async refresh(): Promise<void> {
		const id = ++this.lastRefresh;
		await Promise.all(this.sections.map((section) => this.reload(section)));
		if (id === this.lastRefresh) {
			this.post({ type: 'refreshDone' });
		}
	}

	/** Read a section again. The page keeps the old diffs until the new list is ready. / Đọc lại một section. Trang giữ diff cũ tới khi có danh sách mới. */
	private async reload(section: Section): Promise<void> {
		if (section.next) {
			dropRun(section.next);
		}
		const next = section.next = this.newRun(this.currentRepo(section), section.target);
		if (!await this.readFiles(next)) {
			return;
		}
		section.next = undefined;
		dropRun(section);
		const index = this.sections.indexOf(section);
		this.sections[index] = next;
		this.post({ type: 'refreshed', repo: index, section: pageSection(next), files: next.pageFiles, empty: next.empty, error: next.error });
		void this.readCounts(next);
	}

	private async fetch(repoPath: string): Promise<void> {
		const find = () => this.sections.find(({ repo }) => repo.path === repoPath);
		if (this.fetching.has(repoPath)) {
			return;
		}
		const name = find()?.repo.name;
		if (name !== undefined) {
			this.fetching.add(repoPath);
			try {
				await this.host.fetch(repoPath);
			} catch (error) {
				if (!this.cancellation.token.isCancellationRequested) {
					void vscode.window.showErrorMessage(`Focusor: Cannot fetch "${name}". ${fetchErrorText(error)}`);
				}
			}
			this.fetching.delete(repoPath);
			if (this.cancellation.token.isCancellationRequested) {
				return;
			}
			// Also after an error, because other remotes may have been fetched / Lỗi cũng đọc lại, vì các remote khác có thể đã fetch được
			// The section may have been replaced meanwhile / Trong lúc đó section có thể đã bị thay
			const section = find();
			await Promise.all([
				this.sendRefs(repoPath),
				this.offered.get(repoPath)?.commitLists ? this.sendCommits(repoPath) : undefined,
				section && this.reload(section),
			]);
		}
		this.post({ type: 'fetchDone', path: repoPath });
	}

	private post(message: MessageToPage): void {
		if (this.ready && !this.cancellation.token.isCancellationRequested) {
			void this.panel.webview.postMessage(message);
		}
	}

	/**
	 * Send everything known so far. The page starts over when its tab moves to another window.
	 * Gửi mọi thứ đã có. Trang chạy lại từ đầu khi tab được chuyển sang cửa sổ khác.
	 */
	private sendAll(): void {
		this.ready = true;
		this.palette = undefined;
		this.post({ type: 'settings', settings: readSettings() });
		this.post({ type: 'open', repos: this.offeredRepos(), sections: this.sections.map(pageSection) });
		for (const section of this.sections) {
			this.sendList(section);
			this.sendCounts(section);
		}
	}

	/** Send something about a run, unless Compare replaced that run. / Gửi dữ liệu của một lần chạy, trừ khi nó đã bị lần Compare sau thay. */
	private postFor(section: Section, message: (repo: number) => MessageToPage): void {
		const index = this.sections.indexOf(section);
		if (index >= 0) {
			this.post(message(index));
		}
	}

	private sendList(section: Section): void {
		const { pageFiles: files, empty, error } = section;
		if (error !== undefined) {
			this.postFor(section, (repo) => ({ type: 'repoError', repo, message: error }));
		} else if (files) {
			this.postFor(section, (repo) => ({ type: 'files', repo, files, empty }));
		}
	}

	private sendCounts(section: Section): void {
		const { counts } = section;
		if (counts) {
			this.postFor(section, (repo) => ({ type: 'counts', repo, counts }));
		}
	}

	private async loadSection(section: Section): Promise<void> {
		if (await this.readFiles(section)) {
			this.sendList(section);
			await this.readCounts(section);
		}
	}

	/** Returns false when the run was dropped. / Trả về false khi lần chạy đã bị bỏ. */
	private async readFiles(section: Section): Promise<boolean> {
		const { path: repoPath, includeUntracked } = section.repo;
		const { token } = section.cancellation;
		try {
			const files = await this.host.gitDiff.listFiles(repoPath, section.target, token, includeUntracked);
			if (files.length === 0) {
				section.empty = await this.host.gitDiff.describeEmpty(repoPath, section.target, includeUntracked, token);
			}
			if (files[0]?.source.reversed) {
				// A rename is shown under its other name / File đổi tên được hiện theo tên kia
				files.sort((a, b) => (pagePaths(a).path < pagePaths(b).path ? -1 : 1));
			}
			section.pageFiles = await Promise.all(files.map(async (file) => ({
				...pagePaths(file),
				status: pageStatus(file),
				submodule: file.submodule,
				local: !file.submodule && await isOnDisk(repoPath, file),
				image: isImage(file),
			})));
			section.files = files;
		} catch (error) {
			if (error instanceof CompareCancelledError) {
				return false;
			}
			section.error = errorText(error);
		}
		return !token.isCancellationRequested;
	}

	private async readCounts(section: Section): Promise<void> {
		const { repo: { path: repoPath }, cancellation: { token } } = section;
		if (!section.files) {
			return;
		}
		try {
			const counts = await this.host.gitDiff.countLines(repoPath, section.files, token);
			section.counts = section.files.map((file) => {
				const count = counts.get(file.path);
				return count ? pageCount(file, count) : null;
			});
			this.sendCounts(section);
		} catch (error) {
			if (!(error instanceof CompareCancelledError)) {
				// Diffs still work without line counts / Không có số dòng thì diff vẫn xem được
				console.warn('Focusor: cannot count changed lines', error);
			}
		}
	}

	private async loadPatch(index: number, run: number, fileIndex: number, force: boolean): Promise<void> {
		const section = this.sections[index];
		const file = listedFile(section, run, fileIndex);
		if (!file) {
			return;
		}
		const { gitDiff } = this.host;
		const { repo: { path: repoPath }, cancellation: { token } } = section;
		try {
			if (!force && !file.submodule) {
				// Find out first, so git never prepares a patch that will not be shown / Xem trước, để git không phải tạo patch mà trang sẽ không hiện
				let count = section.counts?.[fileIndex];
				if (!count) {
					const single = await gitDiff.countFile(repoPath, file, token);
					count = single && pageCount(file, single);
				}
				if (count?.openOnly || count?.large) {
					const { openOnly, large } = count;
					if (openOnly && isImage(file)) {
						const patch = await this.imagePatch(section, file, force);
						this.postFor(section, (repo) => ({ type: 'patch', repo, file: fileIndex, patch }));
						return;
					}
					this.postFor(section, (repo) => ({ type: 'patch', repo, file: fileIndex, patch: { hunks: [], openOnly, large, stale: false } }));
					return;
				}
			}
			const { hunks, binary, tooLarge, stale } = await gitDiff.loadPatch(repoPath, file, token, force ? MAX_PATCH_BYTES : LARGE_PATCH_BYTES);
			if (binary && isImage(file)) {
				const patch = await this.imagePatch(section, file, force);
				this.postFor(section, (repo) => ({ type: 'patch', repo, file: fileIndex, patch }));
				return;
			}
			const hasLongLine = hunks.some(({ rows }) => rows.some(({ text }) => text.length > MAX_LINE_LENGTH));
			const limit = force && tooLarge ? 'size' : hasLongLine ? 'line' : undefined;
			const openOnly = binary || limit !== undefined;
			this.postFor(section, (repo) => ({ type: 'patch', repo, file: fileIndex, patch: { hunks: openOnly ? [] : file.source.reversed ? flipHunks(hunks) : hunks, openOnly, large: tooLarge, stale, limit } }));
			if (!openOnly && !stale && !file.submodule && hunks.length > 0) {
				section.patches.set(fileIndex, hunks);
				// Not awaited: the diff is there already, colors come when they are ready / Không chờ: diff đã có rồi, màu xong lúc nào thì tới lúc đó
				void this.sendColors(section, fileIndex);
			}
		} catch (error) {
			if (!(error instanceof CompareCancelledError)) {
				this.postFor(section, (repo) => ({ type: 'patchError', repo, file: fileIndex, message: errorText(error) }));
			}
		}
	}

	/** Colors for a diff the page already has. / Màu cho một diff mà trang đã có. */
	private async sendColors(section: Section, fileIndex: number): Promise<void> {
		const { repo: { path: repoPath }, cancellation: { token } } = section;
		const file = section.files![fileIndex];
		const hunks = section.patches.get(fileIndex)!;
		try {
			const result = await this.syntax.colorize({
				oldPath: file.oldPath ?? file.path,
				path: file.path,
				hunks,
				read: async (side) => (await this.host.gitDiff.readSide(repoPath, file, side, MAX_COLOR_BYTES, token))?.data?.toString('utf8'),
				token,
			});
			if (!result) {
				// The page would keep the colors of the theme before / Nếu không báo thì trang giữ màu của theme trước
				if (section.colored.delete(fileIndex) && this.palette !== undefined) {
					const version = this.palette;
					this.postFor(section, (repo) => ({ type: 'colors', repo, file: fileIndex, version, hunks: [] }));
				}
				return;
			}
			section.colored.add(fileIndex);
			const { version, colors, base, head } = result;
			const { reversed } = file.source;
			// Turning a diff around moves rows, but line numbers still say which one it is / Đảo diff làm các dòng đổi chỗ, nhưng số dòng vẫn cho biết đó là dòng nào
			const lines = (reversed ? flipHunks(hunks) : hunks).map(({ rows }) => rows.map(({ kind, oldLine, newLine }) => {
				const inBase = kind === (reversed ? 'add' : 'delete');
				const line = reversed ? (inBase ? newLine : oldLine) : (inBase ? oldLine : newLine);
				return (inBase ? base : head).get(line!) ?? [];
			}));
			if (this.palette !== version) {
				this.palette = version;
				this.post({ type: 'palette', version, colors });
			}
			this.postFor(section, (repo) => ({ type: 'colors', repo, file: fileIndex, version, hunks: lines }));
		} catch (error) {
			if (!(error instanceof CompareCancelledError)) {
				// The diff can be read without colors / Không có màu thì diff vẫn đọc được
				console.warn('Focusor: cannot color a diff', error);
			}
		}
	}

	/** Both sides of an image, unless it is too large. / Cả hai vế của ảnh, trừ khi ảnh quá lớn. */
	private async imagePatch({ repo, cancellation: { token } }: Section, file: CompareFile, force: boolean): Promise<PagePatch> {
		if (!force && (file.bytes ?? 0) > AUTO_IMAGE_BYTES) {
			return { hunks: [], openOnly: false, large: true, stale: false };
		}
		const sides = await Promise.all((['base', 'head'] as const).map((side) => this.host.gitDiff.readSide(repo.path, file, side, MAX_IMAGE_BYTES, token))).catch((error) => {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return undefined;
			}
			throw error;
		});
		if (!sides) {
			// Deleted from disk since it was listed / Đã bị xoá khỏi ổ đĩa sau khi lấy danh sách
			return { hunks: [], openOnly: false, large: false, stale: true };
		}
		const [base, head] = sides;
		if (base?.tooLarge || head?.tooLarge) {
			return { hunks: [], openOnly: true, large: false, stale: false, limit: 'size' };
		}
		const toImage = (name: string, data?: Buffer): PageImage | undefined => data && {
			type: imageType(name) ?? '',
			// A Buffer would be turned into JSON on its way to the page / Buffer sẽ bị đổi thành JSON trên đường tới trang
			data: new Uint8Array(data),
		};
		const old = toImage(file.oldPath ?? file.path, base?.data);
		const current = toImage(file.path, head?.data);
		return { hunks: [], openOnly: true, large: false, stale: false, image: file.source.reversed ? { base: current, head: old } : { base: old, head: current } };
	}

	/**
	 * Open the compare side of a file in a new tab, or the base side when the page shows the file as deleted.
	 * Mở vế compare của một file trong tab mới, hoặc vế base khi trang hiện file là đã xoá.
	 */
	private async openFile(index: number, run: number, fileIndex: number): Promise<void> {
		const section = this.sections[index];
		const file = listedFile(section, run, fileIndex);
		if (!file) {
			return;
		}
		const { base, head, reversed } = file.source;
		// Untracked files and some conflicts have no mode; the copy on disk is the one to open / File untracked và một số conflict không có mode; bản cần mở là bản trên ổ đĩa
		const inBase = (file.oldMode ?? MISSING) !== MISSING;
		const inHead = file.status !== 'D' && file.newMode !== MISSING;
		const opensBase = reversed ? inBase : !inHead;
		const side = opensBase ? base : head;
		if (side.kind === 'worktree') {
			await ComparePanel.openFromDisk(section.repo.path, file);
			return;
		}
		const ref = side.kind === 'commit' ? side.commit : '';
		const name = opensBase ? file.oldPath ?? file.path : file.path;
		const uri = this.host.toGitUri(path.join(section.repo.path, name), ref);
		if (!uri) {
			vscode.window.showWarningMessage('Focusor: Git is not available.');
			return;
		}
		// The tab would otherwise look the same as the file on disk / Không ghi thêm thì tab trông giống hệt file trên ổ đĩa
		await vscode.commands.executeCommand('vscode.open', uri, { preview: false }, `${path.basename(name)} (${ref.slice(0, 7) || 'Staged'})`);
	}
}

/** Stop everything a run still has queued or running. / Dừng mọi việc mà một lần chạy còn đang chờ hoặc đang làm. */
function dropRun({ cancellation, next }: Section): void {
	cancellation.cancel();
	cancellation.dispose();
	if (next) {
		dropRun(next);
	}
}

function isSameTarget(a: Target, b: Target): boolean {
	return a.base === b.base && a.head === b.head;
}

/** The file a message is about, if it is in the list of that run. / File mà tin nhắn nói tới, nếu có trong danh sách của lần chạy đó. */
function listedFile(section: Section | undefined, run?: number, index?: number): CompareFile | undefined {
	return section?.run === run && Number.isInteger(index) ? section?.files?.[index!] : undefined;
}

/** Names as the page shows them, from base to compare. / Tên như trang hiển thị, từ base sang compare. */
function pagePaths({ path: name, oldPath, source }: CompareFile): Pick<PageFile, 'path' | 'oldPath'> {
	return source.reversed && oldPath !== undefined ? { path: oldPath, oldPath: name } : { path: name, oldPath };
}

function pageStatus({ status, source }: CompareFile): PageFile['status'] {
	if (!source.reversed) {
		return status;
	}
	// An untracked file is only in the working tree, which is the base here / File untracked chỉ có ở working tree, mà ở đây đó là base
	return status === 'A' || status === 'U' ? 'D' : status === 'D' ? 'A' : status;
}

function pageCount(file: CompareFile, { binary, tooLarge = false, ...count }: LineCount): PageCount {
	const [added, deleted] = file.source.reversed ? [count.deleted, count.added] : [count.added, count.deleted];
	const lines = added + deleted;
	// Without changed lines the patch is short however big the file is / Không có dòng thay đổi thì patch luôn ngắn, dù file lớn đến đâu
	const large = !binary && (tooLarge || lines > LARGE_DIFF_LINES || (lines > 0 && (file.bytes ?? 0) > LARGE_PATCH_BYTES));
	return { added, deleted, unknown: binary || tooLarge, openOnly: binary, large };
}

function imageType(name: string): string | undefined {
	return IMAGE_TYPES.get(path.extname(name).toLowerCase());
}

function isImage({ path: name, submodule }: CompareFile): boolean {
	return !submodule && imageType(name) !== undefined;
}

function pageSection({ run, repo, target }: Section): PageSection {
	return { run, repo: { name: repo.name, path: repo.path }, target };
}

/** Whether there is a file to open on this machine. / Trên máy có file để mở không. */
async function isOnDisk(repoPath: string, file: CompareFile): Promise<boolean> {
	// Git just looked at the disk, so no need to look again / Git vừa xem ổ đĩa nên không cần xem lại
	if (file.source.head.kind === 'worktree' && !(file.unchanged && !file.newMode)) {
		// A conflict can be missing on disk too, so the status is not enough / Conflict cũng có thể không còn trên ổ đĩa, nên chỉ xem trạng thái là chưa đủ
		return file.newMode !== MISSING;
	}
	// The newer side is a commit or the index, which can differ from the disk / Vế mới là commit hoặc index, có thể khác với ổ đĩa
	return fs.promises.stat(path.join(repoPath, file.path)).then((stat) => stat.isFile(), () => false);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The Git extension keeps the reason in `stderr`. / Git extension để lý do ở `stderr`. */
function fetchErrorText(error: unknown): string {
	const { stderr } = (error ?? {}) as { stderr?: string };
	const reasons = (stderr ?? '').split('\n').filter((line) => /^(fatal|error): /.test(line)).join(' ');
	// A remote URL can hold a password / URL của remote có thể chứa mật khẩu
	return (reasons || errorText(error)).replace(/:\/\/[^/@\s]+@/g, '://');
}

/** The setting event then tells every open tab. / Sau đó sự kiện đổi cấu hình sẽ báo cho mọi tab đang mở. */
async function setViewMode(mode: ViewMode): Promise<void> {
	if (!VIEW_MODES.includes(mode)) {
		console.warn('Focusor: ignored an unknown view mode');
		return;
	}
	const config = vscode.workspace.getConfiguration('focusor');
	// A value in the workspace wins over the user's, so saving to the user settings would do nothing
	// Giá trị trong workspace được ưu tiên hơn của người dùng, nên lưu vào cấu hình người dùng sẽ không có tác dụng
	const isInWorkspace = config.inspect('compare.viewMode')?.workspaceValue !== undefined;
	try {
		await config.update('compare.viewMode', mode, isInWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
	} catch (error) {
		void vscode.window.showErrorMessage(`Focusor: Cannot save the view mode. ${errorText(error)}`);
	}
}

function readSettings(): PageSettings {
	const config = vscode.workspace.getConfiguration('diffEditor');
	const viewMode = vscode.workspace.getConfiguration('focusor').get<ViewMode>('compare.viewMode', 'compact');
	return {
		// settings.json can hold anything / settings.json có thể chứa giá trị bất kỳ
		viewMode: VIEW_MODES.includes(viewMode) ? viewMode : 'compact',
		sideBySide: config.get('renderSideBySide', true),
		inlineWidth: config.get('useInlineViewWhenSpaceIsLimited', true) ? config.get('renderSideBySideInlineBreakpoint', 900) : 0,
	};
}

function pageHtml(webview: vscode.Webview, extensionUri: vscode.Uri, id: number): string {
	const nonce = randomBytes(16).toString('hex');
	const script = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'compare.js'));
	const style = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'compare.css'));
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
	<link rel="stylesheet" href="${style}">
	<title>Compare</title>
</head>
<body data-vscode-context='{"comparePage":${id}}'>
	<div id="toolbar" class="toolbar" role="group" aria-label="Page actions"></div>
	<div id="page">
		<nav id="tree" aria-label="Changed files"></nav>
		<main id="diffs" tabindex="-1"></main>
	</div>
	<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
