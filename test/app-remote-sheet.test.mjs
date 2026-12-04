import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {createApps} from '../omarchyd/apps.mjs'
import {createUsb} from '../omarchyd/usb.mjs'

const connector = join(import.meta.dirname, '../connector')

test('the connector shell and USB actions stay inside the app', () => {
	const out = execFileSync('python3', ['-c', `
import json, os, sys, tempfile
sys.path.insert(0, sys.argv[1])
import agent
assert "app-control" in agent.APP_MOVE_ACTIONS
assert "app-usb" in agent.APP_MOVE_ACTIONS
ps = json.dumps([{"Names": ["omarchy-notes_web_1"], "State": "running", "Labels": {"com.docker.compose.project": "omarchy-notes"}}])
assert agent.app_shell_container(ps, "omarchy-notes") == "omarchy-notes_web_1"
bad = json.dumps([{"Names": ["omarchy-notes-web;rm"], "State": "running"}])
assert agent.app_shell_container(bad, "omarchy-notes") == ""
argv = agent.app_shell_argv("notes", ps_text=ps, engine="podman")
assert argv[:4] == ["podman", "exec", "-i", "omarchy-notes_web_1"]
assert argv[-1] == "command -v bash >/dev/null 2>&1 && exec bash || exec sh"
assert "rm" not in argv[-1]
root = tempfile.mkdtemp()
os.environ["HOME"] = root
app = os.path.join(root, ".local/share/omarchy-connector/apps/notes")
os.makedirs(app)
with open(os.path.join(app, "compose.yml"), "w", encoding="utf-8") as fh:
    fh.write("services:\\n  web:\\n    image: nginx\\n")
missing = False
try:
    agent.app_control({"appId": "gone", "verb": "start"})
except RuntimeError as e:
    missing = "isn" in str(e)
assert missing
unknown = False
try:
    agent.app_control({"appId": "notes", "verb": "explode"})
except RuntimeError as e:
    unknown = str(e) == "Unknown action"
assert unknown
sysfs = os.path.join(root, "sys")
byid = os.path.join(root, "by-id")
dev = os.path.join(sysfs, "1-1")
os.makedirs(dev)
os.makedirs(os.path.join(sysfs, "1-1:1.0"))
for name, text in (("idVendor", "10c4"), ("idProduct", "ea60"), ("serial", "ABC123"), ("manufacturer", "Silicon"), ("product", "CP2102"), ("bDeviceClass", "00")):
    with open(os.path.join(dev, name), "w", encoding="utf-8") as fh:
        fh.write(text)
with open(os.path.join(sysfs, "1-1:1.0", "bInterfaceClass"), "w", encoding="utf-8") as fh:
    fh.write("02")
os.makedirs(byid)
tty = os.path.join(root, "ttyUSB0")
with open(tty, "w", encoding="utf-8") as fh:
    fh.write("")
os.symlink(tty, os.path.join(byid, "usb-Silicon_CP2102_ABC123"))
listed = agent.app_usb_list(sysfs, byid)
assert listed and listed[0]["id"] == "usb-Silicon_CP2102_ABC123"
assert listed[0]["path"] == "/dev/serial/by-id/usb-Silicon_CP2102_ABC123"
hub = os.path.join(sysfs, "1-2")
os.makedirs(hub)
for name, text in (("idVendor", "1d6b"), ("idProduct", "0002"), ("bDeviceClass", "09")):
    with open(os.path.join(hub, name), "w", encoding="utf-8") as fh:
        fh.write(text)
assert all(d["id"] != "1d6b-0002" for d in agent.app_usb_list(sysfs, byid))
wrote = agent.app_usb({"verb": "apply", "appId": "notes", "devices": ["usb-Silicon_CP2102_ABC123"]}, sysfs, byid)
assert wrote["applied"] == ["usb-Silicon_CP2102_ABC123"]
overlay = open(os.path.join(app, "compose.usb.yml"), encoding="utf-8").read()
assert "/dev/serial/by-id/usb-Silicon_CP2102_ABC123" in overlay
assert ".." not in overlay
assert agent._compose_files(app)[2:] == ["-f", "compose.usb.yml"]
rejected = False
try:
    agent.app_usb({"verb": "apply", "appId": "notes", "devices": ["../etc/passwd"]}, sysfs, byid)
except RuntimeError:
    rejected = True
assert rejected
cleared = agent.app_usb({"verb": "apply", "appId": "notes", "devices": []}, sysfs, byid)
assert cleared["applied"] == []
assert not os.path.exists(os.path.join(app, "compose.usb.yml"))
`, connector], {encoding: 'utf8'})
	assert.equal(out, '')
})

