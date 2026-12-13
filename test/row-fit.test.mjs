import assert from 'node:assert/strict'
import {test} from 'node:test'

import {ACTION_BUTTON, NAME_CAP, extraActionCount, fittedExtras} from '../web/src/fleet/rowFit.ts'

test('a capped name leaves room for the reserved buttons before any extra action', () => {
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

test('the more button is left off when every extra action fits beside the pinned buttons', () => {
	const leading = 80
	const pinned = 3
	const row = leading + NAME_CAP + (pinned + 2) * ACTION_BUTTON
	assert.equal(fittedExtras(row, 400, leading, pinned, 2), 2)
	assert.equal(fittedExtras(row, 400, leading, pinned, 3), 1)
	assert.equal(fittedExtras(row, 400, leading, pinned, 0), 0)
})

test('a short name fits every extra action without reserving an empty more button', () => {
	const leading = 80
	const pinned = 3
	const row = leading + NAME_CAP + pinned * ACTION_BUTTON
	assert.equal(fittedExtras(row, 400, leading, pinned, 2), 0)
	assert.equal(fittedExtras(row, 40, leading, pinned, 2), 2)
})
