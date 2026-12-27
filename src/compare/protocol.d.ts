/**
 * Types shared by the extension and the Compare page. Types only: the two sides are built separately.
 * Kiểu dùng chung của extension và trang Compare. Chỉ có kiểu, vì hai phía được build riêng.
 */

/** Same letters as the Changes view: `U` is untracked, `!` is a conflict. / Cùng chữ với tab Changes: `U` là untracked, `!` là conflict. */
export type FileStatus = 'A' | 'M' | 'D' | 'R' | 'T' | 'U' | '!';

export interface DiffRow {
	kind: 'context' | 'add' | 'delete';
	/** Content without the leading marker; a CRLF file keeps its `\r`. / Nội dung không có ký tự đầu dòng; file CRLF còn giữ `\r`. */
	text: string;
	oldLine?: number;
	newLine?: number;
	/** The file ends here without a newline. / File kết thúc ở đây mà không có ký tự xuống dòng. */
	noNewline?: boolean;
}

export interface Hunk {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	/** Text git prints after the second `@@`, usually the enclosing function. / Phần git in sau `@@` thứ hai, thường là tên hàm bao ngoài. */
	heading: string;
	rows: DiffRow[];
}

export type Target =
	| { kind: 'all' }
	| { kind: 'staged' }
	/** Full ref names; `head: null` is the working tree. / Tên ref đầy đủ; `head: null` là working tree. */
	| { kind: 'refs'; base: string; head: string | null }
	/** Full commit hashes. / Mã commit đầy đủ. */
	| { kind: 'commits'; base: string; head: string };

export interface PageRepo {
	name: string;
	path: string;
}

export interface PageBranch {
	/** Full name such as `refs/heads/main`. / Tên đầy đủ như `refs/heads/main`. */
	ref: string;
	/** Short name such as `origin/main`. / Tên ngắn như `origin/main`. */
	name: string;
	current: boolean;
}

export interface PageCommit {
	hash: string;
	/** Short hash, as git abbreviates it. / Mã ngắn, theo cách git rút gọn. */
	short: string;
	subject: string;
	author: string;
	/** Author date as `YYYY-MM-DD`. / Ngày của tác giả, dạng `YYYY-MM-DD`. */
	date: string;
}

/** One compared repo. `run` changes each time Compare is pressed. / Một repo đang so. `run` đổi mỗi lần bấm Compare. */
export interface PageSection {
	run: number;
	repo: PageRepo;
	target: Target;
}

export interface PageFile {
	path: string;
	oldPath?: string;
	status: FileStatus;
	/** A submodule or a nested repo, shown as one line. / Submodule hoặc repo lồng, chỉ hiện một dòng. */
	submodule: boolean;
	/** There is a file on disk to open. / Có file trên ổ đĩa để mở. */
	local: boolean;
}

/** How the file tree shows folders; the same choices as the Changes view. / Cây file hiện thư mục thế nào; cùng các lựa chọn với tab Changes. */
export type ViewMode = 'list' | 'tree' | 'compact';

/** From `focusor.compare.viewMode` and the `diffEditor.*` settings of VS Code. / Lấy từ `focusor.compare.viewMode` và cấu hình `diffEditor.*` của VS Code. */
export interface PageSettings {
	viewMode: ViewMode;
	sideBySide: boolean;
	/** Use one column when the page is this wide or narrower. / Trang rộng tới mức này hoặc hẹp hơn thì dùng một cột. */
	inlineWidth: number;
}

export interface PageCount {
	added: number;
	deleted: number;
	/** The numbers are not usable. / Không dùng được các con số. */
	unknown: boolean;
	/** The page cannot show it, only open it in a tab. / Trang không hiển thị được, chỉ mở được trong tab. */
	openOnly: boolean;
	/** Loaded only when the user asks. / Chỉ tải khi người dùng yêu cầu. */
	large: boolean;
}

export interface PagePatch {
	hunks: Hunk[];
	/** Same as in `PageCount`. / Như trong `PageCount`. */
	openOnly: boolean;
	/** Not loaded because of its size; load again with `force`. / Không tải vì lớn; tải lại với `force`. */
	large: boolean;
	stale: boolean;
}

