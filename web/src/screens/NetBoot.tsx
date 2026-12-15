// Network boot: computers on this network start from a menu of images this server lists, with no
// USB stick. omarchyd does the work (omarchyd/netboot.mjs); this page turns it on and off, picks the
// images, and says which computers may use it and what each one starts next.
import {useState, type CSSProperties} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'

import {mutate, query} from '../api'
import {Icon} from '../icons'
import {Field, Group, Row, Segmented, StatusPill, Switch, haptic, useConfirm, useToast, type StatusKind} from '../ui'

export type NetbootMachine = {mac: string; name: string; allowed: boolean; next: {pick: string; once: boolean} | null; lastBoot: {pick: string; at: number} | null; lastAsked: number | null}
export type NetbootStatus = {
	on: boolean
	running: boolean
	problem: null | {kind: 'ports' | 'busy' | 'download' | 'error'; message: string}
	addresses: string[]
	address: string | null
	chosenAddress: string | null
	catalog: {id: string; name: string; group: string; pcOnly: boolean}[]
	chosen: string[]
	defaultEntry: string
	timeoutSeconds: number
	timeouts: number[]
	who: 'chosen' | 'everyone'
	machines: NetbootMachine[]
	seen: {mac: string; arch: string; at: number}[]
	wake: boolean
}

const KEY = ['netboot.status']
const ARCH: Record<string, string> = {bios: 'Older PC (BIOS)', uefi: 'PC (UEFI)', arm64: 'ARM computer', other: 'Not supported here'}
const wait = (s: number) => (s === 0 ? 'Wait for a choice' : s < 60 ? `${s} seconds` : `${s / 60} minute${s === 60 ? '' : 's'}`)

function ago(at: number | null | undefined) {
	if (!at) return ''
	const s = Math.max(0, Math.round((Date.now() - at) / 1000))
	if (s < 90) return 'just now'
	if (s < 3600) return `${Math.round(s / 60)} min ago`
	if (s < 86400) return `${Math.round(s / 3600)} h ago`
	return new Date(at).toLocaleDateString()
}

export function useNetboot(enabled = true) {
	return useQuery({queryKey: KEY, queryFn: () => query<NetbootStatus>('netboot.status'), enabled, refetchInterval: 10_000})
}

/** One line for the row that opens this page. */
export function netbootSummary(s?: NetbootStatus) {
	if (!s) return ''
	if (!s.on) return 'Off'
	if (s.problem) return 'Needs attention'
	return s.running ? 'On' : 'Starting'
}

