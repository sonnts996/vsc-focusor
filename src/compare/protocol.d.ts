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

/**
 * `HEAD`, a full ref name, a full commit hash, or one of the two states that are not committed. A ref name never contains `:`, so these cannot clash.
 * `HEAD`, tên ref đầy đủ, mã commit đầy đủ, hoặc một trong hai trạng thái chưa commit. Tên ref không bao giờ có `:` nên không thể trùng.
 */
export type Side = ':worktree' | ':index' | string;

export interface Target {
	base: Side;
	head: Side;
}

/** The upstream of the compare branch has commits it does not have, and comparing with them would show files. / Upstream của nhánh compare có commit nhánh chưa có, và so với chúng sẽ có file. */
export interface NewerUpstream {
	name: string;
	/** Number of commits the branch is behind. / Số commit nhánh đang chậm hơn. */
	behind: number;
	/** Command that brings the branch up to date; missing when there is no safe one to suggest. / Lệnh để cập nhật nhánh; không có khi không có lệnh an toàn để gợi ý. */
	update?: string;
	/** Where to run `update`, when the branch is checked out in another worktree. / Nơi chạy `update`, khi nhánh đang được checkout ở worktree khác. */
	folder?: string;
}

/**
 * What was compared when a list came out empty, and what would show files. Read from the repo on this machine only, nothing is fetched.
 * Đã so những gì khi danh sách rỗng, và làm gì thì sẽ có file. Chỉ đọc từ repo trên máy này, không fetch gì.
 */
export interface EmptyInfo {
	/**
	 * Full hashes; missing for a side that is not committed. When a base other than `HEAD` is compared with one, `head` is `HEAD`, which is what split from base.
	 * Mã đầy đủ; không có với vế chưa commit. Khi so một base khác `HEAD` với vế đó thì `head` là `HEAD`, vì đó là thứ tách ra từ base.
	 */
	base?: string;
	head?: string;
	/** Where the two sides split; missing when they are compared directly. / Điểm hai vế tách nhau; không có khi so thẳng. */
	split?: string;
	/** There are changes that this compare leaves out: untracked files hidden by a setting, or changes that are not staged. / Có thay đổi mà kiểu so này bỏ ra: file untracked bị ẩn do cấu hình, hoặc thay đổi chưa stage. */
	leftOut?: 'untracked' | 'unstaged';
	/** Swapping the sides would show files. / Đảo hai vế thì sẽ có file. */
	swapHelps?: boolean;
	newer?: NewerUpstream;
	/**
	 * Set when the remote may have newer commits for compare. `upstream` is what a local branch follows; `lastTime` is in milliseconds, missing when git did not record it.
	 * Có khi remote có thể đã có commit mới hơn cho compare. `upstream` là nhánh mà nhánh local đi theo; `lastTime` tính bằng mili giây, không có khi git không ghi lại.
	 */
	fetch?: { upstream?: string; lastTime?: number };
}

export interface PageRepo {
	name: string;
	path: string;
}

export interface PageRef {
	/** Full name such as `refs/heads/main`, so a branch and a tag of the same name differ. / Tên đầy đủ như `refs/heads/main`, để phân biệt nhánh và tag trùng tên. */
	ref: string;
	/** Short name such as `origin/main`. / Tên ngắn như `origin/main`. */
	name: string;
	kind: 'branch' | 'remote' | 'tag';
	/** The branch that is checked out. / Nhánh đang được checkout. */
	current: boolean;
}

