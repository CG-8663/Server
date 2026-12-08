import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'

import {classifyFunctions, cmdDiff, codeLines, duplicateSpans, importsIn, localExports, movedFunctions, reportSlim, resolveImport, tapSummary} from '../scripts/modc.mjs'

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

test('each lazy import counts for its own file', () => {
	const machines = {path: '/repo/Machines.tsx', rel: 'web/src/screens/Machines.tsx', bytes: 10, test: false, text: 'export function Machines() { return null }\n'}
	const more = {path: '/repo/More.tsx', rel: 'web/src/screens/More.tsx', bytes: 10, test: false, text: 'export function More() { return null }\n'}
	const app = {path: '/repo/App.tsx', rel: 'web/src/App.tsx', bytes: 20, test: false, text: "const Machines = lazy(() => import('./screens/Machines').then((m) => ({default: m.Machines})))\nconst More = lazy(() => import('./screens/More').then((m) => ({default: m.More})))\n"}
	const found = classifyFunctions([machines, more, app], (from, spec) => spec.includes('More') ? more.path : spec.includes('Machines') ? machines.path : null)
	assert.deepEqual(found.dead.map((item) => item.name), [])
})

test('a name read from a dynamic import is a call of that name', () => {
	const office = {path: '/repo/office.ts', rel: 'web/src/screens/viewer/office.ts', bytes: 20, test: false, text: 'export function toDelimited() { return "" }\nexport function parseDelimited() { return [] }\nexport function readXlsx() { return 1 }\nexport function bom() { return 2 }\n'}
	const viewer = {path: '/repo/FileViewer.tsx', rel: 'web/src/screens/viewer/FileViewer.tsx', bytes: 20, test: false, text: 'const { toDelimited } = await import("./office");\nencode({ bom: true })\nimport("./office").then(({ parseDelimited }) => parseDelimited())\n;(await import("./office")).readXlsx(buf)\n'}
	const found = classifyFunctions([office, viewer], (from, spec) => spec.includes('office') ? office.path : null)
	assert.deepEqual(found.dead.map((item) => item.name), ['bom'])
})

test('a test that reads a name before import() is test-only, not dead', () => {
	const providers = {path: '/repo/providers.mjs', rel: 'omarchyd/assistant/providers.mjs', bytes: 10, test: false, text: 'export const forgetResponsesModels = () => {}\n'}
	const spec = {path: '/repo/test/assistant.test.mjs', rel: 'test/assistant.test.mjs', bytes: 5, test: true, text: "const { forgetResponsesModels } = await import('../omarchyd/assistant/providers.mjs')\nforgetResponsesModels()\n"}
	const found = classifyFunctions([providers, spec], (from, specPath) => specPath.includes('providers') ? providers.path : null)
	assert.deepEqual(found.dead.map((item) => item.name), [])
	assert.deepEqual(found.testOnly.map((item) => item.name), ['forgetResponsesModels'])
})

test('a call inside a url still counts, and a comment does not', () => {
	const live = {path: '/repo/accounts.mjs', rel: 'omarchyd/accounts.mjs', bytes: 10, test: false, text: 'const base32 = (buf) => buf\nfunction totpUri() { return `otpauth://totp/a?secret=${base32(1)}` }\ntotpUri()\n'}
	const commented = {path: '/repo/gone.mjs', rel: 'omarchyd/gone.mjs', bytes: 10, test: false, text: 'export function gone() { return 0 }\n// gone()\n'}
	const found = classifyFunctions([live, commented], () => null)
	assert.deepEqual(found.dead.map((item) => item.name), ['gone'])
})

