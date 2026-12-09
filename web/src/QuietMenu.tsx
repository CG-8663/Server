import {useEffect, useRef, useState, type PointerEvent as ReactPointerEvent} from 'react'
import {Icon, type IconName} from './icons'

export type QuietChoice = {value: string; label: string}
export type QuietAction = {id: string; label: string; pressed?: boolean; onPick: () => void}

// One compact menu. The button does not take focus, and a tap closes the phone keyboard
// so the choices stay on screen.
export function QuietMenu({
	label,
	icon,
	value,
	options,
	onChange,
	actions,
}: {
	label: string
	icon?: IconName
	value?: string
	options?: QuietChoice[]
	onChange?: (value: string) => void
	actions?: QuietAction[]
}) {
	const [open, setOpen] = useState(false)
	const rootRef = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (!open) return
		const onDown = (e: PointerEvent) => {
			if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
		}
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return
			e.preventDefault()
			e.stopPropagation()
			setOpen(false)
		}
		window.addEventListener('pointerdown', onDown, true)
		window.addEventListener('keydown', onKey, true)
		return () => {
			window.removeEventListener('pointerdown', onDown, true)
			window.removeEventListener('keydown', onKey, true)
		}
	}, [open])
	const current = options?.find((option) => option.value === value)?.label
	const quiet = (e: ReactPointerEvent) => {
		e.preventDefault()
		window.dispatchEvent(new Event('omarchy:hide-typing'))
	}
	return (
		<div className={`quiet-menu${open ? ' open' : ''}`} ref={rootRef} onPointerDownCapture={quiet}>
			<button type="button" className="quiet-menu-btn" aria-haspopup="listbox" aria-expanded={open} aria-label={current ? `${label}, ${current}` : label} title={current || label} tabIndex={-1} onClick={() => setOpen((shown) => !shown)}>
				{icon ? <Icon name={icon} size={20} /> : <span>{current || label}</span>}
			</button>
			{open && (
				<ul className="quiet-menu-list" role="listbox" aria-label={label}>
					{options?.map((option) => (
						<li key={option.value} role="none">
							<button
								type="button"
								role="option"
								aria-selected={option.value === value}
								tabIndex={-1}
								onClick={() => {
									onChange?.(option.value)
									setOpen(false)
								}}
							>
								{option.label}
							</button>
						</li>
					))}
					{actions?.map((action) => (
						<li key={action.id} role="none">
							<button
								type="button"
								aria-pressed={action.pressed}
								tabIndex={-1}
								onClick={() => {
									action.onPick()
									setOpen(false)
								}}
							>
								{action.label}
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
