import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, relative} from 'node:path'
import {test} from 'node:test'

import {handleUnlockKeyRequest, packUnlockKey, unpackUnlockKey} from '../omarchyd/unlock-key.mjs'
import {createApp} from '../server/app.mjs'
import {TRANSFER_TTL_MS, createQuickTransfer, transferPlace} from '../server/quick-transfer.mjs'
import {createStore} from '../server/store.mjs'
import {startFakeserverd} from './fake-omarchyd.mjs'

const BLOCK = 512

function tarHeader({name = '', size = 0, type = '0', linkname = '', mode = 0o644, mtime = 1_700_000_000}) {
	const buf = Buffer.alloc(BLOCK)
	buf.write(name)
	const put = (value, offset, length) => buf.write(Math.max(0, value).toString(8).padStart(length - 1, '0'), offset, length - 1, 'ascii')
	put(mode, 100, 8)
	put(0, 108, 8)
	put(0, 116, 8)
	put(size, 124, 12)
	put(mtime, 136, 12)
	buf.fill(0x20, 148, 156)
	buf[156] = type.charCodeAt(0)
	buf.write(linkname, 157)
	buf.write('ustar\0', 257, 'ascii')
	buf.write('00', 263, 'ascii')
	let sum = 0
	for (const byte of buf) sum += byte
	buf.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii')
	buf[154] = 0
	buf[155] = 0x20
	return buf
}

function tar(entries) {
	const blocks = []
	for (const entry of entries) {
		const data = entry.data ?? Buffer.alloc(0)
		blocks.push(tarHeader({...entry, size: data.length}))
		if (data.length) {
			const padded = Buffer.alloc(Math.ceil(data.length / BLOCK) * BLOCK)
			data.copy(padded)
			blocks.push(padded)
		}
	}
	blocks.push(Buffer.alloc(BLOCK), Buffer.alloc(BLOCK))
	return Buffer.concat(blocks)
}

function pax(records) {
	let body = ''
	for (const [key, value] of Object.entries(records)) {
		const rest = `${key}=${value}\n`
		let record = ''
		for (let n = Buffer.byteLength(rest) + 1; n < Buffer.byteLength(rest) + 12; n++) {
			const candidate = `${n} ${rest}`
			if (Buffer.byteLength(candidate) === n) {
				record = candidate
				break
			}
		}
		if (!record) throw new Error('pax')
		body += record
	}
	return Buffer.from(body)
}

async function stamp(root) {
	const lines = []
	async function walk(dir) {
		const names = await readdir(dir).catch((error) => (error?.code === 'ENOENT' ? [] : Promise.reject(error)))
		names.sort()
		for (const name of names) {
			const full = join(dir, name)
			const st = await lstat(full)
			const rel = relative(root, full)
			if (st.isSymbolicLink()) lines.push(`${rel} -> ${await readlink(full)}`)
			else if (st.isDirectory()) {
				lines.push(`${rel}/`)
				await walk(full)
			} else lines.push(`${rel} ${st.size} ${(await readFile(full)).toString('hex')}`)
		}
	}
	await walk(root)
	return lines.join('\n')
}

async function seeded(extra) {
	const root = await mkdtemp(join(tmpdir(), 'unlock-key-'))
	const data = join(root, 'data')
	await mkdir(join(data, 'connect', 'sub'), {recursive: true})
	await mkdir(join(data, 'tls', 'empty'), {recursive: true})
	await mkdir(join(data, 'assistant'), {recursive: true})
	await mkdir(join(data, 'backups'), {recursive: true})
	await writeFile(join(data, 'connect', 'sub', 'a.txt'), 'DEVICE-CRED')
	await writeFile(join(data, 'connect', 'device.json'), '{"credential":"device"}\n')
	await symlink('sub/a.txt', join(data, 'connect', 'alias'))
	await symlink('../sub/a.txt', join(data, 'connect', 'sub', 'up'))
	await writeFile(join(data, 'tls', 'ca.key'), 'TLS-BYTES')
	await writeFile(join(data, 'assistant', 'keys.json'), '{"apiKey":"assistant"}\n')
	await writeFile(join(data, 'accounts.json'), 'ACCOUNTS-FILE')
	await writeFile(join(data, 'settings.json'), 'SETTINGS-FILE')
	await writeFile(join(data, 'backups', 'repo'), 'RESTIC-REPO')
	await writeFile(join(root, 'canary'), 'CANARY')
	if (extra) await extra(root, data)
	return {root, data, close: () => rm(root, {recursive: true, force: true})}
}

