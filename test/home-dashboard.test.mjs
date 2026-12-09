import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {guestCommandOut, readPlaces, readRequestEvents, readSignIns, signInTargets} from '../omarchyd/home-reads.mjs'
import {machinesInSet} from '../web/src/fleet/machineLimit.ts'
import {dashboardShown, DASHBOARD_WIDGETS} from '../web/src/home/widgets.ts'
import {orderDialList} from '../web/src/fleet/dayLine.ts'
import {addWatts, appsWidget, graphicsWatts, machinesCount, mapWidget, networkListRank, performanceLines, peopleWidget, powerCaption, shownReading, transfersReading, wattsText, WIDGET_SECTIONS} from '../web/src/home/registry.ts'

const dash = readFileSync(new URL('../web/src/home/Dashboard.tsx', import.meta.url), 'utf8')
const home = readFileSync(new URL('../web/src/screens/Home.tsx', import.meta.url), 'utf8')
const registry = readFileSync(new URL('../web/src/home/registry.ts', import.meta.url), 'utf8')
const region = readFileSync(new URL('../web/src/fleet/StatRegion.tsx', import.meta.url), 'utf8')
const machinesScreen = readFileSync(new URL('../web/src/screens/Machines.tsx', import.meta.url), 'utf8')
const desktop = readFileSync(new URL('../web/src/desktop/Desktop.tsx', import.meta.url), 'utf8')
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8')
const signInsSrc = readFileSync(new URL('../omarchyd/sign-ins.mjs', import.meta.url), 'utf8')
const machineLimitSrc = readFileSync(new URL('../web/src/fleet/machineLimit.ts', import.meta.url), 'utf8')
const daemon = readFileSync(new URL('../omarchyd/server.mjs', import.meta.url), 'utf8')
const allowed = readFileSync(new URL('../server/app.mjs', import.meta.url), 'utf8')

const NAMES = ['CPU', 'Memory', 'Storage', 'Network', 'GPU', 'Battery', 'Power', 'Machines', 'Virtual machines', 'Containers', 'Apps', 'People', 'Requests', 'Transfers', 'Map']

test('the pencil opens a Dashboard sheet that lists every widget by name', () => {
	assert.match(dash, /aria-label="Choose what Home shows"/)
	assert.match(dash, /<SheetHeader title="Dashboard"/)
	assert.match(dash, /<Sheet /)
	const sheetAt = dash.indexOf('<Sheet')
	const mapAt = dash.indexOf('DASHBOARD_WIDGETS.map((w) =>')
	assert.ok(sheetAt !== -1 && mapAt > sheetAt)
	assert.match(dash, /\{w\.name\}/)
	assert.deepEqual(
		DASHBOARD_WIDGETS.map((w) => w.name),
		NAMES,
	)
	assert.equal(dash.includes('Pinned'), false)
	const sectionsAt = dash.indexOf('<SectionOrder')
	assert.ok(sectionsAt > sheetAt && mapAt > sectionsAt)
})

test('the pencil lists sections with named move buttons and a drag handle', () => {
	assert.match(dash, /id="dash-sections-label"/)
	assert.match(dash, />\s*Sections\s*</)
	assert.match(dash, /aria-labelledby="dash-sections-label"/)
	assert.match(dash, /aria-label=\{`Move \$\{section\.name\} up`\}/)
	assert.match(dash, /aria-label=\{`Move \$\{section\.name\} down`\}/)
	assert.match(dash, /aria-label=\{`Reorder \$\{section\.name\}`\}/)
	assert.match(dash, /disabled=\{i === 0\}/)
	assert.match(dash, /disabled=\{i === order\.length - 1\}/)
	assert.match(dash, /moveDashboardSection/)
	assert.match(dash, /placeDashboardSection/)
	assert.match(dash, /onPointerDown/)
	assert.match(dash, /ArrowUp/)
	assert.match(dash, /ArrowDown/)
	assert.match(dash, /role="status"/)
	assert.match(dash, /aria-setsize=\{order\.length\}/)
	assert.match(dash, /pointercancel/)
	assert.match(dash, /setDashboardSections/)
	assert.equal(dash.includes('Pinned'), false)
})

