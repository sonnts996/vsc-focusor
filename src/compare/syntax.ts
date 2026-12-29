import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { IGrammar, IRawTheme, Registry, StateStack } from 'vscode-textmate';
import { CompareCancelledError } from './gitDiff';
import type { Hunk, LineColors } from './protocol';

/** What `Syntax.colorize` needs about one file. Everything is in git's direction. / Những gì `Syntax.colorize` cần biết về một file. Tất cả theo chiều của git. */
export interface ColorRequest {
	oldPath: string;
	path: string;
	hunks: Hunk[];
	/** The whole text of a side; undefined when it cannot be read. / Toàn bộ chữ của một vế; undefined khi không đọc được. */
	read(side: 'base' | 'head'): Promise<string | undefined>;
	token: vscode.CancellationToken;
}

export interface FileColors {
	/** Changes with the theme; positions in `colors` only fit the same version. / Đổi theo theme; vị trí trong `colors` chỉ đúng với cùng version. */
	version: number;
	colors: string[];
	/** By line number of the old file, and of the new one. / Theo số dòng của file cũ, và của file mới. */
	base: Map<number, LineColors>;
	head: Map<number, LineColors>;
}

type ThemeRule = IRawTheme['settings'][number];

interface Theme {
	colors: Record<string, unknown>;
	rules: ThemeRule[];
}

interface InstalledTheme {
	file: string;
	/** `vs`, `vs-dark`, `hc-black` or `hc-light`. / `vs`, `vs-dark`, `hc-black` hoặc `hc-light`. */
	uiTheme?: string;
}

/** The parts of `contributes` in a package.json that matter here; extensions can write anything. / Các phần của `contributes` trong package.json dùng ở đây; extension có thể ghi bất cứ gì. */
interface Contributes {
	languages?: { id: string; extensions?: string[]; filenames?: string[] }[];
	grammars?: { language?: string; scopeName: string; path: string; injectTo?: string[] }[];
	themes?: { id?: string; label: string; uiTheme?: string; path: string }[];
}

/** The theme and grammars in use, ready to color text. / Theme và grammar đang dùng, sẵn sàng để tô màu. */
interface Engine {
	registry: Registry;
	initial: StateStack;
	colors: string[];
	/** Position of the normal text color in `colors`. / Vị trí của màu chữ thường trong `colors`. */
	plain: number;
	/** Scope of the grammar for a file name. / Scope của grammar cho một tên file. */
	scopeOf(name: string): string | undefined;
}

const MAX_ROWS = 20_000;
const MAX_LINE_LENGTH = 2000;
// Other extensions run in the same process / Các extension khác chạy chung tiến trình này
const SLICE_MS = 10;
// A theme change fires several events / Đổi theme thì bắn ra vài sự kiện
const RELOAD_DELAY_MS = 100;
// Bits of a token that hold its color, as vscode-textmate packs them / Các bit chứa màu của token, theo cách vscode-textmate đóng gói
const COLOR_SHIFT = 15;
const COLOR_MASK = 511;

const THEME_SETTINGS = [
	'workbench.colorTheme',
	'workbench.preferredDarkColorTheme',
	'workbench.preferredLightColorTheme',
	'workbench.preferredHighContrastColorTheme',
	'workbench.preferredHighContrastLightColorTheme',
	'window.autoDetectColorScheme',
	'window.autoDetectHighContrast',
	'editor.tokenColorCustomizations',
	'files.associations',
];

/** Short names in `editor.tokenColorCustomizations`, with the scopes VS Code gives them. / Tên ngắn trong `editor.tokenColorCustomizations`, kèm scope VS Code gán cho chúng. */
const CUSTOM_GROUPS: Record<string, string[]> = {
	comments: ['comment', 'punctuation.definition.comment'],
	strings: ['string', 'meta.embedded.assembly'],
	keywords: ['keyword - keyword.operator', 'keyword.control', 'storage', 'storage.type'],
	numbers: ['constant.numeric'],
	types: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class'],
	functions: ['entity.name.function', 'support.function'],
	variables: ['variable', 'entity.name.variable'],
};

