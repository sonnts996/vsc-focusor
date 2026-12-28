# Focusor

Compare changes across all your Git repositories in one tab, and focus on what changed in your workspace.

## Compare Changes

Read the diffs of many files and repositories on one read-only page, instead of opening them one by one.

![Compare page showing the changed files and side-by-side diffs of two repositories](docs/images/compare-page.png)

- **Many repositories, one page:** Every changed file of every repository, with a file tree to jump between them.
- **Four things to compare:** All changes, staged changes, two branches or two commits, chosen separately for each repository.
- **Find in diffs:** Search the text of every diff on the page, including collapsed files.
- **Made for large changes:** Diffs load as you scroll, and files and folders collapse.

### Open a Comparison

Open the page in one of three ways:
- The compare button in the title bar of the Changes view: all changes of every repository shown there.
- The compare button on a repository: all changes of that repository.
- `Focusor: Compare: New Comparison...` in the Command Palette: an empty page where you choose what to compare.

Opening a comparison that already has a tab, with the same repositories and choices, brings that tab to the front.

### Choose What to Compare

Each repository has its own section and its own choice:

| Choice | Shows |
|---|---|
| All changes | Files on disk compared with `HEAD`, including untracked files unless `git.untrackedChanges` is `hidden` |
| Staged | Staged changes compared with `HEAD` |
| Two branches | What changed in **Compare** since it split from **Base**, like a pull request from Compare into Base. Compare can also be the working tree |
| Two commits | What **Compare** changed since it split from **Base**. Choose from the newest 1,000 commits, or paste the hash of any other one |

### Use the Page

- The buttons are icons; hover over one to see what it does.
- The title of a section shows the direction, such as `base: main ← compare: feature/login`. **Swap base and compare** turns it around, in the title or in the form. It is off while Compare is the working tree.
- **Edit** changes the choice of a section, and **Add Repository** adds another repository to the page.
- **Open in New Tab** opens one repository of the page in its own Compare tab, with the same choice.
- When there are no changes, the section lists what was compared, with the commit of each side and where they split, and what you can try: swapping the sides, choosing the upstream of a Compare branch that is behind it, or fetching, with the time of the last fetch. Swapping and the upstream are suggested only when they would show files. It only reads the repository on your machine; you run the suggested commands yourself.
- The page does not update by itself. **Refresh** reads every section again, and **Fetch** fetches all remotes of one repository.
- Click a file in the tree to jump to its diff. Right-click it and choose **Open local file** to edit it in a new tab.
- The arrow on a file collapses or expands its diff, and the copy button copies its path starting with the repository folder, such as `shop-api/src/orders/total.ts`.
- The toolbar at the top hides or shows the file tree, and collapses or expands the whole tree, including the repository rows, or all files.
- The file tree has the same three views as the Changes view: `list`, `tree` and `compact`. A toolbar button switches between them, and the diffs follow the order of the tree. The choice is saved in `focusor.compare.viewMode` and does not change the Changes view.
- **Find in diffs**, `Cmd+F` on macOS or `Ctrl+F` elsewhere, searches the added, removed and unchanged lines of every diff on the page, including collapsed files and diffs that have not loaded yet. `Enter` and `Shift+Enter` go to the next and previous result, and `Escape` closes it. Upper and lower case are the same, and it stops at 10,000 results.
- Files the search cannot read, such as images and large diffs that still wait for **Load diff**, are counted next to the results. File names are not searched.
- Diffs load as you scroll. Large ones wait for **Load diff**, and files that cannot be shown as text, such as images, have an **Open** button.
- Side-by-side or inline follows the `diffEditor.renderSideBySide`, `diffEditor.useInlineViewWhenSpaceIsLimited` and `diffEditor.renderSideBySideInlineBreakpoint` settings of VS Code.

## More Features

### Changes View

- **Multi-root workspace support:** Automatically lists every Git repository in your workspace that has uncommitted changes.
- **Split Staged Changes:** Separates staged and unstaged changes for a more native Git experience.
- **List, Tree and Compact views:** Show changed files as a flat list, a folder tree, or a tree that joins folders holding nothing but one other folder.
- **Stage, Unstage and Discard:** Work on a file, a folder or a whole group of changes while `focusor.changes.splitStaged` is on. Discarding asks for confirmation first.
- **Filtering:** Choose which repositories are visible with "Filter Repositories", or hide and show one with the button on its row. Hidden repositories stay at the end of the list without their files.
- **Open and copy:** Open a file or its diff, reveal it in the file explorer, or copy its path or relative path.
- **Source Control and Terminal:** Jump from a repository to the built-in Source Control view, or right-click it to open a terminal at its root.

### Recents View

- **Recents History:** Jump between your recently opened files, complete with Git file statuses.
- **Pinning:** Pin important files to the top. Pinned files stay when you clear the list.
- **Group by repository:** Optionally group recent files by their repository.

### Both Views

- **Auto-Reveal:** Selects the file of the active editor tab in the views.
- **Auto-refresh:** Follows your Git changes automatically.

## Command Palette

| Command | Does |
|---|---|
| `Focusor: Changes: Show or Hide Panel` | Shows the Changes view, or hides it when it is on screen |
| `Focusor: Changes: Filter Repositories...` | Chooses which repositories the Changes view shows |
| `Focusor: Changes: Compare Changes in All Shown Repositories` | Same as the compare button in the title bar of the Changes view |
| `Focusor: Recents: Show or Hide Panel` | Shows the Recents view, or hides it when it is on screen |
| `Focusor: Recents: Clear All` | Clears the recent files that are not pinned |
| `Focusor: Compare: New Comparison...` | Opens an empty Compare page |
| `Focusor: Compare: Refresh` | Reads every section of the Compare tab in front again |
| `Focusor: Compare: Expand All Files`, `Collapse All Files` | Expands or collapses every diff of the Compare tab in front |
| `Focusor: Compare: Toggle View Mode (List/Tree/Compact)` | Switches the view of the Compare file tree |

The last four rows are listed only while a Compare tab is in front. Everything else is on the buttons and context menus of the views.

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
