# Changelog

All notable changes to the "focusor" extension will be documented in this file.

## [0.2.1] - 2026-12-29

### Added
- **Compare**: Each side can now be `HEAD`, the working tree, the staged changes, a branch, a remote branch, a tag or a commit, in any combination, such as a branch with a commit or the working tree with a branch.
- **Compare**: Quick choices in the form for all changes, staged changes and, new, unstaged changes.
- **Compare**: A button on each section, and in the form, that swaps the two sides. It works for every combination.
- **Compare**: A section without changes now says what was compared, with the commit of each side and where they split, and suggests what to try: swap the sides, use the upstream when the Compare branch is behind it, or fetch, with the time of the last fetch. It suggests the first two only when they would show files, and points out hidden untracked files and changes that are not staged. Focusor does not run these commands for you.
- **Compare**: Syntax colors in diffs, from your VS Code theme and the grammars of VS Code and your extensions. They follow when the theme changes.
- **Compare**: A preview of both sides of an image. Images over 2 MB wait for **Load preview**.

### Changed
- **Compare**: The form no longer asks for the kind of comparison first. Each side has one box that searches branches, tags and commits together.
- **Compare**: When Base is the working tree or the staged changes, the two sides are compared directly and the section says `direct`. Every other comparison still starts where the two sides split.
- **Compare**: Sections for all changes and staged changes now show their direction too, such as `base: HEAD ← compare: Working tree`.
- **Compare**: The two sides are now called Base and Compare instead of A and B, and sections show the direction as `base: main ← compare: feature`, like a pull request.
- **Compare**: Add Repository, Refresh, Edit, Fetch and Open in New Tab are now icons with tooltips.
- **Compare**: Files without a diff now say why, such as an unsupported file type, a large file or a file that cannot be read, next to a clearer button.

## [0.2.0] - 2026-12-28

### Added
- **Compare Changes**: A read-only page with the diffs of many files and repositories in one tab.
  - Opens from the Changes title bar, from a repository, or with `Focusor: Compare: New Comparison...`.
  - Compares all changes, staged changes, two branches or two commits, chosen per repository. Branches and commits are compared from where they split.
  - Lists the newest 1,000 commits to choose from, or takes a pasted hash. When B is already part of A, the page says so and offers to swap them.
  - Shows a file tree as a list, a tree or a compact tree, saved in the new `focusor.compare.viewMode` setting. The tree can be hidden.
  - Finds text in every diff of the page with Cmd/Ctrl+F, including collapsed files and diffs that have not loaded yet, and says how many files it could not search.
  - Collapses and expands files and folders, one by one or all at once. Collapsed files stay collapsed after a refresh.
  - Loads diffs while scrolling, and large ones only on request.
  - Has buttons to edit a section, add a repository, refresh, fetch, and open one repository in its own Compare tab.
  - Copies the path of a file, starting with the repository folder, and opens the local file from the context menu of the tree.
- **Command Palette**: Commands to show or hide the Changes and Recents panels, to open an empty Compare page or compare all shown repositories, and, while a Compare tab is in front, to refresh it, expand or collapse its files and switch its file tree view.
- **Hide/Show Repository**: Buttons on each repository in the Changes view.
- **Open in Terminal**: A context menu item on a repository that opens a terminal at its root.

### Changed
- Raised the minimum VS Code version from 1.85 to 1.91, the first version with the Git extension API that the Changes view reads untracked files from.
- Named the commands in the Command Palette after the part they act on: Changes, Recents or Compare.
- Removed from the Command Palette the commands that need a selected file, folder or repository, or that repeat the buttons of the Changes view. The buttons and context menus still have them.
- Hidden repositories, including those unchecked in "Filter Repositories", now stay at the end of the Changes view without their files, instead of disappearing.
- Opened files with the editor VS Code picks for them, so images and other binary files open too.

### Fixed
- Listed files that have both staged and unstaged changes twice in the Changes view when `focusor.changes.splitStaged` is off, instead of dropping one of them.

## [0.1.1] - 2026-06-19

### Fixed
- Expanded all collapsed folders when using Expand All in the Changes view.
- Matched deleted file styling in Recents with the Changes view.
- Opened deleted files through Git content instead of missing working-tree paths.
- Opened new and untracked files directly from Changes instead of diffing against HEAD.

### Changed
- Removed the display mode setting and kept Changes and Recents together in the Focusor panel.

## [0.1.0] - 2026-05-07

### Added
- **Recents Panel**: A new view to track your recently opened files.
  - Automatically records opened files and maintains a history.
  - Support for pinning files to keep them easily accessible.
  - Dynamically displays git file statuses alongside recent files.
  - Integrated alongside Changes in the Focusor panel.
  - Option to group recent files by their parent repository.
- **Split Staged/Unstaged**: The Changes view now logically separates "Staged Changes" and "Changes" for clearer tracking.
- **Stage, Unstage and Discard**: Buttons and context menu items for a file, a folder or a whole group of changes.
- **Compact view**: A third view mode for Changes that joins folders holding nothing but one other folder.
- **File utilities**: Copy Path, Copy Relative Path and Reveal in File Explorer in the context menu.
- **Auto-Reveal**: The extension now automatically scrolls to and highlights the currently active editor file in both the Changes and Recents panels.
- **Hover Path Context**: Files now cleanly display their repository name and relative path in tooltips to reduce ambiguity.

### Changed
- Grouped the settings under `focusor.general`, `focusor.changes` and `focusor.recents`. The old `focusor.showSeparator`, `focusor.separatorLength` and `focusor.autoRefreshOnVisible` are now under `focusor.general`.
- Improved native UI consistency for Git File Status colors and tooltips.
- Removed folder icons in group headers for a cleaner look.

## [0.0.1] - 2026-05-05

- Initial release.
- Added sidebar panel for git changed repositories.
- Implemented file status badges and diff viewing.
- Added repository filtering (QuickPick).
- Added list and tree view modes.
- Added settings for UI customization.
