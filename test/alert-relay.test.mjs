// Alerts out. A real HTTP receiver on this machine takes the messages.
import assert from 'node:assert/strict'
import http from 'node:http'
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises'
import os from 'node:os'
import {join} from 'node:path'
import {after, before, test} from 'node:test'

import {buildRequest, createAlertRelay, parseDestination} from '../omarchyd/alert-relay.mjs'

let receiver
let base
const got = []
let answer = {status: 200}
before(async () => {
	receiver = http.createServer((req, res) => {
		let body = ''
		req.on('data', (c) => (body += c))
		req.on('end', () => {
			got.push({path: req.url, method: req.method, headers: req.headers, body})
			res.writeHead(answer.status, answer.headers ?? {}).end()
		})
	})
	await new Promise((r) => receiver.listen(0, '127.0.0.1', r))
	base = `http://127.0.0.1:${receiver.address().port}`
})
after(() => receiver.close())

const disk = {id: 'a1:disk:/', agentId: 'a1', name: 'Studio', kind: 'disk', severity: 'warning', message: 'Studio disk / is 91% full'}
const hot = {id: 'a1:temp', agentId: 'a1', name: 'Studio', kind: 'temp', severity: 'critical', message: 'Studio is running hot (96°C)'}
const note = {id: 'a1:updates', agentId: 'a1', name: 'Studio', kind: 'updates', severity: 'info', message: 'Studio has 3 updates waiting'}

async function relay(list) {
	const dataDir = await mkdtemp(join(os.tmpdir(), 'alert-relay-'))
	const clock = {t: 1_000_000}
	const r = createAlertRelay({dataDir, alerts: async () => list.now, serverName: () => 'Home server', now: () => clock.t, log: () => {}})
	const call = (name, input) => r.procedures[name].run(input)
	return {r, call, clock, dataDir, done: () => rm(dataDir, {recursive: true, force: true})}
}

test('off until a destination is chosen: nothing is sent', async () => {
	const list = {now: [disk]}
	const {r, call, done} = await relay(list)
	got.length = 0
	assert.deepEqual(await call('alertsOut.get'), {kind: null, host: '', level: 'warning', resolved: false, on: false})
	assert.deepEqual(await r.check(), {sent: 0, reason: 'off'})
	assert.equal(got.length, 0)
	await done()
})

test('ntfy: a new warning is sent once, as text with a title and priority', async () => {
	const list = {now: [disk, note]}
	const {r, call, clock, dataDir, done} = await relay(list)
	got.length = 0
	await call('alertsOut.set', {kind: 'ntfy', url: `${base}/my-topic`})
	assert.deepEqual(await r.check(), {sent: 1})
	assert.equal(got.length, 1)
	assert.equal(got[0].path, '/my-topic')
	assert.equal(got[0].body, 'Studio disk / is 91% full', 'the info-level alert is below the chosen level')
	assert.equal(got[0].headers.title, 'Home server: one alert')
	assert.equal(got[0].headers.priority, '4')
	clock.t += 5 * 60_000
	assert.deepEqual(await r.check(), {sent: 0, reason: 'nothing new'}, 'the same alert is not sent again while it lasts')
	assert.equal(got.length, 1)
	// The file holds the address (it may carry a secret topic), so only the owner's account can read it.
	assert.equal((await stat(join(dataDir, 'alert-relay.json'))).mode & 0o777, 0o600)
	assert.deepEqual(await call('alertsOut.get'), {kind: 'ntfy', host: new URL(base).host, level: 'warning', resolved: false, on: true}, 'only the host is shown back, never the topic')
	await done()
})

test('at most one message a minute; a second alert waits and then goes', async () => {
	const list = {now: [disk]}
	const {r, call, clock, done} = await relay(list)
	got.length = 0
	await call('alertsOut.set', {kind: 'ntfy', url: `${base}/t`})
	await r.check()
	list.now = [disk, hot]
	clock.t += 10_000
	assert.deepEqual(await r.check(), {sent: 0, reason: 'waiting'})
	clock.t += 60_000
	assert.deepEqual(await r.check(), {sent: 1})
	assert.equal(got[1].body, 'Studio is running hot (96°C)')
	assert.equal(got[1].headers.priority, '5')
	await done()
})

