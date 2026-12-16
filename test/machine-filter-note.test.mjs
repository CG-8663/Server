import assert from 'node:assert/strict'
import {test} from 'node:test'

import {fleetStatus, guestListed, guestListStatus, guestReach} from '../web/src/fleet/machineManagerLogic.ts'
import {cleanTutorials, dismissTutorial, MACHINES_FILTER_TIP} from '../web/src/tutorials.ts'

test('the shown count sits beside the fleet count only when it says something new', () => {
	assert.deepEqual(fleetStatus({shown: 30, total: 30, online: 3, filter: 'all'}), {shown: null, online: '3 of 30 online'})
	assert.deepEqual(fleetStatus({shown: 4, total: 30, online: 3, filter: 'physical'}), {shown: '4 of 30 shown', online: '3 of 30 online'})
	assert.deepEqual(fleetStatus({shown: 3, total: 30, online: 3, filter: 'online'}), {shown: null, online: '3 of 30 online'})
	assert.deepEqual(fleetStatus({shown: 1, total: 30, online: 3, filter: 'online'}), {shown: '1 of 30 shown', online: '3 of 30 online'})
	assert.deepEqual(fleetStatus({shown: 3, total: 30, online: 3, filter: 'physical'}), {shown: '3 of 30 shown', online: '3 of 30 online'})
	assert.deepEqual(fleetStatus({shown: 0, total: 30, online: 3, filter: 'virtual'}), {shown: null, online: '3 of 30 online'})
})

test('a host list counts how many are running, and adds a shown count only when the filter hides some', () => {
	assert.deepEqual(guestListStatus({shown: 5, total: 5, running: 3, filter: 'all'}), {shown: null, running: '3 of 5 running'})
	assert.deepEqual(guestListStatus({shown: 0, total: 0, running: 0, filter: 'all'}), {shown: null, running: '0 of 0 running'})
	assert.deepEqual(guestListStatus({shown: 3, total: 5, running: 3, filter: 'running'}), {shown: null, running: '3 of 5 running'})
	assert.deepEqual(guestListStatus({shown: 1, total: 5, running: 3, filter: 'running'}), {shown: '1 of 5 shown', running: '3 of 5 running'})
	assert.deepEqual(guestListStatus({shown: 2, total: 5, running: 3, filter: 'stopped'}), {shown: '2 of 5 shown', running: '3 of 5 running'})
	assert.deepEqual(guestListStatus({shown: 2, total: 5, running: 3, filter: 'all'}), {shown: '2 of 5 shown', running: '3 of 5 running'})
	assert.deepEqual(guestListStatus({shown: 0, total: 5, running: 3, filter: 'stopped'}), {shown: null, running: '3 of 5 running'})
	assert.equal(guestReach('running'), 'running')
	assert.equal(guestReach('stopped'), 'stopped')
	assert.equal(guestReach('frozen'), 'other')
	assert.equal(guestListed('running', 'running', 'web', ''), true)
	assert.equal(guestListed('stopped', 'running', 'web', ''), false)
	assert.equal(guestListed('other', 'all', 'web', ''), true)
	assert.equal(guestListed('other', 'stopped', 'web', ''), false)
	assert.equal(guestListed('running', 'all', 'web', 'db'), false)
})

test('dismissing a note is remembered for the account, and restoring clears it', () => {
	assert.deepEqual(dismissTutorial([], MACHINES_FILTER_TIP), ['machines-filters'])
	assert.deepEqual(dismissTutorial(['machines-filters'], MACHINES_FILTER_TIP), ['machines-filters'])
	assert.deepEqual(cleanTutorials(['machines-filters', 'nope', 4]), ['machines-filters'])
	assert.deepEqual(cleanTutorials(null), [])
})
