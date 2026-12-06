import {lazy, Suspense, useSyncExternalStore} from 'react'

import type {Agent} from './Swarm'

// Remove a joined computer from anywhere (its row in Machines, its page's Manage tab). The sheet lives
// here, at the top of the app, because the computer's row and page go away the moment it's removed,
// and the sheet still has to show the uninstall command after that.
let current: Agent | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
export const openRemoveComputer = (a: Agent | null) => ((current = a), emit())
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

const RemoveComputer = lazy(() => import('./Swarm').then((m) => ({default: m.RemoveComputer})))

export function RemoveComputerHost() {
	const a = useSyncExternalStore(subscribe, () => current)
	if (!a) return null
	return (
		<Suspense fallback={null}>
			<RemoveComputer key={a.id} a={a} onClose={() => openRemoveComputer(null)} />
		</Suspense>
	)
}