test('packing the unlock key reads only the three directories and writes nothing', async () => {
	const outside = await mkdtemp(join(tmpdir(), 'unlock-outside-'))
	const box = await seeded(async (root, data) => {
		await writeFile(join(outside, 'leak.txt'), 'SECRET-BYTES')
		await mkdir(join(outside, 'dir'))
		await writeFile(join(outside, 'dir', 'nested.txt'), 'SECRET-DIR')
		await symlink(join(outside, 'leak.txt'), join(data, 'connect', 'leave-connect'))
		await symlink(join(outside, 'dir'), join(data, 'tls', 'leave-tls'))
		await symlink(join(outside, 'leak.txt'), join(data, 'connect', 'chain-b'))
		await symlink('chain-b', join(data, 'connect', 'chain-a'))
		await symlink('../tls', join(data, 'connect', 'to-tls'))
	})
	try {
		const before = await stamp(box.root)
		const first = await packUnlockKey(box.data)
		const second = await packUnlockKey(box.data)
		assert.deepEqual(second, first, 'the same tree packs to the same bytes')
		assert.equal(await stamp(box.root), before, 'packing writes nothing, including the backup folder')
		const text = first.toString('utf8')
		assert.equal(text.includes('SECRET-BYTES'), false)
		assert.equal(text.includes('SECRET-DIR'), false)
		assert.equal(text.includes('ACCOUNTS-FILE'), false)
		assert.equal(text.includes('SETTINGS-FILE'), false)
		assert.equal(text.includes('RESTIC-REPO'), false)
		assert.equal(text.includes('leave-connect'), false)
		assert.equal(text.includes('leave-tls'), false)
		assert.equal(text.includes('chain-a'), false)
		assert.equal(text.includes('chain-b'), false)
		assert.equal(text.includes('accounts.json'), false)
		assert.ok(text.includes('DEVICE-CRED'))
		assert.equal(text.split('TLS-BYTES').length - 1, 1, 'a symlink at tls is not followed into a second copy')
		const fresh = join(box.root, 'restored')
		await mkdir(fresh)
		const result = await unpackUnlockKey(fresh, first)
		assert.ok(result.files >= 4)
		assert.equal(await readFile(join(fresh, 'connect', 'sub', 'a.txt'), 'utf8'), 'DEVICE-CRED')
		assert.equal(await readFile(join(fresh, 'tls', 'ca.key'), 'utf8'), 'TLS-BYTES')
		assert.equal(await readFile(join(fresh, 'assistant', 'keys.json'), 'utf8'), '{"apiKey":"assistant"}\n')
		assert.equal((await lstat(join(fresh, 'connect', 'alias'))).isSymbolicLink(), true)
		assert.equal(await readlink(join(fresh, 'connect', 'alias')), 'sub/a.txt')
		assert.equal(await readlink(join(fresh, 'connect', 'sub', 'up')), '../sub/a.txt')
		assert.equal(await readlink(join(fresh, 'connect', 'to-tls')), '../tls')
		assert.equal((await lstat(join(fresh, 'tls', 'empty'))).isDirectory(), true)
		await assert.rejects(lstat(join(fresh, 'accounts.json')))
		await assert.rejects(lstat(join(fresh, 'connect', 'leave-connect')))
		await assert.rejects(lstat(join(fresh, 'backups')))
	} finally {
		await box.close()
		await rm(outside, {recursive: true, force: true})
	}
})

