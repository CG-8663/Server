import assert from 'node:assert/strict'
import {test} from 'node:test'

import {installLxcConnector, lxcConnectorAbilities, lxcConnectorAllowList} from '../omarchyd/lxc-install.mjs'
import {createContainers} from '../omarchyd/containers.mjs'
import {RpcError} from '../omarchyd/rpc.mjs'

test('lxc abilities omit desktop, storage, and vms', () => {
	const abilities = lxcConnectorAbilities()
	assert.equal(abilities.terminal, true)
	assert.equal(abilities.files, true)
	assert.equal(abilities.backup, true)
	assert.equal(abilities.manage, true)
	assert.equal(abilities.services, true)
	assert.equal(abilities.desktop, undefined)
	assert.equal(lxcConnectorAllowList(abilities), 'terminal,files,manage,backup,services')
	assert.equal(lxcConnectorAllowList({...abilities, desktop: true, storage: true, vms: true}), 'terminal,files,manage,backup,services')
})

test('lxc install pairs with containerOf and runs exec', async () => {
	const calls = []
	const pair = async (input) => {
		calls.push(['pair', input])
		return {token: 't', ca: 'a'.repeat(64), source: 'https://example.test', port: 7780, addresses: [{address: '10.0.0.1'}]}
	}
	const run = async (args, opts = {}) => {
		calls.push(['incus', args, opts.input ? 'with-input' : ''])
		return ''
	}
	await installLxcConnector({
		name: 'web',
		username: 'joseph',
		osId: 'debian',
		run,
		pair,
		listAgents: async () => [{containerOf: 'web'}],
		caCertificate: async () => '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
		sleep: async () => {},
		enrollTimeoutMs: 100,
	})
	assert.equal(calls[0][0], 'pair')
	assert.equal(calls[0][1].containerOf, 'web')
	assert.equal(calls[0][1].desktop, undefined)
	assert.equal(calls[0][1].storage, undefined)
	assert.equal(calls[0][1].vms, undefined)
	assert.equal(calls[0][1].terminal, true)
	assert.equal(calls[0][1].files, true)
	assert.ok(calls.some((c) => c[0] === 'incus'))
})

test('Update connector is offered for an online connector, including one that is current', async () => {
	const {readFile} = await import('node:fs/promises')
	const ui = await readFile(new URL('../web/src/swarm/Swarm.tsx', import.meta.url), 'utf8')
	const at = ui.indexOf('label="Update connector"')
	assert.ok(at > 0)
	const before = ui.slice(Math.max(0, at - 500), at)
	assert.equal(before.includes('updateAvailable'), false)
	assert.match(ui, /connectorUpdate\?\.summary/)
})

test('the container page offers Install connector for the owner', async () => {
	const {readFile} = await import('node:fs/promises')
	const ui = await readFile(new URL('../web/src/containers/Containers.tsx', import.meta.url), 'utf8')
	assert.match(ui, /containers\.installConnector/)
	assert.match(ui, /mutate<\{status: string; message\?: string\}>\('containers\.installConnector', \{name: c\.name, \.\.\.hostInput, username\}\)/)
	assert.match(ui, /Install connector/)
	assert.match(ui, /const \[installConnector, setInstallConnector\] = useState\(true\)/)
	assert.match(ui, /canInstallConnector && installConnector/)
	assert.match(ui, /linuxConnectorOs\(image\.os\)/)
	assert.match(ui, /connectorUsername/)
	assert.match(ui, /Account inside the container/)
	assert.match(ui, /<SwitchRow[\s\S]*label="Install connector"/)
	assert.match(ui, /containerAgent/)
	assert.match(ui, /linuxConnectorOs/)
	assert.match(ui, /<ConnectorControls/)
})

test('containers.installConnector requires a running container and a username', async () => {
	const rows = [{name: 'web', type: 'container', status: 'Stopped', config: {'image.os': 'Debian'}, devices: {}, expanded_devices: {}, state: {}}]
	const run = async (args) => {
		if (args[0] === 'list') return JSON.stringify(rows)
		if (args[0] === 'query') return JSON.stringify({environment: {server_version: '6.8', project: 'user-1000'}})
		return ''
	}
	const pairCalls = []
	const ct = createContainers({
		run,
		connector: {
			pair: async (input) => {
				pairCalls.push(input)
				return {token: 't', ca: 'a'.repeat(64), source: 'https://example.test', port: 7780, addresses: [{address: '10.0.0.1'}]}
			},
			list: async () => [],
			caCertificate: async () => '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
		},
	})
	await assert.rejects(() => ct.procedures['containers.installConnector'].run({name: 'web'}), (e) => e instanceof RpcError && e.code === 'PRECONDITION_FAILED')
	rows[0].status = 'Running'
	await assert.rejects(() => ct.procedures['containers.installConnector'].run({name: 'web'}), (e) => e instanceof RpcError && /account|username/i.test(e.message))
	assert.deepEqual(pairCalls, [])
})

test('installConnector on another computer runs inside that container', async () => {
	const host = 'a97bfffb5c03'
	const calls = []
	let execs = 0
	const local = []
	const run = async (args) => {
		local.push(args)
		if (args[0] === 'list') return '[]'
		if (args[0] === 'query') return JSON.stringify({environment: {server_version: '6.8', project: 'user-1000'}})
		return ''
	}
	const ct = createContainers({
		run,
		connectorEnrollTimeoutMs: 400,
		connector: {
			pair: async (input) => {
				calls.push({action: 'pair', input})
				return {token: 't', ca: 'a'.repeat(64), source: 'https://example.test', port: 7780, addresses: [{address: '10.0.0.1'}]}
			},
			list: async () => {
				const agents = [{id: host, name: 'jules', online: true, allowed: {containers: true}, on: {containers: true}}]
				if (execs > 0) agents.push({id: 'bbbbbbbbbbbb', containerOf: 'debian-forky-1', online: true})
				return agents
			},
			call: async (id, action, args) => {
				calls.push({id, action, args})
				if (action === 'lxc-list') return [{name: 'debian-forky-1', type: 'container', status: 'Running', config: {'image.os': 'Debian'}}]
				if (action === 'lxc-guest-exec') {
					execs += 1
					assert.equal(args.command, undefined)
					assert.equal(typeof args.path, 'string')
					return {ok: true}
				}
				throw new Error(`unexpected ${action}`)
			},
			caCertificate: async () => '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
		},
	})
	const out = await ct.procedures['containers.installConnector'].run({name: 'debian-forky-1', hostId: host, username: 'joseph'})
	assert.equal(out.status, 'started')
	const end = Date.now() + 3_000
	let guest = []
	while (Date.now() < end) {
		guest = calls.filter((c) => c.action === 'lxc-guest-exec')
		if (guest.some((c) => c.args?.path === 'runuser')) break
		await new Promise((r) => setTimeout(r, 20))
	}
	assert.equal(guest[0].id, host)
	assert.equal(guest[0].args.name, 'debian-forky-1')
	assert.equal(guest[0].args.path, 'bash')
	assert.match(guest[0].args.args.join(' '), /useradd|id /)
	assert.equal(guest.some((c) => c.args.path === 'loginctl'), true)
	assert.equal(guest.some((c) => c.args.path === 'runuser'), true)
	assert.equal(local.some((args) => args[0] === 'exec' || args[0] === 'console'), false)
	assert.equal(calls.some((c) => c.action === 'pair' && c.input.containerOf === 'debian-forky-1'), true)
	const rows = await ct.procedures['containers.list'].run()
	const row = rows.find((c) => c.name === 'debian-forky-1')
	assert.equal(row?.error ?? null, null)
})
