// The order of Home's sections for one account. Null means Performance, then Activity, then Places.
// Pins are not in this list. They stay last.

export const DASHBOARD_SECTIONS = [
	{id: 'performance', name: 'Performance'},
	{id: 'activity', name: 'Activity'},
	{id: 'places', name: 'Places'},
] as const

export type DashboardSectionId = (typeof DASHBOARD_SECTIONS)[number]['id']

const DEFAULT_ORDER: readonly DashboardSectionId[] = DASHBOARD_SECTIONS.map((section) => section.id)

export function isDashboardSection(id: string): id is DashboardSectionId {
	return (DEFAULT_ORDER as readonly string[]).includes(id)
}

/** The order to draw. A missing or broken value uses the default. */
export function sectionOrder(saved: readonly string[] | null | undefined): DashboardSectionId[] {
	const cleaned = cleanDashboardSections(saved)
	return cleaned ? [...cleaned] : [...DEFAULT_ORDER]
}

/** A permutation of the three sections, or null when it is missing, broken, or the default. */
export function cleanDashboardSections(value: unknown): DashboardSectionId[] | null {
	if (!Array.isArray(value) || value.length !== DEFAULT_ORDER.length) return null
	const out: DashboardSectionId[] = []
	for (const id of value) {
		if (typeof id !== 'string' || !isDashboardSection(id) || out.includes(id)) return null
		out.push(id)
	}
	return sameOrder(out) ? null : out
}

function sameOrder(list: readonly DashboardSectionId[]): boolean {
	return list.length === DEFAULT_ORDER.length && list.every((id, i) => id === DEFAULT_ORDER[i])
}

function stored(list: readonly DashboardSectionId[]): DashboardSectionId[] | null {
	return sameOrder(list) ? null : [...list]
}

function rearrange(list: readonly DashboardSectionId[], from: number, to: number): DashboardSectionId[] | null {
	if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return stored(list)
	const next = [...list]
	const [item] = next.splice(from, 1)
	next.splice(to, 0, item)
	return stored(next)
}

/** Swap a section with its neighbour. The default order is stored as null. */
export function moveDashboardSection(saved: readonly string[] | null | undefined, id: DashboardSectionId, by: -1 | 1): DashboardSectionId[] | null {
	const list = sectionOrder(saved)
	const from = list.indexOf(id)
	return rearrange(list, from, from + by)
}

/** Put `id` in the slot `overId` currently occupies. */
export function placeDashboardSection(saved: readonly string[] | null | undefined, id: DashboardSectionId, overId: DashboardSectionId): DashboardSectionId[] | null {
	const list = sectionOrder(saved)
	return rearrange(list, list.indexOf(id), list.indexOf(overId))
}

/** Move a section to an index. The default order is stored as null. */
export function moveDashboardSectionTo(saved: readonly string[] | null | undefined, id: DashboardSectionId, index: number): DashboardSectionId[] | null {
	const list = sectionOrder(saved)
	const to = Math.max(0, Math.min(list.length - 1, index))
	return rearrange(list, list.indexOf(id), to)
}
