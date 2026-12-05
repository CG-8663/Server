// Download a file from a link into one of the server's folders, for ISOs (virtual machines) and
// container templates. Owner-only callers. The file is written as "<name>.part" and renamed when
// complete, so a half-finished download is never offered as an ISO or template.
// Each redirect is checked before it is requested. The socket is pinned to the addresses that
// check just allowed, so a name that flips to loopback between lookup and connect is not saved.

import {lookup} from 'node:dns/promises'
import {createWriteStream} from 'node:fs'
import {rename, rm, stat} from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import {BlockList, isIP} from 'node:net'
import {basename, join} from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'

import {RpcError} from './rpc.mjs'

// Loopback, the unspecified address, link-local (cloud metadata and fe80::/10), and IPv6
// unique-local (fc00::/7). BlockList matches an IPv4-mapped IPv6 address against the IPv4
// rules, including the hex form URLs are normalized to. Addresses on your LAN (RFC1918) stay
// allowed: a NAS sharing ISOs is a normal place to download from.
const blocked = new BlockList()
blocked.addSubnet('0.0.0.0', 8, 'ipv4')
blocked.addSubnet('127.0.0.0', 8, 'ipv4')
blocked.addSubnet('169.254.0.0', 16, 'ipv4')
blocked.addAddress('::', 'ipv6')
blocked.addAddress('::1', 'ipv6')
blocked.addSubnet('fe80::', 10, 'ipv6')
blocked.addSubnet('fc00::', 7, 'ipv6')

function blockedAddress(address) {
	const a = String(address ?? '').replace(/^\[|\]$/g, '')
	const family = isIP(a)
	if (family === 4) return blocked.check(a, 'ipv4')
	if (family === 6) return blocked.check(a, 'ipv6')
	return true
}

// Follow at most this many redirects. Each one is checked before it is requested.
const maxRedirects = 5
const redirectStatus = new Set([301, 302, 303, 307, 308])