test('webhook: JSON with each alert, and a cleared alert when asked for', async () => {
	const list = {now: [disk, hot]}
	const {r, call, clock, done} = await relay(list)
	got.length = 0
	await call('alertsOut.set', {kind: 'webhook', url: `${base}/hook?key=abc`, resolved: true})
	await r.check()
	const first = JSON.parse(got[0].body)
	assert.equal(got[0].headers['content-type'], 'application/json')
	assert.equal(first.source, 'my-own-data-center')
	assert.equal(first.server, 'Home server')
	assert.deepEqual(first.alerts.map((a) => [a.id, a.severity, a.state]), [['a1:disk:/', 'warning', 'raised'], ['a1:temp', 'critical', 'raised']])
	list.now = [disk]
	clock.t += 120_000
	assert.deepEqual(await r.check(), {sent: 1})
	assert.deepEqual(JSON.parse(got[1].body).alerts.map((a) => [a.id, a.state]), [['a1:temp', 'cleared']])
	// It comes back later: that is a new alert, and is sent again.
	list.now = [disk, hot]
	clock.t += 120_000
	assert.deepEqual(await r.check(), {sent: 1})
	await done()
})

test('a failed send is tried again, and a redirect is refused, not followed', async () => {
	const list = {now: [disk]}
	const {r, call, clock, done} = await relay(list)
	got.length = 0
	await call('alertsOut.set', {kind: 'ntfy', url: `${base}/t`})
	answer = {status: 500}
	await assert.rejects(r.check(), /answered 500/)
	answer = {status: 302, headers: {location: `${base}/elsewhere`}}
	clock.t += 120_000
	await assert.rejects(r.check(), /somewhere else/)
	assert.ok(!got.some((g) => g.path === '/elsewhere'), 'the redirect was not followed')
	answer = {status: 200}
	clock.t += 120_000
	assert.deepEqual(await r.check(), {sent: 1}, 'the alert was kept until a send worked')
	await done()
})

test('the test button sends one message, and says why when it can’t', async () => {
	const {call, done} = await relay({now: []})
	got.length = 0
	await assert.rejects(call('alertsOut.test'), /Choose where alerts go first/)
	await call('alertsOut.set', {kind: 'ntfy', url: `${base}/t`})
	assert.equal(await call('alertsOut.test'), true)
	assert.match(got[0].body, /Test from Home server/)
	answer = {status: 403}
	await assert.rejects(call('alertsOut.test'), /Couldn’t send it: The address answered 403/)
	answer = {status: 200}
	await done()
})

test('addresses: https outside the home network, no sign-in in the address, a topic for ntfy', async () => {
	const {call, done} = await relay({now: []})
	await assert.rejects(call('alertsOut.set', {kind: 'ntfy', url: 'http://93.184.216.34/topic'}), /Use https:\/\//)
	await assert.rejects(call('alertsOut.set', {kind: 'webhook', url: 'https://user:pw@example.com/x'}), /Leave the sign-in out/)
	await assert.rejects(call('alertsOut.set', {kind: 'webhook', url: 'file:///etc/passwd'}), /starts with https:\/\//)
	await assert.rejects(call('alertsOut.set', {kind: 'webhook', url: 'nonsense'}), /isn’t a web address/)
	await assert.rejects(call('alertsOut.set', {kind: 'ntfy', url: 'https://ntfy.sh/'}), /ends with the topic/)
	await assert.rejects(call('alertsOut.set', {kind: 'pager', url: 'https://example.com/x'}), /Choose ntfy or a webhook/)
	assert.equal(parseDestination('ntfy', 'https://ntfy.sh/my-topic').href, 'https://ntfy.sh/my-topic')
	assert.equal(await call('alertsOut.set', {kind: 'webhook', url: 'http://192.168.1.20:8080/hook'}), true, 'http is fine inside the home network')
	assert.equal(await call('alertsOut.set', {kind: null}), true)
	assert.equal((await call('alertsOut.get')).on, false)
	await done()
})

test('text from a machine cannot add headers or lines of its own', () => {
	const req = buildRequest('ntfy', new URL('https://ntfy.sh/t'), {server: 'Home\r\nX-Evil: 1', alerts: [{id: 'x', kind: 'disk', severity: 'warning', name: 'pc', message: 'line one\r\nPriority: 5\u0000'}]})
	assert.doesNotMatch(req.headers.title, /[\r\n]/)
	assert.equal(req.body, 'line one Priority: 5')
})

test('a damaged settings file is left unchanged and alerts stay off', async () => {
	const {r, call, dataDir, done} = await relay({now: [disk]})
	await writeFile(join(dataDir, 'alert-relay.json'), '{not json')
	got.length = 0
	assert.deepEqual(await r.check(), {sent: 0, reason: 'off'})
	await assert.rejects(call('alertsOut.set', {kind: 'ntfy', url: `${base}/t`}), /damaged and was left unchanged/)
	assert.equal(await readFile(join(dataDir, 'alert-relay.json'), 'utf8'), '{not json')
	await done()
})
