// A phone swipe in the terminal. A program that asked for SGR mouse cells gets a
// wheel report at the cell under the finger. Every other program keeps the swipe
// it already had: arrow keys on the alternate screen, the page on the normal one.

export type WheelEncoding = 'none' | 'sgr' | 'pixels'

export type SwipeKind = 'wheel' | 'arrows' | 'viewport'

/** RIS (`ESC c`) clears mouse modes and does not send `1006l`. A soft reset leaves mouse tracking and SGR in place. */
export function noteTerminalReset(): WheelEncoding {
	return 'none'
}

/** The encoding the program last asked for. `1006` is cells. `1016` is pixels. A later request wins. */
export function noteMouseEncoding(encoding: WheelEncoding, flag: 'h' | 'l', params: readonly (number | number[])[]): WheelEncoding {
	let next = encoding
	for (const raw of params) {
		const n = typeof raw === 'number' ? raw : raw[0]
		if (n === 1006) next = flag === 'h' ? 'sgr' : 'none'
		else if (n === 1016) next = flag === 'h' ? 'pixels' : next === 'pixels' ? 'none' : next
	}
	return next
}

/**
 * Which swipe to send. Wheel reports go out only when the program is tracking the
 * mouse and asked for SGR cells. X10 has no wheel. Pixel mode uses a different scale.
 */
export function swipeKind(mouse: string, encoding: WheelEncoding, alternate: boolean): SwipeKind {
	if ((mouse === 'vt200' || mouse === 'drag' || mouse === 'any') && encoding === 'sgr') return 'wheel'
	if (alternate) return 'arrows'
	return 'viewport'
}

/** The 1-based cell under a pointer. Stays inside the grid. */
export function cellOf(x: number, y: number, left: number, top: number, cellW: number, cellH: number, cols: number, rows: number) {
	const w = cellW > 0 ? cellW : 1
	const h = cellH > 0 ? cellH : 1
	const col = Math.min(Math.max(1, cols), Math.max(1, Math.floor((x - left) / w) + 1))
	const row = Math.min(Math.max(1, rows), Math.max(1, Math.floor((y - top) / h) + 1))
	return {col, row}
}

/** Whole rows of a drag. `dy > 0` moves the text toward newer lines. At most 40 rows leave one frame. */
export function stepsFromCarry(carry: number, dy: number, rowH: number) {
	const h = rowH > 0 ? rowH : 1
	let left = carry + dy
	let steps = 0
	while (Math.abs(left) >= h && Math.abs(steps) < 40) {
		const sign = Math.sign(left)
		steps += sign
		left -= sign * h
	}
	return {carry: left, steps}
}

/** SGR wheel reports. Button 64 is up (older lines). Button 65 is down (newer lines). One report is one row. */
export function wheelReports(steps: number, col: number, row: number) {
	if (!Number.isFinite(steps) || steps === 0) return ''
	const button = steps > 0 ? 65 : 64
	const n = Math.min(Math.abs(Math.trunc(steps)), 40)
	return `\x1b[<${button};${col};${row}M`.repeat(n)
}