test('the pencil writes dashboardWidgets through toggleDashboardWidget', () => {
	assert.match(dash, /setDashboardWidgets\(toggleDashboardWidget\(dashboardWidgets \?\? null, w\.id,/)
	assert.match(region, /dashboardWidgets: prefs\.dashboardWidgets \?\? null, setDashboardWidgets/)
	assert.match(region, /const setDashboardWidgets = \(next: Prefs\['dashboardWidgets'\]\) => \{\n\t\tsetPrefs\(\(current\) => \(\{\.\.\.current, dashboardWidgets: next \?\? null\}\)\)\n\t\}/)
	const start = region.indexOf('const setDashboardWidgets')
	const setter = region.slice(start, region.indexOf('const set', start + 1))
	assert.equal(setter.includes('statPicks'), false)
	assert.equal(setter.includes('tempPicks'), false)
	assert.equal(setter.includes('statView'), false)
})

test('every widget forced off says Nothing shown and does not draw the rings', () => {
	assert.match(dash, /const allOff = DASHBOARD_WIDGETS\.every\(\(w\) => !dashboardShown\(w\.id, dashboardWidgets \?\? null\)\)/)
	assert.match(dash, /const metersOff = allOff \|\| \(now == null && overTime == null && activity == null && places == null\)/)
	const shown = dash.indexOf('<b>Nothing shown</b>')
	const pins = dash.indexOf('aria-label="Pins"')
	assert.ok(shown !== -1 && pins > shown)
	const offBranch = dash.slice(shown, pins)
	assert.equal(offBranch.includes('sectionBody'), false)
	assert.equal(offBranch.includes('<h2>'), false)
	assert.equal(offBranch.includes('{now}'), false)
	assert.equal(offBranch.includes('GaugeCluster'), false)
})

test('the shell draws the saved section order and Home still authors the pins', () => {
	assert.match(dash, /<h2>\{section\.name\}<\/h2>/)
	assert.match(dash, /const order = sectionOrder\(dashboardSections\)/)
	assert.match(dash, /return sectionBody\(id\)/)
	const mapAt = dash.indexOf('order.map')
	const pins = dash.indexOf('aria-label="Pins"')
	assert.ok(mapAt !== -1 && pins !== -1 && mapAt < pins)
	assert.match(dash, /aria-label="Pins">\{pins\}/)
	assert.match(home, /const now =/)
	assert.match(home, /const overTime =/)
	assert.match(home, /<Dashboard now=\{now\} overTime=\{overTime\}/)
	assert.equal(home.includes('Up {duration'), false)
	assert.equal(home.includes('apps running'), false)
	assert.equal(home.includes('className="facts"'), false)
	assert.equal(home.includes('swarm online'), false)
	assert.equal(home.includes('formatTemp('), false)
	assert.match(home, /Nothing is pinned/)
	assert.match(home, /machinePins\.length > 0 && \([\s\S]*<h2>Pinned machines<\/h2>/)
	const openPin = home.slice(home.indexOf('const openPin'), home.indexOf('const pins ='))
	assert.match(openPin, /onOpenApp\(app\)/)
	assert.match(openPin, /if \(desk\) \{/)
	assert.match(openPin, /desk\.open\('machine', \{machine: \{kind: member\.kind, id: member\.id\}, name: member\.name\}\)/)
	assert.match(openPin, /openFleetMember\(\{kind: member\.kind, id: member\.id\}\)/)
	assert.match(home, /<Gauges fleet=\{rings\} onOpen=\{setGauge\}/)
	assert.match(home, /pins=\{pins\}/)
})

test("today's rings hide when that widget is off, and the percents stay", () => {
	assert.match(home, /const \{dashboardWidgets\} = useStatView\(\)/)
	assert.match(home, /function ringId\(k: string\): DashboardWidgetId \| null \{/)
	assert.match(home, /if \(k === 'CPU'\) return 'cpu'/)
	assert.match(home, /if \(k === 'Memory'\) return 'memory'/)
	assert.match(home, /if \(k === 'Storage'\) return 'storage'/)
	assert.match(home, /if \(k === 'GPU' \|\| k\.startsWith\('GPU '\)\) return 'gpu'/)
	assert.match(home, /if \(k === 'Battery'\) return 'battery'/)
	assert.match(home, /const id = ringId\(item\.k\)/)
	assert.match(home, /return !id \|\| dashboardShown\(id, dashboardWidgets \?\? null\)/)
	assert.match(home, /fleet\.cpu\.percent/)
	assert.match(home, /cpu\.data\?\.totalUsed/)
	assert.match(home, /pct\(mem\.data\.totalUsed, mem\.data\.size\)/)
	assert.equal(dash.includes('netRx'), false)
	assert.equal(dash.includes('system.history'), false)
})

test('the unpinned card keeps an 18px gap and Nothing shown does not', () => {
	const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
	assert.match(css, /\.home-dashboard \[aria-label="Pins"\] > \.empty \{\n\tmargin-top: 18px;\n\}/)
	assert.match(home, /<div className="glass empty">\s*<b>Nothing is pinned<\/b>/)
	assert.match(dash, /aria-label="Pins">\{pins\}/)
	const shownAt = dash.indexOf('<b>Nothing shown</b>')
	const pinsAt = dash.indexOf('aria-label="Pins"')
	assert.ok(shownAt !== -1 && pinsAt !== -1 && shownAt < pinsAt)
	assert.equal(dash.slice(pinsAt, dash.indexOf('</section>', pinsAt)).includes('Nothing shown'), false)
})

test('the registry maps every widget onto performance, activity, or places', () => {
	for (const widget of DASHBOARD_WIDGETS) {
		assert.ok(WIDGET_SECTIONS[widget.id] === 'performance' || WIDGET_SECTIONS[widget.id] === 'activity' || WIDGET_SECTIONS[widget.id] === 'places', widget.id)
	}
	assert.deepEqual(
		DASHBOARD_WIDGETS.filter((widget) => WIDGET_SECTIONS[widget.id] === 'places').map((widget) => widget.id),
		['map'],
	)
	assert.equal(WIDGET_SECTIONS.people, 'activity')
	assert.match(registry, /peopleReading|peopleWidget/)
	assert.equal(registry.includes('signInsQuery'), false)
	assert.match(registry, /transferWidget/)
	assert.match(registry, /fleetDayLine/)
	assert.match(registry, /memTotal/)
	assert.match(registry, /diskTotal/)
	assert.match(registry, /cores/)
	assert.match(registry, /guest/)
})

test('a forced-off CPU does not render its label, and an on empty widget stays checked without a box', () => {
	assert.equal(shownReading('cpu', {on: [], off: ['cpu']}, {label: 'CPU'}), null)
	assert.equal(dashboardShown('cpu', {on: [], off: ['cpu']}), false)
	assert.equal(shownReading('cpu', null, null), null)
	assert.equal(dashboardShown('cpu', null), true)
	assert.equal(shownReading('transfers', {on: ['transfers'], off: []}, transfersReading([])), null)
	assert.equal(dashboardShown('transfers', {on: ['transfers'], off: []}), true)
})

test('four computers online out of five render 4/5, and one failed app is the Apps caption', () => {
	assert.equal(machinesCount([{online: true}, {online: true}, {online: true}, {online: true}, {online: false}]), '4/5')
	assert.equal(machinesCount([]), null)
	assert.equal(machinesCount([{online: true}, {online: false}]), '1/2')
	assert.equal(graphicsWatts([[{power: 13.3}, {power: 13.9}], [{power: null}, {power: 2}]]), 29.2)
	assert.equal(graphicsWatts([[{power: null}], []]), null)
	assert.equal(graphicsWatts([[{power: 0}]]), 0)
	assert.equal(graphicsWatts([[{power: -1}]]), null)
	assert.equal(wattsText(27), '27')
	assert.equal(wattsText(13.34), '13.3')
	assert.match(home, /member\.kind === 'guest'/)
	assert.match(home, /member\.kind === 'container'/)
	assert.match(home, /graphicsWatts\(\[/)
	assert.equal(home.slice(home.indexOf('graphicsWatts(['), home.indexOf('graphicsWatts([') + 400).includes('battery'), false)
	assert.equal(addWatts([13.3, null, 20]), 33.3)
	assert.equal(addWatts([null]), null)
	assert.equal(powerCaption(13, 20), 'Processor and graphics cards')
	assert.equal(powerCaption(null, 20), 'Processor')
	assert.equal(powerCaption(13, null), 'Graphics cards')
	assert.equal(powerCaption(null, null), null)
	assert.match(home, /powerCaption\(gpuWatts, processorWatts\)/)
	assert.match(home, /cpuPower\.data\?\.watts/)
	assert.match(home, /packageWatts/)
	const apps = appsWidget([
		{name: 'Notes', state: 'running'},
		{name: 'Broken', state: 'unknown'},
	])
	assert.equal(apps?.value, '1/2')
	assert.equal(apps?.caption, 'Broken')
	assert.equal(appsWidget([]), null)
})

test('two machines in one place render one pin, and two with none use the unplaced caption', () => {
	const stacked = mapWidget(
		['a', 'b'],
		[
			{machineId: 'a', name: 'home', lat: 37.774, lon: -122.419, source: 'admin'},
			{machineId: 'b', name: 'home', lat: 37.771, lon: -122.416, source: 'gps'},
		],
	)
	assert.equal(stacked?.pins.length, 1)
	assert.deepEqual(stacked?.pins[0].machineIds, ['a', 'b'])
	const missing = mapWidget(['a', 'b'], [])
	assert.equal(missing?.pins.length, 0)
	assert.equal(missing?.caption, '2 machines have no place')
	const named = mapWidget(
		['a', 'b', 'c'],
		[
			{machineId: 'a', name: 'home', lat: null, lon: null, source: 'admin'},
			{machineId: 'b', name: 'home', lat: null, lon: null, source: 'admin'},
			{machineId: 'c', name: 'office', lat: null, lon: null, source: 'admin'},
		],
	)
	assert.deepEqual(named?.pins.map((pin) => pin.name), ['home', 'office'])
	assert.deepEqual(named?.pins[0].machineIds, ['a', 'b'])
	assert.equal(named?.caption, null)
	assert.equal(mapWidget([], []), null)
	assert.equal(mapWidget(['a'], null), null)
})

test('a performance dial lists 90 above 10, links to Machines, and a row opens Manage', () => {
	const ordered = orderDialList([
		{id: 'low', name: 'Ten', value: 10},
		{id: 'high', name: 'Ninety', value: 90},
		{id: 'none', name: 'None', value: null},
	])
	assert.deepEqual(ordered.map((row) => row.name), ['Ninety', 'Ten', 'None'])
	const fast = networkListRank({rx: 90, tx: 0, megabits: null}).value
	const slow = networkListRank({rx: 10, tx: 0, megabits: null}).value
	assert.equal(fast, 90)
	assert.equal(slow, 10)
	assert.deepEqual(
		orderDialList([
			{id: 'slow', name: 'Slow', value: slow},
			{id: 'fast', name: 'Fast', value: fast},
		]).map((row) => row.name),
		['Fast', 'Slow'],
	)
	assert.equal(networkListRank({rx: 50_000_000, tx: 0, megabits: 1000}).value, 40)
	assert.equal(networkListRank({rx: null, tx: null, megabits: 1000}).value, null)
	const known = networkListRank({rx: 50_000_000, tx: 0, megabits: 1000})
	const faster = networkListRank({rx: 400_000_000, tx: 0, megabits: null})
	const quiet = networkListRank({rx: null, tx: null, megabits: null})
	assert.equal(known.value, 40)
	assert.equal(known.group, 0)
	assert.equal(faster.group, 1)
	assert.ok(faster.value != null && faster.value > known.value)
	assert.deepEqual(
		orderDialList([
			{id: 'fast', name: 'Fast', value: faster.value, group: faster.group},
			{id: 'zed', name: 'Zed', value: 40, group: 0},
			{id: 'ada', name: 'Ada', value: 40, group: 0},
			{id: 'nas', name: 'Nas', value: known.value, group: known.group},
			{id: 'none', name: 'None', value: quiet.value, group: quiet.group},
		]).map((row) => row.name),
		['Ada', 'Nas', 'Zed', 'Fast', 'None'],
	)
	const sheet = home.slice(home.indexOf('{gauge &&'))
	assert.match(sheet, /orderDialList\(/)
	assert.match(sheet, /networkListRank\(/)
	assert.match(sheet, />Machines</)
	assert.match(sheet, /desk\.open\('machine', \{machine: \{kind: member\.kind, id: member\.id\}, name: member\.name\}\)/)
	assert.match(sheet, /openFleetMember\(\{kind: member\.kind, id: member\.id\}\)/)
	assert.equal(sheet.includes('.sort('), false)
	assert.match(home, /import \{orderDialList, powerLine\} from '\.\.\/fleet\/dayLine'/)
})

test('the day line attaches totals and a guest flag, and battery has no line', () => {
	const line = performanceLines([
		{id: 'host', name: 'Den', cores: 4, online: true, kind: 'server', memTotal: 100, diskTotal: 100, points: [{t: 1, cpu: 50, memPct: 50, diskPct: 25, gpuPct: 40}]},
		{id: 'guest', name: 'Ubuntu', cores: 2, online: true, kind: 'guest', memTotal: 10, diskTotal: 10, points: [{t: 1, cpu: 100, memPct: 100, diskPct: 100, gpuPct: 100}]},
	])
	assert.deepEqual(line.cpu, [50])
	assert.deepEqual(line.memory, [50])
	assert.deepEqual(line.storage, [25])
	assert.deepEqual(line.gpu, [40])
	assert.equal(Object.hasOwn(line, 'battery'), false)
	assert.equal(peopleWidget([{machineId: 'vm-1', kind: 'guest', user: 'ada'}])?.count, 1)
	assert.equal(peopleWidget(null), null)
})

test('each widget tap opens the page named for it, and activity does not open the dial list', () => {
	const activity = home.slice(home.indexOf('WIDGET_SECTIONS[widget.id]'), home.indexOf('const placeCards'))
	assert.match(activity, /widget\.id === 'machines'[\s\S]*openPage\('machines'\)/)
	assert.match(activity, /widget\.id === 'vms'[\s\S]*label="Virtual machines"[\s\S]*openPage\('machines'\)/)
	assert.match(activity, /widget\.id === 'containers'[\s\S]*label="Containers"[\s\S]*openPage\('machines'\)/)
	assert.match(activity, /widget\.id === 'apps'[\s\S]*go\('apps'\)/)
	assert.match(home, /<div className="k">\{label\}<\/div>/)
	assert.match(home, /readingWhen\(hit\.t\) : 'Last day'/)
	assert.match(home, /aria-label=\{powerHit\?\.t != null \? `Power \$\{readingWhen\(powerHit\.t\)\}` : 'Power'\}/)
	assert.match(home, /\{powerNote\}/)
	assert.match(home, /powerLine\(/)
	assert.match(home, /onScrub/)
	assert.equal(home.includes("dayCard('Power'"), false)
	assert.match(activity, /widget\.id === 'people'[\s\S]*openMembers\(peopleBox\.machineIds\)/)
	assert.match(activity, /widget\.id === 'requests'[\s\S]*go\('apps'\)/)
	assert.match(activity, /widget\.id === 'transfers'[\s\S]*openPage\('files'\)/)
	assert.equal(activity.includes('setGauge'), false)
	assert.equal(activity.includes('orderDialList'), false)
	const places = home.slice(home.indexOf('const placeCards'), home.indexOf('const summary'))
	assert.match(places, /openMembers\(pin\.machineIds\)/)
	assert.match(home, /setGauge\(\{title: 'Network', kind: 'Network'\}\)/)
	assert.match(home, /peopleWidget\(/)
	assert.equal(home.includes('peopleWidget(null)'), false)
	assert.equal(home.includes('requestsWidget(null)'), false)
	assert.equal(home.includes('signInsQuery'), false)
	assert.match(home, /query<SignInSession\[\] \| null>\('home\.signIns'\)/)
	assert.match(home, /query<\{appId: string; appName: string; at: number\}\[\] \| null>\('home\.requests'\)/)
	assert.match(home, /query<Place\[\] \| null>\('home\.places'\)/)
	assert.match(home, /placesQ\.isSuccess \? \(placesQ\.data \?\? null\) : null/)
	const opener = home.slice(home.indexOf('const openMembers'))
	assert.match(opener, /ids\.length === 1/)
	assert.match(opener, /desk\.open\('machine', \{machine: \{kind: member\.kind, id: member\.id\}, name: member\.name\}\)/)
	assert.match(opener, /openFleetMember\(\{kind: member\.kind, id: member\.id\}\)/)
	assert.match(opener, /ids\.length > 1/)
	assert.match(opener, /machinesOpenHash\(ids\)/)
	assert.equal(opener.includes('limitMachines'), false)
	assert.match(opener, /machineIds: \[\.\.\.ids\]/)
	assert.match(machinesScreen, /machinesInSet\(members, onlyIds\)/)
	assert.match(desktop, /onlyIds=\{win\.payload\?\.machineIds \?\? null\}/)
	assert.match(daemon, /'home\.signIns'/)
	assert.match(daemon, /'home\.requests'/)
	assert.match(daemon, /'home\.places'/)
	assert.match(daemon, /readSignIns\(/)
	assert.match(daemon, /readRequestEvents\(/)
	assert.match(daemon, /readPlaces\(/)
	assert.match(allowed, /'home\.signIns': 'query'/)
	assert.match(allowed, /'home\.requests': 'query'/)
	assert.match(allowed, /'home\.places': 'query'/)
	assert.equal(allowed.includes('app-requests'), false)
	assert.equal(daemon.includes('noteAppRequest'), false)
})

test('Home reads stored sign-ins, requests, and places, and a set of machines limits the page', async () => {
	assert.deepEqual(
		signInTargets({
			guests: [{id: 'vm-1', hostId: 'server'}, {id: ''}],
			computers: [
				{id: 'office'},
				{id: 'linked', guestOf: 'vm-1'},
				{id: 'box', containerOf: 'web'},
			],
		}),
		[
			{id: 'vm-1', kind: 'guest', hostId: 'server'},
			{id: 'office', kind: 'computer'},
		],
	)
	const found = await readSignIns({
		machines: [{id: 'vm-1', kind: 'guest'}, {id: 'quiet', kind: 'computer'}],
		run: async (machine, cmd, args) => {
			assert.equal(cmd, 'loginctl')
			if (machine.id === 'quiet') return null
			if (args[0] === 'list-sessions') return '2 0 - - -\n'
			return 'Name=ada\nType=wayland\nClass=user\nState=active\n'
		},
	})
	assert.deepEqual(found, [{machineId: 'vm-1', kind: 'guest', user: 'ada'}])
	assert.equal(await readPlaces(null), null)
	assert.equal(await readPlaces(async () => { throw new Error('damaged') }), null)
	assert.deepEqual(await readPlaces(async () => []), [])
	assert.ok(Array.isArray(readRequestEvents()))
	const out = await guestCommandOut(
		{exec: async () => ({pid: 4}), status: async () => ({exited: true, exitcode: 0, out: '2\n'})},
		{path: 'loginctl', args: ['list-sessions', '--no-legend']},
	)
	assert.equal(out, '2\n')
	assert.equal(await guestCommandOut({exec: async () => { throw new Error('no agent') }, status: async () => ({exited: true, exitcode: 0, out: ''})}, {path: 'loginctl', args: []}), null)
	assert.deepEqual(machinesInSet([{id: 'a'}, {id: 'b'}, {id: 'c'}], ['c', 'a']).map((member) => member.id), ['a', 'c'])
	assert.deepEqual(machinesInSet([{id: 'a'}], null).map((member) => member.id), ['a'])
	assert.deepEqual(machinesInSet([{id: 'a'}], []).map((member) => member.id), ['a'])
})

test('sign-ins accepts the loginctl list People sends, and a later Machines open is not filtered', async () => {
	const show = ['show-session', '2', '-p', 'Name', '-p', 'Type', '-p', 'Class', '-p', 'State']
	assert.match(signInsSrc, /'show-session', id, '-p', 'Name', '-p', 'Type', '-p', 'Class', '-p', 'State'/)
	const script = `
import json, sys
sys.path.insert(0, "connector")
from agent import Connection, sign_in_loginctl

def probe(argv):
    try:
        out = sign_in_loginctl({"args": argv})
        return {"accepted": True, "kind": None if out is None else "text"}
    except Exception as e:
        return {"accepted": False, "error": str(e)}

def call(allowed, argv):
    sent = []
    stub = type("Stub", (), {})()
    stub.allowed = allowed
    stub.send = sent.append
    Connection.call(stub, {"id": "1", "name": "sign-ins", "args": {"args": argv}})
    return sent[0] if sent else None

show = ["show-session", "2", "-p", "Name", "-p", "Type", "-p", "Class", "-p", "State"]
print(json.dumps({
    "list": probe(["list-sessions", "--no-legend"]),
    "show": probe(show),
    "swapped": probe(["show-session", "2", "-p", "Name", "-p", "Type", "-p", "State", "-p", "Class"]),
    "bare": probe(["list-sessions"]),
    "hyphen": probe(["show-session", "c-1", "-p", "Name", "-p", "Type", "-p", "Class", "-p", "State"]),
    "off": call({"manage": False}, ["list-sessions", "--no-legend"]),
    "onShow": call({"manage": True}, show),
    "onBad": call({"manage": True}, ["lock-session", "2"]),
}))
`
	const run = spawnSync('python3', ['-c', script], {encoding: 'utf8'})
	assert.equal(run.status, 0, run.stderr)
	const report = JSON.parse(run.stdout)
	assert.equal(report.list.accepted, true)
	assert.equal(report.show.accepted, true, JSON.stringify(report.show))
	assert.equal(report.swapped.accepted, false)
	assert.match(report.swapped.error, /Unknown action/)
	assert.equal(report.bare.accepted, false)
	assert.equal(report.hyphen.accepted, false)
	assert.equal(report.off.ok, false)
	assert.match(report.off.error, /managing/)
	assert.equal(report.onShow.ok, true, JSON.stringify(report.onShow))
	assert.equal(report.onBad.ok, false)
	assert.match(report.onBad.error, /Unknown action/)
	const {machineIdsFromHash, machinesOpenHash} = await import('../web/src/fleet/machineLimit.ts')
	const members = [{id: 'a'}, {id: 'b'}, {id: 'c'}]
	const filtered = machinesOpenHash(['c', 'a'])
	assert.deepEqual(machineIdsFromHash(filtered), ['c', 'a'])
	assert.deepEqual(machinesInSet(members, machineIdsFromHash(filtered)).map((member) => member.id), ['a', 'c'])
	assert.equal(machineIdsFromHash('#/machines'), null)
	assert.deepEqual(machinesInSet(members, machineIdsFromHash('#/machines')).map((member) => member.id), ['a', 'b', 'c'])
	assert.equal(machineIdsFromHash('#/home'), null)
	assert.equal(machineLimitSrc.includes('let pending'), false)
	assert.equal(machinesScreen.includes('machineLimit('), false)
	assert.equal(machinesScreen.includes('onlyIds != null ? onlyIds : heard'), false)
	assert.match(machinesScreen, /machinesInSet\(members, onlyIds\)/)
	assert.equal(home.includes('limitMachines'), false)
	assert.match(home, /machinesOpenHash\(ids\)/)
	assert.match(app, /onlyIds=\{machineOnly\}/)
	assert.match(app, /machineIdsFromHash\(location\.hash\)/)
	const signInsQuery = home.slice(home.indexOf("queryKey: ['home.signIns']"), home.indexOf("queryKey: ['home.requests']"))
	assert.match(signInsQuery, /enabled: dashboardShown\('people', picks\)/)
	assert.match(signInsQuery, /refetchInterval: dashboardShown\('people', picks\) \? 60_000 : false/)
	assert.equal(dashboardShown('people', null), false)
	assert.equal(show[0], 'show-session')
})

test('a plain phone Machines open drops a filter the address no longer carries', async () => {
	const fleetAt = app.indexOf('addEventListener(OPEN_FLEET, onOpen)')
	const fleet = app.slice(app.lastIndexOf('const onOpen = () => {', fleetAt), fleetAt)
	assert.match(fleet, /history\.pushState\(null, '', '#\/machines'\)/)
	assert.match(fleet, /setMachineOnly\(machineIdsFromHash\('#\/machines'\)\)/)
	const go = app.slice(app.indexOf('const go = (t: Tab) => {'), app.indexOf('const openSettingsFromChrome'))
	const early = go.slice(go.indexOf('if (t === tab && location.hash === next)'), go.indexOf('else {'))
	assert.match(early, /setMachineOnly\(machineIdsFromHash\(next\)\)/)
	const leaving = go.slice(go.indexOf('else {'))
	assert.match(leaving, /setMachineOnly\(machineIdsFromHash\(next\)\)/)
	assert.equal(leaving.includes("if (t === 'machines') setMachineOnly(null)"), false)
	const {machineIdsFromHash, machinesOpenHash} = await import('../web/src/fleet/machineLimit.ts')
	const members = [{id: 'a'}, {id: 'b'}, {id: 'c'}]
	const limited = machineIdsFromHash(machinesOpenHash(['a', 'b']))
	assert.deepEqual(machinesInSet(members, limited).map((member) => member.id), ['a', 'b'])
	assert.equal(machineIdsFromHash('#/apps'), null)
	assert.equal(machineIdsFromHash('#/machines'), null)
	assert.deepEqual(machinesInSet(members, machineIdsFromHash('#/machines')).map((member) => member.id), ['a', 'b', 'c'])
})

test('a sheet row shows the reading beside the name, and the group inset is 16px', () => {
	assert.match(dash, /\{w\.name\}/)
	assert.match(dash, /readings\?\.\[w\.id\]/)
	assert.match(dash, /'--inset': '16px'/)
	const sheet = dash.slice(dash.indexOf('<Sheet'))
	assert.match(sheet, /readings\?\.\[w\.id\]/)
})
