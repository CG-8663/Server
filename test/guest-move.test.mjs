import assert from 'node:assert/strict'
import {test} from 'node:test'

import {buildMovePreview, classifySpace, combineLiveCapabilities, estimateVmBackupBytes, requireConnectorCurrent, SESSION_LIVE_REASON} from '../omarchyd/guest-move.mjs'

test('live refuses when free space is short', () => {
	const result = classifySpace({requiredBytes: 100, freeBytes: 50, mode: 'live'})
	assert.equal(result.ok, false)
	assert.equal(result.hard, true)
	assert.match(result.reason, /space/i)
})

test('offline warns when free space is short and still allows the move', () => {
	const result = classifySpace({requiredBytes: 100, freeBytes: 50, mode: 'offline'})
	assert.equal(result.ok, true)
	assert.equal(result.hard, false)
	assert.match(result.reason, /space/i)
})

test('enough free space passes both modes', () => {
	for (const mode of ['live', 'offline']) {
		const result = classifySpace({requiredBytes: 40, freeBytes: 50, mode})
		assert.equal(result.ok, true)
		assert.equal(result.hard, false)
		assert.equal(result.reason, undefined)
	}
})

test('a stale connector blocks the move', () => {
	const result = requireConnectorCurrent({updateAvailable: true, helperUpdateAvailable: false})
	assert.equal(result.ok, false)
	assert.match(result.reason, /connector/i)
})

test('a stale helper blocks the move', () => {
	const result = requireConnectorCurrent({updateAvailable: false, helperUpdateAvailable: true})
	assert.equal(result.ok, false)
	assert.match(result.reason, /connector/i)
})

test('a current connector allows the move', () => {
	const result = requireConnectorCurrent({updateAvailable: false, helperUpdateAvailable: false})
	assert.deepEqual(result, {ok: true})
})

test('backup size is the sum of disk bytes', () => {
	assert.equal(estimateVmBackupBytes([{sizeBytes: 10}, {sizeBytes: 5}, {}]), 15)
})

test('a missing grant blocks Offline and explains why Live is off', () => {
	const preview = buildMovePreview({destOnline: true, grantOk: false, connectorCurrent: true, requiredBytes: 10, freeBytes: 100})
	assert.equal(preview.grantOk, false)
	assert.equal(preview.offline.ok, false)
	assert.match(preview.offline.warnings.join(' '), /allowed/)
	assert.equal(preview.live.ok, false)
})

test('a stale connector blocks Offline', () => {
	const preview = buildMovePreview({destOnline: true, grantOk: true, connectorCurrent: false, requiredBytes: 10, freeBytes: 100})
	assert.equal(preview.connectorCurrent, false)
	assert.equal(preview.offline.ok, false)
	assert.match(preview.live.reason, /connector/i)
})

test('short space warns on Offline and keeps Live off', () => {
	const preview = buildMovePreview({destOnline: true, grantOk: true, connectorCurrent: true, requiredBytes: 100, freeBytes: 10})
	assert.equal(preview.offline.ok, true)
	assert.match(preview.offline.warnings.join(' '), /space/i)
	assert.equal(preview.live.ok, false)
	assert.match(preview.live.reason, /space/i)
})

test('Live is on when both hosts can migrate and the destination has room', () => {
	const preview = buildMovePreview({
		destOnline: true,
		grantOk: true,
		connectorCurrent: true,
		requiredBytes: 10,
		freeBytes: 100,
		liveCapable: {ok: true, needsRamMb: 1024},
	})
	assert.equal(preview.live.ok, true)
	assert.equal(preview.live.reason, undefined)
	assert.equal(preview.offline.ok, true)
})

test('a host that cannot live-migrate explains why', () => {
	const preview = buildMovePreview({
		destOnline: true,
		grantOk: true,
		connectorCurrent: true,
		requiredBytes: 10,
		freeBytes: 100,
		liveCapable: {ok: false, reason: SESSION_LIVE_REASON},
	})
	assert.equal(preview.live.ok, false)
	assert.match(preview.live.reason, /disks/)
	assert.match(preview.live.reason, /network/)
})

test('one host that cannot migrate blocks Live', () => {
	const combined = combineLiveCapabilities([{ok: true, needsRamMb: 512}, {ok: false, reason: SESSION_LIVE_REASON}])
	assert.equal(combined.ok, false)
	assert.equal(combined.reason, SESSION_LIVE_REASON)
})
