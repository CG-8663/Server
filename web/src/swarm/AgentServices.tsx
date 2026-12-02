import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {useState, type CSSProperties} from 'react'

import {mutate, query} from '../api'
import {FilterBar} from '../FilterBar'
import {MoreMenu, type MoreItem} from '../fleet/MoreMenu'
import {Icon} from '../icons'
import {Row, Sheet, SheetHeader, StatusPill, useToast} from '../ui'
import {nextServiceFilter, serviceSlots, visibleServices, type ServiceFact, type ServiceFilter} from './serviceFilter'

export type SectionChrome = 'sheet' | 'page' | 'bare'

type ServiceUnit = {name: string; scope: 'user' | 'system'; load: string; active: string; sub: string; description: string}
type ContainerItem = {id: string; name: string; image: string; state: string; status: string; engine: string}
type ServicesPayload = {systemd: ServiceUnit[]; systemFailed: ServiceUnit[]; containers: ContainerItem[]; engine: string}
type ServiceAction = 'start' | 'stop' | 'restart'
type ServiceRow = ServiceFact &
	({id: string; scope: 'user'; unit: ServiceUnit} | {id: string; scope: 'system'; unit: ServiceUnit} | {id: string; scope: 'container'; item: ContainerItem})

function serviceRows(payload: ServicesPayload): ServiceRow[] {
	return [
		...payload.systemd.map((unit) => ({id: `user:${unit.name}`, scope: 'user' as const, name: unit.name, active: unit.active, sub: unit.sub, unit})),
		...payload.containers.map((item) => ({id: `container:${item.id || item.name}`, scope: 'container' as const, name: item.name, active: item.state, sub: item.state, item})),
		...payload.systemFailed.map((unit) => ({id: `system:${unit.name}`, scope: 'system' as const, name: unit.name, active: unit.active, sub: unit.sub, unit})),
	]
}

function emptyLabel(filter: ServiceFilter, payload: ServicesPayload, query: string): string {
	if (query.trim()) return 'No services match that name'
	if (filter === 'user') return 'No user services found'
	if (filter === 'container') return payload.engine ? `No ${payload.engine} containers found` : 'No container runtime installed'
	if (filter === 'running') return 'No running services'
	if (filter === 'stopped') return 'No stopped services'
	if (filter === 'failed') return 'No failed services'
	if (filter === 'dead') return 'No dead services'
	return 'No services found'
}

function serviceItems(running: boolean): MoreItem[] {
	return running
		? [
				{id: 'restart', label: 'Restart'},
				{id: 'stop', label: 'Stop'},
				{id: 'logs', label: 'Logs'},
			]
		: [
				{id: 'start', label: 'Start'},
				{id: 'logs', label: 'Logs'},
			]
}