// One lookup, then the same addresses are handed to the socket. A second lookup would be the
// rebinding window this check exists to close.
async function acceptedLink(raw, lookupImpl) {
	let url
	try {
		url = new URL(String(raw ?? '').trim())
	} catch {
		throw new RpcError('BAD_REQUEST', 'Paste a full link, starting with https://')
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new RpcError('BAD_REQUEST', 'Use an https:// or http:// link')
	if (url.username || url.password) throw new RpcError('BAD_REQUEST', 'Use a link without a user name or password in it')
	const host = url.hostname.replace(/^\[|\]$/g, '')
	if (host === 'localhost' || host.endsWith('.localhost')) throw new RpcError('BAD_REQUEST', 'That link points at this server itself')
	const addresses = isIP(host) ? [{address: host}] : await lookupImpl(host, {all: true}).catch(() => [])
	if (!addresses.length) throw new RpcError('BAD_REQUEST', `Couldn’t find ${host}`)
	if (addresses.some((x) => blockedAddress(x.address))) throw new RpcError('BAD_REQUEST', 'That link points at this server itself')
	return {url, addresses}
}

export async function checkLink(raw, {lookupImpl = lookup} = {}) {
	return (await acceptedLink(raw, lookupImpl)).url
}

/** A safe file name for the download: from the link's path, with the extension the caller wants. */
export function fileNameFor(url, ext) {
	const last = decodeURIComponent(basename(url.pathname) || '').replace(/[^\w.+-]+/g, '-').replace(/^[.-]+/, '')
	if (last && ext.test(last)) return last.slice(0, 180)
	return null
}

function pinnedLookup(addresses) {
	const list = []
	for (const entry of addresses) {
		const address = String(entry?.address ?? '')
		const family = isIP(address)
		if (family === 4 || family === 6) list.push({address, family})
	}
	return (hostname, options, callback) => {
		if (typeof options === 'function') {
			callback = options
			options = {}
		}
		if (!list.length) {
			callback(new Error('No usable address'))
			return
		}
		if (options?.all) callback(null, list)
		else callback(null, list[0].address, list[0].family)
	}
}

function oneHeader(value) {
	if (typeof value === 'string') return value
	if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
	return null
}

// No shared agent: the process-wide pool is keyed by name and could reuse a socket from a
// different lookup. No cookie header. Redirects are not followed here.
function pinnedFetch(url, addresses, signal) {
	const lib = url.protocol === 'https:' ? https : http
	return new Promise((resolve, reject) => {
		const req = lib.request(url, {
			method: 'GET',
			lookup: pinnedLookup(addresses),
			agent: false,
			signal,
			headers: {'user-agent': 'node', accept: '*/*'},
		}, (incoming) => {
			try {
				const headers = new Headers()
				const location = oneHeader(incoming.headers.location)
				const length = oneHeader(incoming.headers['content-length'])
				if (location) headers.set('location', location)
				if (length) headers.set('content-length', length)
				const status = incoming.statusCode
				// Response throws on a status outside 200–599, and on 204, 205, or 304 with a body.
				// That throw used to escape the request and leave the download stuck.
				if (!Number.isInteger(status) || status < 200 || status > 599) {
					incoming.resume()
					reject(new Error(`The link answered ${status || 'nothing'}`))
					return
				}
				const noBody = status === 204 || status === 205 || status === 304
				resolve(new Response(noBody ? null : Readable.toWeb(incoming), {status, headers}))
			} catch (error) {
				incoming.destroy()
				reject(error instanceof Error ? error : new Error('The link’s answer could not be read'))
			}
		})
		req.on('error', reject)
		req.end()
	})
}

async function fetchChecked(raw, {fetchImpl, lookupImpl, signal}) {
	let current = raw
	for (let hop = 0; ; hop++) {
		const accepted = await acceptedLink(current, lookupImpl)
		const res = fetchImpl
			? await fetchImpl(accepted.url.href, {redirect: 'manual', credentials: 'omit', signal})
			: await pinnedFetch(accepted.url, accepted.addresses, signal)
		if (!redirectStatus.has(res.status)) return res
		const location = res.headers.get('location')?.trim() ?? ''
		await res.body?.cancel?.().catch(() => {})
		if (hop >= maxRedirects) throw new Error('That link redirected too many times')
		if (!location) throw new Error('The link redirected without a new address')
		try {
			current = new URL(location, accepted.url)
		} catch {
			throw new Error('The link redirected to an invalid address')
		}
	}
}

/**
 * Start downloading in the background; `jobs` (a Map) shows progress until it finishes.
 * `fetchImpl` is a test stand-in. The real download does not use it: that client would look the
 * name up again and could follow a redirect before we judge it.
 * @returns {{name: string}}
 */
export async function startDownload({url, dir, name, jobs, fetchImpl, lookupImpl = lookup, now = Date.now, maxBytes = 64 * 1024 ** 3}) {
	const dest = join(dir, name)
	if (await stat(dest).catch(() => null)) throw new RpcError('CONFLICT', `${name} is already in that folder`)
	if ([...jobs.values()].some((j) => j.name === name && !j.error)) throw new RpcError('CONFLICT', `${name} is already downloading`)
	const job = {name, url: url.href, received: 0, total: null, startedAt: new Date(now()).toISOString(), error: null}
	jobs.set(name, job)
	const part = `${dest}.part`
	;(async () => {
		try {
			const res = await fetchChecked(url, {fetchImpl, lookupImpl, signal: AbortSignal.timeout(6 * 3600_000)})
			if (!res.ok || !res.body) throw new Error(`The link answered ${res.status}`)
			const total = Number(res.headers.get('content-length')) || null
			if (total && total > maxBytes) throw new Error('That file is too big')
			job.total = total
			const counter = new TransformStream({
				transform(chunk, ctl) {
					job.received += chunk.byteLength
					if (job.received > maxBytes) return ctl.error(new Error('That file is too big'))
					ctl.enqueue(chunk)
				},
			})
			await pipeline(Readable.fromWeb(res.body.pipeThrough(counter)), createWriteStream(part, {mode: 0o644}))
			await rename(part, dest)
			jobs.delete(name)
		} catch (error) {
			await rm(part, {force: true}).catch(() => {})
			job.error = error?.message ?? String(error)
		}
	})()
	return {name}
}

/** The downloads still running or that failed in the last 10 minutes. */
export function listDownloads(jobs, now = Date.now) {
	for (const [k, j] of jobs) if (j.error && now() - Date.parse(j.startedAt) > 10 * 60_000) jobs.delete(k)
	return [...jobs.values()].map((j) => ({name: j.name, received: j.received, total: j.total, error: j.error, startedAt: j.startedAt}))
}
