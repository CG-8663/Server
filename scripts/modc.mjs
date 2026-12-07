#!/usr/bin/env node
// Developer lookup for a My Own Data Center checkout.
// Short answers, so an agent does not spend a turn on git status, a whole file, or a full test log.
// dead, dup, and hot point at code that is safe to delete, safe to merge, or expensive to parse.

import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs'
import {dirname, join, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const CAP = 3500
const SOURCE_DIRS = ['omarchyd', 'server', 'web/src', 'helper', 'connector']
const CODE_EXT = new Set(['.mjs', '.js', '.ts', '.tsx', '.jsx', '.py'])
const GRAPH_EXT = new Set(['.mjs', '.js', '.ts', '.tsx', '.jsx', '.css'])
const ENTRIES = ['omarchyd/cli.mjs', 'server/cli.mjs', 'web/src/main.tsx', 'helper/helper.mjs', 'web/public/sw.js', 'vite.config.ts']
const UPSTREAM = 'MyOwnDataCenter/Server'
const here = dirname(fileURLToPath(import.meta.url))
export const repoRoot = resolve(here, '..')

const HELP = `modc where NAME     file, line, and a few lines around a symbol
modc status         branch, ahead/behind, dirty names, last 3 commits
modc diff [PATH]    diff stat, or a short patch of one path
modc test FILE...   one test file, failures only
modc pr NUMBER      title, state, CI, mergeable
modc hot            largest source files
modc dead           files and functions nothing calls; a test import is test-only
modc dup            copied blocks worth merging
modc slim           hot, dead, and dup in one pass

Run from a My Own Data Center checkout: node scripts/modc.mjs
`

const SPEC = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g
const EXPORT_NAME = /^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm

export function importsIn(source) {
	const specs = []
	for (const match of source.matchAll(SPEC)) specs.push(match[1])
	return specs
}

export function resolveImport(fromFile, spec, exists = existsSync) {
	if (!spec.startsWith('.')) return null
	const base = resolve(dirname(fromFile), spec)
	const candidates = /\.[a-z0-9]+$/i.test(spec)
		? [base]
		: ['.tsx', '.ts', '.mjs', '.js', '.jsx', '.css'].map((ext) => base + ext).concat(
			['index.tsx', 'index.ts', 'index.mjs', 'index.js'].map((name) => join(base, name)),
		)
	return candidates.find((candidate) => exists(candidate)) ?? null
}

export function codeLines(text) {
	const lines = []
	let block = false
	for (const raw of text.split('\n')) {
		let out = ''
		let i = 0
		if (block) {
			const end = raw.indexOf('*/')
			if (end < 0) {
				lines.push('')
				continue
			}
			i = end + 2
			block = false
		}
		for (; i < raw.length; i++) {
			if (raw[i] === '/' && raw[i + 1] === '*') {
				const end = raw.indexOf('*/', i + 2)
				if (end < 0) {
					block = true
					break
				}
				i = end + 1
				continue
			}
			if (raw[i] === '/' && raw[i + 1] === '/') break
			out += raw[i]
		}
		lines.push(out.trim().replace(/\s+/g, ' '))
	}
	return lines
}

function significant(lines) {
	const idx = []
	for (let i = 0; i < lines.length; i++) if (lines[i]) idx.push(i)
	return idx
}

// Copied blocks of at least `min` code lines.
export function duplicateSpans(files, min = 12) {
	const prepared = files.map((file) => ({...file, idx: significant(file.lines)}))
	const windowAt = (file, w) => {
		const part = []
		for (let k = 0; k < min; k++) part.push(file.lines[file.idx[w + k]])
		const key = part.join('\n')
		if (key.length < 160 || !/[a-z]/i.test(key)) return null
		return {key, hash: createHash('sha1').update(key).digest('hex')}
	}
	const counts = new Map()
	for (const file of prepared) {
		for (let w = 0; w + min <= file.idx.length; w++) {
			const item = windowAt(file, w)
			if (item) counts.set(item.hash, (counts.get(item.hash) ?? 0) + 1)
		}
	}
	const buckets = new Map()
	for (const file of prepared) {
		for (let w = 0; w + min <= file.idx.length; w++) {
			const item = windowAt(file, w)
			if (!item || (counts.get(item.hash) ?? 0) < 2) continue
			let group = buckets.get(item.hash)
			if (!group) buckets.set(item.hash, group = [])
			group.push({...item, file: file.file, w, idx: file.idx, lines: file.lines})
		}
	}
	const spans = []
	for (const group of buckets.values()) {
		const picked = []
		for (const hit of group) {
			const start = hit.idx[hit.w]
			const end = hit.idx[hit.w + min - 1]
			if (picked.some((item) => item.file === hit.file && start <= item.end && end >= item.start)) continue
			picked.push({...hit, start, end})
		}
		if (picked.length < 2) continue
		if (new Set(picked.map((item) => item.key)).size !== 1) continue
		let extra = 0
		for (;;) {
			const next = picked.map((item) => item.lines[item.idx[item.w + min + extra]])
			if (next.some((line) => !line) || new Set(next).size !== 1) break
			extra++
			if (extra > 400) break
		}
		const count = min + extra
		spans.push({
			count,
			places: picked.map((item) => ({
				file: item.file,
				line: item.idx[item.w] + 1,
				end: item.idx[item.w + count - 1] + 1,
			})),
		})
	}
	spans.sort((a, b) => b.count - a.count)
	const kept = []
	for (const span of spans) {
		const covered = kept.some((earlier) => earlier.count >= span.count && span.places.every((place) => earlier.places.some((other) => other.file === place.file && other.line <= place.line && other.end >= place.end)))
		if (!covered) kept.push(span)
		if (kept.length >= 12) break
	}
	return kept
}

export function walkGraph(seeds, edges) {
	const seen = new Set()
	const queue = [...seeds]
	while (queue.length) {
		const file = queue.pop()
		if (!file || seen.has(file)) continue
		seen.add(file)
		for (const next of edges.get(file) ?? []) queue.push(next)
	}
	return seen
}

function ident(name) {
	return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function topLevelFunctions(text) {
	const lines = text.split('\n')
	const found = []
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]
		if (/^\s/.test(line) || line.startsWith('//')) continue
		const fn = /^(?:export\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/.exec(line)
		if (fn) {
			found.push({name: fn[1], line: i + 1})
			continue
		}
		const decl = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*([\s\S]*)/.exec(lines.slice(i, i + 6).join('\n'))
		if (!decl) continue
		const after = decl[2].trim()
		const isFn = /^(?:async\s+)?function\b/.test(after) || /^(?:async\s*)?\(/.test(after) || /^(?:async\s+)?[A-Za-z_$][\w$]*\s*=>/.test(after) || /^</.test(after)
		if (isFn) found.push({name: decl[1], line: i + 1})
	}
	return found
}

export function importBindings(text) {
	const out = []
	for (const match of text.matchAll(/(?:import|export)\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"](\.[^'"]+)['"]/g)) {
		for (const part of match[1].split(',')) {
			const bit = part.trim().replace(/^type\s+/, '')
			if (!bit) continue
			const [orig, alias] = bit.split(/\s+as\s+/)
			const imported = orig.trim()
			if (!/^[A-Za-z_$][\w$]*$/.test(imported)) continue
			out.push({imported, local: (alias ?? imported).trim(), spec: match[2], star: null})
		}
	}
	for (const match of text.matchAll(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"](\.[^'"]+)['"]/g)) {
		out.push({imported: null, local: null, spec: match[2], star: match[1]})
	}
	for (const match of text.matchAll(/import\s*\(\s*['"](\.[^'"]+)['"]\s*\)([\s\S]{0,240})/g)) {
		const names = new Set()
		for (const prop of match[2].matchAll(/\.([A-Za-z_$][\w$]*)/g)) names.add(prop[1])
		for (const brace of match[2].matchAll(/\{([^}]+)\}/g)) {
			for (const part of brace[1].split(',')) {
				const bit = part.trim().split(/\s*:\s*|\s+as\s+/)[0].trim()
				if (/^[A-Za-z_$][\w$]*$/.test(bit)) names.add(bit)
			}
		}
		for (const name of names) {
			if (name === 'then' || name === 'default' || name === 'catch' || name === 'finally') continue
			out.push({imported: name, local: name, spec: match[1], star: null})
		}
	}
	return out
}

function mentions(text, name) {
	const re = new RegExp(`(?<![\\w$])${ident(name)}\\b`, 'g')
	for (const match of text.matchAll(re)) {
		const index = match.index ?? 0
		const before = text.slice(Math.max(0, index - 3), index)
		if (before.endsWith('.') && !before.endsWith('...')) continue
		return true
	}
	return false
}

function bodyWithout(text, name, defLine) {
	const lines = text.split('\n').map((line, index) => (index + 1 === defLine ? line.replace(new RegExp(`(?<![.\\w$])${ident(name)}\\b`), ' ') : line))
	return lines.join('\n').replace(/\/\/.*$/gm, '').replace(/export\s+(?:type\s+)?\{[^}]+\}(?!\s+from)/g, ' ')
}

