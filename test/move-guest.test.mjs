import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {canStartMove, initialMoveMode, moveDestinations, offlineShutdownPlan} from '../web/src/fleet/moveGuest.ts'

const sheet = readFileSync(new URL('../web/src/fleet/MoveGuestSheet.tsx', import.meta.url), 'utf8')
const phone = readFileSync(new URL('../web/src/machines/page/VmMachinePage.tsx', import.meta.url), 'utf8')
const containers = readFileSync(new URL('../web/src/containers/ContainerDetail.tsx', import.meta.url), 'utf8')
const options = readFileSync(new URL('../web/src/machines/page/OptionsSection.tsx', import.meta.url), 'utf8')

test('destinations are other computers that can run the guest', () => {
	const hosts = [
		{id: 'server', name: 'This server', grant: true},
		{id: 'abc123abc123', name: 'Kitchen', grant: true},
		{id: 'def456def456', name: 'Offline PC', grant: false},
		{id: 'aaaabbbbcccc', name: 'Inside a VM', grant: true, guest: true},
	]
	assert.deepEqual(
		moveDestinations(hosts, 'server').map((h) => h.id),
		['abc123abc123'],
	)
})

test('Live is the default only when the preview allows it', () => {
	assert.equal(initialMoveMode(false), 'offline')
	assert.equal(initialMoveMode(true), 'live')
	assert.equal(canStartMove('offline', {live: {ok: false, reason: 'Live move isn’t available yet.'}, offline: {ok: true, warnings: ['Not enough free space for this move.']}}), true)
	assert.equal(canStartMove('live', {live: {ok: false, reason: 'Live move isn’t available yet.'}, offline: {ok: true, warnings: []}}), false)
})

test('a guest with lent storage uses the same choices, and nothing lent keeps Live and Offline', () => {
	assert.match(sheet, /moveWalk\(/)
	assert.match(sheet, /walk\.show/)
	assert.match(sheet, /walk\.choices/)
	assert.match(sheet, /guestStopped/)
	assert.match(sheet, /You can leave this screen/)
	assert.match(sheet, /Live/)
	assert.match(sheet, /Offline/)
	assert.match(sheet, /offlineShutdownPlan/)
	assert.match(sheet, /restoreGate/)
	assert.match(sheet, /machines\.moveCancel/)
	assert.match(sheet, /containers\.moveCancel/)
	assert.match(sheet, /gate\.locked/)
})

test('Move to… is on machines and containers and prefers Offline when Live is off', () => {
	assert.match(sheet, /Move to/)
	assert.match(sheet, /useConfirm/)
	assert.match(sheet, /danger: true/)
	assert.match(sheet, /removed from this computer/)
	assert.match(sheet, /pins\.replace/)
	assert.match(sheet, /containerFleetId/)
	assert.match(sheet, /initialMoveMode/)
	assert.match(sheet, /Live/)
	assert.match(sheet, /Offline/)
	assert.match(sheet, /Shut down now\?/)
	assert.match(sheet, /offlineShutdownPlan/)
	assert.equal(offlineShutdownPlan('offline', 'running'), 'ask')
	assert.equal(offlineShutdownPlan('offline', 'stopping'), 'wait')
	assert.equal(offlineShutdownPlan('offline', 'stopped'), 'ready')
	assert.equal(offlineShutdownPlan('live', 'running'), 'ready')
	assert.match(phone, /onMove/)
	assert.match(phone, /OptionsSection/)
	assert.match(containers, /OptionsSection/)
	assert.match(options, /Move to…/)
})