/** What `HEAD` is now. / `HEAD` hiện là gì. */
export interface PageHead {
	/** Short branch name; missing when no branch is checked out or it has no commit yet. / Tên nhánh ngắn; không có khi không checkout nhánh nào hoặc nhánh chưa có commit. */
	branch?: string;
	/** Short hash; missing before the first commit. / Mã ngắn; không có khi chưa có commit nào. */
	short?: string;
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
	/** The name is of an image the page can show. / Tên là của loại ảnh mà trang hiện được. */
	image: boolean;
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

/** Colored parts of one line, flat: start, length, position of the color in the palette, and so on. / Các phần có màu của một dòng, dạng phẳng: đầu, dài, vị trí màu trong bảng màu, rồi lặp lại. */
export type LineColors = number[];

/** One side of an image. / Một vế của ảnh. */
export interface PageImage {
	/** MIME type. / Kiểu MIME. */
	type: string;
	data: Uint8Array;
}

export interface PagePatch {
	hunks: Hunk[];
	/** Same as in `PageCount`. / Như trong `PageCount`. */
	openOnly: boolean;
	/** Not loaded because of its size; load again with `force`. / Không tải vì lớn; tải lại với `force`. */
	large: boolean;
	stale: boolean;
	/** Why a text diff is not shown; missing for a file type the page does not support. / Vì sao không hiện diff chữ; không có khi trang không hỗ trợ loại file. */
	limit?: 'size' | 'line';
	/** The sides that have the file, in the direction of the page. / Các vế có file, theo chiều của trang. */
	image?: { base?: PageImage; head?: PageImage };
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
	/** With `error`, `refs` holds what could still be read. / Có `error` thì `refs` là phần vẫn đọc được. */
	| { type: 'refs'; path: string; refs: PageRef[]; head: PageHead; error?: string }
	/** Every commit the page may choose now, replacing the list sent before. / Mọi commit trang được chọn lúc này, thay cho danh sách đã gửi trước đó. */
	| { type: 'commits'; path: string; commits: PageCommit[]; error?: string }
	| { type: 'section'; repo: number; section: PageSection }
	/** A new run with the same choice, sent once its list is ready, with either `files` or `error`. / Lần chạy mới với cùng lựa chọn, gửi khi đã có danh sách, kèm `files` hoặc `error`. */
	| { type: 'refreshed'; repo: number; section: PageSection; files?: PageFile[]; empty?: EmptyInfo; error?: string }
	| { type: 'refreshDone' }
	/** Picked in the Command Palette. / Được chọn trong Command Palette. */
	| { type: 'command'; command: PageCommand }
	/** Also sent when the fetch failed. / Fetch lỗi cũng gửi. */
	| { type: 'fetchDone'; path: string }
	/** `empty` comes only with an empty list. / `empty` chỉ có khi danh sách rỗng. */
	| { type: 'files'; repo: number; files: PageFile[]; empty?: EmptyInfo }
	| { type: 'counts'; repo: number; counts: (PageCount | null)[] }
	| { type: 'repoError'; repo: number; message: string }
	| { type: 'patch'; repo: number; file: number; patch: PagePatch }
	| { type: 'patchError'; repo: number; file: number; message: string }
	/** Colors of the theme in use; a new version comes with each theme. / Các màu của theme đang dùng; mỗi theme một version mới. */
	| { type: 'palette'; version: number; colors: string[] }
	/** Syntax colors of a patch sent before, by hunk and row; without hunks, the patch has no colors any more. / Màu cú pháp của một patch đã gửi trước đó, theo hunk và dòng; không có hunk nào thì patch không còn màu. */
	| { type: 'colors'; repo: number; file: number; version: number; hunks: LineColors[][] };

/** Same as pressing the button in the page. / Như bấm nút tương ứng trong trang. */
export type PageCommand = 'refresh' | 'expandAllFiles' | 'collapseAllFiles' | 'toggleViewMode';

export type MessageFromPage =
	| { type: 'ready' }
	| { type: 'listRefs'; path: string }
	/** With `hash`, also look for that commit, which may be older than the list. / Có `hash` thì tìm thêm commit đó, vì nó có thể cũ hơn danh sách. */
	| { type: 'listCommits'; path: string; hash?: string }
	/** Without `repo`, add a section. / Không có `repo` thì thêm section mới. */
	| { type: 'compare'; repo?: number; path: string; target: Target }
	/** Swap base and compare of a section. / Đảo base và compare của một section. */
	| { type: 'swap'; repo: number; run: number }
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