let wasm: Promise<void> | undefined;

/**
 * Colors code with the theme and the grammars VS Code uses. One instance serves every Compare tab and loads on first use.
 * Tô màu code bằng theme và grammar VS Code đang dùng. Một instance phục vụ mọi tab Compare và chỉ nạp khi dùng lần đầu.
 */
export class Syntax {
	private readonly changed = new vscode.EventEmitter<void>();
	/** Colors handed out before this are out of date. / Màu đã đưa ra trước đó không còn đúng. */
	readonly onDidChange = this.changed.event;
	private readonly listeners: vscode.Disposable[];
	private version = 1;
	private engine: Promise<Engine | undefined> | undefined;
	/** One file at a time. / Mỗi lúc một file. */
	private queue: Promise<unknown> = Promise.resolve();
	private sliceEnd = 0;
	private timer: NodeJS.Timeout | undefined;
	private hasWarned = false;

	constructor() {
		const change = () => {
			clearTimeout(this.timer);
			this.timer = setTimeout(() => {
				this.version++;
				this.drop();
				this.changed.fire();
			}, RELOAD_DELAY_MS);
		};
		this.listeners = [
			vscode.window.onDidChangeActiveColorTheme(change),
			// The new theme shows before its name is saved, so the setting counts too / Theme mới hiện ra trước khi tên được lưu, nên phải nghe cả cấu hình
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (THEME_SETTINGS.some((name) => event.affectsConfiguration(name))) {
					change();
				}
			}),
			vscode.extensions.onDidChange(change),
		];
	}

	dispose(): void {
		clearTimeout(this.timer);
		this.version++;
		this.listeners.forEach((listener) => listener.dispose());
		this.changed.dispose();
		this.drop();
	}

	/** Undefined when there is nothing to color with. Throws `CompareCancelledError` when the result is no longer needed. / Undefined khi không có gì để tô màu. Ném `CompareCancelledError` khi không còn cần kết quả. */
	colorize(request: ColorRequest): Promise<FileColors | undefined> {
		const { version } = this;
		const check = () => {
			if (request.token.isCancellationRequested || this.version !== version) {
				throw new CompareCancelledError();
			}
		};
		const result = this.queue.then(() => this.run(request, version, check));
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async run({ oldPath, path: newPath, hunks, read }: ColorRequest, version: number, check: () => void): Promise<FileColors | undefined> {
		check();
		if (hunks.length === 0 || hunks.reduce((sum, { rows }) => sum + rows.length, 0) > MAX_ROWS) {
			return undefined;
		}
		this.engine ??= loadEngine().catch((error) => {
			this.warn('cannot load the theme or the grammars', error);
			return undefined;
		});
		const engine = await this.engine;
		check();
		if (!engine) {
			return undefined;
		}
		const colorSide = async (side: 'base' | 'head', name: string) => {
			const grammar = await this.grammarFor(engine, name);
			return grammar ? this.colorSide(engine, grammar, hunks, side, read, check) : new Map<number, LineColors>();
		};
		const base = await colorSide('base', oldPath);
		const head = await colorSide('head', newPath);
		return base.size + head.size > 0 ? { version, colors: engine.colors, base, head } : undefined;
	}

	private async grammarFor({ registry, scopeOf }: Engine, name: string): Promise<IGrammar | null> {
		const scope = scopeOf(name);
		try {
			return scope ? await registry.loadGrammar(scope) : null;
		} catch (error) {
			this.warn(`cannot load the grammar ${scope}`, error);
			return null;
		}
	}

	/** Lines of one side, by line number: removed lines for `base`, all others for `head`. / Các dòng của một vế, theo số dòng: dòng xoá cho `base`, còn lại cho `head`. */
	private async colorSide(engine: Engine, grammar: IGrammar, hunks: Hunk[], side: 'base' | 'head', read: ColorRequest['read'], check: () => void): Promise<Map<number, LineColors>> {
		const isBase = side === 'base';
		const lineOf = (row: Hunk['rows'][number]) => (isBase ? row.oldLine : row.newLine)!;
		// An unchanged line gets its colors from the new file / Dòng không đổi lấy màu theo file mới
		const wanted = hunks.flatMap(({ rows }) => rows.filter(({ kind }) => (kind === 'delete') === isBase));
		const colors = new Map<number, LineColors>();
		if (wanted.length === 0) {
			return colors;
		}
		const text = await read(side).catch((error) => {
			if (error instanceof CompareCancelledError) {
				throw error;
			}
			// The hunks alone still give most colors / Chỉ có các hunk thì vẫn ra được phần lớn màu
			return undefined;
		});
		const lines = text?.split('\n');
		// The file on disk may have changed after the diff was made / File trên ổ đĩa có thể đã đổi sau khi tạo diff
		if (lines && wanted.every((row) => withoutReturn(lines[lineOf(row) - 1]) === withoutReturn(row.text))) {
			const numbers = new Set(wanted.map(lineOf));
			await this.colorLines(engine, grammar, lines.slice(0, wanted.map(lineOf).reduce((a, b) => Math.max(a, b), 0)), check, (index, line) => {
				if (numbers.has(index + 1)) {
					colors.set(index + 1, line);
				}
			});
			return colors;
		}
		for (const { rows } of hunks) {
			const part = rows.filter(({ kind }) => kind === 'context' || (kind === 'delete') === isBase);
			await this.colorLines(engine, grammar, part.map((row) => row.text), check, (index, line) => {
				if ((part[index].kind === 'delete') === isBase) {
					colors.set(lineOf(part[index]), line);
				}
			});
		}
		return colors;
	}

	private async colorLines({ initial, plain }: Engine, grammar: IGrammar, lines: string[], check: () => void, add: (index: number, colors: LineColors) => void): Promise<void> {
		let state = initial;
		for (const [index, line] of lines.entries()) {
			if (performance.now() > this.sliceEnd) {
				await new Promise<void>((resolve) => setImmediate(resolve));
				check();
				this.sliceEnd = performance.now() + SLICE_MS;
			}
			const text = withoutReturn(line)!;
			if (text.length > MAX_LINE_LENGTH) {
				continue;
			}
			const { tokens, ruleStack } = grammar.tokenizeLine2(text, state);
			state = ruleStack;
			const colors: LineColors = [];
			for (let i = 0; i < tokens.length; i += 2) {
				const start = tokens[i];
				// The tokenizer counts a line break that is not in the text / Bộ tách token tính cả ký tự xuống dòng không có trong chữ
				const end = Math.min(tokens[i + 2] ?? text.length, text.length);
				const color = (tokens[i + 1] >>> COLOR_SHIFT) & COLOR_MASK;
				if (color === plain || text.slice(start, end).trim() === '') {
					continue;
				}
				const last = colors.length - 3;
				if (last >= 0 && colors[last + 2] === color && colors[last] + colors[last + 1] === start) {
					colors[last + 1] += end - start;
				} else {
					colors.push(start, end - start, color);
				}
			}
			if (colors.length > 0) {
				add(index, colors);
			}
		}
	}

	/** Free the engine once nothing uses it; its memory is not garbage collected. / Giải phóng engine khi không còn ai dùng; bộ nhớ của nó không được dọn tự động. */
	private drop(): void {
		const { engine } = this;
		this.engine = undefined;
		this.queue = this.queue.then(async () => (await engine)?.registry.dispose()).catch(() => undefined);
	}

	/** Diffs still work without colors, so the user is not told. / Không có màu thì diff vẫn xem được, nên không báo cho người dùng. */
	private warn(what: string, error: unknown): void {
		if (!this.hasWarned) {
			this.hasWarned = true;
			console.warn(`Focusor: ${what}`, error);
		}
	}
}