test('a helper used only by unused code is unused too', () => {
	const file = {path: '/repo/chain.mjs', rel: 'omarchyd/chain.mjs', bytes: 10, test: false, text: 'function unused() {\n\treturn helper()\n}\nfunction helper() {\n\treturn leaf()\n}\nfunction leaf() { return 1 }\nfunction live() { return kept() }\nfunction kept() { return 1 }\nlive()\nfunction a() { return b() }\nfunction b() { return a() }\n'}
	const found = classifyFunctions([file], () => null)
	assert.deepEqual(found.dead.map((item) => item.name), ['unused', 'helper', 'leaf', 'a', 'b'])
})

test('a call between functions stays live when the function above it is unused', () => {
	const file = {path: '/repo/between.mjs', rel: 'omarchyd/between.mjs', bytes: 10, test: false, text: 'function dead() {\n\treturn helper()\n}\nhelper()\nfunction helper() { return 1 }\n'}
	const found = classifyFunctions([file], () => null)
	assert.deepEqual(found.dead.map((item) => item.name), ['dead'])
})

test('an import used only by unused code is unused too', () => {
	const lib = {path: '/repo/lib.mjs', rel: 'omarchyd/lib.mjs', bytes: 10, test: false, text: 'export function helper() { return 1 }\nexport function kept() { return 2 }\n'}
	const app = {path: '/repo/app.mjs', rel: 'omarchyd/app.mjs', bytes: 10, test: false, text: "import {helper, kept} from './lib.mjs'\nfunction unused() { return helper() }\nkept()\n"}
	const found = classifyFunctions([lib, app], (from, spec) => spec.includes('lib') ? lib.path : null)
	assert.deepEqual(found.dead.map((item) => item.name), ['unused', 'helper'])
})

test('a reset used beside a live function is a test helper', () => {
	const sys = {path: '/repo/system.mjs', rel: 'omarchyd/system.mjs', bytes: 10, test: false, text: 'function clearSample() { return 1 }\nexport function forgetCpu() { return clearSample() }\nexport function cpuUsage() { return 1 }\ncpuUsage()\n'}
	const spec = {path: '/repo/test/system-cpu.test.mjs', rel: 'test/system-cpu.test.mjs', bytes: 5, test: true, text: "import {forgetCpu, cpuUsage} from '../omarchyd/system.mjs'\nforgetCpu()\ncpuUsage()\n"}
	const found = classifyFunctions([sys, spec], (from, specPath) => specPath.includes('system') ? sys.path : null)
	assert.deepEqual(found.dead.map((item) => item.name), [])
	assert.deepEqual(found.testOnly.map((item) => item.name), [])
	assert.deepEqual(found.testHelper.map((item) => item.name), ['clearSample', 'forgetCpu'])
})

test('a function that leaves one file and appears in another is a move', () => {
	const before = [
		{rel: 'web/src/screens/Settings.tsx', text: 'export function FormSheet() { return null }\nexport function useSave() { return 1 }\n'},
		{rel: 'web/src/screens/machineHost.tsx', text: 'export function FormSheet() { return null }\nexport function useSave() { return 1 }\n'},
		{rel: 'web/src/backups.tsx', text: 'function useSave() { return 2 }\n'},
	]
	const after = [
		{rel: 'web/src/screens/Settings.tsx', text: "import {FormSheet, useSave} from './formSheet'\n"},
		{rel: 'web/src/screens/machineHost.tsx', text: "import {FormSheet, useSave} from './formSheet'\n"},
		{rel: 'web/src/backups.tsx', text: 'function useSave() { return 2 }\n'},
		{rel: 'web/src/screens/formSheet.tsx', text: 'export function useSave() { return 1 }\nexport function FormSheet() { return null }\n'},
	]
	const moves = movedFunctions(before, after).map((move) => `${move.name} ${move.from} -> ${move.to}`)
	assert.deepEqual(new Set(moves), new Set([
		'FormSheet web/src/screens/Settings.tsx -> web/src/screens/formSheet.tsx',
		'FormSheet web/src/screens/machineHost.tsx -> web/src/screens/formSheet.tsx',
		'useSave web/src/screens/Settings.tsx -> web/src/screens/formSheet.tsx',
		'useSave web/src/screens/machineHost.tsx -> web/src/screens/formSheet.tsx',
	]))
})

