# Changelog

All notable changes to the "focusor" extension will be documented in this file.

## [Unreleased]

### Added
- **Compare page**:
  - Compares two commits from where they split, chosen from a list or by pasting a hash. When B is already part of A, the page says so and offers to swap them.
  - Collapses and expands each file. Collapsed files stay collapsed after a refresh, and their diff loads only when they are expanded or searched.
  - Copies the path of a file, starting with the repository folder, with a button on its header.
  - Opens one repository in its own Compare tab with the "Open in New Tab" button, keeping its choice.
  - Finds text in every diff of the page with Cmd/Ctrl+F, including collapsed files and diffs that have not loaded yet, and says how many files it could not search.
  - Has a toolbar that hides or shows the file tree, and collapses or expands the whole tree, including the repository rows, or all files.
  - Shows the file tree as a list, a tree or a compact tree, switched with a toolbar button and saved in the new `focusor.compare.viewMode` setting.

### Changed
- **Compare page**: "Add Repository" and "Refresh" moved from the file tree to the new toolbar.

## [0.2.0] - 2026-12-26

### Added
- **Compare page**: A read-only tab with the diffs of many files and repositories.
  - Opens from the Changes title bar, from a repository, or with `Focusor: Compare Changes`.
  - Compares all changes, staged changes, or two branches from where they split, chosen per repository.
  - Has a file tree, an "Open local file" menu, and buttons to edit a section, add a repository, refresh and fetch.
  - Loads diffs while scrolling, and large ones only on request.
- **Hide/Show Repository**: Buttons on each repository in the Changes view.
- **Open in Terminal**: A context menu item on a repository that opens a terminal at its root.

### Changed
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
- **Auto-Reveal**: The extension now automatically scrolls to and highlights the currently active editor file in both the Changes and Recents panels.
- **Hover Path Context**: Files now cleanly display their repository name and relative path in tooltips to reduce ambiguity.

### Changed
- Improved native UI consistency for Git File Status colors and tooltips.
- Removed folder icons in group headers for a cleaner look.

## [0.0.1] - 2026-05-05

- Initial release.
- Added sidebar panel for git changed repositories.
- Implemented file status badges and diff viewing.
- Added repository filtering (QuickPick).
- Added list and tree view modes.
- Added settings for UI customization.
