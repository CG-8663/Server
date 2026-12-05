import {useEffect, useRef, type ReactNode} from 'react'

import {rovingKeyDown, rovingTabIndex, TAB_SELECTOR} from '../roving'
import {Sheet} from '../ui'

/** Phone uses a sheet. The desktop Machines window embeds the same page beside the list. */
export function MachineShell({bare, label, onClose, children}: {bare?: boolean; label: string; onClose: () => void; children: ReactNode}) {
	if (bare) return <div className="machine-page">{children}</div>
	return (
		<Sheet open onClose={onClose} label={label} tall>
			{children}
		</Sheet>
	)
}

export type MachineTab = {id: string; label: string; body: ReactNode}

/**
 * Lower sections of a machine. Selection is by click or Enter, not by moving focus:
 * opening a section fetches it, so arrowing through the row must not load every one.
 * The panel is not a tab stop. Tab moves from the selected tab to the first control inside.
 */
export function MachineTabs({label, tabs, tab, onTab, list = true}: {label: string; tabs: MachineTab[]; tab: string; onTab: (id: string) => void; list?: boolean}) {
	const listRef = useRef<HTMLDivElement>(null)
	const selected = tabs.some((item) => item.id === tab) ? tab : tabs[0]?.id
	const current = tabs.find((item) => item.id === selected)
	useEffect(() => {
		const el = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
		el?.scrollIntoView({block: 'nearest', inline: 'nearest', container: 'nearest'} as ScrollIntoViewOptions)
	}, [selected])
	if (!current) return null
	const panel = (
		<div role="tabpanel" aria-labelledby={list ? `mtab-${current.id}` : undefined} tabIndex={-1} className="machine-tab-panel">
			<div className="machine-tab-body">{current.body}</div>
		</div>
	)
	if (!list) return panel
	return (
		<div className="machine-tabs">
			<div
				ref={listRef}
				className="machine-tabs-list"
				role="tablist"
				aria-label={label}
				onKeyDown={(e) => rovingKeyDown(e, TAB_SELECTOR, 'horizontal')}
			>
				{tabs.map((item, index) => {
					const on = item.id === selected
					return (
						<button key={item.id} type="button" role="tab" id={`mtab-${item.id}`} aria-selected={on} tabIndex={rovingTabIndex(on, index, true)} onClick={() => onTab(item.id)}>
							{item.label}
						</button>
					)
				})}
			</div>
			{panel}
		</div>
	)
}