function withoutReturn(line: string | undefined): string | undefined {
	return line?.endsWith('\r') ? line.slice(0, -1) : line;
}

async function loadEngine(): Promise<Engine> {
	const [textmate, onig] = await Promise.all([import('vscode-textmate'), import('vscode-oniguruma')]);
	wasm ??= fs.promises.readFile(require.resolve('vscode-oniguruma/release/onig.wasm')).then((data) => onig.loadWASM(data));
	await wasm;

	const { appRoot } = vscode.env;
	// Later ones win, so an installed grammar replaces the built-in one / Cái sau được ưu tiên, nên grammar cài thêm thay cho bản có sẵn
	const extensions = [...vscode.extensions.all].sort((a, b) => Number(isInside(appRoot, b.extensionPath)) - Number(isInside(appRoot, a.extensionPath)));
	const byName = new Map<string, string>();
	const byExtension = new Map<string, string>();
	const scopes = new Map<string, string>();
	const grammarFiles = new Map<string, string>();
	const injections = new Map<string, string[]>();
	const themes = new Map<string, InstalledTheme>();
	const read = ({ extensionPath, packageJSON }: vscode.Extension<unknown>) => {
		const { languages, grammars, themes: ownThemes }: Contributes = packageJSON?.contributes ?? {};
		for (const { id, extensions: endings, filenames } of asArray(languages)) {
			asArray(endings).forEach((ending) => byExtension.set(ending.toLowerCase(), id));
			asArray(filenames).forEach((name) => byName.set(name.toLowerCase(), id));
		}
		for (const { language, scopeName, path: file, injectTo } of asArray(grammars)) {
			grammarFiles.set(scopeName, path.join(extensionPath, file));
			if (language) {
				scopes.set(language, scopeName);
			}
			asArray(injectTo).forEach((scope) => injections.set(scope, [...injections.get(scope) ?? [], scopeName]));
		}
		for (const { id, label, uiTheme, path: file } of asArray(ownThemes)) {
			themes.set(id ?? label, { file: path.join(extensionPath, file), uiTheme });
		}
	};
	for (const extension of extensions) {
		try {
			read(extension);
		} catch (error) {
			// One malformed package.json must not take the colors of all others / Một package.json sai cấu trúc không được làm mất màu của mọi extension khác
			console.warn(`Focusor: cannot read the languages and themes of ${extension.id}`, error);
		}
	}

	// Newer versions of VS Code dropped `Default` from some names, but old settings still have it / VS Code bản mới bỏ `Default` ở vài tên, nhưng cấu hình cũ vẫn còn
	const findTheme = (id: string) => themes.get(id) ?? themes.get(id.replace(/^Default /, ''));
	const themeId = activeThemeId((id) => findTheme(id)?.uiTheme);
	const themeFile = findTheme(themeId)?.file;
	if (!themeFile) {
		throw new Error(`Theme not found: ${themeId}`);
	}
	const theme = await readTheme(themeFile, textmate.parseRawGrammar);
	const foreground = theme.colors['editor.foreground'];
	const plain = typeof foreground === 'string' && foreground.startsWith('#') ? foreground : defaultForeground();
	const registry = new textmate.Registry({
		onigLib: Promise.resolve({ createOnigScanner: onig.createOnigScanner, createOnigString: onig.createOnigString }),
		loadGrammar: async (scope) => {
			const file = grammarFiles.get(scope);
			return file ? textmate.parseRawGrammar(await fs.promises.readFile(file, 'utf8'), file) : null;
		},
		// Injected into a scope means into everything below it too / Chèn vào một scope thì áp cho cả các scope con
		getInjections: (scope) => scope.split('.').flatMap((_, i, parts) => injections.get(parts.slice(0, i + 1).join('.')) ?? []),
	});
	registry.setTheme({ name: themeId, settings: [{ settings: { foreground: plain } }, ...theme.rules, ...customRules(themeId)] });
	// The first entry is always empty / Phần tử đầu luôn trống
	const colors = Array.from(registry.getColorMap(), (color) => color ?? '');

	const associations = Object.entries(vscode.workspace.getConfiguration('files').get<Record<string, string>>('associations') ?? {})
		.map(([pattern, id]) => ({ pattern: globPattern(pattern), inPath: pattern.includes('/'), id }));
	const languageOf = (file: string) => {
		const name = path.posix.basename(file).toLowerCase();
		const chosen = associations.find(({ pattern, inPath }) => pattern.test(inPath ? `/${file.toLowerCase()}` : name));
		if (chosen ?? byName.has(name)) {
			return chosen?.id ?? byName.get(name);
		}
		// The longest ending comes first, such as `.d.ts` before `.ts` / Đuôi dài nhất trước, ví dụ `.d.ts` trước `.ts`
		for (let at = name.indexOf('.'); at >= 0; at = name.indexOf('.', at + 1)) {
			const id = byExtension.get(name.slice(at));
			if (id) {
				return id;
			}
		}
		return undefined;
	};
	return { registry, initial: textmate.INITIAL, colors, plain: colors.indexOf(plain.toUpperCase()), scopeOf: (file) => scopes.get(languageOf(file) ?? '') };
}