// A function is dead when nothing calls it. A test import, and only a test import, is test-only.
export function classifyFunctions(units, resolve) {
	const importers = new Map()
	for (const unit of units) {
		for (const binding of importBindings(unit.text)) {
			const target = resolve(unit.path, binding.spec)
			if (!target) continue
			let list = importers.get(target)
			if (!list) importers.set(target, list = [])
			list.push({...binding, text: unit.text, test: Boolean(unit.test)})
		}
	}
	const dead = []
	const testOnly = []
	for (const unit of units) {
		if (unit.test) continue
		for (const fn of topLevelFunctions(unit.text)) {
			let app = mentions(bodyWithout(unit.text, fn.name, fn.line), fn.name)
			let tested = false
			for (const imp of importers.get(unit.path) ?? []) {
				const hit = imp.star ? new RegExp(`(?<![.\\w$])${ident(imp.star)}\\.${ident(fn.name)}\\b`).test(imp.text) : imp.imported === fn.name
				if (!hit) continue
				if (imp.test) tested = true
				else app = true
			}
			if (app) continue
			const item = {name: fn.name, rel: unit.rel, line: fn.line, bytes: unit.bytes ?? 0}
			if (tested) testOnly.push(item)
			else dead.push(item)
		}
	}
	const bySize = (a, b) => b.bytes - a.bytes || a.rel.localeCompare(b.rel) || a.line - b.line
	dead.sort(bySize)
	testOnly.sort(bySize)
	return {dead, testOnly}
}

