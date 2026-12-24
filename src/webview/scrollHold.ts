/**
 * Keeps one element at a fixed distance from the top of the scroller while content above it changes height,
 * until the user scrolls.
 * Giữ một phần tử cách mép trên vùng cuộn một khoảng cố định trong lúc nội dung phía trên đổi chiều cao,
 * cho tới khi người dùng tự cuộn.
 */
export class ScrollHold {
	private held?: { target: HTMLElement; offset: number };
	// Runs after layout and before paint, so a correction is never seen as a jump
	// Chạy sau layout và trước khi vẽ, nên không thấy trang bị giật khi chỉnh lại
	private readonly heights = new ResizeObserver(() => this.align());

	constructor(private readonly scroller: HTMLElement) {
		for (const type of ['wheel', 'pointerdown', 'keydown']) {
			window.addEventListener(type, () => this.release(), { capture: true, passive: true });
		}
	}

	/** Follow the height of a part of the page. / Theo dõi chiều cao một phần của trang. */
	watch(part: HTMLElement): void {
		this.heights.observe(part);
	}

	hold(target: HTMLElement, offset: number): void {
		this.held = { target, offset };
		// The browser's own anchoring would correct the same change twice / Cơ chế neo của trình duyệt sẽ chỉnh cùng một thay đổi thêm lần nữa
		this.scroller.style.setProperty('overflow-anchor', 'none');
		this.align();
	}

	/** Distance from the top of the scroller. / Khoảng cách tới mép trên vùng cuộn. */
	offsetOf(target: HTMLElement): number {
		return target.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top;
	}

	private release(): void {
		this.held = undefined;
		this.scroller.style.removeProperty('overflow-anchor');
	}

	/** Correct the position now, without waiting for the next layout. / Chỉnh vị trí ngay, không chờ lần layout kế tiếp. */
	align(): void {
		// A part that was replaced has no position / Phần đã bị thay thì không còn vị trí
		if (this.held?.target.isConnected) {
			this.scroller.scrollTop += this.offsetOf(this.held.target) - this.held.offset;
		}
	}
}
