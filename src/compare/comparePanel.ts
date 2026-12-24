import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CompareCancelledError, CompareFile, GitDiff, LineCount, MISSING } from './gitDiff';
import type { FileMenuContext, MessageFromPage, MessageToPage, PageCount, PageFile, PageRepo, PageSection, PageSettings, Target } from './protocol';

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

/** One run of one repo. Compare, Refresh and Fetch replace the whole object. / Một lần chạy của một repo. Compare, Refresh và Fetch thay cả object. */
interface Section {
	run: number;
	repo: CompareRepo;
	target: Target;
	cancellation: vscode.CancellationTokenSource;
	files?: CompareFile[];
	pageFiles?: PageFile[];
	counts?: (PageCount | null)[];
	error?: string;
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

/**
 * One Compare tab: one section per repo, read-only.
 * Một tab Compare: mỗi repo một section, chỉ đọc.
 */
export class ComparePanel {
	private static readonly panels = new Map<number, ComparePanel>();
	private static nextId = 1;

	private readonly id = ComparePanel.nextId++;
	private readonly sections: Section[] = [];
	private readonly cancellation = new vscode.CancellationTokenSource();
	/** Repos and branches the page may choose, by repo path. / Repo và nhánh trang được phép chọn, theo đường dẫn repo. */
	private offered = new Map<string, { repo: CompareRepo; refs: Set<string> }>();
	private nextRun = 1;
	private ready = false;
	private lastRefresh = 0;
	/** Repos being fetched, by path. / Các repo đang fetch, theo đường dẫn. */
	private readonly fetching = new Set<string>();

