import { spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { CancellationToken } from 'vscode';
import { parsePatch } from './patchParser';
import type { DiffRow, EmptyInfo, FileStatus, Hunk, NewerUpstream, PageCommit, PageHead, PageRef, Target } from './protocol';

/**
 * The two sides after refs became commits, so a patch loaded later still matches the list. In the direction git reads them, see `reversed`.
 * Hai vế sau khi đổi nhánh ra commit, để patch tải muộn vẫn khớp danh sách. Theo chiều git đọc, xem `reversed`.
 */
export interface DiffSource {
	/** `commit` is the empty tree when the repo has no commit. / `commit` là cây rỗng khi repo chưa có commit. */
	base: { kind: 'commit'; commit: string } | { kind: 'index' };
	head: { kind: 'worktree' } | { kind: 'index' } | { kind: 'commit'; commit: string };
	/**
	 * The user asked for the other direction: the page shows `head` as base. `CompareFile` and patches stay in git's direction.
	 * Người dùng chọn chiều ngược lại: trang hiện `head` làm base. `CompareFile` và patch vẫn theo chiều của git.
	 */
	reversed: boolean;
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
	/**
	 * A conflict git gave no usable difference for: the file on disk equals `HEAD`, is missing from both, or is compared with the index.
	 * Conflict mà git không cho ra khác biệt dùng được: file trên ổ đĩa giống `HEAD`, cả hai đều không có, hoặc đang so với index.
	 */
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

export interface RefList {
	refs: PageRef[];
	head: PageHead;
	/** Why there are no tags, when git could not read them. / Vì sao không có tag, khi git không đọc được. */
	tagError?: string;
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
	/** Only `data` is needed, so `stdout` stays empty. / Chỉ cần `data`, nên `stdout` để trống. */
	raw?: boolean;
}

interface GitResult {
	code: number;
	stdout: string;
	/** The same output as bytes, for files that are not text. / Cùng kết quả đó dạng byte, cho file không phải chữ. */
	data: Buffer;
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
		const onIndex = source.base.kind === 'index';
		// Compared with HEAD or the index, a conflict is still to be resolved even when the file does not differ / So với HEAD hoặc index thì conflict vẫn cần giải quyết, kể cả khi file không khác gì
		const keepsConflicts = target.base === 'HEAD' || target.head === 'HEAD' || onIndex;
		const [raw, others] = await Promise.all([
			this.git(repoPath, ['diff', ...DIFF_FLAGS, '--raw', '--no-abbrev', '-z', ...sourceArgs(source), '--'], { priority: Priority.List, ...task }),
			onWorktree
				? this.git(repoPath, ['ls-files', '-z', '-t', '-u', ...(includeUntracked ? ['-o', '--exclude-standard'] : [])], { priority: Priority.List, ...task })
				: undefined,
		]);

		const { files, oldIds, newIds } = parseRaw(raw.stdout, source);
		const conflicts = new Set<string>();
		const unsure = new Set<CompareFile>();
		if (onIndex) {
			for (const file of files.values()) {
				// Git can take a deleted file for the old name of a conflict; real conflicts are set again below
				// Git có thể coi file đã xoá là tên cũ của một conflict; conflict thật được đặt lại ở dưới
				if (file.status === '!') {
					file.status = 'D';
					file.newMode = MISSING;
				}
			}
		}
		if (onWorktree) {
			for (const file of files.values()) {
				// Git also lists files whose timestamp changed but content did not / Git liệt kê cả file chỉ đổi mốc thời gian, không đổi nội dung
				if (file.status === 'M' && file.oldMode === file.newMode && !file.submodule) {
					unsure.add(file);
				}
			}
		}

		// Read the other way round, a rename is shown under its old name, which must not be listed a second time. In the index, a conflict has no version to rename from
		// Khi đọc ngược, file đổi tên được hiện theo tên cũ, nên tên đó không được có trong danh sách lần nữa. Còn trong index thì conflict không có bản nào để đổi tên từ đó
		const renames = new Map(source.reversed || onIndex ? [...files.values()].flatMap((file) => file.oldPath === undefined ? [] : [[file.oldPath, file] as const]) : []);
		const splitRename = (oldPath: string) => {
			const file = renames.get(oldPath);
			if (!file) {
				return;
			}
			// A conflict is read once per version / Conflict được đọc mỗi bản một lần
			renames.delete(oldPath);
			files.set(oldPath, { path: oldPath, status: 'D', oldMode: file.oldMode, newMode: MISSING, submodule: file.oldMode === SUBMODULE, source });
			oldIds.set(oldPath, oldIds.get(file.path)!);
			oldIds.delete(file.path);
			Object.assign(file, { status: 'A', oldPath: undefined, oldMode: MISSING, submodule: file.newMode === SUBMODULE });
		};

		for (const entry of (others?.stdout ?? '').split('\0')) {
			if (!entry) {
				continue;
			}
			if (entry[0] !== '?') {
				// Diffing against HEAD does not report conflicts, the index does / So với HEAD không báo conflict, index thì có
				const name = entry.slice(entry.indexOf('\t') + 1);
				conflicts.add(name);
				if (keepsConflicts) {
					splitRename(name);
				}
				const file = files.get(name);
				if (file && !onIndex) {
					file.status = '!';
				} else if (keepsConflicts) {
					// Not different from HEAD, but still to be resolved. Against the index git reports modes and names that cannot be trusted
					// Không khác HEAD nhưng vẫn cần giải quyết. Khi so với index thì mode và tên git báo không tin được
					files.set(name, { path: name, status: '!', submodule: entry.split(' ')[1] === SUBMODULE, unchanged: true, source });
				}
				continue;
			}
			const name = entry.slice(2);
			splitRename(name);
			const removed = files.get(name);
			if (removed?.status === 'D' && !removed.submodule) {
				removed.recreated = true;
				unsure.add(removed);
			} else {
				files.set(name, { path: name, status: 'U', submodule: name.endsWith('/'), source });
			}
		}

		for (const file of await this.findUnchanged(repoPath, [...unsure], oldIds, task)) {
			if (keepsConflicts && conflicts.has(file.path)) {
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
	 * Files without an entry have no count: conflicts in the index, unchanged conflicts, recreated and nested-repo entries, deletions git reported as a conflict.
	 * Đếm số dòng thay đổi cho các file của một lần `listFiles`, khoá là đường dẫn.
	 * File không có trong kết quả là không đếm được: conflict trong index, conflict không đổi, file recreated, repo lồng, file bị xoá mà git báo là conflict.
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
		const untracked = files.filter((file) => file.status === 'U' && !file.submodule);
		const tokens = stdout.split('\0');
		for (let i = 0; i < tokens.length && tokens[i]; i++) {
			// The path itself may contain tabs / Đường dẫn có thể chứa ký tự tab
			const [, added, deleted, inlinePath] = /^(\S+)\t(\S+)\t(.*)$/s.exec(tokens[i]) ?? [];
			// A rename leaves the path empty and puts both paths in the next two fields / Đổi tên thì đường dẫn trống, hai đường dẫn nằm ở hai trường kế tiếp
			const name = inlinePath || tokens[i += 2];
			const file = byPath.get(name);
			if (file && !inlinePath && file.oldPath === undefined && file.status === 'A') {
				// Git still counts it against the old name, but `listFiles` made it a new file / Git vẫn đếm so với tên cũ, nhưng `listFiles` đã coi nó là file mới
				if (!file.submodule) {
					untracked.push(file);
				}
				continue;
			}
			// Git prints 0 and 0 for what it takes for a conflict, see `listFiles` / Git in 0 và 0 cho thứ nó coi là conflict, xem `listFiles`
			const isMistaken = file?.status === 'D' && file.source.base.kind === 'index' && !!file.bytes && added === '0' && deleted === '0';
			if (file && !file.recreated && !file.unchanged && !isIndexConflict(file) && !isMistaken) {
				counts.set(name, { added: Number(added) || 0, deleted: Number(deleted) || 0, binary: added === '-' });
			}
		}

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
	 * One side of a file as bytes, in git's direction; undefined when that side has no file.
	 * Một vế của file dạng byte, theo chiều của git; undefined khi vế đó không có file.
	 */
	async readSide(
		repoPath: string,
		file: CompareFile,
		side: 'base' | 'head',
		maxBytes: number,
		token?: CancellationToken
	): Promise<{ data?: Buffer; tooLarge: boolean } | undefined> {
		const isBase = side === 'base';
		if (isBase ? file.status === 'U' || file.oldMode === MISSING : file.status === 'D' || file.newMode === MISSING) {
			return undefined;
		}
		const source = file.source[side];
		const name = isBase ? file.oldPath ?? file.path : file.path;
		if (source.kind === 'worktree') {
			throwIfCancelled(token);
			const fullPath = path.join(repoPath, name);
			const stat = await fs.promises.lstat(fullPath);
			// Following a link would show a file that git does not compare / Đi theo link sẽ hiện một file mà git không so
			if (!stat.isFile()) {
				return undefined;
			}
			return stat.size > maxBytes ? { tooLarge: true } : { data: await fs.promises.readFile(fullPath), tooLarge: false };
		}
		const { data, tooLarge } = await this.git(
			repoPath,
			['cat-file', 'blob', `${source.kind === 'commit' ? source.commit : ':0'}:${name}`],
			{ priority: Priority.Patch, token, maxBytes, raw: true }
		);
		return tooLarge ? { tooLarge } : { data, tooLarge };
	}

	/**
	 * List local branches, remote branches, then tags with the newest first. Leaves out aliases such as `origin/HEAD` and tags that do not lead to a commit.
	 * Lấy nhánh local, nhánh remote, rồi tới tag với tag mới nhất trước. Bỏ các bí danh như `origin/HEAD` và tag không dẫn tới commit.
	 */
	async listRefs(repoPath: string, token?: CancellationToken): Promise<RefList> {
		const options: GitOptions = { priority: Priority.List, token };
		let tagError: string | undefined;
		const [branches, short, tags] = await Promise.all([
			this.git(repoPath, ['for-each-ref', '--format=%(refname)%00%(HEAD)%00%(symref)', 'refs/heads', 'refs/remotes'], options),
			this.git(repoPath, ['rev-parse', '--verify', '--quiet', '--short', '--end-of-options', 'HEAD^{commit}'], { ...options, okCodes: [0, 1] }),
			// On its own, because sorting by date would also reorder the branches / Gọi riêng, vì xếp theo ngày sẽ đổi luôn thứ tự nhánh
			this.git(repoPath, ['for-each-ref', '--sort=-creatordate', '--format=%(refname)%00%(objecttype)%00%(*objecttype)', 'refs/tags'], options).catch((error) => {
				if (error instanceof CompareCancelledError) {
					throw error;
				}
				// One broken tag makes git fail, which must not hide the branches / Một tag hỏng là git báo lỗi, không được vì thế mà mất danh sách nhánh
				tagError = error instanceof Error ? error.message : String(error);
				return undefined;
			}),
		]);
		const refs: PageRef[] = [];
		const head: PageHead = { short: short.stdout.trim() || undefined };
		for (const line of branches.stdout.split('\n')) {
			const [ref, mark, symref] = line.split('\0');
			if (ref && !symref) {
				const name = shortName(ref);
				const current = mark === '*';
				refs.push({ ref, name, kind: ref.startsWith('refs/remotes/') ? 'remote' : 'branch', current });
				if (current) {
					head.branch = name;
				}
			}
		}
		for (const line of (tags?.stdout ?? '').split('\n')) {
			const [ref, type, target] = line.split('\0');
			// Older git looks through one level only, so a tag of a tag says `tag` / Git cũ chỉ xem qua một lớp, nên tag trỏ tới tag thì ghi `tag`
			if (type === 'commit' || (type === 'tag' && (target === 'commit' || target === 'tag'))) {
				refs.push({ ref, name: shortName(ref), kind: 'tag', current: false });
			}
		}
		return { refs, head, tagError };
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
			const { base, head } = target;
			const isDirect = base.startsWith(':');
			const isUncommitted = head.startsWith(':');
			// With only these two sides HEAD may have no commit, and swapping gives the same files / Khi chỉ có các vế này thì HEAD có thể chưa có commit, và đảo lại vẫn ra đúng các file đó
			const isMirror = [base, head].every((side) => side === 'HEAD' || side.startsWith(':'));
			const headName = !isUncommitted ? head : isMirror ? undefined : 'HEAD';
			[info.base, info.head] = await Promise.all([isDirect ? undefined : base, headName].map((ref) => ref && this.resolveCommit(repoPath, ref, { token })));
			// A branch can be deleted right after the list was read / Nhánh có thể bị xoá ngay sau khi đọc danh sách
			if (!isMirror && ((!isDirect && !info.base) || !info.head)) {
				return info;
			}
			if (info.base && info.head) {
				const { stdout } = await this.git(repoPath, ['merge-base', info.base, info.head], { priority: Priority.List, token, okCodes: [0, 1] });
				info.split = stdout.trim() || undefined;
			}
			if (!includeUntracked && (base === ':worktree' || head === ':worktree')) {
				info.leftOut = await this.hasChanges(repoPath, target, true, token) ? 'untracked' : undefined;
			} else if (head === ':index' && !isDirect) {
				info.leftOut = await this.hasChanges(repoPath, { base, head: ':worktree' }, includeUntracked, token) ? 'unstaged' : undefined;
			}
			// Only compare matters: new commits on base are not shown anyway. A commit never moves, so two commits need no check
			// Chỉ vế compare có ý nghĩa: commit mới ở base vốn không được hiện. Commit không bao giờ đổi, nên so hai commit thì không cần xét
			if (/^refs\/(heads|remotes)\//.test(head) && head !== base) {
				await this.readUpstream(repoPath, base, head, info, includeUntracked, token);
			}
			// Last, because it fails when only a direct compare is possible, and the other hints must stay / Để cuối, vì sẽ lỗi khi hai vế chỉ so thẳng được, mà các gợi ý khác thì phải còn
			info.swapHelps = !isMirror && await this.hasChanges(repoPath, { base: head, head: base }, includeUntracked, token);
		} catch (error) {
			if (error instanceof CompareCancelledError) {
				throw error;
			}
			// These are only hints, and the empty list itself is right / Đây chỉ là gợi ý, còn danh sách rỗng thì vẫn đúng
			console.warn('Focusor: cannot explain an empty compare', error);
		}
		return info;
	}

	/** Whether a compare would list any file. / Phép so này có ra file nào không. */
	private async hasChanges(repoPath: string, target: Target, includeUntracked: boolean, token?: CancellationToken): Promise<boolean> {
		if (target.base.startsWith(':') || target.head.startsWith(':')) {
			// `--quiet` misses untracked files and can report a file whose timestamp alone changed / `--quiet` không thấy file untracked và có thể báo cả file chỉ đổi mốc thời gian
			return (await this.listFiles(repoPath, target, token, includeUntracked)).length > 0;
		}
		const source = await this.resolveSource(repoPath, target, { token, order: ++this.lastListOrder });
		const { code } = await this.git(repoPath, ['diff', ...DIFF_FLAGS, '--quiet', ...sourceArgs(source), '--'], { priority: Priority.List, token, okCodes: [0, 1] });
		return code === 1;
	}

	/** Fill in `newer` and `fetch` for the compare branch, as of the last fetch. / Điền `newer` và `fetch` cho nhánh compare, theo lần fetch gần nhất. */
	private async readUpstream(repoPath: string, base: string, head: string, info: EmptyInfo, includeUntracked: boolean, token?: CancellationToken): Promise<void> {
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
		if (behind > 0 && await this.hasChanges(repoPath, { base, head: upstream }, includeUntracked, token)) {
			info.newer = { name: shortName(upstream), behind };
			// A branch with commits of its own would need a merge, which may not show the same files / Nhánh có commit riêng thì phải merge, và chưa chắc hiện cùng các file đó
			// Updating the current branch also moves HEAD and the files on disk, so with one of them as base there would still be no files
			// Cập nhật nhánh hiện tại thì HEAD và file trên ổ đĩa cũng đổi theo, nên khi base là một trong số đó thì vẫn không có file nào
			const movesBase = isCurrent === '*' && (base === 'HEAD' || base.startsWith(':'));
			if (!track.includes('ahead') && !movesBase) {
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

	/**
	 * A base with commits is compared from where the sides split. The working tree and the index are no commits, so as base they are compared directly.
	 * Base có commit thì so từ điểm hai vế tách nhau. Working tree và index không phải commit, nên khi làm base thì so thẳng.
	 */
	private async resolveSource(repoPath: string, target: Target, task: ListTask): Promise<DiffSource> {
		if (target.base.startsWith(':')) {
			return this.resolveDirect(repoPath, target, task);
		}
		const uncommitted: DiffSource['head'] | undefined = target.head === ':worktree' ? { kind: 'worktree' }
			: target.head === ':index' ? { kind: 'index' }
			: undefined;
		if (target.base === 'HEAD' && uncommitted) {
			return { base: await this.headOrEmpty(repoPath, task), head: uncommitted, reversed: false };
		}

		// What is not committed split from base where HEAD did / Phần chưa commit tách khỏi base ở cùng chỗ với HEAD
		const headName = uncommitted ? 'HEAD' : target.head;
		const [base, head] = await Promise.all([target.base, headName].map((ref) => this.requireCommit(repoPath, ref, task)));
		const mergeBase = await this.git(repoPath, ['merge-base', base, head], { priority: Priority.List, ...task, okCodes: [0, 1] });
		if (mergeBase.code === 1) {
			throw new Error(`"${sideLabel(target.base)}" and "${sideLabel(headName)}" have no common commit.`);
		}
		return {
			base: { kind: 'commit', commit: mergeBase.stdout.trim() },
			head: uncommitted ?? { kind: 'commit', commit: head },
			reversed: false,
		};
	}

	/** The base is the working tree or the index. / Base là working tree hoặc index. */
	private async resolveDirect(repoPath: string, { base, head }: Target, task: ListTask): Promise<DiffSource> {
		if (base === head) {
			throw new Error('Choose two different sides.');
		}
		if (head.startsWith(':')) {
			return { base: { kind: 'index' }, head: { kind: 'worktree' }, reversed: base === ':worktree' };
		}
		// Git's `-R` fails for a blob against a file on disk, so read forward and let the page side turn it round
		// `-R` của git báo lỗi khi so blob với file trên ổ đĩa, nên đọc theo chiều xuôi rồi phía trang lật lại
		return {
			base: head === 'HEAD' ? await this.headOrEmpty(repoPath, task) : { kind: 'commit', commit: await this.requireCommit(repoPath, head, task) },
			head: { kind: base === ':worktree' ? 'worktree' : 'index' },
			reversed: true,
		};
	}

	/** Before the first commit everything is new. / Chưa có commit nào thì mọi thứ đều là mới. */
	private async headOrEmpty(repoPath: string, task: ListTask): Promise<DiffSource['base']> {
		const commit = await this.resolveCommit(repoPath, 'HEAD', task);
		return { kind: 'commit', commit: commit ?? await this.emptyTree(repoPath, task) };
	}

	private async requireCommit(repoPath: string, ref: string, task: ListTask): Promise<string> {
		const commit = await this.resolveCommit(repoPath, ref, task);
		if (!commit) {
			throw new Error(ref === 'HEAD' ? 'This repository has no commits yet.' : `Cannot find "${sideLabel(ref)}". It may have been deleted.`);
		}
		return commit;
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
		const { token, okCodes = [0], input, maxBytes = Infinity, raw = false } = options;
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
					const data = Buffer.concat(chunks);
					resolve({ code: code ?? 0, stdout: raw ? '' : data.toString('utf8'), data, bytes, tooLarge });
				} else {
					reject(new Error(stderr.trim() || `git ${args[0]} exited with code ${code}`));
				}
			});
		});
	}
}

/** Whether a side is a full commit hash; ref names start with `refs/`. / Một vế có phải mã commit đầy đủ không; tên ref thì bắt đầu bằng `refs/`. */
export function isHash(side: string): boolean {
	return /^[0-9a-f]{40,64}$/.test(side);
}

function shortName(ref: string): string {
	return ref.replace(/^refs\/(heads|remotes|tags)\//, '');
}

/** How an error message names a side. / Cách thông báo lỗi gọi tên một vế. */
function sideLabel(side: string): string {
	return isHash(side) ? side.slice(0, 7) : shortName(side);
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
	const { base, head } = file.source;
	// `:0:path` is the version in the index / `:0:path` là bản trong index
	const baseBlob = (name: string) => `${base.kind === 'commit' ? base.commit : ':0'}:${name}`;
	if (file.recreated) {
		return [baseBlob(file.path), '--', literalPath(file.path)];
	}
	if (isNestedRename(file)) {
		// Each path covers or sits in the other, so name both versions instead / Đường dẫn này bao hoặc nằm trong đường dẫn kia, nên chỉ đích danh hai bản
		const old = baseBlob(file.oldPath!);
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

function sourceArgs({ base, head }: DiffSource): string[] {
	if (base.kind === 'index') {
		// Without a commit git compares the index with the files on disk / Không có commit thì git so index với file trên ổ đĩa
		return [];
	}
	switch (head.kind) {
		case 'index':
			return ['--cached', base.commit];
		case 'commit':
			return [base.commit, head.commit];
		default:
			return [base.commit];
	}
}

/**
 * The same change read the other way round: applied to the new version, it gives the old one.
 * Cùng thay đổi nhưng đọc theo chiều ngược lại: áp lên bản mới thì ra bản cũ.
 */
export function flipHunks(hunks: Hunk[]): Hunk[] {
	const flipped = hunks.map(({ oldStart, oldLines, newStart, newLines, heading, rows }): Hunk => {
		const next: DiffRow[] = [];
		let added: DiffRow[] = [];
		for (const { kind, oldLine, newLine, ...rest } of rows) {
			const row: DiffRow = { ...rest, kind: kind === 'add' ? 'delete' : kind === 'delete' ? 'add' : kind };
			if (newLine !== undefined) {
				row.oldLine = newLine;
			}
			if (oldLine !== undefined) {
				row.newLine = oldLine;
			}
			// Deleted lines come first in each block, as git writes them / Trong mỗi khối, dòng xoá đứng trước như cách git ghi
			if (row.kind === 'add') {
				added.push(row);
				continue;
			}
			if (row.kind === 'context') {
				next.push(...added);
				added = [];
			}
			next.push(row);
		}
		return { oldStart: newStart, oldLines: newLines, newStart: oldStart, newLines: oldLines, heading, rows: [...next, ...added] };
	});
	// A type change deletes the whole file, then adds the other one / Đổi loại file thì xoá cả file rồi mới thêm file kia
	const isTypeChange = hunks.length === 2 && hunks[0].newStart === 0 && hunks[1].oldStart === 0;
	return isTypeChange ? flipped.reverse() : flipped;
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
	return file.status === '!' && (file.source.head.kind === 'index' || file.source.base.kind === 'index');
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
