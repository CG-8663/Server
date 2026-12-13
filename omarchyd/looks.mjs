// How machines look in My Own Data Center, and this server's own icon in the browser.
//
// - A machine's look: a name of your own and an icon (one of the app's icons on a colour, or a
//   small picture), for this server, a joined computer, a virtual machine or a container. It
//   changes only how it is shown here: the computer's own name, the VM's name in libvirt and the
//   container's name in Incus stay as they are. Kept in looks.json, keyed by what it belongs to,
//   so it follows a machine that moves to another computer.
// - This server's icon: the browser tab, the home-screen icon and the installed app's icon. The page
//   draws it at each size and sends PNGs; nothing else is accepted, so no SVG or script is stored.
import {createHash} from 'node:crypto'
import {mkdir, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'

import {writeAtomic} from './atomic.mjs'

export const KINDS = new Set(['server', 'computer', 'guest', 'container'])
export const ICON_SIZES = [32, 64, 180, 192, 512]
const GLYPH = /^[a-z][a-z0-9-]{0,39}$/
const COLOR = /^#[0-9a-fA-F]{6}$/
const PICTURE_MAX = 96 * 1024
const ICON_MAX = 700 * 1024
const PNG = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/

/** The PNG bytes in a data URL, or null when it isn't one (or is too big). */
export function pngFrom(dataUrl, max) {
	const m = PNG.exec(String(dataUrl ?? ''))
	if (!m) return null
	const bytes = Buffer.from(m[1], 'base64')
	if (bytes.length > max || bytes.length < 8) return null
	// The PNG signature: the bytes have to be a PNG, whatever the data URL says.
	if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return null
	return bytes
}

/** A look as stored: only the parts that are set and valid. Throws with a reason for a bad part. */
export function cleanLook(input) {
	const look = {}
	const name = typeof input?.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : ''
	if (name.length > 60) throw new Error('Use a name of 60 characters or fewer.')
	if (name) look.name = name
	if (input?.glyph != null && input.glyph !== '') {
		if (!GLYPH.test(String(input.glyph))) throw new Error('That icon isn’t one of the choices.')
		look.glyph = String(input.glyph)
	}
	if (input?.color != null && input.color !== '') {
		if (!COLOR.test(String(input.color))) throw new Error('Choose a colour like #3ddc4a.')
		look.color = String(input.color).toLowerCase()
	}
	if (input?.picture != null && input.picture !== '') {
		if (!pngFrom(input.picture, PICTURE_MAX)) throw new Error('The picture has to be a PNG under 96 KB.')
		look.picture = String(input.picture)
	}
	return look
}

export function createLooks({dataDir}) {
	const file = join(dataDir, 'looks.json')
	const brandDir = join(dataDir, 'branding')
	let state = {machines: {}, icon: null}
	let damaged = false
	const ready = (async () => {
		try {
			const raw = JSON.parse(await readFile(file, 'utf8'))
			if (raw && typeof raw === 'object') state = {machines: raw.machines && typeof raw.machines === 'object' ? raw.machines : {}, icon: typeof raw.icon === 'string' ? raw.icon : null}
		} catch (error) {
			if (error.code !== 'ENOENT') damaged = true
		}
	})()
	const save = async () => {
		if (damaged) throw new Error('looks.json is damaged and was left unchanged.')
		await mkdir(dataDir, {recursive: true})
		await writeAtomic(file, JSON.stringify(state))
	}
	const key = (kind, id) => `${kind}:${id}`

	return {
		ready,
		async list() {
			await ready
			return {...state.machines}
		},
		/** Set or clear a machine's look. An empty look (no name, no icon) removes it. */
		async set(kind, id, input) {
			await ready
			if (!KINDS.has(kind) || !id || String(id).length > 200) throw new Error('Nothing to change')
			const look = cleanLook(input)
			const k = key(kind, String(id))
			if (Object.keys(look).length) state.machines[k] = look
			else delete state.machines[k]
			await save()
			return state.machines[k] ?? {}
		},
		async forget(kind, id) {
			await ready
			const k = key(kind, String(id))
			if (!(k in state.machines)) return
			delete state.machines[k]
			await save()
		},
		/** This server's icon: a version (changes with each new icon), or null for the standard one. */
		async icon() {
			await ready
			return state.icon
		},
		/** The PNG for one size of this server's icon, or null. */
		async iconFile(size) {
			await ready
			if (!state.icon || !ICON_SIZES.includes(Number(size))) return null
			return readFile(join(brandDir, `icon-${Number(size)}.png`)).catch(() => null)
		},
		/** Every size at once, as PNG data URLs drawn by the page; null puts the standard icon back. */
		async setIcon(sizes) {
			await ready
			if (sizes == null) {
				await rm(brandDir, {recursive: true, force: true})
				state.icon = null
				await save()
				return null
			}
			const files = []
			for (const size of ICON_SIZES) {
				const bytes = pngFrom(sizes?.[size], ICON_MAX)
				if (!bytes) throw new Error(`The ${size}×${size} icon has to be a PNG under 700 KB.`)
				files.push([size, bytes])
			}
			await mkdir(brandDir, {recursive: true, mode: 0o700})
			for (const [size, bytes] of files) await writeAtomic(join(brandDir, `icon-${size}.png`), bytes)
			state.icon = createHash('sha256').update(files.map(([, b]) => b.toString('base64')).join('')).digest('hex').slice(0, 12)
			await save()
			return state.icon
		},
	}
}
