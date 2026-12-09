import {useEffect, useState, type PointerEvent as ReactPointerEvent} from 'react'

import type {DesktopLimit} from './consoleHelpers'

function readDismissed(key: string): string {
	try {
		return sessionStorage.getItem(key) || ''
	} catch {
		return ''
	}
}

// A bar under the title. Dismiss keeps it hidden until the browser session ends, or until a different limit appears.
export function DesktopLimitBanner({machineId, notice, action}: {machineId: string; notice: DesktopLimit | null; action?: {label: string; onClick: () => void} | null}) {
	const storageKey = `omarchy-server:desktop-limit:${machineId}`
	const [dismissed, setDismissed] = useState(() => readDismissed(storageKey))
	useEffect(() => {
		setDismissed(readDismissed(storageKey))
	}, [storageKey])
	if (!notice || dismissed === notice.id) return null
	const dismiss = () => {
		try {
			sessionStorage.setItem(storageKey, notice.id)
		} catch {
			/* hidden for this view even if storage is blocked */
		}
		setDismissed(notice.id)
	}
	// Neither button takes focus, so the phone keyboard can stay open.
	const quiet = (e: ReactPointerEvent) => e.preventDefault()
	return (
		<div className="desktop-limit" role="status">
			<p>{notice.text}</p>
			{action && (
				<button type="button" tabIndex={-1} onPointerDown={quiet} onClick={action.onClick}>
					{action.label}
				</button>
			)}
			<button type="button" tabIndex={-1} onPointerDown={quiet} onClick={dismiss}>
				Dismiss
			</button>
		</div>
	)
}
