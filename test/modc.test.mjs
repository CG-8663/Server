import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'

import {classifyFunctions, codeLines, duplicateSpans, importsIn, localExports, reportSlim, resolveImport} from '../scripts/modc.mjs'

test('an import line yields the relative spec', () => {
	const specs = importsIn("import {App} from './App'\nconst Page = lazy(() => import('./AddPage'))\nimport './styles.css'\nimport x from 'react'\n")
	assert.deepEqual(specs, ['./App', './AddPage', './styles.css'])
})

test('a bare import resolves to the tsx file', () => {
	const root = mkdtempSync(join(tmpdir(), 'modc-'))
	mkdirSync(join(root, 'web/src'), {recursive: true})
	writeFileSync(join(root, 'web/src/App.tsx'), 'export const App = () => null\n')
	const found = resolveImport(join(root, 'web/src/main.tsx'), './App')
	assert.equal(found, join(root, 'web/src/App.tsx'))
})

test('the same twelve lines in two files are one copy', () => {
	const body = Array.from({length: 14}, (_, i) => `const step${i} = computeSharedWork(${i}) + carry`).join('\n')
	const spans = duplicateSpans([
		{file: 'web/src/a.tsx', lines: codeLines(body)},
		{file: 'web/src/b.tsx', lines: codeLines('// only here\n' + body)},
	])
	assert.equal(spans.length, 1)
	assert.ok(spans[0].count >= 12)
	assert.deepEqual(spans[0].places.map((place) => place.file).sort(), ['web/src/a.tsx', 'web/src/b.tsx'])
})

test('an export mentioned in one file is local', () => {
	const files = [
		{rel: 'omarchyd/a.mjs', bytes: 100, text: 'export function sharedName() { return 1 }\n'},
		{rel: 'omarchyd/b.mjs', bytes: 80, text: 'import {sharedName} from "./a.mjs"\nsharedName()\n'},
		{rel: 'omarchyd/c.mjs', bytes: 40, text: 'export function onlyInThisFile() { return 2 }\n'},
	]
	const names = localExports(files).map((item) => item.name)
	assert.deepEqual(names, ['onlyInThisFile'])
})

test('a spread call counts, and a property access does not', () => {
	const file = {path: '/repo/gauges.ts', rel: 'web/src/swarm/gauges.ts', bytes: 10, test: false, text: 'export function live() { return [...gpuItems(), items.map((x) => x)] }\nfunction gpuItems() { return 1 }\nfunction map() { return 2 }\nlive()\n'}
	const found = classifyFunctions([file], () => null)
	assert.deepEqual(found.dead.map((item) => item.name), ['map'])
})

test('a lazy import counts as a call, and a test-only import stays test-only', () => {
	const swarm = {path: '/repo/Swarm.tsx', rel: 'web/src/swarm/Swarm.tsx', bytes: 20, test: false, text: 'export function RemoveComputer() { return null }\nexport function unusedInsideSwarm() { return 1 }\n'}
	const host = {path: '/repo/removeHost.tsx', rel: 'web/src/swarm/removeHost.tsx', bytes: 10, test: false, text: "const RemoveComputer = lazy(() => import('./Swarm').then((m) => ({default: m.RemoveComputer})))\n"}
	const testFile = {path: '/repo/test/swarm.test.mjs', rel: 'test/swarm.test.mjs', bytes: 5, test: true, text: "import { unusedInsideSwarm } from '../web/src/swarm/Swarm.tsx'\n"}
	const found = classifyFunctions([swarm, host, testFile], (from, spec) => spec.includes('Swarm') ? swarm.path : null)
	assert.deepEqual(found.dead.map((item) => item.name), [])
	assert.deepEqual(found.testOnly.map((item) => item.name), ['unusedInsideSwarm'])
})

test('a file nothing imports is dead, and a test import is test-only', () => {
	const root = mkdtempSync(join(tmpdir(), 'modc-repo-'))
	mkdirSync(join(root, 'omarchyd'), {recursive: true})
	mkdirSync(join(root, 'test'), {recursive: true})
	writeFileSync(join(root, 'omarchyd/cli.mjs'), "import {liveSharedName} from './live.mjs'\nliveSharedName()\n")
	writeFileSync(join(root, 'omarchyd/live.mjs'), 'export function liveSharedName() { return calledHelperName() }\nfunction calledHelperName() { return 1 }\nexport function unusedInsideLive() { return items.map((x) => x) }\n')
	writeFileSync(join(root, 'omarchyd/gone.mjs'), 'export function nobodyCallsGone() { return 0 }\n')
	writeFileSync(join(root, 'omarchyd/tested.mjs'), 'export function usedByTestOnly() { return 2 }\n')
	writeFileSync(join(root, 'test/tested.test.mjs'), "import {usedByTestOnly} from '../omarchyd/tested.mjs'\n")
	mkdirSync(join(root, 'web/src'), {recursive: true})
	writeFileSync(join(root, 'web/src/assets.d.ts'), 'declare const __TOUCH_BUILD__: string\n')
	const report = reportSlim(root)
	assert.match(report, /dead 1 file, \d+ lines\n {2}\d+ lines {2}omarchyd\/gone\.mjs/)
	assert.match(report, /test-only 1 file, \d+ lines\n {2}\d+ lines {2}omarchyd\/tested\.mjs/)
	const deadFns = report.slice(report.indexOf('dead function'), report.indexOf('test-only '))
	assert.match(deadFns, /nobodyCallsGone {2}omarchyd\/gone\.mjs:1/)
	assert.match(deadFns, /unusedInsideLive {2}omarchyd\/live\.mjs:3/)
	const testFns = report.slice(report.indexOf('test-only function'), report.indexOf('dup '))
	assert.match(testFns, /usedByTestOnly {2}omarchyd\/tested\.mjs:1/)
	assert.doesNotMatch(report, /liveSharedName/)
	assert.doesNotMatch(report, /calledHelperName/)
	const deadPart = report.slice(report.indexOf('dead '), report.indexOf('test-only'))
	assert.doesNotMatch(deadPart, /assets\.d\.ts/)
})

test('help names My Own Data Center and the cleanup commands', () => {
	const proc = spawnSync(process.execPath, ['scripts/modc.mjs', '--help'], {cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8'})
	assert.equal(proc.status, 0)
	assert.match(proc.stdout, /My Own Data Center/)
	assert.match(proc.stdout, /modc dead/)
	assert.match(proc.stdout, /modc dup/)
	assert.match(proc.stdout, /modc hot/)
})