export function localExports(files) {
	const mentions = new Map()
	const found = []
	for (const file of files) {
		const words = file.text.match(/[A-Za-z_$][\w$]{7,}/g) ?? []
		for (const word of new Set(words)) {
			let owners = mentions.get(word)
			if (!owners) mentions.set(word, owners = new Set())
			owners.add(file.rel)
		}
		for (const match of file.text.matchAll(EXPORT_NAME)) {
			found.push({name: match[1], rel: file.rel, line: file.text.slice(0, match.index).split('\n').length, bytes: file.bytes})
		}
	}
	return found
		.filter((item) => item.name.length >= 8 && !item.rel.startsWith('test/') && mentions.get(item.name)?.size === 1)
		.sort((a, b) => b.bytes - a.bytes || a.rel.localeCompare(b.rel))
}

function clip(text) {
	const body = text.replace(/\s+$/, '') + '\n'
	if (body.length <= CAP) return body
	return body.slice(0, CAP).replace(/\s+$/, '') + '\n… truncated\n'
}

function die(message, code = 2) {
	console.error(message)
	process.exit(code)
}

function run(cmd, cwd) {
	return spawnSync(cmd[0], cmd.slice(1), {
		cwd,
		encoding: 'utf8',
		env: {...process.env, GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1'},
	})
}

function rel(root, file) {
	return relative(root, file).split('\\').join('/')
}

function extOf(file) {
	const dot = file.lastIndexOf('.')
	return dot < 0 ? '' : file.slice(dot)
}

export function sourceFiles(root, exists = existsSync) {
	const out = []
	const walk = (dir) => {
		if (!exists(dir)) return
		for (const name of readdirSync(dir)) {
			if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
			const path = join(dir, name)
			const info = statSync(path)
			if (info.isDirectory()) walk(path)
			else if (CODE_EXT.has(extOf(name)) && !name.includes('.test.') && info.size < 1_000_000) out.push({path, bytes: info.size, rel: rel(root, path)})
		}
	}
	for (const dir of SOURCE_DIRS) walk(join(root, dir))
	return out
}

function readSources(root) {
	return sourceFiles(root).map((file) => ({...file, text: readFileSync(file.path, 'utf8')}))
}

function graphEdges(root, files) {
	const edges = new Map()
	const known = new Set(files.map((file) => file.path))
	for (const file of files) {
		if (!GRAPH_EXT.has(extOf(file.rel))) continue
		const next = []
		for (const spec of importsIn(file.text)) {
			const resolved = resolveImport(file.path, spec)
			if (resolved && known.has(resolved)) next.push(resolved)
		}
		edges.set(file.path, next)
	}
	const tests = []
	const testDir = join(root, 'test')
	if (existsSync(testDir)) {
		const walk = (dir) => {
			for (const name of readdirSync(dir)) {
				const path = join(dir, name)
				if (statSync(path).isDirectory()) walk(path)
				else if (name.endsWith('.mjs')) tests.push(path)
			}
		}
		walk(testDir)
	}
	for (const path of tests) {
		const text = readFileSync(path, 'utf8')
		const next = []
		for (const spec of importsIn(text)) {
			const resolved = resolveImport(path, spec)
			if (resolved) next.push(resolved)
		}
		edges.set(path, next)
	}
	return {edges, tests}
}

export function reportSlim(root) {
	const files = readSources(root)
	const {edges, tests} = graphEdges(root, files)
	const entries = ENTRIES.map((entry) => join(root, entry)).filter((entry) => existsSync(entry))
	const live = walkGraph(entries, edges)
	const tested = walkGraph(tests, edges)
	const code = (file) => GRAPH_EXT.has(extOf(file.rel)) && !file.rel.endsWith('.d.ts')
	const dead = files.filter((file) => code(file) && !live.has(file.path) && !tested.has(file.path))
	const testOnly = files.filter((file) => code(file) && !live.has(file.path) && tested.has(file.path))
	dead.sort((a, b) => b.bytes - a.bytes)
	testOnly.sort((a, b) => b.bytes - a.bytes)
	const linesOf = (file) => file.text.split('\n').length
	const listFiles = (label, group) => {
		const lines = group.reduce((sum, file) => sum + linesOf(file), 0)
		const noun = group.length === 1 ? 'file' : 'files'
		const rows = [`${label} ${group.length} ${noun}, ${lines} lines`]
		for (const file of group.slice(0, 12)) rows.push(`  ${linesOf(file)} lines  ${file.rel}`)
		if (group.length > 12) rows.push(`  … ${group.length - 12} more`)
		return rows
	}
	const hot = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 12)
	const dup = duplicateSpans(files.map((file) => ({file: file.rel, lines: codeLines(file.text)})))
	const units = [
		...files.filter(code).map((file) => ({...file, test: false})),
		...tests.map((path) => ({path, rel: rel(root, path), text: readFileSync(path, 'utf8'), bytes: 0, test: true})),
	]
	const funcs = classifyFunctions(units, (from, spec) => resolveImport(from, spec))
	const listFns = (label, group) => {
		const rows = [`${label} ${group.length}`]
		for (const item of group.slice(0, 12)) rows.push(`  ${item.name}  ${item.rel}:${item.line}`)
		if (group.length > 12) rows.push(`  … ${group.length - 12} more`)
		return rows
	}
	const rows = ['hot']
	for (const file of hot) rows.push(`  ${Math.round(file.bytes / 1024)}KB  ${linesOf(file)} lines  ${file.rel}`)
	rows.push(...listFiles('dead', dead))
	rows.push(...listFns('dead function', funcs.dead))
	rows.push(...listFiles('test-only', testOnly))
	rows.push(...listFns('test-only function', funcs.testOnly))
	rows.push(`dup ${dup.length}`)
	for (const span of dup.slice(0, 8)) {
		rows.push(`  ${span.count} lines`)
		for (const place of span.places) rows.push(`    ${place.file}:${place.line}-${place.end}`)
	}
	return rows.join('\n')
}

