import {useEffect, useState, type PointerEvent as ReactPointerEvent} from 'react'

import {limitBannerRest, type DesktopLimit} from './consoleHelpers'

function readDismissed(key: string): string {
	try {
		return sessionStorage.getItem(key) || ''
	} catch {
		return ''
	}
}

// A bar under the title. Dismiss hides the explanation until the browser session ends, or until a different limit appears. A button on the bar stays.
export function DesktopLimitBanner({machineId, notice, action}: {machineId: string; notice: DesktopLimit | null; action?: {label: string; onClick: () => void} | null}) {
	const storageKey = `omarchy-server:desktop-limit:${machineId}`
	const [dismissed, setDismissed] = useState(() => readDismissed(storageKey))
	useEffect(() => {
		setDismissed(readDismissed(storageKey))
	}, [storageKey])
	const rest = notice ? limitBannerRest(dismissed === notice.id, !!action) : 'none'
	if (!notice || rest === 'none') return null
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
			{rest === 'all' && <p>{notice.text}</p>}
			{action && (
				<button type="button" tabIndex={-1} onPointerDown={quiet} onClick={action.onClick}>
					{action.label}
				</button>
			)}
			{rest === 'all' && (
				<button type="button" tabIndex={-1} onPointerDown={quiet} onClick={dismiss}>
					Dismiss
				</button>
			)}
		</div>
	)
}
