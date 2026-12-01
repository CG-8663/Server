import assert from 'node:assert/strict'
import {test} from 'node:test'

import {rememberMove, settleMovePins} from '../web/src/fleet/pins.ts'

const from = {kind: 'machine', id: 'nixos-1', computer: 'server'}
const to = {kind: 'machine', id: 'nixos-1@jules', computer: 'abc'}

test('a container pin waits until the guest transfer finishes', () => {
	const pending = rememberMove({}, '0123456789abcdef', from, to)
	const running = settleMovePins(pending, [{id: '0123456789abcdef', state: 'running', kind: 'guest'}], [from])
	assert.equal(running.pending, pending)
	assert.deepEqual(running.pins, [from])
	const done = settleMovePins(pending, [{id: '0123456789abcdef', state: 'done', kind: 'guest'}], [from])
	assert.deepEqual(done.pending, {})
	assert.deepEqual(done.pins, [to])
	const failed = settleMovePins(pending, [{id: '0123456789abcdef', state: 'failed', kind: 'guest'}], [from])
	assert.deepEqual(failed.pending, {})
	assert.deepEqual(failed.pins, [from])
})