function asArray<T>(value: T[] | undefined): T[] {
	return Array.isArray(value) ? value : [];
}

function isInside(folder: string, file: string): boolean {
	// Windows does not always write the drive letter the same way / Windows không phải lúc nào cũng viết chữ cái ổ đĩa giống nhau
	return file.toLowerCase().startsWith(folder.toLowerCase() + path.sep);
}

/** VS Code does not tell which theme file is in use, only its settings do. / VS Code không cho biết đang dùng file theme nào, chỉ có cấu hình cho biết. */
function activeThemeId(uiThemeOf: (id: string) => string | undefined): string {
	const { kind } = vscode.window.activeColorTheme;
	const { Dark, HighContrast, HighContrastLight } = vscode.ColorThemeKind;
	const config = vscode.workspace.getConfiguration();
	const read = (name: string) => config.get<string>(`workbench.${name}`) ?? '';
	const detectsScheme = config.get('window.autoDetectColorScheme');
	if (kind === HighContrast || kind === HighContrastLight) {
		// The user can choose a high contrast theme like any other; VS Code turns to the preferred one only when the system
		// asks for high contrast, which extensions are not told
		// Người dùng có thể chọn theme tương phản cao như mọi theme khác; VS Code chỉ chuyển sang theme ưu tiên khi hệ điều
		// hành bật tương phản cao, mà extension không được biết việc đó
		const uiTheme = kind === HighContrast ? 'hc-black' : 'hc-light';
		const chosen = (detectsScheme ? ['preferredDarkColorTheme', 'preferredLightColorTheme'] : ['colorTheme'])
			.map(read).find((id) => uiThemeOf(id) === uiTheme);
		if (chosen !== undefined) {
			return chosen;
		}
		if (detectsScheme || config.get('window.autoDetectHighContrast')) {
			return read(kind === HighContrast ? 'preferredHighContrastColorTheme' : 'preferredHighContrastLightColorTheme');
		}
	}
	if (detectsScheme) {
		return read(kind === Dark ? 'preferredDarkColorTheme' : 'preferredLightColorTheme');
	}
	return read('colorTheme');
}

