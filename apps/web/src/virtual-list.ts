import { type RefObject, useLayoutEffect, useRef, useState } from "react";

export type VirtualWindow = {
	readonly start: number;
	readonly end: number;
	readonly offset: number;
	readonly totalHeight: number;
};

export const useVirtualWindow = (
	container: RefObject<HTMLElement | null>,
	itemCount: number,
	rowHeight: number,
	{
		overscan = 6,
		selectedId,
		selectedIndex,
		headerHeight = 0,
	}: { overscan?: number; selectedId?: string; selectedIndex: number; headerHeight?: number },
): VirtualWindow => {
	const [viewport, setViewport] = useState({ height: 480, top: 0 });
	const revealed = useRef<string | undefined>(undefined);

	useLayoutEffect(() => {
		const element = container.current;
		if (element === null) return;
		const update = () => setViewport({ height: element.clientHeight, top: element.scrollTop });
		update();
		element.addEventListener("scroll", update, { passive: true });
		const resize = new ResizeObserver(update);
		resize.observe(element);
		return () => {
			element.removeEventListener("scroll", update);
			resize.disconnect();
		};
	}, [container]);

	// Follow a new selection once. Live inserts and tree folds can move the
	// same row while the user is reading a different part of the list.
	useLayoutEffect(() => {
		if (!selectedId || selectedIndex < 0) {
			revealed.current = undefined;
			return;
		}
		const element = container.current;
		if (!element || !viewport.height || !element.clientHeight || selectedId === revealed.current) return;
		revealed.current = selectedId;
		const top = selectedIndex * rowHeight;
		const bottom = top + rowHeight + headerHeight;
		if (top < element.scrollTop) element.scrollTop = top;
		else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight;
	}, [container, selectedId, selectedIndex, rowHeight, headerHeight, viewport.height]);

	const visibleStart = Math.min(itemCount, Math.floor(viewport.top / rowHeight));
	const visibleCount = Math.ceil(viewport.height / rowHeight);
	const start = Math.max(0, visibleStart - overscan);
	const end = Math.min(itemCount, visibleStart + visibleCount + overscan);
	return { start, end, offset: start * rowHeight, totalHeight: itemCount * rowHeight };
};
