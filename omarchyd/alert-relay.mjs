// Alerts out: sends the warnings this server already raises (a computer offline, a disk nearly
// full, a machine running hot, a restart or security updates waiting) to one place the owner
// chooses, so they hear about them without the app open.
//
// Two kinds of destination:
//   ntfy     POST plain text to an ntfy topic URL (ntfy.sh or your own ntfy server)
//   webhook  POST JSON to any URL
//
// What it will not do:
//   - send anything until the owner sets a destination (off by default)
//   - follow a redirect, or send to http:// unless the host is a private or loopback address
//   - send the same alert twice while it lasts, or more than one message a minute
//   - show the destination to anyone but the owner (it can hold a secret topic or token)
import {lookup} from 'node:dns/promises'
import net from 'node:net'
import {join} from 'node:path'

import {readJsonState, writeAtomic} from './atomic.mjs'
import {RpcError} from './rpc.mjs'
import {privateAddress} from './tls.mjs'

const KINDS = ['ntfy', 'webhook']
const LEVELS = ['info', 'warning', 'critical']
const MAX_URL = 500
const MAX_ALERTS = 20
const SEND_TIMEOUT_MS = 10_000
const MIN_GAP_MS = 60_000
const OFF = {kind: null, url: '', level: 'warning', resolved: false}

const clean = (text, max = 200) => String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const loopback = (ip) => ip === '::1' || /^127\./.test(ip)
const validState = (v) => !!v && typeof v === 'object' && (v.settings == null || typeof v.settings === 'object') && (v.sent == null || Array.isArray(v.sent))

/** The destination as the owner typed it, checked. Throws a message the owner can act on. */
export function parseDestination(kind, raw) {
	if (!KINDS.includes(kind)) throw new RpcError('BAD_REQUEST', 'Choose ntfy or a webhook')
	const text = String(raw ?? '').trim()
	if (!text || text.length > MAX_URL) throw new RpcError('BAD_REQUEST', 'Enter the address to send alerts to')
	let url
	try {
		url = new URL(text)
	} catch {
		throw new RpcError('BAD_REQUEST', 'That isn’t a web address. It starts with https://')
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new RpcError('BAD_REQUEST', 'The address starts with https://')
	if (url.username || url.password) throw new RpcError('BAD_REQUEST', 'Leave the sign-in out of the address')
	if (kind === 'ntfy' && !/^\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname)) throw new RpcError('BAD_REQUEST', 'An ntfy address ends with the topic, like https://ntfy.sh/my-topic')
	return url
}

/** http:// is allowed only to this network or this machine, where there is no certificate to check. */
async function checkReach(url, resolve) {
	if (url.protocol === 'https:') return
	const host = url.hostname.replace(/^\[|\]$/g, '')
	const ips = net.isIP(host) ? [host] : (await resolve(host).catch(() => [])).map((a) => a.address)
	if (!ips.length || !ips.every((ip) => privateAddress(ip) || loopback(ip))) throw new RpcError('BAD_REQUEST', 'Use https:// for an address outside your home network')
}

const NTFY_PRIORITY = {info: '2', warning: '4', critical: '5'}
const worst = (alerts) => LEVELS[Math.max(0, ...alerts.map((a) => LEVELS.indexOf(a.severity)))]

/** One HTTP request for a batch of alerts. `cleared` are alerts that have gone away. */
export function buildRequest(kind, url, {server, alerts, cleared = []}) {
	const lines = [...alerts.map((a) => clean(a.message)), ...cleared.map((a) => `Cleared: ${clean(a.message)}`)]
	if (kind === 'ntfy') {
		const level = alerts.length ? worst(alerts) : 'info'
		return {
			url: url.href,
			method: 'POST',
			headers: {'content-type': 'text/plain; charset=utf-8', title: clean(`${server}: ${lines.length === 1 ? 'one alert' : `${lines.length} alerts`}`, 120).replace(/[^\x20-\x7e]/g, '?'), priority: NTFY_PRIORITY[level], tags: alerts.length ? 'warning' : 'white_check_mark'},
			body: lines.join('\n'),
		}
	}
	const row = (a, state) => ({id: clean(a.id, 120), kind: clean(a.kind, 40), severity: LEVELS.includes(a.severity) ? a.severity : 'info', machine: clean(a.name, 80), message: clean(a.message), state})
	return {url: url.href, method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({source: 'my-own-data-center', server: clean(server, 80), alerts: [...alerts.map((a) => row(a, 'raised')), ...cleared.map((a) => row(a, 'cleared'))]})}
}

