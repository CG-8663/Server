// The keyboard layout of this server's Desktop. One setting for the whole server, US until the owner
// picks another. The layouts are the ones installed on this machine (XKB, through `xkbcli`). Picking
// one compiles its keymap for the virtual keyboard that types into the Desktop, and works out which
// keys type each character, so text from a phone keyboard presses the right ones.
//
// The Desktop engines (hypr-rail-capture.c, hypr-stream.py) read the keymap from the file named by
// OMARCHY_SERVER_XKB_KEYMAP and use their built-in US keymap when there is none or it cannot be read.
import {execFile} from 'node:child_process'
import {mkdir, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'

import {plainObject, readJsonState, writeAtomic} from './atomic.mjs'
import {RpcError} from './rpc.mjs'

export const DEFAULT_LAYOUT = 'us'
// The engines read at most 256 KB. A compiled keymap is about 70 KB.
const MAX_KEYMAP = 200 * 1024
const MODEL = 'pc105'
const UNAVAILABLE = 'This server could not load that keyboard layout.'

// A layout, or a layout with a variant: `de`, `de(nodeadkeys)`, `us(altgr-intl)`, `de(T3)`.
// The first character is never `-`, so the name cannot be read as an xkbcli flag.
const LAYOUT_ID = /^([A-Za-z0-9_][A-Za-z0-9_-]{0,19})(?:\(([A-Za-z0-9_][A-Za-z0-9_-]{0,29})\))?$/

const SHIFT = 1
const ALTGR = 128

/** Ask xkbcli, which ships with libxkbcommon. Resolves {ok, stdout}; it never rejects. */
export function runXkbcli(args, {timeout = 8000} = {}) {
	return new Promise((resolve) => {
		execFile('xkbcli', args, {timeout, maxBuffer: 4 * 1024 * 1024, env: {...process.env, LC_ALL: 'C.UTF-8'}}, (err, stdout) => {
			resolve({ok: !err, stdout: String(stdout ?? '')})
		})
	})
}

export function splitLayoutId(id) {
	const m = typeof id === 'string' ? LAYOUT_ID.exec(id) : null
	return m ? {layout: m[1], variant: m[2] ?? ''} : null
}

/** The layouts in `xkbcli list`, as {id, label}. US first, then the order xkbcli gives. */
export function parseLayouts(text) {
	const out = []
	const seen = new Set()
	let inLayouts = false
	let cur = null
	const flush = () => {
		if (cur?.layout && cur.description) {
			const id = cur.variant ? `${cur.layout}(${cur.variant})` : cur.layout
			if (splitLayoutId(id) && !seen.has(id)) {
				seen.add(id)
				out.push({id, label: cur.description})
			}
		}
		cur = null
	}
	for (const line of String(text).split('\n')) {
		if (/^[a-z_]+:/.test(line)) {
			flush()
			inLayouts = line.startsWith('layouts:')
			continue
		}
		if (!inLayouts) continue
		const start = /^- layout:\s*'([^']*)'/.exec(line)
		if (start) {
			flush()
			cur = {layout: start[1], variant: '', description: ''}
			continue
		}
		const field = /^\s+(variant|description):\s*(.*)$/.exec(line)
		if (!cur || !field) continue
		cur[field[1]] = field[2].replace(/^'(.*)'$/, '$1').trim()
	}
	flush()
	const us = out.findIndex((l) => l.id === DEFAULT_LAYOUT)
	if (us > 0) out.unshift(...out.splice(us, 1))
	return out
}

// Modifier names in a `how-to-type` row, as the bits the Desktop's virtual keyboard takes. Null for a
// row that needs anything else (Caps Lock, Control, Alt), which phone typing does not use.
function modsOf(text) {
	let mods = 0
	for (const name of text.split(/\s+/).filter(Boolean)) {
		if (name === 'Shift') mods |= SHIFT
		else if (name === 'Mod5' || name === 'LevelThree') mods |= ALTGR
		else return null
	}
	return mods
}

const DIRECT_ROW = /^(\d+)\s+\S+\s+\d+\s+.+?\s+\d+\s+\[([^\]]*)\]\s*$/
const COMPOSE_ROW = /^\s*(?:\d+\s+)?(\S+)\s+(\d+)\s+\S+\s+\d+\s+.+?\s+\d+\s+\[([^\]]*)\]\s*$/

/**
 * The keys that type one character, from `xkbcli how-to-type`: [evdev code, modifiers], or
 * [evdev code, modifiers, key to press next] for a dead key. Null when the layout cannot type it.
 */
export function parseHowToType(text) {
	const lines = String(text).split('\n')
	const direct = lines.indexOf('=== Direct access ===')
	const compose = lines.indexOf('=== Access via Compose sequences ===')
	const end = (from) => {
		const stop = lines.findIndex((l, i) => i > from && l.startsWith('==='))
		return stop === -1 ? lines.length : stop
	}
	if (direct !== -1) {
		for (const line of lines.slice(direct + 1, end(direct))) {
			const m = DIRECT_ROW.exec(line)
			const mods = m ? modsOf(m[2]) : null
			if (m && mods !== null) return [Number(m[1]) - 8, mods]
		}
	}
	if (compose !== -1) {
		// A dead key, then a key with no modifiers (usually Space).
		let seq = []
		for (const line of [...lines.slice(compose + 1, end(compose)), '---']) {
			const m = COMPOSE_ROW.exec(line)
			if (m) {
				seq.push({code: Number(m[2]) - 8, mods: modsOf(m[3])})
				continue
			}
			if (seq.length === 2 && seq[0].mods !== null && seq[1].mods === 0) return [seq[0].code, seq[0].mods, seq[1].code]
			seq = []
		}
	}
	return null
}

