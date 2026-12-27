# Focusor

Focus on what changed — easily filter and view git changes across your workspace repositories.

## Features

- **Multi-root workspace support:** Automatically detects all Git repositories in your workspace that have uncommitted changes.
- **Recents History:** Track and quickly jump between your recently opened files, complete with git file statuses. Pin important files to the top.
- **Split Staged Changes:** Logically separates Staged and Unstaged changes in the tree view for a more native Git experience.
- **Auto-Reveal:** Automatically syncs the tree views with your currently active editor tab.
- **Filtering:** Quickly filter which repositories are visible using the "Filter Repositories" menu, or hide and show one with the button on its row. Hidden repositories stay at the end of the list without their files.
- **Open in Terminal:** Right-click a repository to open a terminal at its root.
- **List and Tree views:** Toggle between a flat list of files or a hierarchical tree view of folders.
- **Source Control Integration:** Open changed files directly or jump straight to the built-in Source Control view for any repository.
- **Stage and Discard:** Quickly stage or discard changes directly from the tree view.
- **Auto-refresh:** Keeps track of your git changes automatically.
- **Compare page:** Read the diffs of many files and repositories in one read-only tab.

## Compare Page

Open it in one of three ways:
- The compare button in the title bar of the Changes view: all changes of every repository shown there.
- The compare button on a repository: all changes of that repository.
- `Focusor: Compare Changes` in the Command Palette: an empty page where you choose what to compare.

Opening a comparison that already has a tab, with the same repositories and choices, brings that tab to the front.

Each repository has its own section and its own choice:

| Choice | Shows |
|---|---|
| All changes | Files on disk compared with `HEAD`, including untracked files unless `git.untrackedChanges` is `hidden` |
| Staged | Staged changes compared with `HEAD` |
| Two branches | What changed in B since it split from A. B can also be the working tree |
| Two commits | What B changed since it split from A. Choose from the newest 1,000 commits, or paste the hash of any other one |

- **Edit** changes the choice of a section, and **Add Repository** adds another repository to the page.
- **Open in New Tab** opens one repository of the page in its own Compare tab, with the same choice.
- If commit B is already part of commit A there is nothing to show; the page says so and offers **Swap A and B**.
- The page does not update by itself. **Refresh** reads every section again, and **Fetch** fetches all remotes of one repository.
- Click a file in the tree to jump to its diff. Right-click it and choose **Open local file** to edit it in a new tab.
- The arrow on a file collapses or expands its diff, and the copy button copies its path starting with the repository folder, such as `focusor/src/extension.ts`.
- The toolbar at the top hides or shows the file tree, and collapses or expands the whole tree, including the repository rows, or all files.
- The file tree has the same three views as the Changes view: `list`, `tree` and `compact`. A toolbar button switches between them, and the diffs follow the order of the tree. The choice is saved in `focusor.compare.viewMode` and does not change the Changes view.
- **Find in diffs**, `Cmd+F` on macOS or `Ctrl+F` elsewhere, searches the added, removed and unchanged lines of every diff on the page, including collapsed files and diffs that have not loaded yet. `Enter` and `Shift+Enter` go to the next and previous result, and `Escape` closes it. Upper and lower case are the same, and it stops at 10,000 results.
- Files the search cannot read, such as images and large diffs that still wait for **Load diff**, are counted next to the results. File names are not searched.
- Diffs load as you scroll. Large ones wait for **Load diff**, and files that cannot be shown as text, such as images, have an **Open** button.
- Side-by-side or inline follows the `diffEditor.renderSideBySide`, `diffEditor.useInlineViewWhenSpaceIsLimited` and `diffEditor.renderSideBySideInlineBreakpoint` settings of VS Code.

## Settings

You can customize the extension through VS Code settings:
- `focusor.changes.splitStaged`: Show separate groups for Staged Changes and Changes.
- `focusor.changes.viewMode`: How to display directories in the Git changes view (`list`, `tree`, `compact`).
- `focusor.compare.viewMode`: How to display directories in the file tree of the Compare page (`list`, `tree`, `compact`). The default is `compact`.
- `focusor.general.showSeparator`: Show a visual separator line between repositories.
- `focusor.general.separatorLength`: The number of characters of the separator line.
- `focusor.general.autoRefreshOnVisible`: Automatically refresh when the Focusor panel is opened.
- `focusor.recents.maxFiles`: Maximum number of recent files to track.
- `focusor.recents.groupByRepo`: Group recent files visually by their parent repository.

## Requirements

- Built-in Git extension must be enabled in VS Code.

## Release Notes

See [CHANGELOG.md](CHANGELOG.md) for more details.

---

*This extension was collaboratively designed and written by AI.*  
*- Antigravity (Google Deepmind) & sonnts996*
