import assert from 'node:assert/strict'
import {test} from 'node:test'

import {agentIdFromScreen, agentScreenId, joinedComputerScreen, openMachineTerminal, openRemoteDesktop, remoteDesktopId} from '../web/src/desktop/openScreen.ts'

test('a joined computer’s screen has one id', () => {
	assert.equal(agentScreenId('0123456789ab'), 'agent-0123456789ab')
	assert.equal(agentIdFromScreen('agent-0123456789ab'), '0123456789ab')
	assert.equal(agentIdFromScreen('agent-0123456789abextra'), null)
	assert.equal(agentIdFromScreen('agent-xyz'), null)
	assert.equal(agentIdFromScreen('desktop'), null)
	assert.equal(agentIdFromScreen('vm-1'), null)
	assert.deepEqual(joinedComputerScreen('0123456789ab', 'Jules'), {id: 'agent-0123456789ab', name: 'Jules', state: 'running'})
})

test('this server, a joined computer, and a virtual machine open one remote desktop', () => {
	assert.equal(remoteDesktopId({kind: 'server'}), 'desktop')
	assert.equal(remoteDesktopId({kind: 'computer', id: '0123456789ab', name: 'Jules'}), 'agent-0123456789ab')
	assert.equal(remoteDesktopId({kind: 'guest', id: 'vm-1', name: 'Ubuntu'}), 'vm-1')
	const opened = []
	const pages = []
	const desk = {openConsole: (id, name) => opened.push([id, name ?? null])}
	const onPage = (id) => pages.push(id)
	openRemoteDesktop(desk, {kind: 'server'}, onPage)
	openRemoteDesktop(desk, {kind: 'computer', id: '0123456789ab', name: 'Jules'}, onPage)
	openRemoteDesktop(desk, {kind: 'guest', id: 'vm-1', name: 'Ubuntu'}, onPage)
	openRemoteDesktop(null, {kind: 'server'}, onPage)
	openRemoteDesktop(null, {kind: 'computer', id: '0123456789ab', name: 'Jules'}, onPage)
	openRemoteDesktop(null, {kind: 'guest', id: 'vm-1', name: 'Ubuntu'}, onPage)
	openRemoteDesktop(null, {kind: 'server'})
	assert.deepEqual(opened, [
		['desktop', null],
		['agent-0123456789ab', 'Jules'],
		['vm-1', 'Ubuntu'],
	])
	assert.deepEqual(pages, ['desktop', 'agent-0123456789ab', 'vm-1'])
})

test('this server, a joined computer, and a virtual machine open one terminal', () => {
	const opened = []
	const pages = []
	const desk = {openTerminal: (app, input, agent) => opened.push([app ?? null, input ?? null, agent ?? null])}
	const onPage = (target) => pages.push(target.kind)
	openMachineTerminal(desk, {kind: 'server'}, onPage)
	openMachineTerminal(desk, {kind: 'computer', id: '0123456789ab', name: 'Jules', input: 'ls'}, onPage)
	openMachineTerminal(desk, {kind: 'guest', id: 'agent-vm', name: 'Ubuntu'}, onPage)
	openMachineTerminal(null, {kind: 'server'}, onPage)
	openMachineTerminal(null, {kind: 'computer', id: '0123456789ab', name: 'Jules'}, onPage)
	openMachineTerminal(null, {kind: 'guest', id: 'agent-vm', name: 'Ubuntu'}, onPage)
	openMachineTerminal(null, {kind: 'server'})
	assert.deepEqual(opened, [
		[null, null, null],
		[null, 'ls', {id: '0123456789ab', name: 'Jules'}],
		[null, null, {id: 'agent-vm', name: 'Ubuntu'}],
	])
	assert.deepEqual(pages, ['server', 'computer', 'guest'])
})