/** What VS Code uses for a theme that does not set the text color. / Màu VS Code dùng cho theme không đặt màu chữ. */
function defaultForeground(): string {
	switch (vscode.window.activeColorTheme.kind) {
		case vscode.ColorThemeKind.Light: return '#333333';
		case vscode.ColorThemeKind.HighContrast: return '#FFFFFF';
		case vscode.ColorThemeKind.HighContrastLight: return '#292929';
		default: return '#BBBBBB';
	}
}

/** A theme with everything it includes; its own rules come last, so they win. / Một theme kèm mọi thứ nó include; luật của chính nó nằm sau nên được ưu tiên. */
async function readTheme(file: string, parsePlist: typeof import('vscode-textmate').parseRawGrammar, seen = new Set<string>()): Promise<Theme> {
	if (seen.has(file)) {
		return { colors: {}, rules: [] };
	}
	seen.add(file);
	const text = await fs.promises.readFile(file, 'utf8');
	const near = (name: string) => readTheme(path.resolve(path.dirname(file), name), parsePlist, seen);
	if (!/\.jsonc?$/i.test(file)) {
		// The same parser reads both kinds of property list / Cùng một bộ đọc cho cả hai loại property list
		const { settings } = parsePlist(text, 'theme.plist') as unknown as { settings?: ThemeRule[] };
		const general = asArray(settings).find((rule) => !rule.scope)?.settings;
		return { colors: general?.foreground ? { 'editor.foreground': general.foreground } : {}, rules: scoped(settings) };
	}
	const raw = parseJson(text) as { include?: string; colors?: Record<string, unknown>; tokenColors?: string | ThemeRule[] };
	const base = raw.include ? await near(raw.include) : { colors: {}, rules: [] };
	const own = typeof raw.tokenColors === 'string' ? await near(raw.tokenColors) : { colors: {}, rules: scoped(raw.tokenColors) };
	return { colors: { ...base.colors, ...own.colors, ...raw.colors }, rules: [...base.rules, ...own.rules] };
}

