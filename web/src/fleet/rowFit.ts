// How many extra actions fit on a row once the name is capped and the buttons that always
// stay on the row (copy, paste, more, open) have their space.
export const NAME_CAP = 180
export const ACTION_BUTTON = 34

export function extraActionCount(rowWidth: number, nameWidth: number, leading: number, reserved: number): number {
	if (!Number.isFinite(rowWidth) || rowWidth <= 0) return 0
	const name = Math.min(Math.max(0, nameWidth), NAME_CAP)
	const room = rowWidth - Math.max(0, leading) - name - Math.max(0, reserved) * ACTION_BUTTON
	if (room < ACTION_BUTTON) return 0
	return Math.floor(room / ACTION_BUTTON)
}
