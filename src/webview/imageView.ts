import type { PageImage, PagePatch } from '../compare/protocol';
import type { Layout } from './diffTable.js';
import { element } from './dom.js';

// A larger canvas only costs memory, since it is drawn smaller on screen / Canvas lớn hơn chỉ tốn bộ nhớ, vì trên màn hình nó được vẽ nhỏ lại
const MAX_CANVAS_SIDE = 1200;

/**
 * Both sides of an image, or the one that exists. Drawn on a canvas, because the page's security policy allows no `<img>`.
 * `button` opens the file, and shows only when a side cannot be drawn.
 * Hai vế của ảnh, hoặc vế có thật. Vẽ lên canvas, vì chính sách bảo mật của trang không cho dùng `<img>`.
 * `button` để mở file, chỉ hiện khi có vế không vẽ được.
 */
export function imageView({ base, head }: NonNullable<PagePatch['image']>, layout: Layout, button: HTMLElement): HTMLElement {
	const box = element('div', `images ${layout}`);
	const sides = [base && figure('Base', base), head && figure('Compare', head)];
	// Side by side, a missing side keeps its column, as in a text diff / Ở kiểu hai cột, vế không có vẫn giữ cột của nó, như diff chữ
	box.append(...sides.flatMap((side) => side?.box ?? (layout === 'split' ? [element('figure', 'gap')] : [])));
	void Promise.all(sides.map((side) => side?.failure)).then((failures) => {
		// Inside the message, so it takes no room from the columns. One is enough, and it opens Compare when there is one
		// Nằm trong câu báo nên không chiếm chỗ của cột. Một nút là đủ, và nó mở vế Compare khi có vế đó
		failures.filter((failure) => failure !== undefined).pop()?.append(button);
	});
	return box;
}

/** `failure` is the message shown when the image cannot be drawn. / `failure` là câu báo hiện ra khi không vẽ được ảnh. */
function figure(name: 'Base' | 'Compare', image: PageImage): { box: HTMLElement; failure: Promise<HTMLElement | undefined> } {
	const box = element('figure', name.toLowerCase());
	const size = fileSize(image.data.byteLength);
	const caption = element('figcaption', '', `${name} · ${size}`);
	box.append(caption);
	const failure = draw(image).then(({ canvas, width, height }) => {
		caption.textContent = `${name} · ${width} × ${height} px · ${size}`;
		canvas.setAttribute('role', 'img');
		canvas.setAttribute('aria-label', `${name} image, ${width} × ${height} px`);
		box.append(canvas);
		return undefined;
	}, () => {
		// Not an image despite its name, damaged, or too many pixels / Không phải ảnh dù tên như vậy, bị hỏng, hoặc quá nhiều điểm ảnh
		const note = element('div', 'note notice');
		note.append(element('span', '', 'Cannot show this image. Open the file to view it.'));
		box.append(note);
		return note;
	});
	return { box, failure };
}

async function draw({ data, type }: PageImage): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }> {
	const bitmap = await createImageBitmap(new Blob([data as Uint8Array<ArrayBuffer>], { type }));
	try {
		const { width, height } = bitmap;
		const scale = Math.min(1, MAX_CANVAS_SIDE / Math.max(width, height));
		const canvas = element('canvas');
		canvas.width = Math.max(1, Math.round(width * scale));
		canvas.height = Math.max(1, Math.round(height * scale));
		const context = canvas.getContext('2d')!;
		context.imageSmoothingQuality = 'high';
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return { canvas, width, height };
	} finally {
		// Frees the full-size pixels now, not at the next garbage collection / Giải phóng ảnh gốc ngay, không chờ dọn bộ nhớ
		bitmap.close();
	}
}

function fileSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