export function createAlertRelay({dataDir, alerts, serverName = () => 'Server', fetchImpl = fetch, resolve = (host) => lookup(host, {all: true}), now = Date.now, log = (m) => console.error(m)}) {
	const file = join(dataDir, 'alert-relay.json')
	let state = null
	let lastSend = -Infinity
	let busy = null
	let damaged = false

	async function load() {
		if (state) return state
		const read = await readJsonState(file, {validate: validState, label: 'alerts out'})
		// A damaged file is left as it is: alerts stay off and nothing is written over it.
		damaged = read.damaged
		const saved = read.value ?? {}
		state = {settings: {...OFF, ...(saved.settings ?? {})}, sent: Array.isArray(saved.sent) ? saved.sent.filter((a) => a && typeof a.id === 'string').slice(0, 200) : []}
		return state
	}
	const save = () => {
		if (damaged) throw new RpcError('CONFLICT', 'The alerts settings file is damaged and was left unchanged.')
		return writeAtomic(file, JSON.stringify(state, null, '\t'))
	}
	const wanted = (a, level) => LEVELS.indexOf(a.severity) >= LEVELS.indexOf(level)

	async function post(req) {
		const res = await fetchImpl(req.url, {method: req.method, headers: req.headers, body: req.body, redirect: 'manual', signal: AbortSignal.timeout(SEND_TIMEOUT_MS)})
		// A redirect is refused, not followed: the owner chose this address and no other.
		if (res.status >= 300) throw new Error(res.status < 400 ? 'The address sent us somewhere else, so nothing was sent' : `The address answered ${res.status}`)
	}

	/** Looks at the alerts now, and sends what is new (and what has cleared, when asked for). */
	async function check() {
		if (busy) return busy
		busy = (async () => {
			const s = await load()
			const {kind, url: raw, level, resolved} = s.settings
			if (!kind || !raw) return {sent: 0, reason: 'off'}
			const current = (await alerts()).filter((a) => wanted(a, level)).slice(0, MAX_ALERTS)
			const known = new Set(s.sent.map((a) => a.id))
			const live = new Set(current.map((a) => a.id))
			const raised = current.filter((a) => !known.has(a.id))
			const cleared = s.sent.filter((a) => !live.has(a.id))
			if (!raised.length && !(resolved && cleared.length)) {
				// Alerts that cleared are forgotten even when the owner didn't ask to hear about it.
				if (cleared.length) (s.sent = s.sent.filter((a) => live.has(a.id))), await save()
				return {sent: 0, reason: 'nothing new'}
			}
			if (now() - lastSend < MIN_GAP_MS) return {sent: 0, reason: 'waiting'}
			const url = parseDestination(kind, raw)
			await checkReach(url, resolve)
			await post(buildRequest(kind, url, {server: serverName(), alerts: raised, cleared: resolved ? cleared : []}))
			lastSend = now()
			s.sent = [...s.sent.filter((a) => live.has(a.id)), ...raised.map((a) => ({id: a.id, message: clean(a.message), severity: a.severity, kind: a.kind, name: a.name}))]
			await save()
			return {sent: raised.length + (resolved ? cleared.length : 0)}
		})().finally(() => (busy = null))
		return busy
	}

	let timer = null
	const procedures = {
		// The destination can hold a secret topic or token, so only its host is shown back.
		'alertsOut.get': {
			kind: 'query',
			run: async () => {
				const {kind, url, level, resolved} = (await load()).settings
				let host = ''
				try {
					host = url ? new URL(url).host : ''
				} catch {}
				return {kind, host, level, resolved, on: !!(kind && url)}
			},
		},
		'alertsOut.set': {
			kind: 'mutation',
			run: async (input = {}) => {
				const s = await load()
				if (input.kind == null) {
					s.settings = {...OFF}
					s.sent = []
				} else {
					const url = parseDestination(input.kind, input.url)
					await checkReach(url, resolve)
					s.settings = {kind: input.kind, url: url.href, level: LEVELS.includes(input.level) ? input.level : 'warning', resolved: !!input.resolved}
				}
				await save()
				return true
			},
		},
		// Sends one message now, so the owner sees it arrive before relying on it.
		'alertsOut.test': {
			kind: 'mutation',
			run: async () => {
				const {kind, url: raw} = (await load()).settings
				if (!kind || !raw) throw new RpcError('BAD_REQUEST', 'Choose where alerts go first')
				const url = parseDestination(kind, raw)
				await checkReach(url, resolve)
				try {
					await post(buildRequest(kind, url, {server: serverName(), alerts: [{id: 'test', kind: 'test', severity: 'info', name: serverName(), message: `Test from ${serverName()}. Alerts will arrive here.`}]}))
				} catch (error) {
					throw new RpcError('BAD_GATEWAY', `Couldn’t send it: ${clean(error?.message ?? error, 160)}`)
				}
				return true
			},
		},
	}
	return {
		procedures,
		check,
		start(everyMs = 60_000) {
			timer ??= setInterval(() => check().catch((error) => log(`[omarchyd] alerts out: ${clean(error?.message ?? error)}`)), everyMs)
			timer.unref?.()
		},
		stop() {
			clearInterval(timer)
			timer = null
		},
	}
}