/**
 * `repo` and `file` are positions in the lists the page received.
 * After a `section` or `refreshed` message, nothing from the run it replaced is sent any more.
 * `repo` và `file` là vị trí trong danh sách trang đã nhận.
 * Sau tin nhắn `section` hoặc `refreshed` thì không còn gì của lần chạy bị thay được gửi nữa.
 */
export type MessageToPage =
	| { type: 'settings'; settings: PageSettings }
	/** `repos` can be chosen in the form. / `repos` là các repo chọn được trong form. */
	| { type: 'open'; repos: PageRepo[]; sections: PageSection[] }
	| { type: 'repos'; repos: PageRepo[] }
	| { type: 'branches'; path: string; branches: PageBranch[]; error?: string }
	/** Every commit the page may choose now, replacing the list sent before. / Mọi commit trang được chọn lúc này, thay cho danh sách đã gửi trước đó. */
	| { type: 'commits'; path: string; commits: PageCommit[]; error?: string }
	| { type: 'section'; repo: number; section: PageSection }
	/** A new run with the same choice, sent once its list is ready, with either `files` or `error`. / Lần chạy mới với cùng lựa chọn, gửi khi đã có danh sách, kèm `files` hoặc `error`. */
	| { type: 'refreshed'; repo: number; section: PageSection; files?: PageFile[]; headInBase?: boolean; error?: string }
	| { type: 'refreshDone' }
	/** Picked in the Command Palette. / Được chọn trong Command Palette. */
	| { type: 'command'; command: PageCommand }
	/** Also sent when the fetch failed. / Fetch lỗi cũng gửi. */
	| { type: 'fetchDone'; path: string }
	/** `headInBase`: commit B is already part of commit A, so there is nothing to show. / `headInBase`: commit B đã nằm trong commit A nên không có gì để hiện. */
	| { type: 'files'; repo: number; files: PageFile[]; headInBase?: boolean }
	| { type: 'counts'; repo: number; counts: (PageCount | null)[] }
	| { type: 'repoError'; repo: number; message: string }
	| { type: 'patch'; repo: number; file: number; patch: PagePatch }
	| { type: 'patchError'; repo: number; file: number; message: string };

/** Same as pressing the button in the page. / Như bấm nút tương ứng trong trang. */
export type PageCommand = 'refresh' | 'expandAllFiles' | 'collapseAllFiles' | 'toggleViewMode';

export type MessageFromPage =
	| { type: 'ready' }
	| { type: 'listBranches'; path: string }
	/** With `hash`, also look for that commit, which may be older than the list. / Có `hash` thì tìm thêm commit đó, vì nó có thể cũ hơn danh sách. */
	| { type: 'listCommits'; path: string; hash?: string }
	/** Without `repo`, add a section. / Không có `repo` thì thêm section mới. */
	| { type: 'compare'; repo?: number; path: string; target: Target }
	/** Read every section again. / Đọc lại mọi section. */
	| { type: 'refresh' }
	/** Fetch a repo that is on the page, then read its section again. / Fetch một repo đang có trong trang, rồi đọc lại section của nó. */
	| { type: 'fetch'; path: string }
	/** Open a section in a tab of its own, with the same choice. / Mở một section sang tab riêng, giữ nguyên lựa chọn. */
	| { type: 'openRepo'; repo: number; run: number }
	/** Saved as a setting; the page changes when `settings` comes back. / Lưu thành cấu hình; trang đổi khi nhận lại `settings`. */
	| { type: 'setViewMode'; mode: ViewMode }
	/** `force` loads a large diff too. / `force` thì tải cả diff lớn. */
	| { type: 'load'; repo: number; run: number; file: number; force: boolean }
	| { type: 'openFile'; repo: number; run: number; file: number };

/** `data-vscode-context` of a file: what its context menu command receives. / `data-vscode-context` của một file: thứ mà lệnh trong context menu nhận được. */
export interface FileMenuContext {
	/** Set on the page body by the extension. / Extension đặt sẵn ở body của trang. */
	comparePage?: number;
	compareRepo: number;
	compareRun: number;
	compareFile: number;
	compareLocal: boolean;
	preventDefaultContextMenuItems: true;
}
