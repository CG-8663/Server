import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {SYNCED_PREF_KEYS} from '../web/src/prefsSync.ts'
import {cleanDashboardSections, DASHBOARD_SECTIONS, moveDashboardSection, moveDashboardSectionTo, placeDashboardSection, sectionOrder} from '../web/src/home/sections.ts'

const ui = readFileSync(new URL('../web/src/ui.tsx', import.meta.url), 'utf8')
const region = readFileSync(new URL('../web/src/fleet/StatRegion.tsx', import.meta.url), 'utf8')
const app = readFileSync(new URL('../server/app.mjs', import.meta.url), 'utf8')

const DEFAULT = ['now', 'over-time', 'activity', 'places', 'pins']

test('the sections default to now, over time, activity, places, then pins', () => {
	assert.deepEqual(
		DASHBOARD_SECTIONS.map((section) => section.name),
		['Performance now', 'Performance over time', 'Activity', 'Places', 'Pins'],
	)
	assert.deepEqual(sectionOrder(null), DEFAULT)
	assert.deepEqual(sectionOrder(undefined), DEFAULT)
	assert.equal(cleanDashboardSections(null), null)
	assert.equal(cleanDashboardSections(DEFAULT), null)
	assert.equal(cleanDashboardSections(['performance', 'activity', 'places']), null)
	assert.deepEqual(cleanDashboardSections(['places', 'activity', 'performance']), ['places', 'activity', 'now', 'over-time', 'pins'])
	assert.deepEqual(cleanDashboardSections(['activity', 'performance', 'places']), ['activity', 'now', 'over-time', 'places', 'pins'])
	assert.deepEqual(cleanDashboardSections(['pins', 'places', 'over-time', 'activity', 'now']), ['pins', 'places', 'over-time', 'activity', 'now'])
	assert.equal(cleanDashboardSections(['places']), null)
	assert.equal(cleanDashboardSections(['places', 'places', 'activity']), null)
	assert.equal(cleanDashboardSections(['nope', 'activity', 'places']), null)
	assert.equal(cleanDashboardSections('places'), null)
})

test('move, drop, and jump reorder, and the default is stored as null', () => {
	assert.deepEqual(moveDashboardSection(null, 'pins', -1), ['now', 'over-time', 'activity', 'pins', 'places'])
	assert.equal(moveDashboardSection(['now', 'over-time', 'activity', 'pins', 'places'], 'pins', 1), null)
	assert.equal(moveDashboardSection(null, 'now', -1), null)
	assert.deepEqual(moveDashboardSection(null, 'over-time', -1), ['over-time', 'now', 'activity', 'places', 'pins'])
	assert.deepEqual(placeDashboardSection(null, 'pins', 'now'), ['pins', 'now', 'over-time', 'activity', 'places'])
	assert.equal(placeDashboardSection(null, 'activity', 'activity'), null)
	assert.deepEqual(moveDashboardSectionTo(null, 'pins', 0), ['pins', 'now', 'over-time', 'activity', 'places'])
	assert.equal(moveDashboardSectionTo(['pins', 'now', 'over-time', 'activity', 'places'], 'pins', 4), null)
	assert.equal(moveDashboardSectionTo(null, 'now', 0), null)
})

test('section order syncs on the account, apart from the widget switches', () => {
	assert.ok(SYNCED_PREF_KEYS.includes('dashboardSections'))
	assert.ok(SYNCED_PREF_KEYS.includes('dashboardWidgets'))
	assert.match(ui, /dashboardSections\?: DashboardSectionId\[\] \| null/)
	assert.match(ui, /cleanDashboardSections\(p\?\.dashboardSections\)/)
	assert.match(ui, /dashboardWidgets, dashboardSections/)
	assert.match(region, /const setDashboardSections = \(next: Prefs\['dashboardSections'\]\) => \{\n\t\tsetPrefs\(\(current\) => \(\{\.\.\.current, dashboardSections: next \?\? null\}\)\)\n\t\}/)
	assert.match(region, /dashboardSections: prefs\.dashboardSections \?\? null, setDashboardSections/)
	assert.match(app, /Bad dashboard order/)
	assert.match(app, /DASHBOARD_SECTION_IDS = \['now', 'over-time', 'activity', 'places', 'pins'\]/)
	assert.match(app, /LEGACY_SECTION_IDS = \['performance', 'activity', 'places'\]/)
	const start = app.indexOf('if (dashboardSections !== undefined)')
	const block = app.slice(start, app.indexOf('if (tempPicks !== undefined)', start))
	assert.equal(block.includes('dashboardWidgets'), false)
	assert.equal(block.includes('statPicks'), false)
})