test('a helper only a test-only function calls is test-only', () => {
	const file = {path: '/repo/tested.mjs', rel: 'omarchyd/tested.mjs', bytes: 10, test: false, text: 'export function onlyTest() { return hidden() }\nfunction hidden() { return 1 }\n'}
	const spec = {path: '/repo/test/tested.test.mjs', rel: 'test/tested.test.mjs', bytes: 5, test: true, text: "import {onlyTest} from '../omarchyd/tested.mjs'\n"}
	const found = classifyFunctions([file, spec], (from, specPath) => specPath.includes('tested.mjs') ? file.path : null)
	assert.deepEqual(found.dead.map((item) => item.name), [])
	assert.deepEqual(found.testOnly.map((item) => item.name), ['onlyTest', 'hidden'])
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

test('an indented failure counts the assertion, not the group around it', () => {
	const tap = [
		'TAP version 13',
		'# Subtest: group',
		'    # Subtest: passes',
		'    ok 1 - passes',
		'      ---',
		"      type: 'test'",
		'      ...',
		'    # Subtest: fails',
		'    not ok 2 - fails',
		'      ---',
		"      type: 'test'",
		"      failureType: 'testCodeFailure'",
		"      error: '1 !== 2'",
		'      ...',
		'    1..2',
		'not ok 1 - group',
		'  ---',
		"  type: 'suite'",
		"  failureType: 'subtestsFailed'",
		"  error: '1 subtest failed'",
		'  ...',
		'ok 2 - top',
		'  ---',
		"  type: 'test'",
		'  ...',
		'1..2',
		'# tests 3',
		'# fail 1',
	].join('\n')
	const found = tapSummary(tap)
	assert.equal(found.passed, 2)
	assert.equal(found.failed, 1)
	assert.equal(found.blocks.length, 1)
	const block = found.blocks[0].join('\n')
	assert.match(block, /not ok 2 - fails/)
	assert.match(block, /1 !== 2/)
	assert.doesNotMatch(block, /subtestsFailed/)
})

test('a staged change shows up for that path', () => {
	const root = mkdtempSync(join(tmpdir(), 'modc-diff-'))
	const git = (args) => spawnSync('git', args, {cwd: root, encoding: 'utf8'})
	assert.equal(git(['init']).status, 0)
	writeFileSync(join(root, 'note.txt'), 'before\n')
	assert.equal(git(['add', 'note.txt']).status, 0)
	assert.equal(git(['-c', 'user.email=modc@example.com', '-c', 'user.name=modc', 'commit', '-m', 'start']).status, 0)
	writeFileSync(join(root, 'note.txt'), 'after\n')
	assert.equal(git(['add', 'note.txt']).status, 0)
	const shown = cmdDiff(root, 'note.txt')
	assert.match(shown, /^-before/m)
	assert.match(shown, /^\+after/m)
})

test('where fails when the search tool cannot start', () => {
	const proc = spawnSync(process.execPath, ['scripts/modc.mjs', 'where', 'createHelper'], {
		cwd: fileURLToPath(new URL('..', import.meta.url)),
		encoding: 'utf8',
		env: {...process.env, PATH: '/tmp/modc-no-bin'},
	})
	assert.equal(proc.status, 2)
	assert.doesNotMatch(proc.stdout, /no match/)
	assert.match(proc.stderr, /rg failed/)
})

test('help names My Own Data Center and the cleanup commands', () => {
	const proc = spawnSync(process.execPath, ['scripts/modc.mjs', '--help'], {cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8'})
	assert.equal(proc.status, 0)
	assert.match(proc.stdout, /My Own Data Center/)
	assert.match(proc.stdout, /modc dead/)
	assert.match(proc.stdout, /modc dup/)
	assert.match(proc.stdout, /modc hot/)
})