export function AgentServices({id = '', name, onClose, chrome = 'sheet', api = 'swarm'}: {id?: string; name: string; onClose: () => void; chrome?: SectionChrome; api?: 'swarm' | 'server'}) {
	const a = {id, name}
	const here = api === 'server'
	const [filter, setFilter] = useState<ServiceFilter>('all')
	const [queryText, setQueryText] = useState('')
	const [logTarget, setLogTarget] = useState<{kind: 'user' | 'system' | 'container'; name: string} | null>(null)
	const qc = useQueryClient()
	const toast = useToast()
	const data = useQuery({
		queryKey: [here ? 'system.services.list' : 'swarm.services.list', a.id],
		queryFn: () => (here ? query<ServicesPayload>('system.services.list') : query<ServicesPayload>('swarm.services.list', {id: a.id})),
		refetchInterval: 8000,
	})
	const logs = useQuery({
		queryKey: [here ? 'system.services.logs' : 'swarm.services.logs', a.id, logTarget?.kind, logTarget?.name],
		queryFn: () =>
			here
				? query<{logs: string}>('system.services.logs', {kind: logTarget!.kind, name: logTarget!.name, lines: 200})
				: query<{logs: string}>('swarm.services.logs', {id: a.id, kind: logTarget!.kind, name: logTarget!.name, lines: 200}),
		enabled: !!logTarget,
	})
	const ctrl = useMutation({
		mutationFn: (p: {kind: 'user' | 'container'; name: string; action: 'start' | 'stop' | 'restart'}) =>
			here ? mutate('system.services.control', p) : mutate('swarm.services.control', {id: a.id, ...p}),
		onSuccess: (_r, p) => (toast(`${p.action} sent to ${p.name}`), qc.invalidateQueries({queryKey: [here ? 'system.services.list' : 'swarm.services.list', a.id]})),
		onError: (e) => toast((e as Error).message, true),
	})
	const payload = data.data
	const rows = payload ? serviceRows(payload) : []
	const shown = visibleServices(rows, filter, queryText)
	const run = (kind: 'user' | 'container', name: string, id: string) => {
		if (id === 'logs') {
			setLogTarget({kind, name})
			return
		}
		if (ctrl.isPending || (id !== 'start' && id !== 'stop' && id !== 'restart')) return
		const action: ServiceAction = id
		ctrl.mutate({kind, name, action})
	}
	const body = (
		<>
			{chrome !== 'bare' && <SheetHeader icon={<Icon name="server" size={30} />} title="Services & Containers" subtitle={`On ${a.name}`} onClose={onClose} />}
			<FilterBar
				query={queryText}
				onQuery={setQueryText}
				queryLabel="Find a service"
				placeholder="Name"
				slotsLabel="Which services"
				slots={serviceSlots(filter)}
				onSlot={(slot) => setFilter((current) => nextServiceFilter(current, slot))}
			/>
			{payload && shown.length !== rows.length && shown.length > 0 && <p className="subtitle">{shown.length} of {rows.length} shown</p>}
			{data.isLoading && <p className="muted">Loading…</p>}
			{data.error && <div className="error" role="alert">{(data.error as Error).message}</div>}
			{payload && (
				<div className="glass group" style={{'--inset': '62px'} as CSSProperties}>
					{shown.length === 0 && (
						<Row
							icon={queryText.trim() ? 'search' : filter === 'failed' || filter === 'dead' ? 'check' : 'server'}
							color={!queryText.trim() && (filter === 'failed' || filter === 'dead') ? '#2fbf71' : undefined}
							label={emptyLabel(filter, payload, queryText)}
						/>
					)}
					{shown.map((row) =>
						row.scope === 'container' ? (
							<Row
								key={row.id}
								icon="server"
								color={row.item.state === 'running' ? '#2fbf71' : '#8e8e93'}
								label={row.name}
								sub={`${row.item.image}${row.item.status ? ` · ${row.item.status}` : ''}`}
								trailing={
									<span style={{display: 'flex', gap: 6, alignItems: 'center'}}>
										<StatusPill kind={row.item.state === 'running' ? 'running' : 'stopped'} label={row.item.state === 'running' ? 'Running' : 'Stopped'} />
										<MoreMenu name={row.name} items={serviceItems(row.item.state === 'running')} onPick={(id) => run('container', row.name, id)} />
									</span>
								}
							/>
						) : row.scope === 'system' ? (
							<Row
								key={row.id}
								icon="alert"
								color="#ef5350"
								label={row.name}
								sub={row.unit.description || `${row.unit.active} (${row.unit.sub}) · read-only`}
								trailing={<MoreMenu name={row.name} items={[{id: 'logs', label: 'Logs'}]} onPick={() => setLogTarget({kind: 'system', name: row.name})} />}
							/>
						) : (
							<Row
								key={row.id}
								icon="server"
								color={row.unit.active === 'active' ? '#2fbf71' : row.unit.active === 'failed' ? '#ef5350' : '#8e8e93'}
								label={row.name}
								sub={row.unit.description || `${row.unit.active} (${row.unit.sub})`}
								trailing={
									<span style={{display: 'flex', gap: 6, alignItems: 'center'}}>
										<StatusPill kind={row.unit.active === 'active' ? 'running' : 'stopped'} label={row.unit.sub || row.unit.active} />
										<MoreMenu name={row.name} items={serviceItems(row.unit.active === 'active')} onPick={(id) => run('user', row.name, id)} />
									</span>
								}
							/>
						),
					)}
				</div>
			)}
			{logTarget && (
				<div className="glass" style={{marginTop: 14, padding: 12}}>
					<div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8}}>
						<b>Logs: {logTarget.name}</b>
						<button type="button" className="btn small" onClick={() => setLogTarget(null)}>
							Close
						</button>
					</div>
					<pre className="mono" style={{maxHeight: 260, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap', margin: 0}}>
						{logs.isLoading ? 'Loading logs…' : logs.error ? (logs.error as Error).message : (logs.data?.logs ?? 'No log lines.')}
					</pre>
				</div>
			)}
		</>
	)
	if (chrome !== 'sheet') return body
	return (
		<Sheet open onClose={onClose} label={`Services on ${a.name}`} tall>
			{body}
		</Sheet>
	)
}