test('a normal archive of the three directories restores into them', async () => {
	const root = await mkdtemp(join(tmpdir(), 'unlock-normal-'))
	try {
		const src = join(root, 'src')
		const data = join(root, 'data')
		await mkdir(join(src, 'connect', 'sub'), {recursive: true})
		await mkdir(join(src, 'tls'), {recursive: true})
		await mkdir(join(src, 'assistant'), {recursive: true})
		await writeFile(join(src, 'connect', 'sub', 'a.txt'), 'aaa')
		await writeFile(join(src, 'tls', 'b.txt'), 'bbb')
		await writeFile(join(src, 'assistant', 'c.txt'), 'ccc')
		await symlink('sub/a.txt', join(src, 'connect', 'alias'))
		const tarPath = join(root, 'gnu.tar')
		execFileSync('tar', ['-cf', tarPath, '-C', src, 'connect', 'tls', 'assistant'], {stdio: ['ignore', 'pipe', 'pipe']})
		await mkdir(data)
		await unpackUnlockKey(data, await readFile(tarPath))
		assert.equal(await readFile(join(data, 'connect', 'sub', 'a.txt'), 'utf8'), 'aaa')
		assert.equal(await readFile(join(data, 'tls', 'b.txt'), 'utf8'), 'bbb')
		assert.equal(await readFile(join(data, 'assistant', 'c.txt'), 'utf8'), 'ccc')
		assert.equal(await readlink(join(data, 'connect', 'alias')), 'sub/a.txt')

		const onlyFile = tar([{name: 'connect/solo.txt', type: '0', data: Buffer.from('solo')}])
		await unpackUnlockKey(data, onlyFile)
		assert.equal(await readFile(join(data, 'connect', 'solo.txt'), 'utf8'), 'solo')

		const renamed = tar([
			{name: './PaxHeaders/x', type: 'x', data: pax({path: 'connect/from-pax.txt'})},
			{name: 'connect/original.txt', type: '0', data: Buffer.from('PAXED')},
		])
		await unpackUnlockKey(data, renamed)
		assert.equal(await readFile(join(data, 'connect', 'from-pax.txt'), 'utf8'), 'PAXED')
		await assert.rejects(lstat(join(data, 'connect', 'original.txt')))

		const longName = `connect/${'n'.repeat(120)}.txt`
		const long = tar([
			{name: '././@LongLink', type: 'L', data: Buffer.from(`${longName}\0`)},
			{name: 'connect/short.txt', type: '0', data: Buffer.from('LONG')},
		])
		await unpackUnlockKey(data, long)
		assert.equal(await readFile(join(data, longName), 'utf8'), 'LONG')

		const replaced = join(root, 'replace')
		await mkdir(join(replaced, 'connect'), {recursive: true})
		const outside = join(root, 'outside-file')
		await writeFile(outside, 'OLD')
		await symlink(outside, join(replaced, 'connect', 'key.txt'))
		await unpackUnlockKey(replaced, tar([{name: 'connect/key.txt', type: '0', data: Buffer.from('NEW')}]))
		assert.equal((await lstat(join(replaced, 'connect', 'key.txt'))).isSymbolicLink(), false)
		assert.equal(await readFile(join(replaced, 'connect', 'key.txt'), 'utf8'), 'NEW')
		assert.equal(await readFile(outside, 'utf8'), 'OLD')
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a hostile archive writes nothing outside the three directories', async () => {
	const untouched = async (bytes) => {
		const root = await mkdtemp(join(tmpdir(), 'unlock-hostile-'))
		const data = join(root, 'data')
		await mkdir(join(data, 'connect'), {recursive: true})
		await writeFile(join(data, 'connect', 'keep.txt'), 'KEEP')
		await writeFile(join(data, 'accounts.json'), 'ACCOUNTS')
		await writeFile(join(root, 'escaped'), 'OUTSIDE')
		const before = await stamp(root)
		await assert.rejects(unpackUnlockKey(data, bytes), (error) => {
			assert.match(error.message, /unlock key/)
			assert.doesNotMatch(error.message, /secret/i)
			return true
		})
		assert.equal(await stamp(root), before)
		await rm(root, {recursive: true, force: true})
	}

	const good = {name: 'connect/ok.txt', type: '0', data: Buffer.from('GOOD')}
	await untouched(tar([{name: '../ok.txt', type: '0', data: Buffer.from('BAD')}]))
	await untouched(tar([good, {name: '../escaped.txt', type: '0', data: Buffer.from('BAD')}]))
	await untouched(tar([good, {name: 'connect/../../escaped.txt', type: '0', data: Buffer.from('BAD')}]))
	await untouched(tar([{name: '/tmp/unlock-escaped.txt', type: '0', data: Buffer.from('BAD')}]))
	await untouched(tar([good, {name: 'accounts.json', type: '0', data: Buffer.from('STOLEN')}]))
	await untouched(tar([good, {name: 'notes.txt', type: '0', data: Buffer.from('OTHER')}]))
	await untouched(tar([good, {name: 'connect/link', type: '2', linkname: '/tmp/outside'}]))
	await untouched(tar([good, {name: 'connect/link', type: '2', linkname: '../../escaped'}]))
	await untouched(tar([good, {name: 'connect/hard', type: '1', linkname: 'connect/ok.txt'}]))
	await untouched(tar([
		{name: './PaxHeaders/x', type: 'x', data: pax({path: '../escaped.txt'})},
		good,
	]))
	await untouched(tar([
		{name: '././@LongLink', type: 'L', data: Buffer.from('../escaped.txt\0')},
		good,
	]))
	await untouched(tar([
		{name: '././@LongLink', type: 'K', data: Buffer.from('/tmp/outside\0')},
		{name: 'connect/link', type: '2', linkname: 'sub/a.txt'},
	]))
	await untouched(Buffer.alloc(1024))
	const huge = tarHeader({name: 'connect/big.txt', size: 32 * 1024 * 1024 + 1})
	await untouched(Buffer.concat([huge, Buffer.alloc(BLOCK), Buffer.alloc(BLOCK)]))

	const gnu = await mkdtemp(join(tmpdir(), 'unlock-gnu-'))
	try {
		const tree = join(gnu, 'tree')
		await mkdir(join(tree, 'connect'), {recursive: true})
		await writeFile(join(tree, 'connect', 'ok.txt'), 'ok')
		const climb = join(gnu, 'climb.tar')
		execFileSync('tar', ['-cf', climb, `--transform=s,^connect,..,`, '-C', tree, 'connect'], {stdio: ['ignore', 'pipe', 'pipe']})
		const climbBytes = await readFile(climb)
		assert.ok(climbBytes.includes(Buffer.from('../ok.txt')), 'gnu tar kept the climbing name')
		await untouched(climbBytes)

		const absFile = join(gnu, 'abs-src.txt')
		await writeFile(absFile, 'abs')
		const absTar = join(gnu, 'abs.tar')
		execFileSync('tar', ['--absolute-names', '-cf', absTar, absFile], {stdio: ['ignore', 'pipe', 'pipe']})
		const absBytes = await readFile(absTar)
		assert.ok(absBytes.includes(Buffer.from(absFile)), 'gnu tar kept the absolute name')
		await rm(absFile)
		await untouched(absBytes)
		await assert.rejects(lstat(absFile))

		const linkTar = join(gnu, 'link.tar')
		await symlink('/tmp/outside', join(tree, 'connect', 'leak'))
		execFileSync('tar', ['-cf', linkTar, '-C', tree, 'connect'], {stdio: ['ignore', 'pipe', 'pipe']})
		await untouched(await readFile(linkTar))
	} finally {
		await rm(gnu, {recursive: true, force: true})
	}

	const linked = await mkdtemp(join(tmpdir(), 'unlock-parent-'))
	try {
		const data = join(linked, 'data')
		const outside = join(linked, 'outside')
		await mkdir(outside)
		await mkdir(data)
		await symlink(outside, join(data, 'connect'))
		await assert.rejects(unpackUnlockKey(data, tar([{name: 'connect/a.txt', type: '0', data: Buffer.from('NO')}])), /unlock key/)
		assert.deepEqual(await readdir(outside), [])
		await rm(join(data, 'connect'))
		await mkdir(join(data, 'connect'))
		await symlink(outside, join(data, 'connect', 'sub'))
		await assert.rejects(unpackUnlockKey(data, tar([{name: 'connect/sub/a.txt', type: '0', data: Buffer.from('NO')}])), /unlock key/)
		assert.deepEqual(await readdir(outside), [])
		assert.deepEqual(await readdir(join(data, 'connect')), ['sub'])
	} finally {
		await rm(linked, {recursive: true, force: true})
	}
})

test('an unlock-key link has no path and ends after 10 minutes', () => {
	let t = 5_000_000
	const q = createQuickTransfer({now: () => t})
	const made = q.create({kind: 'unlock-download', path: '/etc/passwd', name: 'unlock-key.tar', sid: 'S1'})
	assert.equal(q.get(made.token).path, null)
	assert.equal(q.get(made.token).kind, 'unlock-download')
	assert.equal(made.expiresAt, t + TRANSFER_TTL_MS)
	t += TRANSFER_TTL_MS
	assert.equal(q.get(made.token), null)
	const up = q.create({kind: 'unlock-upload', path: '/Home/Documents', sid: 'S1'})
	assert.equal(q.get(up.token).path, null)
	assert.equal(transferPlace('/etc/passwd'), null)
	assert.equal(transferPlace('/Home/../etc'), null)
	assert.equal(transferPlace(null), null)
	assert.deepEqual(transferPlace('/Home/a.txt'), {where: 'server', path: '/Home/a.txt'})
})

test('the backups screen offers the unlock key beside server settings', async () => {
	const backups = await readFile(new URL('../web/src/backups.tsx', import.meta.url), 'utf8')
	const sheet = await readFile(new URL('../web/src/screens/QuickTransfer.tsx', import.meta.url), 'utf8')
	const settings = backups.slice(backups.indexOf('label="Server settings"'), backups.indexOf('label="VM backups"'))
	assert.match(settings, /The snapshot keeps accounts and settings\. The unlock key is the QR code, and restore can scan it back\./)
	assert.match(settings, /Save the unlock key/)
	assert.match(settings, /Bring the unlock key back/)
	assert.match(settings, /className="btn"/)
	assert.doesNotMatch(settings, /btn small/)
	assert.doesNotMatch(settings, /certificate/i)
	assert.doesNotMatch(settings, /secret/i)
	assert.doesNotMatch(settings, /Console|Umbrel/)
	assert.match(backups, /endpoint: '\/api\/unlock-key'/)
	assert.equal((sheet.match(/function qrSvg/g) ?? []).length, 1)
	assert.match(sheet, /export const canQuickTransfer = \(path: string\) => \/\^\\\/\(Home\|External\)\(\\\/\|\$\)\/\.test\(path\) \|\| \/\^::computer\\\/\[\^\/\]\+\(\?:\\\/\[\^\/\]\+\)\*\$\/\.test\(path\);/)
	assert.match(sheet, /target\.endpoint[\s\S]*?\{ kind: target\.kind, theme, background \}/)
	assert.doesNotMatch(backups.slice(backups.indexOf('function BackupsPage'), backups.indexOf('function StatusCard')), /qrcode/)
})

async function readStream(body) {
	if (!body) return Buffer.alloc(0)
	if (Buffer.isBuffer(body)) return body
	if (typeof body.getReader === 'function') {
		const reader = body.getReader()
		const chunks = []
		for (;;) {
			const {done, value} = await reader.read()
			if (done) break
			chunks.push(Buffer.from(value))
		}
		return Buffer.concat(chunks)
	}
	const chunks = []
	for await (const chunk of body) chunks.push(Buffer.from(chunk))
	return Buffer.concat(chunks)
}

test('a member cannot start an unlock-key link, and the download is only that archive', async () => {
	const root = await mkdtemp(join(tmpdir(), 'unlock-http-'))
	const dataDir = join(root, 'data')
	await mkdir(join(dataDir, 'connect'), {recursive: true})
	await mkdir(join(dataDir, 'tls'), {recursive: true})
	await mkdir(join(dataDir, 'assistant'), {recursive: true})
	await writeFile(join(dataDir, 'connect', 'device.json'), 'DEVICE-CRED')
	await writeFile(join(dataDir, 'tls', 'ca.key'), 'TLS-BYTES')
	await writeFile(join(dataDir, 'assistant', 'keys.json'), 'ASSISTANT-KEY')
	await writeFile(join(dataDir, 'accounts.json'), 'ACCOUNTS-FILE')
	const seen = []
	const fetchImpl = async (input, init = {}) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
		seen.push(`${(init.method ?? 'GET').toUpperCase()} ${url.pathname}${url.search}`)
		if (url.pathname === '/api/backups/unlock-key') {
			if (url.search) return new Response('no', {status: 400})
			if ((init.method ?? 'GET').toUpperCase() !== 'POST') {
				const data = await packUnlockKey(dataDir)
				return new Response(data, {status: 200, headers: {'content-type': 'application/x-tar', 'content-length': String(data.length)}})
			}
			try {
				const result = await unpackUnlockKey(dataDir, await readStream(init.body))
				return Response.json({ok: true, files: result.files})
			} catch (error) {
				const status = error.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400
				return Response.json({error: error.message}, {status})
			}
		}
		return fetch(input, init)
	}
	const fake = await startFakeserverd()
	const storeDir = join(root, 'touch')
	await mkdir(storeDir)
	const store = await createStore(storeDir)
	await store.setConfig({backendUrl: fake.url})
	const app = createApp({store, fetchImpl, relayPortBase: 0, relayHost: '127.0.0.1'})
	const server = await new Promise((resolve) => {
		const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
	})
	const base = `http://127.0.0.1:${server.address().port}`
	let cookie = ''
	const req = async (method, path, body) => {
		const res = await fetch(base + path, {
			method,
			headers: {
				...(body !== undefined ? {'content-type': 'application/json'} : {}),
				...(method !== 'GET' ? {'x-omarchy-server': '1'} : {}),
				...(cookie ? {cookie} : {}),
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		})
		const set = res.headers.getSetCookie().find((item) => item.startsWith('omarchy_server_sid='))
		if (set) cookie = set.split(';')[0]
		const text = await res.text()
		let parsed = null
		try {
			parsed = JSON.parse(text)
		} catch {
			parsed = null
		}
		return {status: res.status, body: parsed, text}
	}
	try {
		assert.equal((await req('POST', '/api/unlock-key', {kind: 'download'})).status, 401)
		const member = await req('POST', '/api/auth/login', {username: 'Sam', password: 'correct horse'})
		assert.equal(member.status, 200)
		assert.equal((await req('POST', '/api/unlock-key', {kind: 'download', path: '/etc/passwd'})).status, 403)
		assert.equal((await req('POST', '/api/unlock-key', {kind: 'upload', path: '/Home/Documents'})).status, 403)
		assert.equal(seen.some((line) => line.includes('/api/backups/unlock-key')), false)
		assert.equal((await req('POST', '/api/auth/logout')).status, 200)

		const owner = await req('POST', '/api/auth/login', {username: 'Chris', password: 'correct horse'})
		assert.equal(owner.status, 200)
		assert.equal((await req('POST', '/api/transfer', {kind: 'download', path: '/etc/passwd'})).status, 400)
		assert.equal((await req('POST', '/api/transfer', {kind: 'download', path: join(dataDir, 'connect')})).status, 400)
		assert.equal((await req('POST', '/api/transfer', {kind: 'unlock-download', path: '/etc/passwd'})).status, 400)

		const link = await req('POST', '/api/unlock-key', {kind: 'download', path: '/etc/passwd', name: 'stolen.txt'})
		assert.equal(link.status, 200)
		assert.match(link.body.path, /^\/t\/[A-Za-z0-9_-]{32}$/)
		const info = await (await fetch(base + link.body.path + '/info')).json()
		assert.equal(info.kind, 'unlock-download')
		assert.equal(info.name, 'unlock-key.tar')
		assert.equal(info.path, undefined)
		assert.ok(info.remainingMs > 9 * 60_000 && info.remainingMs <= 10 * 60_000)
		const portal = await (await fetch(`${base}/transfer-portal.js`)).text()
		assert.match(portal, /Download the unlock key/)
		assert.match(portal, /Send the unlock key/)
		assert.doesNotMatch(portal, /secrets/)

		const before = seen.length
		const file = await fetch(`${base}${link.body.path}/file?path=${encodeURIComponent('/etc/passwd')}`)
		assert.equal(file.status, 200)
		assert.match(file.headers.get('content-disposition') ?? '', /unlock-key\.tar/)
		assert.equal(file.headers.get('content-type'), 'application/x-tar')
		const bytes = Buffer.from(await file.arrayBuffer())
		assert.deepEqual(bytes, await packUnlockKey(dataDir))
		assert.equal(bytes.includes(Buffer.from('ACCOUNTS-FILE')), false)
		assert.ok(bytes.includes(Buffer.from('DEVICE-CRED')))
		const again = await fetch(`${base}${link.body.path}/file?path=${encodeURIComponent('/Home/Documents/Notes.txt')}`)
		assert.deepEqual(Buffer.from(await again.arrayBuffer()), bytes)
		const unlockCalls = seen.slice(before).filter((line) => line.includes('/api/backups/unlock-key'))
		assert.deepEqual(unlockCalls, ['GET /api/backups/unlock-key', 'GET /api/backups/unlock-key'])
		assert.equal(seen.some((line) => line.includes('passwd') || line.includes('/api/files')), false)
		assert.equal((await fetch(`${base}${link.body.path}/upload?name=x.txt`, {method: 'POST', headers: {'x-modc-transfer': '1'}, body: 'x'})).status, 404)

		await rm(join(dataDir, 'connect'), {recursive: true})
		await rm(join(dataDir, 'tls'), {recursive: true})
		await rm(join(dataDir, 'assistant'), {recursive: true})
		const bring = await req('POST', '/api/unlock-key', {kind: 'upload', path: '/etc/passwd'})
		assert.equal(bring.status, 200)
		const upInfo = await (await fetch(base + bring.body.path + '/info')).json()
		assert.equal(upInfo.kind, 'unlock-upload')
		assert.equal(upInfo.name, 'Unlock key')
		assert.equal((await fetch(`${base}${bring.body.path}/file?path=${encodeURIComponent('/etc/passwd')}`)).status, 404)
		const posted = seen.length
		const sent = await fetch(`${base}${bring.body.path}/upload?name=${encodeURIComponent('/etc/passwd')}`, {
			method: 'POST',
			headers: {'x-modc-transfer': '1', 'content-type': 'application/octet-stream'},
			body: bytes,
		})
		assert.equal(sent.status, 200)
		assert.deepEqual(await sent.json(), {ok: true})
		assert.equal(await readFile(join(dataDir, 'connect', 'device.json'), 'utf8'), 'DEVICE-CRED')
		assert.equal(await readFile(join(dataDir, 'tls', 'ca.key'), 'utf8'), 'TLS-BYTES')
		assert.equal(await readFile(join(dataDir, 'assistant', 'keys.json'), 'utf8'), 'ASSISTANT-KEY')
		assert.equal(await readFile(join(dataDir, 'accounts.json'), 'utf8'), 'ACCOUNTS-FILE')
		const uploadCalls = seen.slice(posted).filter((line) => line.includes('/api/backups/unlock-key'))
		assert.deepEqual(uploadCalls, ['POST /api/backups/unlock-key'])
		assert.equal((await fetch(`${base}${bring.body.path}/upload?name=x.txt`, {method: 'POST', body: bytes})).status, 403)

		const kept = await stamp(dataDir)
		const bad = await fetch(`${base}${bring.body.path}/upload?name=${encodeURIComponent('../escaped.txt')}`, {
			method: 'POST',
			headers: {'x-modc-transfer': '1', 'content-type': 'application/octet-stream'},
			body: tar([{name: 'connect/ok.txt', type: '0', data: Buffer.from('GOOD')}, {name: '../escaped.txt', type: '0', data: Buffer.from('BAD')}]),
		})
		assert.equal(bad.status, 400)
		assert.match((await bad.json()).error.message, /unlock key/)
		assert.equal(await stamp(dataDir), kept)
		await assert.rejects(lstat(join(root, 'escaped.txt')))

		const res = {out: {status: 0, headers: {}, body: Buffer.alloc(0)}, writeHead(status, headers) { this.out.status = status; this.out.headers = headers }, end(data) { this.out.body = Buffer.from(data ?? '') }}
		await handleUnlockKeyRequest({method: 'GET', url: '/api/backups/unlock-key?path=/etc/passwd'}, res, {dataDir, owner: false})
		assert.equal(res.out.status, 403)
		assert.match(res.out.body.toString(), /owner/)
		assert.equal(await stamp(dataDir), kept)

		assert.equal((await req('POST', '/api/auth/logout')).status, 200)
		assert.equal((await fetch(`${base}${link.body.path}/file`)).status, 404)
		assert.equal((await fetch(`${base}${bring.body.path}/upload`, {method: 'POST', headers: {'x-modc-transfer': '1'}, body: bytes})).status, 404)
	} finally {
		app.closeRelays()
		await new Promise((resolve) => server.close(resolve))
		await fake.close()
		await rm(root, {recursive: true, force: true})
	}
})