function cmdWhere(root, name) {
	if (name.length < 2) die('name is too short')
	const listed = run(['rg', '-n', '--max-count', '5', '-g', '!dist/**', '-g', '!node_modules/**', '-g', '*.{mjs,js,ts,tsx,py}', `(?:function|class|const|let|var)\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, '.'], root)
	const plain = run(['rg', '-n', '-F', '--max-count', '8', '-g', '!dist/**', '-g', '!node_modules/**', '-g', '*.{mjs,js,ts,tsx,py}', name, '.'], root)
	if ((listed.status ?? 1) > 1) die(listed.stderr.trim() || 'rg failed')
	const hits = []
	const seen = new Set()
	for (const line of `${listed.stdout ?? ''}\n${plain.stdout ?? ''}`.split('\n')) {
		if (!line) continue
		const [file, lineno, text = ''] = line.split(':')
		const key = `${file}:${lineno}`
		if (seen.has(key)) continue
		seen.add(key)
		const score = new RegExp(`\\b(?:function|class|const|let|var)\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text) ? 5 : 0
		hits.push({score, file, line: Number(lineno), text: text.trim().slice(0, 160)})
	}
	if (!hits.length) {
		console.log(`no match for ${name}`)
		return
	}
	hits.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line)
	const windows = hits.filter((hit) => hit.score >= 5).slice(0, 2)
	const shown = windows.length ? windows : hits.slice(0, 1)
	const rest = hits.filter((hit) => !shown.includes(hit)).slice(0, 8)
	const rows = []
	for (const hit of shown) {
		const lines = readFileSync(join(root, hit.file), 'utf8').split('\n')
		rows.push(`${hit.file}:${hit.line}`)
		for (let n = hit.line; n <= Math.min(lines.length, hit.line + 5); n++) {
			const mark = n === hit.line ? '>' : ' '
			rows.push(`${mark}${String(n).padStart(5)} ${lines[n - 1].slice(0, 160)}`)
		}
		rows.push('')
	}
	if (rest.length) {
		rows.push('also')
		for (const hit of rest) rows.push(`${hit.file}:${hit.line}`)
		const extra = hits.length - shown.length - rest.length
		if (extra > 0) rows.push(`… ${extra} more`)
	}
	process.stdout.write(clip(rows.join('\n')))
}

