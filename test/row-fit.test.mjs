import assert from 'node:assert/strict'
import {test} from 'node:test'

import {ACTION_BUTTON, NAME_CAP, extraActionCount} from '../web/src/fleet/rowFit.ts'

test('a capped name leaves room for copy, paste, more, and open before any extra action', () => {
	const leading = 80
	const reserved = 4
	const tight = leading + NAME_CAP + reserved * ACTION_BUTTON
	assert.equal(extraActionCount(tight, 400, leading, reserved), 0)
	assert.equal(extraActionCount(tight + ACTION_BUTTON, 400, leading, reserved), 1)
})

test('a short name frees a slot the long name would have used', () => {
	const leading = 80
	const reserved = 4
	const row = leading + NAME_CAP + reserved * ACTION_BUTTON
	assert.equal(extraActionCount(row, 40, leading, reserved), Math.floor((NAME_CAP - 40) / ACTION_BUTTON))
})

test('an unmeasured row shows no extra actions', () => {
	assert.equal(extraActionCount(0, 40, 80, 4), 0)
})
