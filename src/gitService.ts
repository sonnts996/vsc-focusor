import * as vscode from 'vscode';
import * as path from 'path';
import { API, GitExtension, Repository, Change } from './git';
import { RepoInfo } from './models';

/**
 * Service layer wrapping the VS Code Git extension API.
 * Provides change detection and repository listing.
 */
export class GitService {
	private api: API | undefined;
	private disposables: vscode.Disposable[] = [];
	private debounceTimer: NodeJS.Timeout | undefined;

	private readonly _onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChange = this._onDidChange.event;

	constructor() {
		this.initGitApi();
	}

	/**
	 * Initialize Git API from the built-in git extension.
	 */
	private initGitApi(): void {
		const gitExtension = vscode.extensions.getExtension<GitExtension>('vscode.git');
		if (!gitExtension) {
			console.warn('Focusor: Git extension not found');
			return;
		}

		if (!gitExtension.isActive) {
			gitExtension.activate().then(() => {
				this.setupApi(gitExtension);
			});
		} else {
			this.setupApi(gitExtension);
		}
	}

	private setupApi(gitExtension: vscode.Extension<GitExtension>): void {
		const gitExt = gitExtension.exports;
		if (!gitExt.enabled) {
			// Wait for enablement
			const listener = gitExt.onDidChangeEnablement((enabled) => {
				if (enabled) {
					this.api = gitExt.getAPI(1);
					this.subscribeToRepos();
					listener.dispose();
				}
			});
			this.disposables.push(listener);
			return;
		}

		this.api = gitExt.getAPI(1);

		if (this.api.state === 'initialized') {
			this.subscribeToRepos();
		} else {
			const stateListener = this.api.onDidChangeState((state) => {
				if (state === 'initialized') {
					this.subscribeToRepos();
					stateListener.dispose();
				}
			});
			this.disposables.push(stateListener);
		}
	}

	/**
	 * Subscribe to repo open/close and state change events.
	 */
	private subscribeToRepos(): void {
		if (!this.api) { return; }

		// Listen for new repos opening
		this.disposables.push(
			this.api.onDidOpenRepository((repo) => {
				this.watchRepo(repo);
				this.fireDidChangeDebounced();
			})
		);

		// Listen for repos closing
		this.disposables.push(
			this.api.onDidCloseRepository(() => {
				this.fireDidChangeDebounced();
			})
		);

		// Watch existing repos
		for (const repo of this.api.repositories) {
			this.watchRepo(repo);
		}

		// Initial fire
		this.fireDidChangeDebounced();
	}

	/**
	 * Watch a single repo for state changes.
	 */
	private watchRepo(repo: Repository): void {
		this.disposables.push(
			repo.state.onDidChange(() => {
				this.fireDidChangeDebounced();
			})
		);
	}

	/**
	 * Debounce the _onDidChange event firing to avoid UI freezes on rapid git events.
	 */
	private fireDidChangeDebounced(): void {
		if (this.debounceTimer) {
			clearTimeout(this.debounceTimer);
		}
		this.debounceTimer = setTimeout(() => {
			this._onDidChange.fire();
		}, 250); // 250ms debounce window
	}

	/**
	 * Get all repositories tracked by the Git extension.
	 */
	getAllRepositories(): Repository[] {
		return this.api?.repositories ?? [];
	}

	/**
	 * Path of the git executable the Git extension uses.
	 * Đường dẫn file chạy git mà Git extension đang dùng.
	 */
	getGitPath(): string | undefined {
		return this.api?.git.path;
	}

	/**
	 * URI of a file as git has it at `ref`; an empty `ref` is the index.
	 * URI của file theo bản git ở `ref`; `ref` trống là index.
	 */
	toGitUri(filePath: string, ref: string): vscode.Uri | undefined {
		return this.api?.toGitUri(vscode.Uri.file(filePath), ref);
	}

	/**
	 * Fetch every remote, because the Compare page offers branches of all of them.
	 * Goes through the Git extension to use its sign-in.
	 * Fetch mọi remote, vì trang Compare cho chọn nhánh của tất cả remote.
	 * Đi qua Git extension để dùng phần đăng nhập của nó.
	 */
	async fetch(repoPath: string): Promise<void> {
		const repo = this.getAllRepositories().find(({ rootUri }) => rootUri.fsPath === repoPath);
		if (!repo) {
			throw new Error('The repository is no longer open.');
		}
		// Git itself reports success here / Trường hợp này git vẫn báo thành công
		if (repo.state.remotes.length === 0) {
			throw new Error('The repository has no remote.');
		}
		await repo.fetch({ all: true });
	}

	/**
	 * Whether the user keeps untracked files visible for this repo.
	 * User có đang để hiện file untracked cho repo này không.
	 */
	showsUntracked(repoPath: string): boolean {
		return vscode.workspace.getConfiguration('git', vscode.Uri.file(repoPath)).get<string>('untrackedChanges') !== 'hidden';
	}

	/**
	 * Get repos that have at least one change (working tree, index, merge, or untracked).
	 */
	getChangedRepositories(): Repository[] {
		return this.getAllRepositories().filter((repo) => this.getChangeCount(repo) > 0);
	}

	/**
	 * Get all changes for a repository (working tree + index + merge + untracked).
	 */
	getAllChanges(repo: Repository): Change[] {
		return ([] as Change[]).concat(
			repo.state.indexChanges,
			repo.state.workingTreeChanges,
			repo.state.mergeChanges,
			repo.state.untrackedChanges
		);
	}

	/**
	 * Get staged (index) changes for a repository.
	 */
	getStagedChanges(repo: Repository): Change[] {
		return repo.state.indexChanges;
	}

	/**
	 * Get unstaged (working tree + untracked + merge) changes for a repository.
	 */
	getUnstagedChanges(repo: Repository): Change[] {
		return ([] as Change[]).concat(
			repo.state.workingTreeChanges,
			repo.state.mergeChanges,
			repo.state.untrackedChanges
		);
	}

	/**
	 * Total change count for a repo.
	 */
	getChangeCount(repo: Repository): number {
		return (
			repo.state.workingTreeChanges.length +
			repo.state.indexChanges.length +
			repo.state.mergeChanges.length +
			repo.state.untrackedChanges.length
		);
	}

	/**
	 * Build RepoInfo for a repository.
	 */
	getRepoInfo(repo: Repository): RepoInfo {
		const rootPath = repo.rootUri.fsPath;
		return {
			rootPath,
			name: path.basename(rootPath),
			branch: repo.state.HEAD?.name ?? 'HEAD',
			changesCount: this.getChangeCount(repo),
		};
	}

	dispose(): void {
		if (this.debounceTimer) {
			clearTimeout(this.debounceTimer);
		}
		this.disposables.forEach((d) => d.dispose());
		this._onDidChange.dispose();
	}
}