function cmdStatus(root) {
	const status = run(['git', 'status', '--porcelain=v1', '-b'], root)
	const log = run(['git', 'log', '-3', '--oneline'], root)
	if (status.status !== 0) die(status.stderr.trim() || 'git status failed', 1)
	const lines = status.stdout.split('\n').filter(Boolean)
	const head = lines[0]?.startsWith('## ') ? lines[0].slice(3) : 'unknown'
	const [branch, rest = ''] = head.split('...')
	const upstream = rest.split(' ')[0] ?? ''
	const ahead = /ahead (\d+)/.exec(rest)?.[1] ?? '0'
	const behind = /behind (\d+)/.exec(rest)?.[1] ?? '0'
	const dirty = lines.slice(1)
	const rows = [`branch ${branch}`]
	if (upstream) rows.push(`upstream ${upstream}  behind ${behind}  ahead ${ahead}`)
	if (!upstream.includes('upstream/main')) {
		const count = run(['git', 'rev-list', '--left-right', '--count', 'upstream/main...HEAD'], root)
		if (count.status === 0 && count.stdout.trim()) {
			const [left, right] = count.stdout.trim().split(/\s+/)
			rows.push(`upstream/main  behind ${left}  ahead ${right}`)
		}
	}
	rows.push(`dirty ${dirty.length}`)
	for (const row of dirty.slice(0, 15)) rows.push(row)
	if (dirty.length > 15) rows.push(`… ${dirty.length - 15} more`)
	rows.push('last', ...(log.stdout.trim() ? log.stdout.trim().split('\n').slice(0, 3) : ['(no commits)']))
	process.stdout.write(clip(rows.join('\n')))
}

function cmdDiff(root, path) {
	if (!path) {
		const stat = run(['git', 'diff', '--stat', 'HEAD'], root)
		process.stdout.write(clip(stat.stdout || 'clean'))
		return
	}
	const relPath = path.startsWith('/') ? relative(root, resolve(path)) : path
	if (relPath.startsWith('..') || relPath.split('/').includes('..')) die('path is outside the checkout')
	const diff = run(['git', 'diff', '-U3', '--', relPath], root)
	const rows = diff.stdout.split('\n')
	process.stdout.write(clip(rows.length > 60 ? rows.slice(0, 60).join('\n') + `\n… ${rows.length - 60} more lines` : (diff.stdout || `no diff for ${relPath}`)))
}

function resolveTests(root, args) {
	if (!args.length) die('pass a test file. modc test does not run the full suite')
	if (args.length > 4) die('pass at most 4 test files')
	const found = []
	for (const arg of args) {
		if (arg.includes('..') || arg.startsWith('/')) die(`pass a test file name, not ${arg}`)
		if (arg.includes('/') || arg.endsWith('.test.mjs')) {
			if (!arg.startsWith('test/') || !arg.endsWith('.test.mjs') || !existsSync(join(root, arg))) die(`${arg} is not a test file in this checkout`)
			found.push(arg)
			continue
		}
		const hits = readdirSync(join(root, 'test')).filter((name) => name.endsWith('.test.mjs') && name.includes(arg))
		const exact = hits.filter((name) => name === `${arg}.test.mjs` || name.replace(/\.test\.mjs$/, '') === arg)
		const pick = exact.length ? exact : hits
		if (pick.length !== 1) die(`${arg} matches ${hits.length} tests: ${hits.slice(0, 8).join(', ') || 'none'}`)
		found.push(`test/${pick[0]}`)
	}
	return found
}

