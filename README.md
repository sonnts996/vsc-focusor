# Focusor

Compare changes across all your Git repositories in one tab, and focus on what changed in your workspace.

## Compare Changes

Read the diffs of many files and repositories on one read-only page, instead of opening them one by one.

![Compare page showing the changed files and side-by-side diffs of two repositories](docs/images/compare-page.png)

- **Many repositories, one page:** Every changed file of every repository, with a file tree to jump between them.
- **Compare any two sides:** The working tree, staged changes, `HEAD`, branches, tags and commits, in any combination, chosen separately for each repository.
- **Find in diffs:** Search the text of every diff on the page, including collapsed files.
- **Made for large changes:** Diffs load as you scroll, and files and folders collapse.

### Open a Comparison

Open the page in one of three ways:
- The compare button in the title bar of the Changes view: all changes of every repository shown there.
- The compare button on a repository: all changes of that repository.
- `Focusor: Compare: New Comparison...` in the Command Palette: an empty page where you choose what to compare.

Opening a comparison that already has a tab, with the same repositories and choices, brings that tab to the front.

### Choose What to Compare

Each repository has its own section, with one box for **Base** and one for **Compare**. Each box takes any of these:

| Side | Is |
|---|---|
| HEAD | The current commit. It follows the branch you check out |
| Working tree | The files on disk, including untracked files unless `git.untrackedChanges` is `hidden` |
| Staged | The changes in the index |
| Branch, remote branch, tag | The commit it points to |
| Commit | One of the newest 1,000 commits, or any other one when you paste its hash |

Type in a box to search all of them at once. **All changes**, **Staged** and **Unstaged** fill in both boxes for the most common choices:

| Quick choice | Base | Compare |
|---|---|---|
| All changes | HEAD | Working tree |
| Staged | HEAD | Staged |
| Unstaged | Staged | Working tree |

What the section shows depends on Base:
- **Base is HEAD, a branch, a tag or a commit:** what Compare changed since it split from Base, like a pull request from Compare into Base. For Working tree and Staged, that is where the current branch split from Base.
- **Base is Working tree or Staged:** every difference between the two sides, compared directly. With Working tree as Base, untracked files are shown as deleted, because the other side does not have them.

### Use the Page

- The buttons are icons; hover over one to see what it does.
- The title of a section shows the direction, such as `base: main ← compare: feature/login`. It says `direct` when the two sides are compared directly. **Swap base and compare** turns any comparison around, in the title or in the form. The result is not always the exact reverse, because Base decides how the sides are compared.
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
- Diffs load as you scroll. Large ones wait for **Load diff**, and files that are not supported or cannot be read say so and have an **Open** button.
- Code has the colors of your VS Code theme, including `editor.tokenColorCustomizations`, for every language with a grammar from VS Code or an installed extension. They follow when you change the theme. Italic and bold text, bracket pair colors and semantic colors are not shown. This uses [vscode-textmate](https://github.com/microsoft/vscode-textmate) and [vscode-oniguruma](https://github.com/microsoft/vscode-oniguruma), both under the MIT license.
- Images show a preview of both sides, with their size. PNG, JPEG, GIF (first frame), WebP, BMP, ICO and AVIF are supported. Images over 2 MB, both sides together, wait for **Load preview**, and a side over 20 MB can only be opened. SVG files are shown as text.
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