// The characters a phone keyboard sends for ordinary typing.
const CODEPOINTS = [...Array.from({length: 0x7f - 0x20}, (_, i) => 0x20 + i), ...Array.from({length: 0x100 - 0xa0}, (_, i) => 0xa0 + i), 0x20ac]

function argsFor({layout, variant}) {
	return ['--rules', 'evdev', '--model', MODEL, '--layout', layout, ...(variant ? ['--variant', variant] : [])]
}

function validFile(value) {
	return plainObject(value) && typeof value.layout === 'string' && splitLayoutId(value.layout) !== null
}

function validKeys(value) {
	return plainObject(value) && Object.values(value).every((v) => Array.isArray(v) && v.length >= 2 && v.length <= 3 && v.every((n) => Number.isInteger(n) && n >= 0))
}

export function createKeyboardLayout({file, dir, xkbcli = runXkbcli} = {}) {
	const keymapFile = join(dir, 'keymap.xkb')
	const keysFile = join(dir, 'keys.json')
	let layout = DEFAULT_LAYOUT
	let ready = false // the keymap and key table of `layout` are on disk and were read
	let keys = null
	let damaged = false
	let writing = Promise.resolve()
	let layoutList = null

	function snapshot() {
		return {layout, inUse: ready ? layout : DEFAULT_LAYOUT, damaged, keys: ready ? keys : null}
	}

	/** The keymap file for the Desktop's virtual keyboard, or null for the built-in US one. */
	function keymapPath() {
		return ready && layout !== DEFAULT_LAYOUT ? keymapFile : null
	}

	async function layouts() {
		if (!layoutList) {
			const r = await xkbcli(['list'])
			const parsed = r.ok ? parseLayouts(r.stdout) : []
			layoutList = parsed.length ? parsed : [{id: DEFAULT_LAYOUT, label: 'English (US)'}]
		}
		return layoutList.map((l) => ({...l}))
	}

	async function generate(id) {
		const parts = splitLayoutId(id)
		const compiled = parts ? await xkbcli(['compile-keymap', ...argsFor(parts)]) : null
		const keymap = compiled?.ok ? compiled.stdout : ''
		if (!keymap.startsWith('xkb_keymap') || keymap.length > MAX_KEYMAP) throw new RpcError('BAD_REQUEST', UNAVAILABLE)
		const table = {}
		let next = 0
		const worker = async () => {
			while (next < CODEPOINTS.length) {
				const cp = CODEPOINTS[next++]
				const r = await xkbcli(['how-to-type', ...argsFor(parts), `U+${cp.toString(16).padStart(4, '0')}`])
				const step = r.ok ? parseHowToType(r.stdout) : null
				if (step) table[String.fromCodePoint(cp)] = step
			}
		}
		await Promise.all(Array.from({length: 8}, worker))
		// xkbcli answered for no character at all: it is not working, so the layout is not used.
		if (!Object.keys(table).length) throw new RpcError('BAD_REQUEST', UNAVAILABLE)
		return {keymap, keys: Object.fromEntries(CODEPOINTS.map((cp) => String.fromCodePoint(cp)).filter((ch) => table[ch]).map((ch) => [ch, table[ch]]))}
	}

	async function load() {
		const main = await readJsonState(file, {validate: validFile, label: 'omarchyd', log: () => {}})
		layout = main.status === 'ok' ? main.value.layout : DEFAULT_LAYOUT
		damaged = main.status !== 'ok' && main.status !== 'missing'
		ready = false
		keys = null
		if (layout === DEFAULT_LAYOUT) return snapshot()
		// A layout whose files are gone or unreadable falls back to US, and the setting still says what was chosen.
		const [keymap, table] = await Promise.all([readFile(keymapFile, 'utf8').catch(() => ''), readFile(keysFile, 'utf8').catch(() => '')])
		try {
			const parsed = JSON.parse(table)
			if (keymap.startsWith('xkb_keymap') && validKeys(parsed)) {
				keys = parsed
				ready = true
			}
		} catch {}
		return snapshot()
	}

	async function set(next) {
		if (typeof next !== 'string' || !splitLayoutId(next)) throw new RpcError('BAD_REQUEST', 'Choose a keyboard layout from the list.')
		if (next !== DEFAULT_LAYOUT && !(await layouts()).some((l) => l.id === next)) throw new RpcError('BAD_REQUEST', 'Choose a keyboard layout from the list.')
		const made = next === DEFAULT_LAYOUT ? null : await generate(next)
		// One save at a time. A failed save leaves the layout that was already in use.
		const run = writing.then(async () => {
			if (made) {
				await mkdir(dir, {recursive: true, mode: 0o700})
				await writeAtomic(keymapFile, made.keymap)
				await writeAtomic(keysFile, `${JSON.stringify(made.keys)}\n`)
			}
			await writeAtomic(file, `${JSON.stringify({layout: next})}\n`)
			layout = next
			keys = made ? made.keys : null
			ready = !!made
			damaged = false
			if (!made) await Promise.all([rm(keymapFile, {force: true}), rm(keysFile, {force: true})])
			return snapshot()
		})
		writing = run.then(() => {}, () => {})
		return run
	}

	return {load, set, snapshot, keymapPath, layouts}
}
