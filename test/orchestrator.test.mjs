import assert from 'node:assert/strict'
import {test} from 'node:test'

import {onOrchestratorTab} from '../web/src/fleet/orchestratorLogic.ts'

const none = {kind: 'computer'}

test('terminals are this server, a granted computer or virtual machine, or a container that can open one', () => {
	assert.equal(onOrchestratorTab('terminals', {kind: 'server', serverShell: true}), true)
	assert.equal(onOrchestratorTab('terminals', {kind: 'server', serverShell: false}), false)
	assert.equal(onOrchestratorTab('terminals', {kind: 'computer', terminal: true}), true)
	assert.equal(onOrchestratorTab('terminals', {kind: 'guest', terminal: true}), true)
	assert.equal(onOrchestratorTab('terminals', {kind: 'guest', terminal: false}), false)
	assert.equal(onOrchestratorTab('terminals', {kind: 'container', terminal: true}), true)
	assert.equal(onOrchestratorTab('terminals', {kind: 'container', terminal: false}), false)
})

test('connector updates and installs skip this server', () => {
	assert.equal(onOrchestratorTab('connector', {kind: 'server', hasConnector: true}), false)
	assert.equal(onOrchestratorTab('connector', {kind: 'computer', hasConnector: true}), true)
	assert.equal(onOrchestratorTab('connector', {kind: 'guest', canInstallConnector: true}), true)
	assert.equal(onOrchestratorTab('connector', {kind: 'container', hasConnector: true}), true)
	assert.equal(onOrchestratorTab('connector', {kind: 'container'}), false)
})

test('the other tabs follow the operation, not the machine kind alone', () => {
	assert.equal(onOrchestratorTab('os', {...none, osUpdate: true}), true)
	assert.equal(onOrchestratorTab('os', none), false)
	assert.equal(onOrchestratorTab('backup', {kind: 'server', canBackup: true}), true)
	assert.equal(onOrchestratorTab('backup', {kind: 'guest', canBackup: false}), false)
	assert.equal(onOrchestratorTab('snapshot', {kind: 'guest', canSnapshot: true}), true)
	assert.equal(onOrchestratorTab('snapshot', {kind: 'computer', canSnapshot: true}), true)
	assert.equal(onOrchestratorTab('snapshot', {kind: 'server', canSnapshot: false}), false)
	assert.equal(onOrchestratorTab('move', {kind: 'container', canMove: true}), true)
	assert.equal(onOrchestratorTab('move', {kind: 'computer', canMove: false}), false)
})