	/**
	 * Open a tab. Repos passed in are compared right away; without any, the page shows the form.
	 * A tab that already shows the same compare is brought to the front instead, without reloading.
	 * Mở một tab. Repo truyền vào được so ngay; không có repo nào thì trang hiện form.
	 * Nếu có tab đang hiện đúng compare đó thì chỉ đưa tab ấy lên trước, không tải lại.
	 */
	static open(host: CompareHost, repos: CompareRepo[]): void {
		const same = [...ComparePanel.panels.values()].filter((open) => open.showsAllChangesOf(repos));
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
		new ComparePanel(panel, host, repos);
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
		repos: CompareRepo[]
	) {
		ComparePanel.panels.set(this.id, this);
		const listeners = [
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (event.affectsConfiguration('diffEditor')) {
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
		];
		panel.onDidDispose(() => {
			ComparePanel.panels.delete(this.id);
			listeners.forEach((listener) => listener.dispose());
			// Drops git commands that are queued or running for this tab / Bỏ các lệnh git đang chờ hoặc đang chạy cho tab này
			this.cancellation.cancel();
			this.cancellation.dispose();
			this.sections.forEach(dropRun);
		});
		panel.webview.onDidReceiveMessage((message: MessageFromPage) => this.receive(message));
		panel.webview.html = pageHtml(panel.webview, host.extensionUri, this.id);
		this.offerRepos();
		// Start listing while the page is still loading / Lấy danh sách ngay khi trang còn đang nạp
		repos.forEach((repo, index) => this.startSection(index, repo, { kind: 'all' }));
	}

	/** The order of the repos does not matter. / Không xét thứ tự repo. */
	private showsAllChangesOf(repos: CompareRepo[]): boolean {
		return this.sections.length === repos.length
			&& this.sections.every(({ repo, target }) => target.kind === 'all' && repos.some(({ path }) => path === repo.path));
	}

	private receive(message: MessageFromPage): void {
		switch (message.type) {
			case 'ready':
				this.sendAll();
				break;
			case 'listBranches':
				void this.sendBranches(message.path);
				break;
			case 'compare':
				this.compare(message.repo, message.path, message.target);
				break;
			case 'refresh':
				void this.refresh();
				break;
			case 'fetch':
				void this.fetch(message.path);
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
		this.offered = new Map(this.host.listRepos().map((repo) => [repo.path, { repo, refs: before.get(repo.path)?.refs ?? new Set() }]));
	}

	private offeredRepos(): PageRepo[] {
		return [...this.offered.values()].map(({ repo }) => ({ name: repo.name, path: repo.path }));
	}

	private async sendBranches(repoPath: string): Promise<void> {
		if (!this.offered.has(repoPath)) {
			return;
		}
		try {
			const branches = await this.host.gitDiff.listBranches(repoPath, this.cancellation.token);
			const offer = this.offered.get(repoPath);
			if (offer) {
				offer.refs = new Set(branches.map(({ ref }) => ref));
				this.post({ type: 'branches', path: repoPath, branches: branches.map(({ ref, name, current }) => ({ ref, name, current })) });
			}
		} catch (error) {
			if (!(error instanceof CompareCancelledError)) {
				this.post({ type: 'branches', path: repoPath, branches: [], error: errorText(error) });
			}
		}
	}

	/** Only accept what this page was offered. / Chỉ nhận những gì đã gửi cho trang chọn. */
	private compare(index = this.sections.length, repoPath: string, target: Target): void {
		const offer = this.offered.get(repoPath);
		const allowed = target?.kind === 'all' || target?.kind === 'staged'
			|| (target?.kind === 'refs' && offer?.refs.has(target.base) && (target.head === null || offer.refs.has(target.head)));
		const inUse = this.sections.some(({ repo }, i) => i !== index && repo.path === repoPath);
		if (!offer || !allowed || inUse || (index !== this.sections.length && !this.sections[index])) {
			console.warn('Focusor: ignored a compare request that was not offered');
			return;
		}
		this.startSection(index, offer.repo, target);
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

	private newRun(repo: CompareRepo, target: Target): Section {
		return { run: this.nextRun++, repo, target, cancellation: new vscode.CancellationTokenSource() };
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
		// Settings such as `git.untrackedChanges` may have changed / Cấu hình như `git.untrackedChanges` có thể đã đổi
		const repo = this.host.listRepos().find(({ path }) => path === section.repo.path) ?? section.repo;
		const next = section.next = this.newRun(repo, section.target);
		if (!await this.readFiles(next)) {
			return;
		}
		section.next = undefined;
		dropRun(section);
		const index = this.sections.indexOf(section);
		this.sections[index] = next;
		this.post({ type: 'refreshed', repo: index, section: pageSection(next), files: next.pageFiles, error: next.error });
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
			await Promise.all([this.sendBranches(repoPath), section && this.reload(section)]);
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
		const { pageFiles: files, error } = section;
		if (error !== undefined) {
			this.postFor(section, (repo) => ({ type: 'repoError', repo, message: error }));
		} else if (files) {
			this.postFor(section, (repo) => ({ type: 'files', repo, files }));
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
			section.pageFiles = await Promise.all(files.map(async (file) => ({
				path: file.path,
				oldPath: file.oldPath,
				status: file.status,
				submodule: file.submodule,
				local: !file.submodule && await isOnDisk(repoPath, file),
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
					this.postFor(section, (repo) => ({ type: 'patch', repo, file: fileIndex, patch: { hunks: [], openOnly, large, stale: false } }));
					return;
				}
			}
			const { hunks, binary, tooLarge, stale } = await gitDiff.loadPatch(repoPath, file, token, force ? MAX_PATCH_BYTES : LARGE_PATCH_BYTES);
			const openOnly = binary || (force && tooLarge) || hunks.some(({ rows }) => rows.some(({ text }) => text.length > MAX_LINE_LENGTH));
			this.postFor(section, (repo) => ({ type: 'patch', repo, file: fileIndex, patch: { hunks: openOnly ? [] : hunks, openOnly, large: tooLarge, stale } }));
		} catch (error) {
			if (!(error instanceof CompareCancelledError)) {
				this.postFor(section, (repo) => ({ type: 'patchError', repo, file: fileIndex, message: errorText(error) }));
			}
		}
	}

	/**
	 * Open the newer side of a file in a new tab, or the older side when the file was deleted.
	 * Mở vế mới của một file trong tab mới, hoặc vế cũ khi file đã bị xoá.
	 */
	private async openFile(index: number, run: number, fileIndex: number): Promise<void> {
		const section = this.sections[index];
		const file = listedFile(section, run, fileIndex);
		if (!file) {
			return;
		}
		const { base, head } = file.source;
		const deleted = file.status === 'D' || file.newMode === MISSING;
		if (head.kind === 'worktree' && !deleted) {
			await ComparePanel.openFromDisk(section.repo.path, file);
			return;
		}
		const newer = head.kind === 'commit' ? head.commit : '';
		const uri = this.host.toGitUri(path.join(section.repo.path, file.path), deleted ? base : newer);
		if (!uri) {
			vscode.window.showWarningMessage('Focusor: Git is not available.');
			return;
		}
		// The tab would otherwise look the same as the file on disk / Không ghi thêm thì tab trông giống hệt file trên ổ đĩa
		const side = deleted || head.kind === 'commit' ? (deleted ? base : newer).slice(0, 7) : 'Staged';
		await vscode.commands.executeCommand('vscode.open', uri, { preview: false }, `${path.basename(file.path)} (${side})`);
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

/** The file a message is about, if it is in the list of that run. / File mà tin nhắn nói tới, nếu có trong danh sách của lần chạy đó. */
function listedFile(section: Section | undefined, run?: number, index?: number): CompareFile | undefined {
	return section?.run === run && Number.isInteger(index) ? section?.files?.[index!] : undefined;
}

function pageCount(file: CompareFile, { added, deleted, binary, tooLarge = false }: LineCount): PageCount {
	const lines = added + deleted;
	// Without changed lines the patch is short however big the file is / Không có dòng thay đổi thì patch luôn ngắn, dù file lớn đến đâu
	const large = !binary && (tooLarge || lines > LARGE_DIFF_LINES || (lines > 0 && (file.bytes ?? 0) > LARGE_PATCH_BYTES));
	return { added, deleted, unknown: binary || tooLarge, openOnly: binary, large };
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

function readSettings(): PageSettings {
	const config = vscode.workspace.getConfiguration('diffEditor');
	return {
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
	<nav id="tree" aria-label="Changed files"></nav>
	<main id="diffs" tabindex="-1"></main>
	<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
