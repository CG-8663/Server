// A machine's screen, full page. Joined computers open this from the list and from the details page.
import {lazy, Suspense, type ReactNode} from 'react'

import type {Machine} from '../api'

const Console = lazy(() => import('../Console').then((m) => ({default: m.Console})))

export function MachineScreen({machine, onClose, fallback = null}: {machine: Machine; onClose: () => void; fallback?: ReactNode}) {
	return (
		<Suspense fallback={fallback}>
			<Console machine={machine} onClose={onClose} />
		</Suspense>
	)
}
