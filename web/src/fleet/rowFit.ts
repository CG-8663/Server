// How many extra actions fit on a row once the name is capped and the buttons that always
// stay on the row (copy, to server, paste, open) have their space. The more button is not
// one of those. It takes a slot only when an action would otherwise be left off the row.
export const NAME_CAP = 180
export const ACTION_BUTTON = 34

export function extraActionCount(rowWidth: number, nameWidth: number, leading: number, reserved: number): number {
	if (!Number.isFinite(rowWidth) || rowWidth <= 0) return 0
	const name = Math.min(Math.max(0, nameWidth), NAME_CAP)
	const room = rowWidth - Math.max(0, leading) - name - Math.max(0, reserved) * ACTION_BUTTON
	if (room < ACTION_BUTTON) return 0
	return Math.floor(room / ACTION_BUTTON)
}

// How many of `available` extra actions sit on the row. When they all fit beside the pinned
// buttons, none are held back for a more button that would be empty.
export function fittedExtras(rowWidth: number, nameWidth: number, leading: number, pinned: number, available: number): number {
	if (available <= 0) return 0
	const withoutMore = extraActionCount(rowWidth, nameWidth, leading, pinned)
	if (available <= withoutMore) return available
	return extraActionCount(rowWidth, nameWidth, leading, pinned + 1)
}
