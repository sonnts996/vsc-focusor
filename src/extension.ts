import * as vscode from 'vscode';
import * as path from 'path';
import { GitService } from './gitService';
import { FocusorProvider } from './focusorProvider';
import { FocusorDecorationProvider } from './decorationProvider';
import { FOCUSOR_DELETED_EMPTY_SCHEME, FocusorItem, FocusorItemType, isDeletedStatus, isNewStatus } from './models';
import { Change, GitExtension, Repository } from './git';
import { RecentProvider } from './recentProvider';
import { CompareHost, ComparePanel, CompareRepo } from './compare/comparePanel';
import { GitDiff } from './compare/gitDiff';

/** Arguments of `focusor.compare`. / Tham số của `focusor.compare`. */
interface CompareArgs {
	repoPaths: string[];
}

export function activate(context: vscode.ExtensionContext) {
	console.log('Focusor: Activating...');

	// Initialize services
	const gitService = new GitService();
	const decorationProvider = new FocusorDecorationProvider();
	const focusorProvider = new FocusorProvider(gitService, decorationProvider, context);

	// Track expand/collapse state via context key
	let isExpanded = true;
	vscode.commands.executeCommand('setContext', 'focusor.isExpanded', isExpanded);

	const treeView = vscode.window.createTreeView('focusor-changes', {
		treeDataProvider: focusorProvider,
	});

	// Initialize Recents Provider
	const recentProvider = new RecentProvider(context, gitService, decorationProvider);
	
	const recentTreeView = vscode.window.createTreeView('focusor-recents', {
		treeDataProvider: recentProvider,
	});

	// Give the provider a reference to the changes view for expand all. / Truyền changes view để mở toàn bộ.
	focusorProvider.setTreeView(treeView);

	// Auto-refresh when the Focusor panel becomes visible, if enabled in settings
	context.subscriptions.push(
		treeView.onDidChangeVisibility((e) => {
			if (e.visible) {
				const config = vscode.workspace.getConfiguration('focusor.general');
				if (config.get<boolean>('autoRefreshOnVisible', true)) {
					focusorProvider.refresh();
				}
			}
		}),
	);

	// Listen for configuration changes
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('focusor')) {
				focusorProvider.refresh();
			}
		}),
	);

	// Register decoration provider
	context.subscriptions.push(
		vscode.window.registerFileDecorationProvider(decorationProvider),
	);

	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(FOCUSOR_DELETED_EMPTY_SCHEME, {
			// Provide an empty right-hand side for deleted-file diffs. / Cung cấp vế phải rỗng cho diff file đã xóa.
			provideTextDocumentContent: () => '',
		}),
	);

	/**
	 * Find the Git API change for a Focusor file item.
	 * Tìm thay đổi từ Git API tương ứng với file item của Focusor.
	 */
	const getChangeForItem = (item: FocusorItem): Change | undefined => {
		if (!item.filePath || !item.repoPath) { return undefined; }

		const repo = gitService.getAllRepositories().find((r) => r.rootUri.fsPath === item.repoPath);
		if (!repo) { return undefined; }

		return gitService.getAllChanges(repo).find((change) => change.uri.fsPath === item.filePath);
	};

	/**
	 * Resolve the tracked URI for deleted files when the working-tree path is missing.
	 * Resolve URI đã track cho file đã xóa khi path working-tree không còn tồn tại.
	 */
	const getDeletedOriginalUri = async (item: FocusorItem): Promise<vscode.Uri | undefined> => {
		if (!item.filePath || item.fileStatus === undefined || !isDeletedStatus(item.fileStatus)) {
			return undefined;
		}

		const change = getChangeForItem(item);
		if (change?.originalUri && change.originalUri.scheme !== 'file') {
			return change.originalUri;
		}

		const gitExtension = vscode.extensions.getExtension<GitExtension>('vscode.git');
		if (gitExtension) {
			const gitApi = gitExtension.isActive ? gitExtension.exports : await gitExtension.activate();
			const api = gitApi.getAPI(1);
			const uri = vscode.Uri.file(item.filePath);
			const headUri = api.toGitUri(uri, 'HEAD');
			return headUri;
		}

		return undefined;
	};

	const openFileLikeUri = async (uri: vscode.Uri): Promise<void> => {
		await vscode.commands.executeCommand('vscode.open', uri, { preview: false });
	};

	/**
	 * Open tracked content for deleted files instead of diffing against a missing path.
	 * Mở nội dung đã track cho file đã xóa thay vì diff với path không tồn tại.
	 */
	const openDeletedFileContent = async (item: FocusorItem): Promise<boolean> => {
		if (!item.filePath) { return false; }

		const originalUri = await getDeletedOriginalUri(item);
		if (!originalUri) {
			return false;
		}

		await openFileLikeUri(originalUri);
		return true;
	};

	/**
	 * Open file-like statuses that should not be diffed against HEAD.
	 * Mở các trạng thái file không nên diff với HEAD.
	 */
	const openNonDiffableFile = async (item: FocusorItem): Promise<boolean> => {
		if (!item.filePath || item.fileStatus === undefined) { return false; }

		if (isDeletedStatus(item.fileStatus)) {
			return openDeletedFileContent(item);
		}

		if (isNewStatus(item.fileStatus)) {
			await openFileLikeUri(vscode.Uri.file(item.filePath));
			return true;
		}

		return false;
	};

	// === Commands ===

	// Refresh
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.refresh', () => {
			focusorProvider.refresh();
		}),
	);

	// Expand All — expand all repo nodes, then flip icon to collapse
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.expandAll', async () => {
			await focusorProvider.expandAll();
			isExpanded = true;
			vscode.commands.executeCommand('setContext', 'focusor.isExpanded', true);
		}),
	);

	// Collapse All — collapse all repo nodes, then flip icon to expand
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.collapseAll', async () => {
			await vscode.commands.executeCommand('workbench.actions.treeView.focusor-changes.collapseAll');
			isExpanded = false;
			vscode.commands.executeCommand('setContext', 'focusor.isExpanded', false);
		}),
	);

	// Toggle View Mode (List / Tree)
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.toggleViewMode', () => {
			focusorProvider.toggleViewMode();
		}),
	);

	// Filter Repos
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.filterRepos', () => {
			focusorProvider.filterRepos();
		}),
	);

	// One instance, so the limit on git processes covers every Compare tab / Chỉ một instance, để giới hạn tiến trình git áp cho mọi tab Compare
	const gitDiff = new GitDiff(() => gitService.getGitPath());

	const toCompareRepo = (repo: Repository): CompareRepo => {
		const { rootPath, name } = gitService.getRepoInfo(repo);
		return { path: rootPath, name, includeUntracked: gitService.showsUntracked(rootPath) };
	};
	const compareHost: CompareHost = {
		extensionUri: context.extensionUri,
		gitDiff,
		listRepos: () => gitService.getAllRepositories().map(toCompareRepo).sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path)),
		onDidChangeRepos: gitService.onDidChange,
		toGitUri: (filePath, ref) => gitService.toGitUri(filePath, ref),
		fetch: (repoPath) => gitService.fetch(repoPath),
	};

	// Compare — the button on a repo passes its tree item, the Command Palette passes nothing
	// Nút trên repo truyền vào tree item của nó, Command Palette không truyền gì
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.compare', (args?: CompareArgs | FocusorItem) => {
			if (!args) {
				ComparePanel.open(compareHost, []);
				return;
			}
			const repoPaths = args instanceof FocusorItem ? [args.repoPath] : args.repoPaths;
			const changedRepos = gitService.getChangedRepositories();
			const repos = repoPaths.flatMap((repoPath) => changedRepos.find((repo) => repo.rootUri.fsPath === repoPath) ?? []);
			if (repos.length === 0) {
				vscode.window.showInformationMessage('Focusor: No changes to compare.');
				return;
			}
			ComparePanel.open(compareHost, repos.map((repo) => ({ repo: toCompareRepo(repo), target: { base: 'HEAD', head: ':worktree' } })));
		}),
	);

	// Menus cannot pass custom arguments, so the title button needs its own command
	// Menu không truyền được tham số tự chọn, nên nút trên thanh tiêu đề cần lệnh riêng
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.compareVisible', () => {
			const args: CompareArgs = { repoPaths: focusorProvider.getVisibleRepoPaths() };
			return vscode.commands.executeCommand('focusor.compare', args);
		}),
	);

	// Compare — context menu of a file in the page / Context menu của một file trong trang
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.compare.openLocalFile', ComparePanel.openLocalFile),
	);

	// Command Palette only, like the ones below / Chỉ dành cho Command Palette, như các lệnh bên dưới
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.compare.new', () => ComparePanel.open(compareHost, [])),
		vscode.commands.registerCommand('focusor.compare.refresh', () => ComparePanel.runInActive('refresh')),
		vscode.commands.registerCommand('focusor.compare.expandAllFiles', () => ComparePanel.runInActive('expandAllFiles')),
		vscode.commands.registerCommand('focusor.compare.collapseAllFiles', () => ComparePanel.runInActive('collapseAllFiles')),
		vscode.commands.registerCommand('focusor.compare.toggleViewMode', () => ComparePanel.runInActive('toggleViewMode')),
		vscode.commands.registerCommand('focusor.changes.togglePanel', () => togglePanel(treeView, 'focusor-changes')),
		vscode.commands.registerCommand('focusor.recents.togglePanel', () => togglePanel(recentTreeView, 'focusor-recents')),
	);

	// Hide/show repo visibility directly from the repo row
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.hideRepo', (item: FocusorItem) => {
			focusorProvider.setRepoVisibility(item, false);
		}),
	);
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.showRepo', (item: FocusorItem) => {
			focusorProvider.setRepoVisibility(item, true);
		}),
	);

	// Open repo root in an integrated terminal
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.openRepoInTerminal', (item: FocusorItem) => {
			if (!item.repoPath || item.itemType !== FocusorItemType.Repo) { return; }

			const terminal = vscode.window.createTerminal({
				name: `Focusor: ${path.basename(item.repoPath)}`,
				cwd: item.repoPath,
			});
			terminal.show();
		}),
	);

	// Open File — force open in a regular editor (not diff)
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.openFile', async (item: FocusorItem) => {
			if (item.filePath) {
				if (await openNonDiffableFile(item)) { return; }

				const uri = vscode.Uri.file(item.filePath);
				await openFileLikeUri(uri);
			}
		}),
	);

	// Open Diff
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.openDiff', async (item: FocusorItem) => {
			if (item.filePath && item.repoPath) {
				if (await openNonDiffableFile(item)) { return; }

				const uri = vscode.Uri.file(item.filePath);

				// Try to get the Git extension to create a proper git diff URI
				const gitExtension = vscode.extensions.getExtension<GitExtension>('vscode.git');
				if (gitExtension?.isActive) {
					const api = gitExtension.exports.getAPI(1);
					const repo = api.getRepository(uri);
					if (repo) {
						const headUri = api.toGitUri(uri, 'HEAD');
						const fileName = uri.path.split('/').pop() ?? 'file';
						vscode.commands.executeCommand('vscode.diff', headUri, uri, `${fileName} (Working Tree)`);
						return;
					}
				}

				// Fallback: just open the file
				vscode.commands.executeCommand('vscode.open', uri);
			}
		}),
	);

	// Open in Source Control — works for both repo and file items
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.openInSCM', async (item: FocusorItem) => {
			if (!item.repoPath) { return; }

			// Switch to the Source Control view
			await vscode.commands.executeCommand('workbench.view.scm');

			// Open a diff in the SCM context to focus on the repo
			const gitExtension = vscode.extensions.getExtension<GitExtension>('vscode.git');
				if (gitExtension?.isActive) {
					const api = gitExtension.exports.getAPI(1);
					const repo = api.getRepository(vscode.Uri.file(item.repoPath));
					if (repo) {
						if (item.itemType === FocusorItemType.File && await openNonDiffableFile(item)) { return; }

						// If it's a file item, open diff for that specific file
						// If it's a repo item, open diff for the first changed file
						let fileUri: vscode.Uri | undefined;
						let originalUri: vscode.Uri | undefined;

						if (item.itemType === FocusorItemType.File && item.filePath) {
							fileUri = vscode.Uri.file(item.filePath);
						} else {
							const changes = [
								...repo.state.workingTreeChanges,
								...repo.state.indexChanges,
							];
							if (changes.length > 0) {
								const firstChange = changes[0];
								originalUri = firstChange.originalUri;
								fileUri = isDeletedStatus(firstChange.status)
									? vscode.Uri.from({ scheme: FOCUSOR_DELETED_EMPTY_SCHEME, path: firstChange.uri.fsPath })
									: firstChange.uri;
							}
						}

						if (fileUri) {
							const headUri = originalUri ?? api.toGitUri(fileUri, 'HEAD');
							const fileName = fileUri.path.split('/').pop() ?? 'file';
							await vscode.commands.executeCommand('vscode.diff', headUri, fileUri, `${fileName} (Working Tree)`);
						}
					}
				}
			}),
	);

	const getItemPath = (item: any): string | undefined => {
		if (item.filePath) return item.filePath;
		if (item.folderPath && item.repoPath) {
			// In some cases folderPath is relative to repoPath
			if (path.isAbsolute(item.folderPath)) return item.folderPath;
			return path.join(item.repoPath, item.folderPath);
		}
		if (item.repoPath) return item.repoPath;
		if (item.resourceUri) return item.resourceUri.fsPath;
		if (item.id && item.id.startsWith('recent-')) return item.id.replace('recent-', '');
		return undefined;
	};

	// Open in Explorer
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.openInExplorer', (item: any) => {
			const filePath = getItemPath(item);
			if (filePath) {
				vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(filePath));
			}
		}),
	);

	// Copy Path
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.copyPath', (item: any) => {
			const filePath = getItemPath(item);
			if (filePath) {
				vscode.env.clipboard.writeText(filePath);
			}
		}),
	);

	// Copy Relative Path
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.copyRelativePath', (item: any) => {
			const filePath = getItemPath(item);
			if (filePath) {
				const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
				const relativePath = workspaceFolder ? path.relative(workspaceFolder.uri.fsPath, filePath) : filePath;
				vscode.env.clipboard.writeText(relativePath);
			}
		}),
	);

	// Stage File
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.stageFile', (item: FocusorItem) => {
			focusorProvider.stageFile(item);
		}),
	);
	
	// Discard File
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.discardFile', (item: FocusorItem) => {
			focusorProvider.discardFile(item);
		}),
	);

	// Unstage File
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.unstageFile', (item: FocusorItem) => {
			focusorProvider.unstageFile(item);
		}),
	);

	// Stage All
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.stageAll', (item: FocusorItem) => {
			focusorProvider.stageAll(item);
		}),
	);

	// Discard All
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.discardAll', (item: FocusorItem) => {
			focusorProvider.discardAll(item);
		}),
	);

	// Unstage All
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.unstageAll', (item: FocusorItem) => {
			focusorProvider.unstageAll(item);
		}),
	);

	// Recents: Pin
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.recents.pin', (item: vscode.TreeItem) => {
			recentProvider.pinFile(item);
		}),
	);

	// Recents: Unpin
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.recents.unpin', (item: vscode.TreeItem) => {
			recentProvider.unpinFile(item);
		}),
	);

	// Recents: Clear All
	context.subscriptions.push(
		vscode.commands.registerCommand('focusor.recents.clear', () => {
			recentProvider.clearAll();
		}),
	);

	// Highlight current file in trees on editor change
	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(editor => {
			if (editor && editor.document.uri.scheme === 'file') {
				const fsPath = editor.document.uri.fsPath;
				focusorProvider.revealFile(fsPath, treeView);
				recentProvider.revealFile(fsPath, recentTreeView);
			}
		})
	);

	// Highlight current file when tree view becomes visible
	const revealActiveEditor = (tv: vscode.TreeView<any>, provider: any) => {
		return tv.onDidChangeVisibility(e => {
			if (e.visible) {
				const editor = vscode.window.activeTextEditor;
				if (editor && editor.document.uri.scheme === 'file') {
					provider.revealFile(editor.document.uri.fsPath, tv);
				}
			}
		});
	};

	context.subscriptions.push(
		revealActiveEditor(treeView, focusorProvider),
		revealActiveEditor(recentTreeView, recentProvider)
	);

	// Add disposables
	context.subscriptions.push(treeView);
	context.subscriptions.push(recentTreeView);
	context.subscriptions.push(gitService);
	context.subscriptions.push(decorationProvider);
	context.subscriptions.push(focusorProvider);

	console.log('Focusor: Activated successfully');
}

export function deactivate() {
	console.log('Focusor: Deactivated');
}

/** Hide a panel that is on screen; otherwise bring it back, also when it is collapsed or another view is open. / Ẩn panel đang hiện; nếu không thì đưa nó trở lại, kể cả khi nó đang thu gọn hoặc đang mở view khác. */
async function togglePanel(view: { readonly visible: boolean }, id: string): Promise<void> {
	// VS Code adds both commands for every view / VS Code tự thêm hai lệnh này cho mọi view
	await vscode.commands.executeCommand(`${id}.${view.visible ? 'removeView' : 'focus'}`);
}
