import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'

import {installTargetId} from '../omarchyd/install-target.mjs'
import {computerInstallInput, confirmInstallTarget, filterInstallTargets, guestInstallInput, installAsksForMachine, installKindLabel, installTargets, installsOf, keepStartedChoice, machineCountLabel, pickerInstallTargets, readyInstallCount, SERVER_INSTALL_ID, showInstallPicker} from '../web/src/fleet/installTargets.ts'
import {matchThemeName} from '../web/src/swarm/themePicker.ts'
import {themeAction} from '../web/src/theme/themeAction.ts'

test('install targets list only machines that can take an install', () => {
	const targets = installTargets({
		serverName: 'Den',
		computers: [
			computerInstallInput({id: 'kitchen', name: 'Kitchen', online: true}),
			computerInstallInput({id: 'loft', name: 'Loft', online: true}),
			computerInstallInput({id: 'garage', name: 'Garage', online: false}),
		],
		guests: [
			guestInstallInput({id: 'ubuntu', name: 'Ubuntu lab', state: 'running', connector: true}),
			guestInstallInput({id: 'haos', name: 'HA OS', state: 'running'}),
			guestInstallInput({id: 'win', name: 'Windows', state: 'stopped', connector: true}),
		],
	})
	assert.deepEqual(
		targets.map((t) => [t.id, t.ability]),
		[
			[SERVER_INSTALL_ID, 'ready'],
			['kitchen', 'ready'],
			['loft', 'ready'],
			['ubuntu', 'ready'],
		],
	)
	assert.equal(targets[0].name, 'Den')
	assert.ok(targets.every((t) => t.ability === 'ready'), 'offline / non-connector rows must not appear')
	assert.equal(
		targets.some((t) => t.id === 'garage' || t.id === 'haos' || t.id === 'win'),
		false,
		'offline connector, guest without connector, and stopped guest stay out of the list',
	)
	assert.equal(installKindLabel('guest'), 'Virtual machine')
	assert.equal(confirmInstallTarget({id: 'kitchen', ability: 'ready'}), 'kitchen')
	assert.equal(confirmInstallTarget({id: 'kitchen', ability: 'offline'}), null)
	assert.equal(confirmInstallTarget({id: SERVER_INSTALL_ID, ability: 'ready'}), SERVER_INSTALL_ID)
	assert.equal(confirmInstallTarget(null), null)
})

test('a guest without an online connector is never an install target', () => {
	const targets = installTargets({
		serverName: 'Den',
		computers: [computerInstallInput({id: 'kitchen', name: 'Kitchen', online: false})],
		guests: [
			guestInstallInput({id: 'lab', name: 'Lab', state: 'running', connector: false}),
			guestInstallInput({id: 'lab2', name: 'Lab 2', state: 'running'}),
		],
	})
	assert.deepEqual(
		targets.map((t) => t.id),
		[SERVER_INSTALL_ID],
	)
})

test('the store lists a virtual machine that is not running and offers start', () => {
	const targets = pickerInstallTargets({
		serverName: 'Den',
		computers: [
			computerInstallInput({id: 'kitchen', name: 'Kitchen', online: true}),
			computerInstallInput({id: 'garage', name: 'Garage', online: false}),
		],
		guests: [
			guestInstallInput({id: 'ubuntu', name: 'Ubuntu lab', state: 'running', connector: true}),
			guestInstallInput({id: 'haos', name: 'HA OS', state: 'stopped', connector: true}),
			guestInstallInput({id: 'win', name: 'Windows', state: 'running', connector: false}),
			guestInstallInput({id: 'pause', name: 'Paused box', state: 'suspended', connector: false}),
		],
	})
	assert.deepEqual(
		targets.map((t) => [t.id, t.ability, t.start ?? '', t.reason]),
		[
			[SERVER_INSTALL_ID, 'ready', '', ''],
			['kitchen', 'ready', '', ''],
			['haos', 'offline', 'start', 'Offline'],
			['pause', 'offline', 'resume', 'Paused'],
			['ubuntu', 'ready', '', ''],
			['win', 'needs-connector', '', 'Install the connector on Windows before apps can be installed there.'],
		],
	)
	assert.equal(targets.some((t) => t.id === 'garage'), false)
})

test('install asks for a machine only when the store is not already aimed and more than one can take it', () => {
	assert.equal(installAsksForMachine(true, 4), false)
	assert.equal(installAsksForMachine(false, 1), false)
	assert.equal(installAsksForMachine(false, 0), false)
	assert.equal(installAsksForMachine(false, 2), true)
})

