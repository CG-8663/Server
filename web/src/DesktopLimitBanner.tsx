import {useEffect, useState} from 'react'

import type {DesktopLimit} from './consoleHelpers'

function readDismissed(key: string): string {
	try {
		return sessionStorage.getItem(key) || ''
	} catch {
		return ''
	}
}

// A note over the picture. Dismiss keeps it hidden until the browser session ends, or until a different limit appears.
export function DesktopLimitBanner({machineId, notice}: {machineId: string; notice: DesktopLimit | null}) {
	const storageKey = `omarchy-server:desktop-limit:${machineId}`
	const [dismissed, setDismissed] = useState(() => readDismissed(storageKey))
	useEffect(() => {
		setDismissed(readDismissed(storageKey))
	}, [storageKey])
	if (!notice || dismissed === notice.id) return null
	return (
		<div className="desktop-limit" role="status">
			<p>{notice.text}</p>
			<button
				type="button"
				onPointerDown={(e) => e.stopPropagation()}
				onClick={() => {
					try {
						sessionStorage.setItem(storageKey, notice.id)
					} catch {
						/* hidden for this view even if storage is blocked */
					}
					setDismissed(notice.id)
				}}
			>
				Dismiss
			</button>
		</div>
	)
}
