import { spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { CancellationToken } from 'vscode';
import { parsePatch } from './patchParser';
import type { EmptyInfo, FileStatus, Hunk, NewerUpstream, PageCommit, Target } from './protocol';

/**
 * The two sides after refs became commits, so a patch loaded later still matches the list.
 * Hai vế sau khi đổi nhánh ra commit, để patch tải muộn vẫn khớp danh sách.
 */
export interface DiffSource {
	/** Commit, or the empty tree when the repo has no commit. / Commit, hoặc cây rỗng khi repo chưa có commit. */
	base: string;
	head: { kind: 'worktree' } | { kind: 'index' } | { kind: 'commit'; commit: string };
}

export interface CompareFile {
	/** Relative to the repo root, with `/`. / Tính từ gốc repo, dùng `/`. */
	path: string;
	/** Old path of a rename. / Đường dẫn cũ khi đổi tên. */
	oldPath?: string;
	status: FileStatus;
	/** Git file modes, `000000` when that side is missing; not set for untracked files. / Mode của git, `000000` khi vế đó không có; không đặt cho file untracked. */
	oldMode?: string;
	newMode?: string;
	/** A submodule, or an untracked folder that is its own repo. / Submodule, hoặc thư mục untracked là một repo riêng. */
	submodule: boolean;
	/** Removed from the index but still on disk as an untracked file. / Đã gỡ khỏi index nhưng còn trên ổ đĩa dạng untracked. */
	recreated?: boolean;
	/** A conflict whose file on disk equals `HEAD`, or is missing from both. / Conflict mà file trên ổ đĩa giống `HEAD`, hoặc cả hai đều không có. */
	unchanged?: boolean;
	/** Size of both sides together, about the largest the patch can be. / Tổng kích thước hai vế, patch lớn nhất cũng chỉ khoảng mức này. */
	bytes?: number;
	source: DiffSource;
}

export interface LineCount {
	added: number;
	deleted: number;
	binary: boolean;
	/** Too big to count; the numbers are not usable. / Quá lớn nên không đếm; không dùng được các con số. */
	tooLarge?: boolean;
}

export interface FilePatch {
	hunks: Hunk[];
	binary: boolean;
	/** Patch size in bytes. / Kích thước patch tính bằng byte. */
	bytes: number;
	/** The patch passed `maxBytes`, so `hunks` is empty. / Patch vượt `maxBytes` nên `hunks` rỗng. */
	tooLarge: boolean;
	/** The file no longer matches the list. / File không còn khớp với danh sách. */
	stale: boolean;
}

export interface BranchRef {
	/** Full name such as `refs/heads/main`, never ambiguous with a tag. / Tên đầy đủ như `refs/heads/main`, không lẫn với tag. */
	ref: string;
	/** Short name such as `main` or `origin/main`. / Tên ngắn như `main` hoặc `origin/main`. */
	name: string;
	remote: boolean;
	current: boolean;
	commit: string;
}

/** Thrown when the caller cancels. / Ném ra khi nơi gọi huỷ lệnh. */
export class CompareCancelledError extends Error {
	constructor() {
		super('Compare was cancelled.');
	}
}

/** Lower runs first. / Số nhỏ chạy trước. */
const enum Priority {
	Patch,
	List,
	Count,
}

/** Shared by every git command of one `listFiles` call. / Dùng chung cho mọi lệnh git của một lần `listFiles`. */
interface ListTask {
	token?: CancellationToken;
	/** Lower runs first among commands of the same priority. / Số nhỏ chạy trước trong các lệnh cùng mức ưu tiên. */
	order: number;
}

interface GitOptions extends Partial<ListTask> {
	priority: Priority;
	/** Exit codes that are not errors. / Mã thoát không tính là lỗi. */
	okCodes?: number[];
	input?: string;
	/** Stop git once it prints more than this. / Dừng git khi in ra quá mức này. */
	maxBytes?: number;
}

interface GitResult {
	code: number;
	stdout: string;
	bytes: number;
	tooLarge: boolean;
}

interface Job {
	order: number;
	run: () => void;
}

const MAX_PROCESSES = 4;
const COUNT_FILE_BYTES = 512 * 1024;
// Git treats a NUL in this many first bytes as binary / Git coi file có NUL trong chừng này byte đầu là binary
const BINARY_CHECK_BYTES = 8000;
// Above this one patch could exhaust the extension host's memory / Trên mức này một patch có thể làm extension host hết bộ nhớ
const MAX_PATCH_BYTES = 64 * 1024 * 1024;
const WORKTREE_READERS = 8;
const MAX_COMMITS = 1000;

const SYMLINK = '120000';
const SUBMODULE = '160000';
/** Mode of a side that has no file. / Mode của vế không có file. */
export const MISSING = '000000';

const GLOBAL_FLAGS = [
	// `fileArgs` marks its paths itself, which this setting would turn off / `fileArgs` tự đánh dấu đường dẫn, mà cấu hình này sẽ làm mất tác dụng
	'--no-literal-pathspecs',
	// By default `git diff` rewrites the index to refresh timestamps, but the page must not write to the repo
	// Mặc định `git diff` ghi lại index để cập nhật mốc thời gian, mà trang không được ghi vào repo
	'-c', 'diff.autoRefreshIndex=false',
	'-c', 'diff.relative=false',
];
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short', '-M'];
const PATCH_FLAGS = [...DIFF_FLAGS, '-p', '-U3', '--inter-hunk-context=0'];

/**
 * Read-only git access for the Compare page. Share one instance so the process limit covers every page.
 * Lớp chỉ đọc git cho trang Compare. Dùng chung một instance để giới hạn tiến trình áp cho mọi trang.
 */
export class GitDiff {
	private running = 0;
	private readonly queues: Job[][] = [[], [], []];
	private lastListOrder = 0;

	constructor(private readonly getGitPath: () => string | undefined) { }

	/**
	 * List changed files without line counts, which are slow; see `countLines`.
	 * Lấy danh sách file thay đổi, chưa có số dòng vì đếm chậm; xem `countLines`.
	 */
	async listFiles(
		repoPath: string,
		target: Target,
		token?: CancellationToken,
		includeUntracked = true
	): Promise<CompareFile[]> {
		// Listing takes several commands in a row; finish the first repo before the next ones, so its diffs show early
		// Lấy danh sách cần vài lệnh nối tiếp; làm xong repo đầu rồi mới tới repo sau, để diff của nó hiện sớm
		const task: ListTask = { token, order: ++this.lastListOrder };
		const source = await this.resolveSource(repoPath, target, task);
		const onWorktree = source.head.kind === 'worktree';
		const [raw, others] = await Promise.all([
			this.git(repoPath, ['diff', ...DIFF_FLAGS, '--raw', '--no-abbrev', '-z', ...sourceArgs(source), '--'], { priority: Priority.List, ...task }),
			onWorktree
				? this.git(repoPath, ['ls-files', '-z', '-t', '-u', ...(includeUntracked ? ['-o', '--exclude-standard'] : [])], { priority: Priority.List, ...task })
				: undefined,
		]);

		const { files, oldIds, newIds } = parseRaw(raw.stdout, source);
		const conflicts = new Set<string>();
		const unsure = new Set<CompareFile>();
		if (onWorktree) {
			for (const file of files.values()) {
				// Git also lists files whose timestamp changed but content did not / Git liệt kê cả file chỉ đổi mốc thời gian, không đổi nội dung
				if (file.status === 'M' && file.oldMode === file.newMode && !file.submodule) {
					unsure.add(file);
				}
			}
		}

		for (const entry of (others?.stdout ?? '').split('\0')) {
			if (!entry) {
				continue;
			}
			if (entry[0] !== '?') {
				// Diffing against HEAD does not report conflicts, the index does / So với HEAD không báo conflict, index thì có
				const name = entry.slice(entry.indexOf('\t') + 1);
				conflicts.add(name);
				const file = files.get(name);
				if (file) {
					file.status = '!';
				} else if (target.kind === 'all') {
					// Not different from HEAD, but still to be resolved / Không khác HEAD nhưng vẫn cần giải quyết
					files.set(name, { path: name, status: '!', submodule: entry.split(' ')[1] === SUBMODULE, unchanged: true, source });
				}
				continue;
			}
			const name = entry.slice(2);
			const removed = files.get(name);
			if (removed?.status === 'D' && !removed.submodule) {
				removed.recreated = true;
				unsure.add(removed);
			} else {
				files.set(name, { path: name, status: 'U', submodule: name.endsWith('/'), source });
			}
		}

		for (const file of await this.findUnchanged(repoPath, [...unsure], oldIds, task)) {
			if (target.kind === 'all' && conflicts.has(file.path)) {
				file.unchanged = true;
			} else {
				files.delete(file.path);
			}
		}
		const list = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
		await this.addSizes(repoPath, list, oldIds, newIds, task);
		return list;
	}

	/**
	 * Count changed lines for files from one `listFiles` call, keyed by path.
	 * Files without an entry have no count: conflicts in the index, unchanged conflicts, recreated and nested-repo entries.
	 * Đếm số dòng thay đổi cho các file của một lần `listFiles`, khoá là đường dẫn.
	 * File không có trong kết quả là không đếm được: conflict trong index, conflict không đổi, file recreated, repo lồng.
	 */
	async countLines(repoPath: string, files: CompareFile[], token?: CancellationToken): Promise<Map<string, LineCount>> {
		const counts = new Map<string, LineCount>();
		if (files.length === 0) {
			return counts;
		}
		const byPath = new Map(files.map((file) => [file.path, file]));
		const { stdout } = await this.git(
			repoPath,
			['diff', ...DIFF_FLAGS, '--numstat', '-z', ...sourceArgs(files[0].source), '--'],
			{ priority: Priority.Count, token }
		);
		const tokens = stdout.split('\0');
		for (let i = 0; i < tokens.length && tokens[i]; i++) {
			// The path itself may contain tabs / Đường dẫn có thể chứa ký tự tab
			const [, added, deleted, inlinePath] = /^(\S+)\t(\S+)\t(.*)$/s.exec(tokens[i]) ?? [];
			// A rename leaves the path empty and puts both paths in the next two fields / Đổi tên thì đường dẫn trống, hai đường dẫn nằm ở hai trường kế tiếp
			const name = inlinePath || tokens[i += 2];
			const file = byPath.get(name);
			if (file && !file.recreated && !file.unchanged && !isIndexConflict(file)) {
				counts.set(name, { added: Number(added) || 0, deleted: Number(deleted) || 0, binary: added === '-' });
			}
		}

		const untracked = files.filter((file) => file.status === 'U' && !file.submodule);
		await Promise.all(Array.from({ length: WORKTREE_READERS }, async () => {
			for (let file = untracked.pop(); file; file = untracked.pop()) {
				throwIfCancelled(token);
				const count = await countUntracked(path.join(repoPath, file.path));
				if (count) {
					counts.set(file.path, count);
				}
			}
		}));
		return counts;
	}

	/**
	 * Count one file without waiting for `countLines` to go through the whole repo.
	 * Nothing for files that have no diff, such as a conflict in the index.
	 * Đếm riêng một file, không phải chờ `countLines` đi hết repo.
	 * Không có kết quả với file không có diff, ví dụ conflict trong index.
	 */
	async countFile(repoPath: string, file: CompareFile, token?: CancellationToken): Promise<LineCount | undefined> {
		if (!hasDiff(file) || file.submodule || file.unchanged || (isNestedRename(file) && await isGone(repoPath, file))) {
			return undefined;
		}
		if (file.status === 'U') {
			return countUntracked(path.join(repoPath, file.path));
		}
		const { stdout } = await this.git(repoPath, ['diff', ...DIFF_FLAGS, '--numstat', '-z', ...fileArgs(file)], { priority: Priority.Patch, token });
		const [, added, deleted] = /^(\S+)\t(\S+)\t/.exec(stdout) ?? [];
		return added ? { added: Number(added) || 0, deleted: Number(deleted) || 0, binary: added === '-' } : undefined;
	}

	/**
	 * Load the patch of one file. Stops early when the patch is larger than `maxBytes`.
	 * Tải patch của một file. Dừng sớm khi patch lớn hơn `maxBytes`.
	 */
	async loadPatch(
		repoPath: string,
		file: CompareFile,
		token?: CancellationToken,
		maxBytes = MAX_PATCH_BYTES
	): Promise<FilePatch> {
		const empty: FilePatch = { hunks: [], binary: false, bytes: 0, tooLarge: false, stale: false };
		// Nothing to compare: no merged version in the index, or a separate repo / Không có gì để so: index chưa có bản đã merge, hoặc là repo riêng
		if (!hasDiff(file)) {
			return empty;
		}
		if (isNestedRename(file) && await isGone(repoPath, file)) {
			return { ...empty, stale: true };
		}

		if (file.status === 'U') {
			const link = await readLink(path.join(repoPath, file.path));
			if (link !== undefined) {
				// `--no-index` follows a link to a folder and fails / `--no-index` đi theo link tới thư mục rồi báo lỗi
				return { ...empty, bytes: Buffer.byteLength(link), hunks: linkHunks(link) };
			}
		}
		const result = await this.git(repoPath, ['diff', ...PATCH_FLAGS, ...fileArgs(file)], {
			priority: Priority.Patch,
			token,
			// `--no-index` exits with 1 when the files differ / `--no-index` trả mã 1 khi hai file khác nhau
			okCodes: file.status === 'U' ? [0, 1] : [0],
			maxBytes: Math.min(maxBytes, MAX_PATCH_BYTES),
		});
		if (result.tooLarge) {
			return { ...empty, bytes: result.bytes, tooLarge: true };
		}

		const { hunks, binary, sections } = parsePatch(result.stdout);
		const sameContent = hunks.length === 0 && !binary && !file.oldPath
			&& file.oldMode !== undefined && file.oldMode === file.newMode;
		return {
			hunks,
			binary,
			bytes: result.bytes,
			tooLarge: false,
			// Two equal blobs print nothing, while a normal rename still prints a header / Hai blob giống nhau thì không in gì, còn đổi tên thường vẫn in tiêu đề
			stale: !file.unchanged && ((sections === 0 && !isNestedRename(file)) || sameContent || (sections > 1 && file.oldPath !== undefined)),
		};
	}

	/**
	 * List local and remote branches, without aliases such as `origin/HEAD`.
	 * Lấy danh sách nhánh local và remote, bỏ các bí danh như `origin/HEAD`.
	 */
	async listBranches(repoPath: string, token?: CancellationToken): Promise<BranchRef[]> {
		const { stdout } = await this.git(
			repoPath,
			['for-each-ref', '--format=%(refname)%00%(objectname)%00%(HEAD)%00%(symref)', 'refs/heads', 'refs/remotes'],
			{ priority: Priority.List, token }
		);
		const branches: BranchRef[] = [];
		for (const line of stdout.split('\n')) {
			const [ref, commit, head, symref] = line.split('\0');
			if (ref && !symref) {
				branches.push({
					ref,
					name: shortName(ref),
					remote: ref.startsWith('refs/remotes/'),
					current: head === '*',
					commit,
				});
			}
		}
		return branches;
	}

	/**
	 * List the newest commits of every branch and `HEAD`, then the `extra` ones (full hashes) not among them.
	 * Lấy các commit mới nhất của mọi nhánh và `HEAD`, rồi tới các commit `extra` (mã đầy đủ) chưa có trong đó.
	 */
	async listCommits(repoPath: string, extra: string[], token?: CancellationToken): Promise<PageCommit[]> {
		// Git fails on `HEAD` when the current branch has no commit yet / Nhánh hiện tại chưa có commit thì git báo lỗi với `HEAD`
		const head = await this.resolveCommit(repoPath, 'HEAD', { token });
		const commits = await this.readCommits(repoPath, ['--branches', '--remotes', ...(head ? [head] : []), `--max-count=${MAX_COMMITS}`], token);
		const listed = new Set(commits.map(({ hash }) => hash));
		const missing = [...new Set(extra)].filter((hash) => !listed.has(hash));
		if (missing.length > 0) {
			// An unreachable commit may have been removed by git since / Commit không còn nhánh nào trỏ tới có thể đã bị git dọn
			commits.push(...await this.readCommits(repoPath, ['--no-walk=unsorted', '--ignore-missing', ...missing], token));
		}
		return commits;
	}

	/**
	 * Find one commit by its full or short hash, on a branch or not.
	 * Tìm một commit theo mã đầy đủ hoặc mã ngắn, dù có nằm trên nhánh hay không.
	 */
	async findCommit(repoPath: string, hash: string, token?: CancellationToken): Promise<PageCommit | undefined> {
		if (!/^[0-9a-f]{7,64}$/i.test(hash)) {
			return undefined;
		}
		const commit = await this.resolveCommit(repoPath, hash, { token });
		// A branch or tag can be named like a hash, and git then prefers it / Nhánh hoặc tag có thể có tên giống mã commit, khi đó git ưu tiên chúng
		if (!commit?.startsWith(hash.toLowerCase())) {
			return undefined;
		}
		return (await this.readCommits(repoPath, ['--no-walk', commit], token))[0];
	}

	/**
	 * What was compared when a list came out empty, and what would show files. Only reads this repo; never fetches or changes anything.
	 * Đã so những gì khi danh sách rỗng, và làm gì thì sẽ có file. Chỉ đọc repo này; không fetch, không đổi gì.
	 */
	async describeEmpty(repoPath: string, target: Target, includeUntracked: boolean, token?: CancellationToken): Promise<EmptyInfo> {
		const info: EmptyInfo = {};
		try {
			if (target.kind === 'all' || target.kind === 'staged') {
				info.base = await this.resolveCommit(repoPath, 'HEAD', { token });
			} else {
				const { base, head } = target;
				[info.base, info.head] = await Promise.all([base, head ?? 'HEAD'].map((ref) => this.resolveCommit(repoPath, ref, { token })));
				// A branch can be deleted right after the list was read / Nhánh có thể bị xoá ngay sau khi đọc danh sách
				if (!info.base || !info.head) {
					return info;
				}
				const { stdout } = await this.git(repoPath, ['merge-base', info.base, info.head], { priority: Priority.List, token, okCodes: [0, 1] });
				info.split = stdout.trim() || undefined;
				if (head !== null) {
					info.swapHelps = await this.hasChanges(repoPath, { kind: 'commits', base: head, head: base }, token);
				}
				// Only compare matters: new commits on base are not shown anyway. A commit never moves, so two commits need no check
				// Chỉ vế compare có ý nghĩa: commit mới ở base vốn không được hiện. Commit không bao giờ đổi, nên so hai commit thì không cần xét
				if (target.kind === 'refs' && head !== null && head !== base) {
					await this.readUpstream(repoPath, base, head, info, token);
				}
			}
			if (target.kind === 'staged') {
				const all = await this.listFiles(repoPath, { kind: 'all' }, token, includeUntracked);
				info.leftOut = all.length > 0 ? 'unstaged' : undefined;
			} else if (!includeUntracked && (target.kind === 'all' || target.head === null)) {
				const all = await this.listFiles(repoPath, target, token, true);
				info.leftOut = all.length > 0 ? 'untracked' : undefined;
			}
		} catch (error) {
			if (error instanceof CompareCancelledError) {
				throw error;
			}
			// These are only hints, and the empty list itself is right / Đây chỉ là gợi ý, còn danh sách rỗng thì vẫn đúng
			console.warn('Focusor: cannot explain an empty compare', error);
		}
		return info;
	}

	/** Whether comparing two commits would list any file. / So hai commit thì có file nào không. */
	private async hasChanges(repoPath: string, target: Target, token?: CancellationToken): Promise<boolean> {
		const source = await this.resolveSource(repoPath, target, { token, order: ++this.lastListOrder });
		const { code } = await this.git(repoPath, ['diff', ...DIFF_FLAGS, '--quiet', ...sourceArgs(source), '--'], { priority: Priority.List, token, okCodes: [0, 1] });
		return code === 1;
	}

	/** Fill in `newer` and `fetch` for the compare branch, as of the last fetch. / Điền `newer` và `fetch` cho nhánh compare, theo lần fetch gần nhất. */
	private async readUpstream(repoPath: string, base: string, head: string, info: EmptyInfo, token?: CancellationToken): Promise<void> {
		if (head.startsWith('refs/remotes/')) {
			info.fetch = { lastTime: await this.lastFetchTime(repoPath, token) };
			return;
		}
		const format = ['refname', 'upstream', 'upstream:track,nobracket', 'upstream:remotename', 'upstream:remoteref', 'HEAD', 'worktreepath'].map((field) => `%(${field})`).join('%00');
		const { stdout } = await this.git(repoPath, ['for-each-ref', `--format=${format}`, head], { priority: Priority.List, token });
		// A pattern also matches refs below it / Mẫu lọc còn khớp cả các ref nằm bên dưới
		const found = stdout.split('\n').map((line) => line.split('\0')).find(([ref]) => ref === head);
		if (!found) {
			return;
		}
		const [, upstream, track, remote, remoteRef, isCurrent, worktree] = found;
		// Comparing a branch with its own upstream stays empty however new that is / So nhánh với chính upstream của nó thì vẫn rỗng, dù upstream mới đến đâu
		if (!upstream || track === 'gone' || upstream === base) {
			return;
		}
		const behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
		if (behind > 0 && await this.hasChanges(repoPath, { kind: 'refs', base, head: upstream }, token)) {
			info.newer = { name: shortName(upstream), behind };
			// A branch with commits of its own would need a merge, which may not show the same files / Nhánh có commit riêng thì phải merge, và chưa chắc hiện cùng các file đó
			if (!track.includes('ahead')) {
				Object.assign(info.newer, await updateCommand(shortName(head), remote, remoteRef, isCurrent === '*', worktree));
			}
		}
		if (upstream.startsWith('refs/remotes/')) {
			info.fetch = { upstream: shortName(upstream), lastTime: await this.lastFetchTime(repoPath, token) };
		}
	}

	/** Git keeps this per worktree while the remote branches are shared, so take the newest. / Git ghi riêng cho từng worktree trong khi nhánh remote dùng chung, nên lấy lần mới nhất. */
	private async lastFetchTime(repoPath: string, token?: CancellationToken): Promise<number | undefined> {
		const { stdout } = await this.git(repoPath, ['rev-parse', '--git-common-dir'], { priority: Priority.List, token });
		const gitDir = path.resolve(repoPath, stdout.replace(/\r?\n$/, ''));
		const worktrees = await fs.promises.readdir(path.join(gitDir, 'worktrees')).catch(() => []);
		const times = await Promise.all([gitDir, ...worktrees.map((name) => path.join(gitDir, 'worktrees', name))].map(async (dir) => {
			const stat = await fs.promises.stat(path.join(dir, 'FETCH_HEAD')).catch(() => undefined);
			// A fetch that fails can leave the file empty / Fetch lỗi có thể để lại file rỗng
			return stat && stat.size > 0 ? stat.mtimeMs : 0;
		}));
		return Math.max(...times) || undefined;
	}

	private async readCommits(repoPath: string, args: string[], token?: CancellationToken): Promise<PageCommit[]> {
		const { stdout } = await this.git(
			repoPath,
			// Repo config can add signature checks or change the output encoding / Cấu hình repo có thể thêm bước kiểm chữ ký hoặc đổi bảng mã đầu ra
			['log', '--no-show-signature', '--encoding=UTF-8', '--date=short', '--format=%H%x00%h%x00%an%x00%ad%x00%s', ...args, '--'],
			{ priority: Priority.List, token }
		);
		return stdout.split('\n').filter(Boolean).map((line) => {
			const [hash, short, author, date, subject] = line.split('\0');
			return { hash, short, subject, author, date };
		});
	}

	private async resolveSource(repoPath: string, target: Target, task: ListTask): Promise<DiffSource> {
		if (target.kind === 'all' || target.kind === 'staged') {
			const head = await this.resolveCommit(repoPath, 'HEAD', task);
			return {
				base: head ?? await this.emptyTree(repoPath, task),
				head: { kind: target.kind === 'staged' ? 'index' : 'worktree' },
			};
		}

		const headName = target.head ?? 'HEAD';
		const label = target.kind === 'commits' ? (hash: string) => hash.slice(0, 7) : shortName;
		const [base, head] = await Promise.all([target.base, headName].map(async (ref) => {
			const commit = await this.resolveCommit(repoPath, ref, task);
			if (!commit) {
				throw new Error(ref === 'HEAD' ? 'This repository has no commits yet.' : `Cannot find "${label(ref)}". It may have been deleted.`);
			}
			return commit;
		}));
		const mergeBase = await this.git(repoPath, ['merge-base', base, head], { priority: Priority.List, ...task, okCodes: [0, 1] });
		if (mergeBase.code === 1) {
			throw new Error(`"${label(target.base)}" and "${label(headName)}" have no common commit.`);
		}
		return {
			base: mergeBase.stdout.trim(),
			head: target.head === null ? { kind: 'worktree' } : { kind: 'commit', commit: head },
		};
	}

	private async resolveCommit(repoPath: string, ref: string, task: Partial<ListTask>): Promise<string | undefined> {
		// `--end-of-options` keeps a ref that starts with `-` from being read as a flag / `--end-of-options` để ref bắt đầu bằng `-` không bị hiểu là cờ
		const { stdout } = await this.git(
			repoPath,
			['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
			{ priority: Priority.List, ...task, okCodes: [0, 1] }
		);
		return stdout.trim() || undefined;
	}

	private async emptyTree(repoPath: string, task: ListTask): Promise<string> {
		// Ask git because the id differs in SHA-256 repos / Hỏi git vì mã này khác ở repo dùng SHA-256
		const { stdout } = await this.git(repoPath, ['hash-object', '-t', 'tree', '--stdin'], { priority: Priority.List, ...task, input: '' });
		return stdout.trim();
	}

	/** Set `bytes`, so a large file is known before anything reads its patch. / Đặt `bytes`, để biết file lớn trước khi đọc patch. */
	private async addSizes(
		repoPath: string,
		files: CompareFile[],
		oldIds: Map<string, string>,
		newIds: Map<string, string>,
		task: ListTask
	): Promise<void> {
		const measured = files.filter((file) => !file.submodule);
		const blobs = new Map<string, number>();
		// Git writes a missing or not yet hashed side as zeros / Vế không có hoặc chưa tính mã thì git ghi toàn số 0
		const isBlob = (id: string | undefined): id is string => id !== undefined && !/^0+$/.test(id);
		const ids = [...new Set(measured.flatMap(({ path: name }) => [oldIds.get(name), newIds.get(name)]).filter(isBlob))];
		if (ids.length > 0) {
			try {
				const { stdout } = await this.git(repoPath, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
					priority: Priority.List,
					...task,
					input: ids.join('\n') + '\n',
				});
				for (const line of stdout.split('\n')) {
					const [id, size] = line.split(' ');
					blobs.set(id, Number(size) || 0);
				}
			} catch (error) {
				if (error instanceof CompareCancelledError) {
					throw error;
				}
				// Line counts still catch most large files / Số dòng vẫn nhận ra được phần lớn file lớn
				console.warn('Focusor: cannot read file sizes', error);
			}
		}
		await Promise.all(measured.map(async (file) => {
			const onDisk = file.source.head.kind === 'worktree' && file.newMode !== MISSING;
			const newSize = onDisk
				? await fs.promises.lstat(path.join(repoPath, file.path)).then((stat) => stat.size, () => 0)
				: blobs.get(newIds.get(file.path) ?? '') ?? 0;
			file.bytes = (blobs.get(oldIds.get(file.path) ?? '') ?? 0) + newSize;
		}));
	}

	/**
	 * Find files whose content equals the base side, and fix the status of recreated files.
	 * Tìm file có nội dung giống vế gốc, và sửa trạng thái của file recreated.
	 */
	private async findUnchanged(
		repoPath: string,
		files: CompareFile[],
		oldIds: Map<string, string>,
		task: ListTask
	): Promise<CompareFile[]> {
		const unchanged: CompareFile[] = [];
		const regular: CompareFile[] = [];
		await Promise.all(files.map(async (file) => {
			const fullPath = path.join(repoPath, file.path);
			const stat = await fs.promises.lstat(fullPath).catch(() => undefined);
			if (!stat) {
				// Gone again since listing, so it is a plain deletion / Lại biến mất sau khi lấy danh sách, nên chỉ là file bị xoá
				file.recreated = undefined;
				return;
			}
			if (file.recreated) {
				file.newMode = worktreeMode(stat, file.oldMode!);
				file.status = file.newMode.slice(0, 3) === file.oldMode!.slice(0, 3) ? 'M' : 'T';
			}
			if (file.newMode !== file.oldMode) {
				return;
			}
			if (stat.isFile()) {
				regular.push(file);
			} else if (stat.isSymbolicLink()) {
				// hash-object would read the file behind the link / hash-object sẽ đọc file mà link trỏ tới
				const link = await readLink(fullPath);
				const oldId = oldIds.get(file.path)!;
				if (link !== undefined && blobId(link, oldId.length) === oldId) {
					unchanged.push(file);
				}
			}
		}));
		if (regular.length === 0) {
			return unchanged;
		}

		try {
			const { stdout } = await this.git(repoPath, ['hash-object', '--stdin-paths'], {
				priority: Priority.List,
				...task,
				input: regular.map((file) => quotePath(file.path) + '\n').join(''),
			});
			const ids = stdout.split('\n');
			unchanged.push(...regular.filter((file, i) => ids[i] === oldIds.get(file.path)));
		} catch (error) {
			if (error instanceof CompareCancelledError) {
				throw error;
			}
			// One unreadable file fails the whole batch; an extra row is better than no list
			// Một file không đọc được làm hỏng cả lượt; thừa một dòng vẫn hơn mất cả danh sách
			console.warn('Focusor: cannot check for unchanged files', error);
		}
		return unchanged;
	}

	/**
	 * Queue a git command. Never goes through a shell.
	 * Xếp hàng một lệnh git. Không bao giờ chạy qua shell.
	 */
	private git(cwd: string, args: string[], options: GitOptions): Promise<GitResult> {
		return new Promise<GitResult>((resolve, reject) => {
			const { token, priority, order = 0 } = options;
			if (token?.isCancellationRequested) {
				reject(new CompareCancelledError());
				return;
			}
			const queue = this.queues[priority];
			const job: Job = {
				order,
				run: () => {
					listener?.dispose();
					this.running++;
					this.spawnGit(cwd, args, options).then(resolve, reject).finally(() => {
						this.running--;
						this.runNext();
					});
				},
			};
			// A closed page must not leave commands waiting / Trang đã đóng thì không để lại lệnh đang chờ
			const listener = token?.onCancellationRequested(() => {
				listener?.dispose();
				const index = queue.indexOf(job);
				if (index >= 0) {
					queue.splice(index, 1);
					reject(new CompareCancelledError());
				}
			});
			const later = queue.findIndex((waiting) => waiting.order > order);
			queue.splice(later < 0 ? queue.length : later, 0, job);
			this.runNext();
		});
	}

	private runNext(): void {
		while (this.running < MAX_PROCESSES) {
			const job = this.queues.find((queue) => queue.length > 0)?.shift();
			if (!job) {
				return;
			}
			job.run();
		}
	}

	private async spawnGit(cwd: string, args: string[], options: GitOptions): Promise<GitResult> {
		const gitPath = this.getGitPath();
		if (!gitPath) {
			throw new Error('Git is not available.');
		}
		const { token, okCodes = [0], input, maxBytes = Infinity } = options;
		return new Promise<GitResult>((resolve, reject) => {
			const child = spawn(gitPath, [...GLOBAL_FLAGS, ...args], {
				cwd,
				env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' },
				windowsHide: true,
			});
			const chunks: Buffer[] = [];
			let bytes = 0;
			let stderr = '';
			let tooLarge = false;
			const listener = token?.onCancellationRequested(() => child.kill());

			child.stdout.on('data', (chunk: Buffer) => {
				bytes += chunk.length;
				if (tooLarge) {
					return;
				}
				if (bytes > maxBytes) {
					tooLarge = true;
					chunks.length = 0;
					child.kill();
					return;
				}
				chunks.push(chunk);
			});
			child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
			// Git may exit before reading all input; the exit code reports that / Git có thể thoát trước khi đọc hết đầu vào; mã thoát sẽ báo việc đó
			child.stdin.on('error', () => undefined);
			child.stdin.end(input ?? '');

			child.on('error', (error) => {
				listener?.dispose();
				reject(error);
			});
			child.on('close', (code) => {
				listener?.dispose();
				if (token?.isCancellationRequested) {
					reject(new CompareCancelledError());
				} else if (tooLarge || (code !== null && okCodes.includes(code))) {
					resolve({ code: code ?? 0, stdout: Buffer.concat(chunks).toString('utf8'), bytes, tooLarge });
				} else {
					reject(new Error(stderr.trim() || `git ${args[0]} exited with code ${code}`));
				}
			});
		});
	}
}

function shortName(ref: string): string {
	return ref.replace(/^refs\/(heads|remotes)\//, '');
}

/** How the user can move a branch up to its upstream. / Cách người dùng đưa một nhánh lên bằng upstream của nó. */
async function updateCommand(name: string, remote: string, remoteRef: string, isCurrent: boolean, worktree: string): Promise<Pick<NewerUpstream, 'update' | 'folder'>> {
	if (isCurrent) {
		return { update: 'git pull' };
	}
	if (worktree) {
		// Git refuses to fetch into a branch that is checked out somewhere, and its folder may be gone / Git không cho fetch vào nhánh đang được checkout ở đâu đó, và thư mục đó có thể không còn
		const exists = await fs.promises.stat(worktree).then((stat) => stat.isDirectory(), () => false);
		return exists ? { update: 'git pull', folder: worktree } : {};
	}
	const source = remoteRef.replace(/^refs\/heads\//, '');
	// Names go into a shell, where some characters run code; `.` is an upstream in this same repo / Tên sẽ được đưa vào shell, nơi một số ký tự làm chạy mã; `.` là upstream nằm ngay trong repo này
	const isSafe = remote !== '.' && [name, remote, source].every((text) => /^\w[\w./-]*$/.test(text));
	return isSafe ? { update: `git fetch ${remote} ${source}:${name}` } : {};
}

/** Arguments that limit `git diff` to one tracked or untracked file. / Tham số để `git diff` chỉ xét một file, đã track hoặc untracked. */
function fileArgs(file: CompareFile): string[] {
	if (file.status === 'U') {
		return ['--no-index', '--', '/dev/null', file.path];
	}
	if (file.recreated) {
		return [`${file.source.base}:${file.path}`, '--', literalPath(file.path)];
	}
	const { base, head } = file.source;
	if (isNestedRename(file)) {
		// Each path covers or sits in the other, so name both versions instead / Đường dẫn này bao hoặc nằm trong đường dẫn kia, nên chỉ đích danh hai bản
		const old = `${base}:${file.oldPath}`;
		return head.kind === 'worktree'
			? [old, '--', literalPath(file.path)]
			: [old, `${head.kind === 'commit' ? head.commit : ':0'}:${file.path}`, '--'];
	}
	const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
	return [...sourceArgs(file.source), '--', ...paths.map(literalPath), ...paths.map(insideOf)];
}

/** File names may contain `*` or start with `:(`. / Tên file có thể chứa `*` hoặc bắt đầu bằng `:(`. */
function literalPath(name: string): string {
	return `:(literal)${name}`;
}

/**
 * Leave out files inside a folder that has, or had, the same name as the file.
 * Bỏ các file nằm trong thư mục đang trùng, hoặc từng trùng, tên với file.
 */
function insideOf(name: string): string {
	// `literal` with a trailing slash would also leave out a submodule of that name / `literal` kèm dấu `/` ở cuối sẽ bỏ luôn submodule cùng tên
	return `:(exclude,glob)${name.replace(/[\\*?[\]]/g, '\\$&')}/**`;
}

/** A rename such as `move` to `move/index`, or the other way round. / Đổi tên kiểu `move` thành `move/index`, hoặc ngược lại. */
function isNestedRename({ path: name, oldPath, submodule }: CompareFile): boolean {
	return oldPath !== undefined && !submodule && (name.startsWith(`${oldPath}/`) || oldPath.startsWith(`${name}/`));
}

/** Git fails instead of reporting a deletion when it compares a blob with a missing file. / So blob với file không còn thì git báo lỗi, không báo là đã xoá. */
async function isGone(repoPath: string, file: CompareFile): Promise<boolean> {
	if (file.source.head.kind !== 'worktree') {
		return false;
	}
	const stat = await fs.promises.lstat(path.join(repoPath, file.path)).catch(() => undefined);
	return !stat || stat.isDirectory();
}

function sourceArgs(source: DiffSource): string[] {
	switch (source.head.kind) {
		case 'index':
			return ['--cached', source.base];
		case 'commit':
			return [source.base, source.head.commit];
		default:
			return [source.base];
	}
}

/**
 * Parse `git diff --raw -z --no-abbrev`.
 * Phân tích kết quả `git diff --raw -z --no-abbrev`.
 */
function parseRaw(stdout: string, source: DiffSource): { files: Map<string, CompareFile>; oldIds: Map<string, string>; newIds: Map<string, string> } {
	const files = new Map<string, CompareFile>();
	const oldIds = new Map<string, string>();
	const newIds = new Map<string, string>();
	const tokens = stdout.split('\0');
	for (let i = 0; i < tokens.length && tokens[i]; i++) {
		const [oldMode, newMode, oldId, newId, change] = tokens[i].slice(1).split(' ');
		const letter = change[0];
		const from = tokens[++i];
		const name = letter === 'R' ? tokens[++i] : from;
		files.set(name, {
			path: name,
			oldPath: letter === 'R' ? from : undefined,
			// Git's `U` means unmerged, while the UI uses `U` for untracked / `U` của git là chưa merge, còn giao diện dùng `U` cho untracked
			status: letter === 'U' ? '!' : letter as FileStatus,
			oldMode,
			newMode,
			submodule: oldMode === SUBMODULE || newMode === SUBMODULE,
			source,
		});
		oldIds.set(name, oldId);
		newIds.set(name, newId);
	}
	return { files, oldIds, newIds };
}

/** An unmerged file has no single version in the index to compare. / File chưa merge không có một bản duy nhất trong index để so. */
function isIndexConflict(file: CompareFile): boolean {
	return file.status === '!' && file.source.head.kind === 'index';
}

/** Whether there are two sides to compare. / Có đủ hai vế để so không. */
function hasDiff(file: CompareFile): boolean {
	return !isIndexConflict(file) && !(file.status === 'U' && file.submodule);
}

function worktreeMode(stat: fs.Stats, oldMode: string): string {
	if (stat.isSymbolicLink()) {
		return SYMLINK;
	}
	// Windows has no executable bit / Windows không có quyền thực thi
	if (process.platform === 'win32' && oldMode !== SYMLINK) {
		return oldMode;
	}
	return stat.mode & 0o100 ? '100755' : '100644';
}

function readLink(fullPath: string): Promise<string | undefined> {
	return fs.promises.readlink(fullPath).catch(() => undefined);
}

function linkHunks(link: string): Hunk[] {
	const rows = link.split('\n').map((text, i) => ({ kind: 'add' as const, text, newLine: i + 1, noNewline: false }));
	rows[rows.length - 1].noNewline = true;
	return [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: rows.length, heading: '', rows }];
}

function blobId(content: string, idLength: number): string {
	const data = Buffer.from(content);
	return createHash(idLength === 64 ? 'sha256' : 'sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
}

/** Quote for `--stdin-paths`, which reads one path per line. / Bọc cho `--stdin-paths`, vốn đọc mỗi dòng một đường dẫn. */
function quotePath(name: string): string {
	return `"${name.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\n')}"`;
}

/**
 * Count an untracked file the way git would, without one git process per file.
 * Đếm file untracked giống cách của git, không cần một tiến trình git cho mỗi file.
 */
async function countUntracked(fullPath: string): Promise<LineCount | undefined> {
	try {
		const stat = await fs.promises.lstat(fullPath);
		if (stat.isSymbolicLink()) {
			return { added: 1, deleted: 0, binary: false };
		}
		const tooLarge = stat.size > COUNT_FILE_BYTES;
		const data = tooLarge ? await readStart(fullPath) : await fs.promises.readFile(fullPath);
		if (data.subarray(0, BINARY_CHECK_BYTES).includes(0)) {
			return { added: 0, deleted: 0, binary: true };
		}
		if (tooLarge) {
			return { added: 0, deleted: 0, binary: false, tooLarge };
		}
		let added = data.length > 0 && data[data.length - 1] !== 10 ? 1 : 0;
		for (let at = data.indexOf(10); at >= 0; at = data.indexOf(10, at + 1)) {
			added++;
		}
		return { added, deleted: 0, binary: false };
	} catch {
		// Deleted or unreadable since listing / File bị xoá hoặc không đọc được sau khi lấy danh sách
		return undefined;
	}
}

async function readStart(fullPath: string): Promise<Buffer> {
	const handle = await fs.promises.open(fullPath);
	try {
		const { buffer, bytesRead } = await handle.read(Buffer.alloc(BINARY_CHECK_BYTES), 0, BINARY_CHECK_BYTES, 0);
		return buffer.subarray(0, bytesRead);
	} finally {
		await handle.close();
	}
}

function throwIfCancelled(token?: CancellationToken): void {
	if (token?.isCancellationRequested) {
		throw new CompareCancelledError();
	}
}