test('a remote app uses the same start, stop, logs, and USB actions', async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'app-remote-sheet-'))
	t.after(() => rm(root, {recursive: true, force: true}))
	const calls = []
	const remembered = []
	let rows = [
		{id: 'home-assistant', name: 'Home Assistant', computerId: 'a97bfffb5c03', computerName: 'Jules', state: 'running', remote: true, usbDevices: [{id: 'usb-Stick', name: 'Stick', vendorId: '10c4', productId: 'ea60', serial: 'ABC', path: '/dev/serial/by-id/usb-Stick'}]},
		{id: 'wiki', name: 'Wiki', computerId: '605691851ba3', computerName: 'Fedora', state: 'running', remote: true},
	]
	const hosts = {
		a97bfffb5c03: {id: 'a97bfffb5c03', name: 'Jules', online: true, server: false, container: false, guestOf: ''},
		'605691851ba3': {id: '605691851ba3', name: 'Fedora', online: true, server: false, container: false, guestOf: '7f0911e5'},
	}
	const apps = createApps({
		dataDir: join(root, 'data'),
		home: join(root, 'home'),
		healEveryMs: 24 * 60 * 60 * 1000,
		defaultStores: [],
		run: async () => { throw new Error('local engine') },
		remoteApps: async () => rows,
		appHost: async (id) => hosts[id] ?? null,
		callAgent: async (id, action, args) => {
			calls.push({id, action, args})
			if (action === 'app-control' && args.verb === 'state') return {state: 'running'}
			if (action === 'app-control' && args.verb === 'stop') return {state: 'stopped'}
			if (action === 'app-control' && args.verb === 'logs') return {logs: 'ready'}
			if (action === 'app-usb' && args.verb === 'list') return {devices: [{id: 'usb-Other', name: 'Other', vendorId: '10c4', productId: 'ea60', serial: 'ZZ', path: '/dev/serial/by-id/usb-Other', present: true}]}
			if (action === 'app-usb') return {applied: args.devices}
			return {}
		},
		rememberRemoteApp: async (_id, app) => remembered.push(app),
	})
	t.after(() => apps.close())
	await apps.ready
	const listed = await apps.procedures['apps.list'].run()
	const ha = listed.find((a) => a.id === 'home-assistant')
	const wiki = listed.find((a) => a.id === 'wiki')
	assert.equal(ha.computerKind, 'physical')
	assert.equal(wiki.computerKind, 'virtual')
	assert.equal(ha.usbDevices, undefined)
	assert.equal(calls.some((c) => c.action === 'app-control' && c.args.verb === 'state'), true)
	calls.length = 0
	await apps.procedures['apps.stop'].run({appId: 'home-assistant'})
	assert.deepEqual(calls.map((c) => c.action), ['app-control'])
	assert.equal(calls[0].args.verb, 'stop')
	assert.equal(remembered.at(-1).state, 'stopped')
	assert.equal(await apps.procedures['apps.logs'].run({appId: 'home-assistant'}), 'ready')
	const usb = createUsb({
		enumerate: async () => [],
		guests: {bindings: async () => []},
		remoteUsb: {
			inventory: (id) => apps.remoteUsbInventory(id),
			bind: (id, appId, deviceId) => apps.remoteUsbBind(id, appId, deviceId),
			unbind: (id, deviceId) => apps.remoteUsbUnbind(id, deviceId),
		},
	})
	rows = [{...rows[0], state: 'stopped'}, rows[1]]
	const bound = await usb.procedures['usb.attach'].run({deviceId: 'usb-Other', computerId: 'a97bfffb5c03', guest: {kind: 'app', id: 'home-assistant'}})
	assert.equal(bound.needsRestart, false)
	assert.equal(calls.some((c) => c.action === 'app-usb' && c.args.verb === 'apply'), true)
	assert.equal(remembered.at(-1).usbDevices.some((d) => d.id === 'usb-Other'), true)
	await assert.rejects(usb.procedures['usb.list'].run({computerId: '605691851ba3'}), /physical computer/)
})