export function NetBootPage({onBack}: {onBack?: () => void}) {
	const qc = useQueryClient()
	const toast = useToast()
	const confirm = useConfirm()
	const status = useNetboot()
	const s = status.data
	const [mac, setMac] = useState('')
	const [editing, setEditing] = useState<string | null>(null)
	const [name, setName] = useState('')
	const act = useMutation({
		mutationFn: (a: {path: string; input?: unknown; done?: string}) => mutate<NetbootStatus | {ok: true}>(a.path, a.input),
		onSuccess: (data, a) => {
			if (data && 'catalog' in data) qc.setQueryData(KEY, data)
			if (a.done) toast(a.done)
		},
		onError: (e: Error) => toast(e.message, true),
	})
	const run = (path: string, input?: unknown, done?: string) => act.mutateAsync({path, input, done}).catch(() => null)

	const turnOn = async (allowPorts = false) => {
		const r = (await run('netboot.turnOn', {allowPorts})) as NetbootStatus | null
		if (r?.running) toast('Network boot is on')
		if (r?.problem?.kind === 'ports' && !allowPorts) {
			const ok = await confirm({
				title: 'Allow system ports?',
				body: 'Network boot answers on ports 67 (DHCP) and 69 (TFTP). Programs running as you can’t use ports below 1024 yet. Allowing it lets programs running as you use ports from 67 up, for the whole server, and it stays that way after you turn network boot off. Your router keeps handing out addresses: this server only answers computers asking to start from the network.',
				confirm: 'Allow',
				icon: 'network',
			})
			if (ok) await turnOn(true)
		}
	}
	const turnOff = () => run('netboot.turnOff', undefined, 'Network boot is off')
	const toggleImage = (id: string) => {
		if (!s) return
		haptic(5)
		const chosen = s.chosen.includes(id) ? s.chosen.filter((x) => x !== id) : [...s.chosen, id]
		run('netboot.settings', {chosen})
	}
	const addMachine = async () => {
		const r = await run('netboot.setMachine', {mac}, 'Computer added')
		if (r) setMac('')
	}
	const forget = async (m: NetbootMachine) => {
		const ok = await confirm({title: `Remove ${m.name || m.mac}?`, body: 'It stops being answered when it asks to start from the network, unless any computer may.', confirm: 'Remove', danger: true})
		if (ok) run('netboot.forgetMachine', {mac: m.mac}, 'Removed')
	}
	const startNext = async (m: NetbootMachine, pick: string) => {
		if (pick === '') return run('netboot.setMachine', {mac: m.mac, next: null}, 'It gets the menu again')
		return run('netboot.setMachine', {mac: m.mac, next: {pick, once: true}}, 'Set for its next start')
	}
	const wake = (m: NetbootMachine) => run('netboot.wake', {mac: m.mac}, 'Wake packet sent')
	const imageName = (id: string) => (id === 'local' ? 'Its own disk' : id === 'everything' ? 'Everything on netboot.xyz' : (s?.catalog.find((c) => c.id === id)?.name ?? id))

	const pill: {kind: StatusKind; label: string} | null = !s ? null : !s.on ? {kind: 'stopped', label: 'Off'} : s.problem ? {kind: 'error', label: 'Needs attention'} : s.running ? {kind: 'running', label: 'On'} : {kind: 'busy', label: 'Starting'}
	const groups = s ? [...new Set(s.catalog.map((c) => c.group))] : []
	const busy = act.isPending

	return (
		<div className="stagger netboot-page">
			<div className="page-head" style={{margin: '6px 0 14px'}}>
				{onBack && (
					<button className="round-btn" aria-label="Back" onClick={onBack}>
						<Icon name="back" size={20} />
					</button>
				)}
				<h1 className="title">Network boot</h1>
			</div>
			<p className="muted" style={{margin: '0 6px 14px'}}>
				Computers on your network can start from a menu of images on this server instead of a USB stick: install Linux, try one live, or run a disk tool. Your router keeps handing out addresses; this server only answers computers asking to start from the network. Each image downloads from its own project when you pick it, so the computer needs internet access.
			</p>

			{status.isError && (
				<div className="glass row static" role="alert">
					<Icon name="alert" size={20} /> <span>{(status.error as Error).message}</span>
				</div>
			)}
			{!s && status.isLoading && (
				<div className="glass row static">
					<span className="spinner" />
				</div>
			)}

			{s && (
				<>
					<Group title="Network boot" footer={s.running ? `Answering as ${s.chosenAddress ?? s.addresses.join(', ')}.` : undefined}>
						<Row
							icon="network"
							color="var(--accent)"
							label="Network boot"
							sub={pill ? <StatusPill kind={pill.kind} label={pill.label} /> : undefined}
							trailing={busy && !s.on ? <span className="spinner" /> : <Switch on={s.on} label="Network boot" disabled={busy} onChange={(v) => (v ? turnOn() : turnOff())} />}
						/>
						{s.on && s.problem && (
							<div className="row static update-error" role="alert">
								<span className="row-ico" style={{'--c': 'var(--red)'} as CSSProperties}>
									<Icon name="alert" size={19} />
								</span>
								<span className="main">
									<b style={{fontWeight: 600}}>{s.problem.kind === 'download' ? 'The start programs didn’t download' : 'Not answering yet'}</b>
									<span>{s.problem.message}</span>
								</span>
								<button className="btn small" disabled={busy} onClick={() => turnOn(false)}>
									{s.problem.kind === 'ports' ? 'Allow' : 'Try again'}
								</button>
							</div>
						)}
						{s.addresses.length > 1 && (
							<div className="row static" style={{justifyContent: 'space-between', gap: 12}}>
								<span className="main">
									<b style={{fontWeight: 550}}>Answer on</b>
									<span>This server is on more than one network</span>
								</span>
								<select aria-label="Answer on" disabled={busy} value={s.chosenAddress ?? ''} onChange={(e) => run('netboot.settings', {address: e.target.value || null})} style={{maxWidth: 190}}>
									<option value="">Every network</option>
									{s.addresses.map((a) => (
										<option key={a} value={a}>
											{a}
										</option>
									))}
								</select>
							</div>
						)}
					</Group>

					{groups.map((g) => (
						<Group key={g} title={g === 'Desktops' ? 'Images on the menu' : g} footer={g === groups[groups.length - 1] ? '“Everything on netboot.xyz” is always at the bottom of the menu, with hundreds more. Images marked PC start on 64-bit PCs only.' : undefined}>
							{s.catalog
								.filter((c) => c.group === g)
								.map((c) => (
									<button type="button" key={c.id} className="row" style={{minHeight: 50}} role="checkbox" aria-checked={s.chosen.includes(c.id)} disabled={busy} onClick={() => toggleImage(c.id)}>
										<span className="row-ico" style={{'--c': s.chosen.includes(c.id) ? 'var(--accent)' : '#8e8e93'} as CSSProperties}>
											<Icon name={s.chosen.includes(c.id) ? 'checked' : 'unchecked'} size={18} />
										</span>
										<span className="main">
											<b style={{fontWeight: 550}}>{c.name}</b>
										</span>
										{c.pcOnly && <span className="trail muted">PC</span>}
									</button>
								))}
						</Group>
					))}

					<Group title="When nobody picks" footer="A computer that always starts from the network first carries on after this wait, so keep it on its own disk unless you mean it.">
						<div className="row static" style={{justifyContent: 'space-between', gap: 12}}>
							<span className="main">
								<b style={{fontWeight: 550}}>Start</b>
							</span>
							<select aria-label="Start when nobody picks" disabled={busy} value={s.defaultEntry} onChange={(e) => run('netboot.settings', {defaultEntry: e.target.value})} style={{maxWidth: 210}}>
								<option value="local">Its own disk</option>
								{s.catalog
									.filter((c) => s.chosen.includes(c.id))
									.map((c) => (
										<option key={c.id} value={c.id}>
											{c.name}
										</option>
									))}
							</select>
						</div>
						<div className="row static" style={{justifyContent: 'space-between', gap: 12}}>
							<span className="main">
								<b style={{fontWeight: 550}}>After</b>
							</span>
							<select aria-label="Wait before starting" disabled={busy} value={s.timeoutSeconds} onChange={(e) => run('netboot.settings', {timeoutSeconds: Number(e.target.value)})} style={{maxWidth: 210}}>
								{s.timeouts.map((t) => (
									<option key={t} value={t}>
										{wait(t)}
									</option>
								))}
							</select>
						</div>
					</Group>

					<Group
						title="Computers"
						footer={
							s.who === 'everyone'
								? 'Any computer that asks to start from the network gets the menu. Computers you turned off here still don’t.'
								: 'Only the computers listed here get the menu. A computer that asks shows up below, ready to add.'
						}
					>
						<div className="row static">
							<Segmented
								label="Which computers can start from the network"
								value={s.who}
								options={[
									{id: 'chosen', label: 'Only these'},
									{id: 'everyone', label: 'Any computer'},
								]}
								onChange={(who) => run('netboot.settings', {who})}
							/>
						</div>
						{s.machines.map((m) => (
							<div key={m.mac} className="row static" style={{flexWrap: 'wrap', gap: 10, minHeight: 64}}>
								<span className="row-ico" style={{'--c': m.allowed ? 'var(--accent)' : '#8e8e93'} as CSSProperties}>
									<Icon name="machine" size={19} />
								</span>
								<span className="main" style={{minWidth: 150}}>
									{editing === m.mac ? (
										<Field
											label="Name"
											labelHidden
											value={name}
											maxLength={40}
											autoFocus
											onChange={(e) => setName(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === 'Enter') (run('netboot.setMachine', {mac: m.mac, name}), setEditing(null))
												if (e.key === 'Escape') setEditing(null)
											}}
											onBlur={() => (run('netboot.setMachine', {mac: m.mac, name}), setEditing(null))}
										/>
									) : (
										<button type="button" className="link-btn" style={{textAlign: 'left'}} onClick={() => (setEditing(m.mac), setName(m.name))}>
											<b style={{fontWeight: 550}}>{m.name || 'Name this computer'}</b>
										</button>
									)}
									<span className="mono">{m.mac}</span>
									<span>
										{m.next ? `Next start: ${imageName(m.next.pick)}` : m.lastBoot ? `Last started ${imageName(m.lastBoot.pick)} ${ago(m.lastBoot.at)}` : m.lastAsked ? `Asked ${ago(m.lastAsked)}` : 'Gets the menu'}
									</span>
								</span>
								<select aria-label={`What ${m.name || m.mac} starts next`} disabled={busy || !m.allowed} value={m.next?.pick ?? ''} onChange={(e) => startNext(m, e.target.value)} style={{maxWidth: 170}}>
									<option value="">The menu</option>
									<option value="local">Its own disk</option>
									{s.catalog
										.filter((c) => s.chosen.includes(c.id))
										.map((c) => (
											<option key={c.id} value={c.id}>
												{c.name}
											</option>
										))}
									<option value="everything">Everything on netboot.xyz</option>
								</select>
								{s.wake && (
									<button className="btn small" disabled={busy} onClick={() => wake(m)} title="Send a wake packet. It has to be set to wake from the network.">
										<Icon name="power" size={15} /> Wake
									</button>
								)}
								<Switch on={m.allowed} label={`Let ${m.name || m.mac} start from the network`} disabled={busy} onChange={(v) => run('netboot.setMachine', {mac: m.mac, allowed: v})} />
								<button className="round-btn" aria-label={`Remove ${m.name || m.mac}`} disabled={busy} onClick={() => forget(m)}>
									<Icon name="trash" size={16} />
								</button>
							</div>
						))}
						<div className="row static" style={{gap: 10}}>
							<Field label="Network card address" labelHidden placeholder="aa:bb:cc:dd:ee:ff" value={mac} onChange={(e) => setMac(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && mac.trim() && addMachine()} wrapperClassName="grow" autoComplete="off" spellCheck={false} />
							<button className="btn small" disabled={busy || !mac.trim()} onClick={addMachine}>
								Add
							</button>
						</div>
					</Group>

					{s.seen.length > 0 && (
						<Group title="Asked to start from the network" footer={s.who === 'chosen' ? 'These weren’t answered. Add one to give it the menu.' : 'Add one to name it or choose what it starts next.'}>
							{s.seen.map((x) => (
								<Row
									key={x.mac}
									icon="machine"
									color="#8e8e93"
									label={x.mac}
									sub={`${ARCH[x.arch] ?? x.arch} · ${ago(x.at)}`}
									trailing={
										<button className="btn small" disabled={busy || x.arch === 'other'} onClick={() => run('netboot.setMachine', {mac: x.mac}, 'Computer added')}>
											Add
										</button>
									}
								/>
							))}
						</Group>
					)}

					<Group title="On the computer">
						<div className="row static" style={{display: 'block', paddingBlock: 12}}>
							<ul className="muted" style={{margin: 0, paddingLeft: 18, lineHeight: 1.5}}>
								<li>Choose network or PXE boot once from its boot menu (often F12, F11 or Esc while it starts), or put it first in the firmware settings.</li>
								<li>Secure Boot can stay on to reach the menu. Most images aren’t signed for it, so turn it off on that computer if one won’t start.</li>
								<li>It has to be on the same network as this server, with a cable or a network adapter its firmware can use.</li>
							</ul>
						</div>
					</Group>
				</>
			)}
		</div>
	)
}