function cmdTest(root, args) {
	const files = resolveTests(root, args)
	const proc = run([process.execPath, '--experimental-strip-types', '--import', './test/retry-rm.mjs', '--test', '--test-concurrency=1', '--test-reporter=tap', ...files], root)
	let passed = 0
	let failed = 0
	const blocks = []
	let current = null
	for (const line of (proc.stdout ?? '').split('\n')) {
		if (line.startsWith('ok ')) {
			passed++
			current = null
		} else if (line.startsWith('not ok ')) {
			failed++
			current = [line]
			blocks.push(current)
		} else if (current && !line.startsWith('# tests') && !line.startsWith('1..') && current.length < 18) current.push(line.slice(0, 200))
	}
	const rows = [files.join(' '), `${passed} pass, ${failed} fail`]
	for (const block of blocks.slice(0, 4)) rows.push('', ...block)
	if (!(proc.stdout ?? '').trim()) rows.push((proc.stderr ?? '').split('\n').slice(-12).join('\n') || 'node produced no output')
	process.stdout.write(clip(rows.join('\n')))
	process.exit(failed === 0 && proc.status === 0 ? 0 : 1)
}

function cmdPr(number) {
	if (!/^\d+$/.test(number)) die('pass a pull request number')
	const proc = run(['gh', 'pr', 'view', number, '--repo', UPSTREAM, '--json', 'number,title,state,isDraft,mergeable,reviewDecision,headRefName,url,statusCheckRollup'], repoRoot)
	if (proc.status !== 0) die((proc.stderr || '').trim() || 'gh pr view failed', 1)
	const data = JSON.parse(proc.stdout)
	const counts = {}
	const bad = []
	for (const check of data.statusCheckRollup ?? []) {
		const state = String(check.conclusion || check.state || 'unknown').toLowerCase()
		counts[state] = (counts[state] ?? 0) + 1
		if (!['success', 'skipped', 'neutral'].includes(state)) bad.push(`${check.name || check.context}: ${state}`)
	}
	const summary = Object.entries(counts).sort().map(([state, count]) => `${count} ${state}`).join('  ') || 'no checks'
	const rows = [
		`#${data.number} ${data.state}${data.isDraft ? ' draft' : ''}  ${data.mergeable}  ${data.headRefName}`,
		data.title || '',
		`review ${data.reviewDecision || 'none'}`,
		`checks ${summary}`,
		...bad.slice(0, 6),
		data.url || '',
	]
	process.stdout.write(clip(rows.join('\n')))
}

function main(argv) {
	const root = repoRoot
	const [cmd, ...rest] = argv
	if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
		process.stdout.write(HELP)
		return
	}
	if (cmd === 'where' && rest.length === 1) return cmdWhere(root, rest[0])
	if (cmd === 'status' && rest.length === 0) return cmdStatus(root)
	if (cmd === 'diff' && rest.length <= 1) return cmdDiff(root, rest[0])
	if (cmd === 'test') return cmdTest(root, rest)
	if (cmd === 'pr' && rest.length === 1) return cmdPr(rest[0])
	if (cmd === 'hot' || cmd === 'dead' || cmd === 'dup' || cmd === 'slim') {
		const report = reportSlim(root)
		if (cmd === 'slim') {
			process.stdout.write(clip(report))
			return
		}
		const bounds = {hot: ['hot', 'dead '], dead: ['dead ', 'dup '], dup: ['dup ', null]}
		const [from, until] = bounds[cmd]
		const rows = report.split('\n')
		const start = rows.findIndex((row) => row === from || row.startsWith(from))
		let end = rows.length
		if (start >= 0 && until) {
			const found = rows.findIndex((row, index) => index > start && (row === until || row.startsWith(until)))
			if (found >= 0) end = found
		}
		process.stdout.write(clip(start < 0 ? `${cmd}\n` : rows.slice(start, end).join('\n')))
		return
	}
	die(HELP.trim())
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) main(process.argv.slice(2))
