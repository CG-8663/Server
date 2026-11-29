import {useEffect, useMemo, useState} from 'react'
import {useMutation, useQuery} from '@tanstack/react-query'

import {mutate, query} from '../api'
import {useSwarm} from '../swarm/Swarm'
import {isContainerAgent, isGuestAgent} from '../swarm/guestLink'
import {Sheet, useConfirm, useToast} from '../ui'
import {containerFleetId, SERVER_FLEET_ID} from './list'
import {canStartMove, initialMoveMode, moveDestinations, type MoveHost, type MovePreview} from './moveGuest'
import {usePins} from './PinButton'

type Common = {open: boolean; onClose: () => void; currentHostId: string; name: string}
type Props = Common & ({kind: 'vm'; id: string} | {kind: 'container'})

export function MoveGuestSheet(props: Props) {
	const swarm = useSwarm()
	const toast = useToast()
	const confirm = useConfirm()
	const pins = usePins()
	const [hostId, setHostId] = useState<string | null>(null)
	const [mode, setMode] = useState<'live' | 'offline'>('offline')
	const grant = props.kind === 'vm' ? 'vms' : 'containers'
	const destinations = useMemo(() => {
		const hosts: MoveHost[] = [{id: 'server', name: 'This server', grant: true}]
		for (const agent of swarm.data ?? []) {
			if (isGuestAgent(agent) || isContainerAgent(agent)) continue
			hosts.push({id: agent.id, name: agent.name, grant: !!(agent.allowed?.[grant] && agent.on?.[grant]), guest: false})
		}
		return moveDestinations(hosts, props.currentHostId || 'server')
	}, [swarm.data, props.currentHostId, grant])
	useEffect(() => {
		if (!props.open) return
		setHostId((current) => (current && destinations.some((h) => h.id === current) ? current : (destinations[0]?.id ?? null)))
	}, [props.open, destinations])
	const preview = useQuery({
		queryKey: ['movePreview', props.kind, props.kind === 'vm' ? props.id : props.name, hostId],
		enabled: props.open && !!hostId,
		queryFn: () => {
			if (!hostId) throw new Error('Choose a computer')
			if (props.kind === 'vm') return query<MovePreview>('machines.movePreview', {id: props.id, hostId, mode: 'offline'})
			return query<MovePreview>('containers.movePreview', {name: props.name, ...(props.currentHostId && props.currentHostId !== 'server' ? {hostId: props.currentHostId} : {}), toHostId: hostId, mode: 'offline'})
		},
	})
	useEffect(() => {
		if (!preview.data) return
		setMode(initialMoveMode(preview.data.live.ok))
	}, [preview.data])
	const move = useMutation({
		mutationFn: () => {
			if (!hostId) throw new Error('Choose a computer')
			if (props.kind === 'vm') return mutate('machines.move', {id: props.id, hostId, mode})
			return mutate('containers.move', {name: props.name, ...(props.currentHostId && props.currentHostId !== 'server' ? {hostId: props.currentHostId} : {}), toHostId: hostId, mode})
		},
		onSuccess: () => {
			if (props.kind === 'container' && hostId) {
				const fromHost = props.currentHostId || SERVER_FLEET_ID
				const computer = (id: string) => (id && id !== SERVER_FLEET_ID ? id : SERVER_FLEET_ID)
				pins.replace(
					{kind: 'machine', id: containerFleetId({name: props.name, hostId: fromHost}), computer: computer(fromHost)},
					{kind: 'machine', id: containerFleetId({name: props.name, hostId}), computer: computer(hostId)},
				)
			}
			toast(`${props.name} is moving`)
			props.onClose()
		},
		onError: (error: Error) => toast(error.message, true),
	})
	const data = preview.data ?? null
	const liveReason = data?.live.reason
	const warnings = mode === 'offline' ? (data?.offline.warnings ?? []) : []
	const ready = !!hostId && canStartMove(mode, data) && !move.isPending
	if (!props.open) return null
	return (
		<Sheet open onClose={props.onClose} label={`Move ${props.name}`} tall>
			<div style={{padding: '4px 16px 24px', display: 'grid', gap: 14}}>
				<p className="muted">Move {props.name} to another computer. It keeps its name. Live pauses it, copies it, and starts it there. Offline copies it while it is shut down.</p>
				<div style={{display: 'flex', flexWrap: 'wrap', gap: 8}}>
					{destinations.map((host) => (
						<button key={host.id} type="button" className={host.id === hostId ? 'btn small primary' : 'btn small'} aria-pressed={host.id === hostId} onClick={() => setHostId(host.id)}>
							{host.name}
						</button>
					))}
				</div>
				{destinations.length === 0 && <p className="muted">There’s no other computer that can run this.</p>}
				<div style={{display: 'flex', gap: 8}}>
					<button type="button" className={mode === 'live' ? 'btn small primary' : 'btn small'} disabled={!data?.live.ok} title={liveReason} aria-pressed={mode === 'live'} onClick={() => setMode('live')}>
						Live
					</button>
					<button type="button" className={mode === 'offline' ? 'btn small primary' : 'btn small'} aria-pressed={mode === 'offline'} onClick={() => setMode('offline')}>
						Offline
					</button>
				</div>
				{!data?.live.ok && liveReason && <p className="muted">{liveReason}</p>}
				{warnings.map((warning) => (
					<p key={warning} className="muted">{warning}</p>
				))}
				{preview.error && <p className="error" role="alert">{(preview.error as Error).message}</p>}
				<button type="button" className="btn primary block" disabled={!ready} onClick={async () => {
					const dest = destinations.find((h) => h.id === hostId)?.name || 'the other computer'
					const ok = await confirm({
						title: `Move ${props.name}?`,
						body: `${props.name} will run on ${dest}. It is removed from this computer once the copy there is ready.`,
						confirm: 'Move',
						danger: true,
						icon: 'share',
					})
					if (ok) move.mutate()
				}}>
					{move.isPending ? 'Moving…' : 'Move to…'}
				</button>
			</div>
		</Sheet>
	)
}
