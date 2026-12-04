// The Terminal screen's tabs, like a web browser's: + opens a new shell, × closes one, and a tab you
// leave keeps its shell running (and what's on it), so coming back picks up where it was.
// Each tab is its own shell on this server (the first is the one the Terminal always had).
import {useEffect, useRef, useState, type ComponentProps} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {mutate, query} from './api'
import {Icon} from './icons'
import {TerminalScreen} from './Terminal'
import {haptic, useConfirm, useToast} from './ui'

const MAIN = 'main'
const MAX_TABS = 10
const KEY = 'modc.terminal.tab'

/** Tab names in order: the first is 'main', the rest by number. A new tab is the next number. */
export function nextTabName(tabs: string[]) {
	const used = tabs.map((t) => (t === MAIN ? 1 : Number(t))).filter((n) => Number.isInteger(n))
	return String(Math.max(1, ...used) + 1)
}
export function sortTabs(tabs: string[]) {
	return [...new Set([MAIN, ...tabs])].sort((a, b) => (a === MAIN ? -1 : b === MAIN ? 1 : a.localeCompare(b, undefined, {numeric: true})))
}

export function TerminalTabs(props: Omit<ComponentProps<typeof TerminalScreen>, 'session' | 'tabs'>) {
	const qc = useQueryClient()
	const toast = useToast()
	const confirm = useConfirm()
	const listed = useQuery({queryKey: ['terminal.tabs'], queryFn: () => query<{tabs: string[]}>('terminal.tabs')})
	// Tabs opened here before the server lists them (a new tab's shell starts when it connects).
	const [opened, setOpened] = useState<string[]>([])
	const [closed, setClosed] = useState<string[]>([])
	const open = sortTabs([...(listed.data?.tabs ?? []), ...opened]).filter((t) => !closed.includes(t))
	// Closing the last other tab after the first one was closed leaves a fresh first tab.
	const tabs = open.length ? open : [MAIN]
	const [active, setActive] = useState<string>(() => {
		try {
			return localStorage.getItem(KEY) || MAIN
		} catch {
			return MAIN
		}
	})
	const current = tabs.includes(active) ? active : MAIN
	useEffect(() => {
		try {
			localStorage.setItem(KEY, current)
		} catch {
			// private browsing: the first tab next time
		}
	}, [current])
	const strip = useRef<HTMLDivElement>(null)
	useEffect(() => {
		strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({block: 'nearest', inline: 'nearest'})
	}, [current])

	const close = useMutation({
		mutationFn: (tab: string) => mutate<{tabs: string[]}>('terminal.closeTab', {tab}),
		onSuccess: (r, tab) => {
			qc.setQueryData(['terminal.tabs'], r)
			setOpened((o) => o.filter((t) => t !== tab))
		},
		onError: (e, tab) => {
			setClosed((c) => c.filter((t) => t !== tab))
			toast((e as Error).message, true)
		},
	})
	const add = () => {
		if (tabs.length >= MAX_TABS) return toast(`Up to ${MAX_TABS} terminal tabs`, true)
		haptic(6)
		const name = nextTabName(tabs)
		setOpened((o) => [...o, name])
		setClosed((c) => c.filter((t) => t !== name))
		setActive(name)
	}
	const remove = async (tab: string) => {
		haptic(6)
		const ok = await confirm({
			title: `Close ${label(tab, tabs)}?`,
			body: 'Its shell ends, along with anything still running in it. The other tabs keep running.',
			confirm: 'Close tab',
			icon: 'close',
		})
		if (!ok) return
		const i = tabs.indexOf(tab)
		if (tab === current) setActive(tabs[i + 1] ?? tabs[i - 1] ?? MAIN)
		setClosed((c) => [...c, tab])
		close.mutate(tab)
	}

	const bar = (
		<div className="term-tabs" role="tablist" aria-label="Terminal tabs" ref={strip}>
			{tabs.map((t) => (
				<div key={t} className={`term-tab${t === current ? ' on' : ''}`}>
					<button type="button" role="tab" aria-selected={t === current} className="term-tab-name" onClick={() => (haptic(4), setActive(t))}>
						<Icon name="terminal" size={14} />
						{label(t, tabs)}
					</button>
					{tabs.length > 1 && (
						<button type="button" className="term-tab-x" aria-label={`Close ${label(t, tabs)}`} title="Close tab" onClick={() => void remove(t)} disabled={close.isPending}>
							<Icon name="close" size={13} />
						</button>
					)}
				</div>
			))}
			<button type="button" className="term-tab-add" aria-label="New tab" title="New tab" onClick={add}>
				<Icon name="plus" size={16} />
			</button>
		</div>
	)
	// The command to have ready goes to the tab that was open first, once.
	const input = useRef(props.input)
	const first = useRef(current)
	return <TerminalScreen {...props} input={current === first.current ? input.current : undefined} session={current === MAIN ? undefined : current} tabs={bar} />
}

/** "Terminal 1", "Terminal 2"… by position, like a browser's tabs. */
function label(tab: string, tabs: string[]) {
	return `Terminal ${tabs.indexOf(tab) + 1}`
}