test('a stopped guest does not make the store ask which machine', () => {
	const targets = pickerInstallTargets({
		serverName: 'Den',
		computers: [],
		guests: [guestInstallInput({id: 'haos', name: 'HA OS', state: 'stopped', connector: true})],
	})
	assert.equal(readyInstallCount(targets), 1)
	assert.equal(installAsksForMachine(false, readyInstallCount(targets)), false)
})

test('the machine list stays up when the chosen computer can no longer take the install', () => {
	assert.equal(showInstallPicker(false, true, true, true), true)
	assert.equal(showInstallPicker(true, true, false, true), false)
	assert.equal(showInstallPicker(false, false, true, true), false)
	assert.equal(showInstallPicker(false, false, false, true), true)
	assert.equal(showInstallPicker(false, false, false, false), false)
})

test('a guest that finishes starting does not replace a machine chosen later', () => {
	assert.deepEqual(keepStartedChoice('guest', 'other', true), {startingId: null, chosenId: 'other'})
	assert.deepEqual(keepStartedChoice('guest', 'guest', false), {startingId: 'guest', chosenId: 'guest'})
	assert.deepEqual(keepStartedChoice('guest', 'guest', true), {startingId: null, chosenId: 'guest'})
	assert.deepEqual(keepStartedChoice(null, 'server', true), {startingId: null, chosenId: 'server'})
})

test('a machine filter matches the name and physical or virtual', async () => {
	const targets = installTargets({
		serverName: 'Den',
		computers: [
			computerInstallInput({id: 'kitchen', name: 'Kitchen', online: true}),
			computerInstallInput({id: 'loft', name: 'Loft', online: true}),
		],
		guests: [guestInstallInput({id: 'ubuntu', name: 'Ubuntu lab', state: 'running', connector: true})],
	})
	assert.deepEqual(filterInstallTargets(targets, '', 'all').map((t) => t.id), ['server', 'kitchen', 'loft', 'ubuntu'])
	assert.deepEqual(filterInstallTargets(targets, '  kit ', 'all').map((t) => t.id), ['kitchen'])
	assert.deepEqual(filterInstallTargets(targets, '', 'physical').map((t) => t.id), ['server', 'kitchen', 'loft'])
	assert.deepEqual(filterInstallTargets(targets, 'lab', 'physical').map((t) => t.id), [])
	assert.deepEqual(filterInstallTargets(targets, '', 'virtual').map((t) => t.id), ['ubuntu'])
	assert.deepEqual(filterInstallTargets(targets, 'den', 'physical').map((t) => t.id), ['server'])
	const store = await readFile(new URL('../web/src/screens/Store.tsx', import.meta.url), 'utf8')
	assert.match(store, /id: 'all', label: 'All'/)
	assert.match(store, /id: 'physical', label: 'Physical'/)
	assert.match(store, /id: 'virtual', label: 'Virtual'/)
	assert.doesNotMatch(store, /label: 'Computers'/)
	assert.doesNotMatch(store, /label: 'Virtual machines'/)
})

test('an app count is shown only when it is on more than one machine', () => {
	assert.equal(machineCountLabel(0), null)
	assert.equal(machineCountLabel(1), null)
	assert.equal(machineCountLabel(2), '2')
	assert.equal(installsOf('jellyfin', [{appIds: ['jellyfin']}, {appIds: ['jellyfin', 'code']}, {appIds: []}]), 2)
	assert.equal(installsOf('code', [{appIds: ['jellyfin']}]), 0)
})

test('an install target id is this server, another machine, or unusable', () => {
	assert.equal(installTargetId(undefined), null)
	assert.equal(installTargetId(''), null)
	assert.equal(installTargetId('server'), null)
	assert.equal(installTargetId('kitchen'), 'kitchen')
	assert.equal(installTargetId('abc123'), 'abc123')
	assert.equal(installTargetId('../secret'), false)
	assert.equal(installTargetId('has space'), false)
})

test('theme changes go through one action', () => {
	assert.deepEqual(themeAction({kind: 'server', slug: 'tokyo-night'}), {path: 'omarchy.setTheme', input: {slug: 'tokyo-night'}})
	assert.deepEqual(themeAction({kind: 'computer', id: 'kitchen', theme: 'osaka-jade'}), {path: 'swarm.action', input: {id: 'kitchen', name: 'theme-set', theme: 'osaka-jade'}})
	assert.match(themeAction({kind: 'guest', name: 'HA OS'}).error ?? '', /connector on HA OS/)
	assert.equal(matchThemeName(['Tokyo Night', 'osaka-jade'], 'tokyo-night'), 'Tokyo Night')
	assert.equal(matchThemeName(['osaka-jade'], 'missing'), 'missing')
})
