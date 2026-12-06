import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {appRequestEvents, noteAppRequest} from '../omarchyd/app-requests.mjs'
import {requestsInLastHour} from '../web/src/home/requests.ts'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

test('three Jellyfin requests and one Immich in the hour, plus one Jellyfin request 61 minutes ago', () => {
	const now = 1_700_000_000_000
	const events = [
		{appId: 'jellyfin', appName: 'Jellyfin', at: now - 50 * MINUTE},
		{appId: 'jellyfin', appName: 'Jellyfin', at: now - 20 * MINUTE},
		{appId: 'immich', appName: 'Immich', at: now - 5 * MINUTE},
		{appId: 'jellyfin', appName: 'Jellyfin', at: now - 61 * MINUTE},
		{appId: 'jellyfin', appName: 'Jellyfin', at: now - MINUTE},
	]
	assert.deepEqual(requestsInLastHour(events, now), {count: 4, busiest: 'Jellyfin'})
})

test('events older than 60 minutes are dropped, and an empty hour names nobody', () => {
	const now = 1_700_000_000_000
	const edge = {appId: 'jellyfin', appName: 'Jellyfin', at: now - HOUR}
	const older = {appId: 'jellyfin', appName: 'Jellyfin', at: now - HOUR - 1}
	assert.deepEqual(requestsInLastHour([edge], now), {count: 1, busiest: 'Jellyfin'})
	assert.deepEqual(requestsInLastHour([older], now), {count: 0, busiest: null})
	assert.deepEqual(requestsInLastHour([], now), {count: 0, busiest: null})
})

test('the ring keeps the last hour and drops a request from 61 minutes ago', () => {
	const now = 1_700_000_000_000
	appRequestEvents(now + 24 * HOUR)
	noteAppRequest({appId: 'jellyfin', appName: 'Jellyfin', at: now - 61 * MINUTE}, now)
	noteAppRequest({appId: 'jellyfin', appName: 'Jellyfin', at: now - 50 * MINUTE}, now)
	noteAppRequest({appId: 'jellyfin', appName: 'Jellyfin', at: now - 20 * MINUTE}, now)
	noteAppRequest({appId: 'immich', appName: 'Immich', at: now - 5 * MINUTE}, now)
	noteAppRequest({appId: 'jellyfin', appName: 'Jellyfin', at: now - MINUTE}, now)
	noteAppRequest({appId: 'jellyfin', appName: 'Jellyfin', at: now - HOUR}, now)
	const kept = appRequestEvents(now)
	assert.equal(kept.some((event) => event.at === now - 61 * MINUTE), false)
	assert.equal(kept.some((event) => event.at === now - HOUR), true)
	assert.deepEqual(requestsInLastHour(kept, now), {count: 5, busiest: 'Jellyfin'})
	assert.deepEqual(appRequestEvents(now + HOUR + 1), [])
})

test('only an installed app proxy records a finished request', () => {
	const gateway = readFileSync(new URL('../omarchyd/apps.mjs', import.meta.url), 'utf8')
	const daemon = readFileSync(new URL('../omarchyd/server.mjs', import.meta.url), 'utf8')
	const web = readFileSync(new URL('../server/app.mjs', import.meta.url), 'utf8')
	assert.equal((gateway.match(/noteAppRequest\(/g) ?? []).length, 1)
	assert.equal(daemon.includes('noteAppRequest'), false)
	assert.equal(web.includes('noteAppRequest'), false)
	assert.equal(web.includes('app-requests'), false)
})

test('a remote app key is not recorded', () => {
	const gateway = readFileSync(new URL('../omarchyd/apps.mjs', import.meta.url), 'utf8')
	const start = gateway.indexOf('async function openGateway')
	const open = gateway.slice(start, gateway.indexOf('async function viewPortFor', start))
	const finishAt = open.indexOf("res.on('finish'")
	assert.ok(finishAt !== -1)
	const finish = open.slice(finishAt, open.indexOf('r.pipe(res)', finishAt))
	const guard = finish.search(/if\s*\(\s*key\.startsWith\('remote:'\)\s*\)\s*return/)
	const note = finish.indexOf('noteAppRequest(')
	assert.ok(guard !== -1 && note !== -1 && guard < note)
})
