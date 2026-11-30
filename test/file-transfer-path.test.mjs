import assert from 'node:assert/strict'
import {test} from 'node:test'

import {createFileTransfer, locateTransferPath} from '../omarchyd/file-transfer.mjs'

test('locateTransferPath accepts server paths and readable computer paths', () => {
	assert.deepEqual(locateTransferPath('/Home/Notes'), {kind: 'server', path: '/Home/Notes'})
	assert.equal(locateTransferPath('/Home/../etc'), null)
	assert.deepEqual(locateTransferPath('::computer/kitchen/Docs/a.txt'), {
		kind: 'computer',
		id: 'kitchen',
		rel: 'Docs/a.txt',
		path: '::computer/kitchen/Docs/a.txt',
	})
	assert.deepEqual(locateTransferPath('::computer/abc123'), {kind: 'computer', id: 'abc123', rel: '', path: '::computer/abc123'})
	assert.equal(locateTransferPath('::computer/../secret'), null)
	assert.equal(locateTransferPath('::guest/abc'), null)
	assert.equal(locateTransferPath(''), null)
	assert.deepEqual(locateTransferPath('::container/server/web/etc/hosts'), {
		kind: 'container',
		hostId: 'server',
		name: 'web',
		path: '/etc/hosts',
		place: '::container/server/web/etc/hosts',
	})
})

test('a move inside one container stays on that container', async () => {
	const carried = []
	const transfer = createFileTransfer({
		files: {},
		fleet: {},
		incus: {
			carry: async (place, dest, opts) => {
				carried.push({place, dest, opts})
				return {path: '/root/renamed.txt'}
			},
		},
	})
	const next = await transfer.transfer({
		mode: 'move',
		path: '::container/server/web/root/hello.txt',
		toDirectory: '::container/server/web/root',
	})
	assert.equal(next, '::container/server/web/root/renamed.txt')
	assert.equal(carried[0].opts.cut, true)
	assert.equal(carried[0].dest.folder, '/root')
})
