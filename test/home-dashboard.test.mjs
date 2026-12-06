import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {DASHBOARD_WIDGETS} from '../web/src/home/widgets.ts'

const dash = readFileSync(new URL('../web/src/home/Dashboard.tsx', import.meta.url), 'utf8')
const home = readFileSync(new URL('../web/src/screens/Home.tsx', import.meta.url), 'utf8')
const region = readFileSync(new URL('../web/src/fleet/StatRegion.tsx', import.meta.url), 'utf8')

const NAMES = ['CPU', 'Memory', 'Storage', 'Network', 'GPU', 'Battery', 'Machines', 'Apps', 'People', 'Requests', 'Transfers', 'Map']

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
	const shown = dash.indexOf('Nothing shown')
	const performance = dash.indexOf('{performance}')
	const activity = dash.indexOf('{activity}')
	const places = dash.indexOf('{places}')
	const pins = dash.indexOf('{pins}')
	assert.ok(shown !== -1 && performance !== -1 && activity !== -1 && places !== -1 && pins !== -1)
	assert.ok(shown < performance && performance < activity && activity < places && places < pins)
	const offBranch = dash.slice(shown, performance)
	assert.equal(offBranch.includes('{performance}'), false)
	assert.equal(offBranch.includes('GaugeCluster'), false)
})

test('the shell has four slots in order and Home still authors the pins and the fact row', () => {
	const perf = dash.indexOf('<h2>Performance</h2>')
	const act = dash.indexOf('<h2>Activity</h2>')
	const places = dash.indexOf('<h2>Places</h2>')
	const pins = dash.indexOf('aria-label="Pins"')
	assert.ok(perf !== -1 && act !== -1 && places !== -1 && pins !== -1)
	assert.ok(perf < act && act < places && places < pins)
	assert.match(dash, /aria-label="Pins">\{pins\}/)
	assert.match(home, /className="facts"/)
	assert.match(home, /Up \{duration\(uptime\.data\)\}/)
	assert.match(home, /apps running/)
	assert.match(home, /swarm online/)
	assert.match(home, /formatTemp\(/)
	assert.match(home, /Nothing is pinned/)
	assert.match(home, /machinePins\.length > 0 && \([\s\S]*<h2>Pinned machines<\/h2>/)
	assert.match(home, /<Dashboard performance=\{<Gauges fleet=\{rings\} onOpen=\{setGauge\} \/>\} pins=\{pins\}>/)
	const gaugeSheet = home.slice(home.indexOf('{gauge &&'))
	assert.match(gaugeSheet, /members\.map\(\(member\) =>/)
	assert.equal(gaugeSheet.includes('.sort('), false)
	assert.match(gaugeSheet, /openFleetMember\(\{kind: member\.kind, id: member\.id\}\)/)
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