/** VS Code ignores a rule without a scope. / VS Code bỏ qua luật không có scope. */
function scoped(rules: ThemeRule[] | undefined): ThemeRule[] {
	return asArray(rules).filter((rule) => rule?.scope && rule.settings);
}

/** Rules from `editor.tokenColorCustomizations`: the general ones, then those for this theme. / Luật từ `editor.tokenColorCustomizations`: luật chung trước, rồi tới luật riêng của theme này. */
function customRules(themeId: string): ThemeRule[] {
	const custom = vscode.workspace.getConfiguration('editor').get<Record<string, unknown>>('tokenColorCustomizations') ?? {};
	const read = (values: Record<string, unknown>): ThemeRule[] => [
		...Object.entries(CUSTOM_GROUPS).flatMap(([name, scope]) => {
			const value = values[name] as string | ThemeRule['settings'] | undefined;
			return value ? [{ scope, settings: typeof value === 'string' ? { foreground: value } : value }] : [];
		}),
		...scoped(values.textMateRules as ThemeRule[] | undefined),
	];
	// One key can name several themes: `[One][Two*]` / Một khoá có thể ghi nhiều theme: `[One][Two*]`
	const forTheme = Object.entries(custom).filter(([key, value]) => value && /^\[.*\]$/.test(key)
		&& key.slice(1, -1).split('][').some((name) => new RegExp(`^${name.split('*').map(escapePattern).join('.*')}$`).test(themeId)));
	return [...read(custom), ...forTheme.flatMap(([, value]) => read(value as Record<string, unknown>))];
}

/** The common part of VS Code's globs: `*`, `**`, `?` and `{a,b}`. / Phần hay dùng trong glob của VS Code: `*`, `**`, `?` và `{a,b}`. */
function globPattern(glob: string): RegExp {
	const source = glob.toLowerCase().replace(/\*\*\/|\*\*|[*?{},]|[^*?{},]+/g, (part) => {
		switch (part) {
			case '**/': return '(?:.*/)?';
			case '**': return '.*';
			case '*': return '[^/]*';
			case '?': return '[^/]';
			case '{': return '(?:';
			case '}': return ')';
			case ',': return '|';
			default: return escapePattern(part);
		}
	});
	try {
		return new RegExp(`^/?${source}$`);
	} catch {
		// Unbalanced braces; match nothing / Ngoặc không cân; không khớp gì
		return /^(?!)/;
	}
}

function escapePattern(text: string): string {
	return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/** JSON as theme files have it, with comments and trailing commas. / JSON như trong file theme, có comment và dấu phẩy thừa. */
function parseJson(text: string): unknown {
	const STRING = '"(?:\\\\.|[^"\\\\])*"';
	const keepStrings = (pattern: string, input: string) => input.replace(new RegExp(`(${STRING})|${pattern}`, 'g'), (_, string?: string) => string ?? '');
	const plain = keepStrings('//[^\\n]*|/\\*[\\s\\S]*?\\*/', text.replace(/^\uFEFF/, ''));
	return JSON.parse(keepStrings(',(?=\\s*[}\\]])', plain));
}
