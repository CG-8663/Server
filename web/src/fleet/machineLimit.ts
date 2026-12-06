export const LIMIT_MACHINES = 'omarchy-limit-machines'

let pending: string[] | null = null

/** More than one machine limits the Machines page. One machine, or none, clears that limit. */
export function limitMachines(ids: readonly string[] | null) {
	pending = ids && ids.length > 1 ? [...ids] : null
	if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LIMIT_MACHINES))
}

export function machineLimit(): string[] | null {
	return pending ? [...pending] : null
}

/** Keep the page's own order. No ids means every machine. */
export function machinesInSet<T extends {id: string}>(members: readonly T[], ids: readonly string[] | null | undefined): T[] {
	if (!ids?.length) return [...members]
	const want = new Set(ids)
	return members.filter((member) => want.has(member.id))
}
