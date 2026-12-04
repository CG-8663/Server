import {useEffect, useMemo, useState} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'

import {mutate, query, type UserApp} from '../api'
import {useBootstrap, useMachines} from '../data'
import {connectorTaskUrl, serverRuntimeTaskUrl} from '../containers/setupTask'
import {isContainerAgent} from '../swarm/guestLink'
import {ConnectorTask} from '../swarm/ConnectorTask'
import {useSwarm} from '../swarm/Swarm'
import {Sheet, useConfirm, useToast} from '../ui'
import {computerInstallInput, guestInstallInput, installTargets} from './installTargets'
import type {MovePreview} from './moveGuest'

// An App Store app moves while it is stopped. There is no live mode: its containers
// come up on the computer that receives the copy, and the old copy is removed after that.
export function MoveAppSheet({app, onClose}: {app: UserApp; onClose: () => void}) {
	const swarm = useSwarm()
	const machines = useMachines()
	const boot = useBootstrap()
	const toast = useToast()
	const confirm = useConfirm()
	const qc = useQueryClient()
	const [hostId, setHostId] = useState<string | null>(null)
	const name = app.name ?? app.id
	const fromHostId = app.computerId || 'server'
	const destinations = useMemo(() => {
		const agents = swarm.data ?? []
		const targets = installTargets({
			serverName: boot.server?.device || 'This server',
			computers: agents.filter((agent) => !agent.guestOf && !isContainerAgent(agent)).map(computerInstallInput),
			guests: (machines.data ?? []).map((machine) => guestInstallInput({id: machine.id, name: machine.name, state: machine.state, connector: agents.some((agent) => agent.guestOf === machine.id && agent.online)})),
		})
		return targets.filter((target) => {
			if (target.id === 'server') return fromHostId !== 'server'
			if (fromHostId === target.id) return false
			// A virtual machine’s install id is the machine. The app records the connector’s id.
			return !agents.some((agent) => agent.id === fromHostId && agent.guestOf === target.id)
		})
	}, [swarm.data, machines.data, boot.server?.device, fromHostId])
	useEffect(() => {
		setHostId((current) => (current && destinations.some((host) => host.id === current) ? current : (destinations[0]?.id ?? null)))
	}, [destinations])
	const preview = useQuery({
		queryKey: ['apps.movePreview', app.id, fromHostId, hostId],
		enabled: !!hostId,
		queryFn: () => query<MovePreview>('apps.movePreview', {appId: app.id, fromHostId, toHostId: hostId}),
	})
	const move = useMutation({
		mutationFn: () => {
			if (!hostId) throw new Error('Choose a computer')
			return mutate('apps.move', {appId: app.id, fromHostId, toHostId: hostId})
		},
		onSuccess: () => {
			toast(`${name} moved`)
			qc.invalidateQueries({queryKey: ['apps.list']})
			onClose()
		},
		onError: (error: Error) => toast(error.message, true),
	})
	const data = preview.data ?? null
	const warnings = data?.offline.warnings ?? []
	const setup = data?.setup ?? null
	const setupParts = (setup?.missing ?? []).map((id) => (id === 'podman' ? 'Podman' : id === 'compose' ? 'Compose' : '')).filter(Boolean)
	const setupLabel = setupParts.length < 2 ? (setupParts[0] ?? 'Podman') : `${setupParts[0]} and ${setupParts[1]}`
	const ready = !!hostId && !!data?.offline.ok && !move.isPending && !preview.isFetching
	return (
		<Sheet open onClose={onClose} label={`Move ${name}`} tall>
			<div style={{padding: '4px 16px 24px', display: 'grid', gap: 14}}>
				<p className="muted sheet-drag">Move {name} to another computer. It stops, its data is copied, and it starts there. The old copy is removed once the new one is running. You can leave this screen. Transfers shows how far along it is.</p>
				<div style={{display: 'flex', flexWrap: 'wrap', gap: 8}}>
					{destinations.map((host) => (
						<button key={host.id} type="button" className={host.id === hostId ? 'btn small primary' : 'btn small'} aria-pressed={host.id === hostId} onClick={() => setHostId(host.id)}>
							{host.name}
						</button>
					))}
				</div>
				{destinations.length === 0 && <p className="muted">There’s no other computer that can run this.</p>}
				{warnings.map((warning) => (
					<p key={warning} className="muted">{warning}</p>
				))}
				{preview.error && <p className="error" role="alert">{(preview.error as Error).message}</p>}
				{setup && (setup.kind === 'connector' || setup.kind === 'runtime') && (
					<ConnectorTask
						name={setup.name}
						url={setup.hostId === 'server' ? serverRuntimeTaskUrl() : connectorTaskUrl(setup.hostId, setup.kind === 'connector' ? 'connector' : 'app-runtime')}
						intro={setup.kind === 'connector'
							? `${setup.name} needs a connector update before an app can move there. When it asks, type your password here. It goes only to that command, and it is not saved. Then move again.`
							: `${setup.name} needs ${setupLabel} before ${name} can move there. It installs them. When it asks, type your password here. It goes only to that command, and it is not saved. Then move again.`}
						action={setup.kind === 'connector' ? 'Update connector' : `Install ${setupLabel}`}
						runningLabel={setup.kind === 'connector' ? 'Updating' : 'Installing'}
						icon={setup.kind === 'connector' ? 'update' : 'server'}
						stale={`Update the connector on ${setup.name}, then try again.`}
						onDone={() => {void preview.refetch()}}
					/>
				)}
				<button type="button" className="btn primary block" disabled={!ready} onClick={async () => {
					const dest = destinations.find((host) => host.id === hostId)?.name || 'the other computer'
					const ok = await confirm({
						title: `Move ${name}?`,
						body: `${name} will stop, then run on ${dest}. The old copy is removed once the new one is ready.`,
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
