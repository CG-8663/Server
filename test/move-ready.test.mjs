import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chmod, lstat, mkdtemp, mkdir, readFile, realpath, symlink, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {createApps} from '../omarchyd/apps.mjs'

import {resolveLibraryEnv} from '../omarchyd/apps.mjs'
import {applyMovedApp, composeWithoutLent, copyFolderInto, copyLentFolders, folderBytes, folderRead, gatherStorage, keptRecordPaths, probePlace, reportCheckedStorage, rewriteMovedEnv, storagePlan, storageQueries, unpackFolderArchive} from '../omarchyd/moveReady.mjs'

const movies = {id: 'folder:/mnt/media/movies', kind: 'folder', path: '/mnt/media/movies', copyable: true}
const clips = {id: 'folder:/srv/clips', kind: 'folder', path: '/srv/clips', copyable: true}
const usb = {id: 'usb:usb-9', kind: 'usb', path: '/dev/bus/usb/001/003', copyable: false}
const disk = {id: 'disk:/dev/sdb', kind: 'disk', path: '/dev/sdb', copyable: false}

const room = {exists: true, directory: true, refused: false, freeBytes: 500, writable: true}

test('start now adds no storage checks and keeps no old path', () => {
	const plan = storagePlan({choice: 'start', items: [movies, usb], destinations: {}, places: {}})
	assert.equal(plan.ready, true)
	assert.deepEqual(plan.attachments, [])
	assert.deepEqual(plan.rows, [])
	assert.notEqual(plan.sameLibrary, true)
})

test('a blank destination is not filled in with the old path', () => {
	const plan = storagePlan({
		choice: 'relocate',
		items: [movies],
		destinations: {},
		places: {[movies.id]: {...room, resolved: '/mnt/media/movies'}},
	})
	assert.equal(plan.ready, false)
	assert.deepEqual(plan.attachments, [])
})

test('a confirmed usb device keeps the vendor, product, and serial', () => {
	const named = storagePlan({
		choice: 'relocate',
		items: [usb],
		destinations: {[usb.id]: 'usb-new'},
		devices: {[usb.id]: {present: true, vendorId: '0781', productId: '5581', serial: 'DISK1'}},
	})
	assert.deepEqual(named.attachments, [{id: usb.id, device: 'usb-new', vendorId: '0781', productId: '5581', serial: 'DISK1'}])
	const older = storagePlan({
		choice: 'relocate',
		items: [usb],
		destinations: {[usb.id]: 'usb-old'},
		devices: {[usb.id]: {present: true}},
	})
	assert.deepEqual(older.attachments, [{id: usb.id, device: 'usb-old'}])
	const junk = storagePlan({
		choice: 'relocate',
		items: [usb],
		destinations: {[usb.id]: 'usb-junk'},
		devices: {[usb.id]: {present: true, vendorId: 'nope', productId: '5581', serial: 'DISK\n1'}},
	})
	assert.deepEqual(junk.attachments, [{id: usb.id, device: 'usb-junk'}])
})

test('the old path is not ready just because it matches the source', () => {
	const plan = storagePlan({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/mnt/media/movies'},
		places: {},
		sizes: {[movies.id]: 100},
	})
	assert.equal(plan.ready, false)
	assert.deepEqual(plan.attachments, [])
	assert.equal(plan.rows[0].bytes, 100)
})

test('copy needs a real folder and enough free space, and shows both sizes', () => {
	const short = storagePlan({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		places: {[movies.id]: {...room, resolved: '/mnt/new/movies', freeBytes: 40}},
		sizes: {[movies.id]: 100},
	})
	assert.equal(short.ready, false)
	assert.equal(short.rows[0].bytes, 100)
	assert.equal(short.rows[0].freeBytes, 40)
	assert.match(short.rows[0].reason, /free space/)
	const refused = storagePlan({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/etc/movies'},
		places: {[movies.id]: {exists: true, directory: true, refused: true, resolved: '/etc/movies', freeBytes: 999}},
		sizes: {[movies.id]: 10},
	})
	assert.equal(refused.ready, false)
	assert.match(refused.rows[0].reason, /isn’t one an app can use/)
	const missing = storagePlan({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		places: {[movies.id]: {exists: false, directory: false, refused: false, freeBytes: null}},
		sizes: {[movies.id]: 10},
	})
	assert.equal(missing.ready, false)
	assert.match(missing.rows[0].reason, /isn’t on the new computer/)
	const ready = storagePlan({
		choice: 'copy',
		items: [movies, clips],
		destinations: {[movies.id]: '/mnt/new/movies', [clips.id]: '/mnt/new/clips'},
		places: {
			[movies.id]: {...room, resolved: '/mnt/disk/movies'},
			[clips.id]: {...room, resolved: '/mnt/disk/clips', freeBytes: 20},
		},
		sizes: {[movies.id]: 100, [clips.id]: 20},
	})
	assert.equal(ready.ready, true)
	assert.deepEqual(ready.attachments, [
		{id: movies.id, path: '/mnt/disk/movies'},
		{id: clips.id, path: '/mnt/disk/clips'},
	])
})

test('copy stays off until the old folder can be read and the new folder can take files', async () => {
	const locked = await reportCheckedStorage({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		ask: async (role) => role === 'source'
			? {sizes: [{id: movies.id, bytes: 9, readable: true}]}
			: {places: [{id: movies.id, exists: true, directory: true, refused: false, resolved: '/mnt/new/movies', freeBytes: 1000, writable: false}]},
	})
	assert.equal(locked.ready, false)
	assert.match(locked.rows[0].reason, /can’t save files/)
	const unread = await reportCheckedStorage({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		ask: async (role) => role === 'source'
			? {sizes: [{id: movies.id, bytes: 9, readable: false}]}
			: {places: [{id: movies.id, ...room, resolved: '/mnt/new/movies', freeBytes: 1000}]},
	})
	assert.equal(unread.ready, false)
	assert.match(unread.rows[0].reason, /can’t be read/)
	const both = storagePlan({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		places: {[movies.id]: {...room, resolved: '/mnt/new/movies', writable: false}},
		sizes: {[movies.id]: 9},
		reads: {[movies.id]: false},
	})
	assert.match(both.rows[0].reason, /can’t be read/)
	assert.match(both.rows[0].reason, /can’t save files/)
	const moved = storagePlan({
		choice: 'relocate',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		places: {[movies.id]: {...room, resolved: '/mnt/new/movies', writable: false}},
	})
	assert.equal(moved.ready, true, 'moving the disk only needs the folder to be there')
})

test('relocate checks the typed folder or device and does not claim it is the same library', () => {
	const file = storagePlan({
		choice: 'relocate',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		places: {[movies.id]: {exists: true, directory: false, refused: false, resolved: '/mnt/new/movies'}},
	})
	assert.equal(file.ready, false)
	assert.match(file.rows[0].reason, /isn’t a folder/)
	const unplugged = storagePlan({
		choice: 'relocate',
		items: [movies, usb],
		destinations: {[movies.id]: '/mnt/new/movies', [usb.id]: 'usb-new'},
		places: {[movies.id]: {...room, resolved: '/mnt/new/movies'}},
		devices: {[usb.id]: {present: false}},
	})
	assert.equal(unplugged.ready, false)
	assert.match(unplugged.rows.find((row) => row.id === usb.id).reason, /device isn’t/)
	const plugged = storagePlan({
		choice: 'relocate',
		items: [movies, usb, disk],
		destinations: {[movies.id]: '/mnt/new/movies', [usb.id]: 'usb-new', [disk.id]: '/mnt/disk'},
		places: {
			[movies.id]: {...room, resolved: '/mnt/new/movies'},
			[disk.id]: {...room, resolved: '/mnt/disk'},
		},
		devices: {[usb.id]: {present: true}},
	})
	assert.equal(plugged.ready, true)
	assert.equal(plugged.sameLibrary, undefined)
	assert.deepEqual(plugged.attachments, [
		{id: movies.id, path: '/mnt/new/movies'},
		{id: usb.id, device: 'usb-new'},
		{id: disk.id, path: '/mnt/disk'},
	])
	const samePath = storagePlan({
		choice: 'relocate',
		items: [movies],
		destinations: {[movies.id]: '/mnt/media/movies'},
		places: {[movies.id]: {...room, resolved: '/mnt/media/movies'}},
	})
	assert.equal(samePath.ready, true)
	assert.equal(samePath.attachments[0].path, '/mnt/media/movies')
})

test('the new record does not keep an old absolute path', () => {
	const lent = [movies]
	const dropped = keptRecordPaths({
		folders: {clips: '/mnt/media/movies', own: '/var/lib/apps/jellyfin/folders/clips'},
		libraries: {VIDEOS_DIR: '/mnt/media/movies'},
		oldDir: '/var/lib/apps/jellyfin',
		newDir: '/data/apps/jellyfin',
		choice: 'start',
		lent,
		attachments: [],
	})
	assert.equal(dropped.folders.clips, undefined)
	assert.equal(dropped.folders.own, '/data/apps/jellyfin/folders/clips')
	assert.equal(dropped.libraries.VIDEOS_DIR, 'off')
	const moved = keptRecordPaths({
		folders: {clips: '/mnt/media/movies'},
		libraries: {VIDEOS_DIR: '/mnt/media/movies'},
		oldDir: '/var/lib/apps/jellyfin',
		newDir: '/data/apps/jellyfin',
		choice: 'relocate',
		lent,
		attachments: [{id: movies.id, path: '/mnt/new/movies'}],
	})
	assert.equal(moved.folders.clips, '/mnt/new/movies')
	assert.equal(moved.libraries.VIDEOS_DIR, '/mnt/new/movies')
	const untouched = keptRecordPaths({
		folders: {clips: '/mnt/media/movies', own: '/var/lib/apps/jellyfin/clips'},
		libraries: {VIDEOS_DIR: '/mnt/media/movies'},
		oldDir: '/var/lib/apps/jellyfin',
		newDir: '/data/apps/jellyfin',
	})
	assert.equal(untouched.folders.clips, '/mnt/media/movies')
	assert.equal(untouched.folders.own, '/data/apps/jellyfin/clips')
	const env = rewriteMovedEnv('VIDEOS_DIR=/mnt/media/movies\nAPP_PASSWORD=secret\n', {
		choice: 'copy',
		lent,
		attachments: [{id: movies.id, path: '/mnt/new/movies'}],
	})
	assert.match(env, /VIDEOS_DIR=\/mnt\/new\/movies/)
	assert.match(env, /APP_PASSWORD=secret/)
	assert.doesNotMatch(env, /\/mnt\/media\/movies/)
	const started = rewriteMovedEnv('VIDEOS_DIR=/mnt/media/movies\nAPP_PASSWORD=secret\n', {choice: 'start', lent, attachments: []})
	assert.doesNotMatch(started, /\/mnt\/media\/movies/)
	assert.match(started, /APP_PASSWORD=secret/)
})

test('start now does not mount the old folder or an empty home folder', () => {
	const env = resolveLibraryEnv('/home/chris', '/apps/jellyfin', {VIDEOS_DIR: 'off', MUSIC_DIR: '/mnt/new/music'})
	assert.equal(env.VIDEOS_DIR, undefined)
	assert.equal(env.MUSIC_DIR, '/mnt/new/music')
	assert.equal(env.DOWNLOADS_DIR, '/home/chris/Downloads')
	const compose = composeWithoutLent(`
services:
  web:
    image: jellyfin
    volumes:
      - \${VIDEOS_DIR}:/videos
      - /mnt/media/movies:/movies
      - \${APP_DATA_DIR}/config:/config
`, {paths: ['/mnt/media/movies'], variables: ['VIDEOS_DIR']})
	assert.doesNotMatch(compose, /VIDEOS_DIR/)
	assert.doesNotMatch(compose, /\/mnt\/media\/movies/)
	assert.match(compose, /APP_DATA_DIR/)
})

test('the server asks the destination about the typed path and the source about the size', async () => {
	const asked = []
	const blank = await gatherStorage({
		choice: 'relocate',
		items: [movies],
		destinations: {},
		askPlace: async (path) => {
			asked.push(path)
			return {...room, resolved: path}
		},
	})
	assert.deepEqual(asked, [])
	assert.equal(blank.ready, false)
	assert.deepEqual(blank.attachments, [])
	const places = []
	const sizes = []
	const ready = await gatherStorage({
		choice: 'copy',
		items: [movies],
		destinations: {[movies.id]: '/mnt/new/movies'},
		askPlace: async (path) => {
			places.push(path)
			return {...room, resolved: '/mnt/disk/movies', freeBytes: 80}
		},
		askSize: async (path) => {
			sizes.push(path)
			return 80
		},
	})
	assert.deepEqual(places, ['/mnt/new/movies'])
	assert.deepEqual(sizes, ['/mnt/media/movies'])
	assert.equal(ready.ready, true)
	assert.equal(ready.attachments[0].path, '/mnt/disk/movies')
	const queries = storageQueries('copy', [movies, usb], {[movies.id]: '/mnt/new/movies'})
	assert.deepEqual(queries.source, [{id: movies.id, path: movies.path}])
	assert.deepEqual(queries.destPlaces, [{id: movies.id, path: '/mnt/new/movies'}])
	assert.deepEqual(queries.destDevices, [])
	const relocate = storageQueries('relocate', [movies, usb], {[usb.id]: 'usb-new'})
	assert.deepEqual(relocate.source, [])
	assert.deepEqual(relocate.destPlaces, [])
	assert.deepEqual(relocate.destDevices, [{id: usb.id, device: 'usb-new'}])
	const start = storageQueries('start', [movies], {})
	assert.deepEqual(start, {source: [], destPlaces: [], destDevices: []})
})

test('a folder on this computer reports its resolved path, free space, and size', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-'))
	try {
		const folder = join(root, 'movies')
		await mkdir(folder)
		await writeFile(join(folder, 'clip.bin'), Buffer.alloc(30))
		const link = join(root, 'bad')
		await symlink('/etc', link)
		const refused = (path) => path === '/etc' || path.startsWith('/etc/')
		const place = await probePlace(folder, refused)
		assert.equal(place.exists, true)
		assert.equal(place.directory, true)
		assert.equal(place.refused, false)
		assert.equal(place.resolved, folder)
		assert.equal(place.writable, true)
		assert.ok(place.freeBytes > 30)
		assert.equal(await folderBytes(folder), 30)
		assert.deepEqual(await folderRead(folder), {bytes: 30, readable: true})
		if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
			await chmod(folder, 0o555)
			const locked = await probePlace(folder, refused)
			assert.equal(locked.writable, false)
			await chmod(folder, 0o755)
			const hidden = join(folder, 'secret.bin')
			await writeFile(hidden, Buffer.alloc(4))
			await chmod(hidden, 0o000)
			const blocked = await folderRead(folder)
			assert.equal(blocked.readable, false)
			await chmod(hidden, 0o644)
		}
		const outside = await probePlace(link, refused)
		assert.equal(outside.refused, true)
		assert.equal(outside.directory, false)
		const missing = await probePlace(join(folder, 'nope'), refused)
		assert.equal(missing.exists, false)
		assert.equal(missing.refused, false)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a move applies the new paths and drops the old ones', () => {
	const applied = applyMovedApp({
		folders: {clips: '/mnt/media/movies', own: '/var/lib/apps/jellyfin/folders/clips'},
		libraries: {VIDEOS_DIR: '/mnt/media/movies'},
		folderIds: ['clips', 'own'],
		envText: 'VIDEOS_DIR=/mnt/media/movies\nAPP_PASSWORD=secret\n',
		composeText: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n      - ${APP_DATA_DIR}/config:/config\n',
		oldDir: '/var/lib/apps/jellyfin',
		newDir: '/data/apps/jellyfin',
		moveStorage: {choice: 'start', lent: [movies], attachments: []},
	})
	assert.equal(applied.libraries.VIDEOS_DIR, 'off')
	assert.equal(applied.folders.clips, undefined)
	assert.equal(applied.folders.own, '/data/apps/jellyfin/folders/clips')
	assert.deepEqual(applied.folderIds, ['own'])
	assert.doesNotMatch(applied.envText, /\/mnt\/media\/movies/)
	assert.doesNotMatch(applied.composeText, /VIDEOS_DIR/)
	assert.match(applied.composeText, /APP_DATA_DIR/)
	const copied = applyMovedApp({
		folders: {clips: '/mnt/media/movies'},
		libraries: {VIDEOS_DIR: '/mnt/media/movies'},
		folderIds: ['clips'],
		envText: 'VIDEOS_DIR=/mnt/media/movies\n',
		composeText: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n',
		oldDir: '/var/lib/apps/jellyfin',
		newDir: '/data/apps/jellyfin',
		moveStorage: {choice: 'copy', lent: [movies], attachments: [{id: movies.id, path: '/mnt/new/movies'}]},
	})
	assert.equal(copied.libraries.VIDEOS_DIR, '/mnt/new/movies')
	assert.equal(copied.folders.clips, '/mnt/new/movies')
	assert.match(copied.envText, /VIDEOS_DIR=\/mnt\/new\/movies/)
	assert.match(copied.composeText, /VIDEOS_DIR/)
})

test('start now drops the volume when the archive never saved the library', () => {
	const applied = applyMovedApp({
		envText: 'VIDEOS_DIR=/mnt/media/movies\nAPP_PASSWORD=secret\n',
		composeText: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n      - ${APP_DATA_DIR}/config:/config\n',
		oldDir: '/var/lib/apps/jellyfin',
		newDir: '/data/apps/jellyfin',
		moveStorage: {choice: 'start', lent: [movies], attachments: []},
	})
	assert.equal(applied.libraries.VIDEOS_DIR, 'off')
	assert.doesNotMatch(applied.envText, /\/mnt\/media\/movies/)
	assert.match(applied.envText, /APP_PASSWORD=secret/)
	assert.doesNotMatch(applied.composeText, /VIDEOS_DIR/)
	assert.match(applied.composeText, /APP_DATA_DIR/)
	const again = applyMovedApp({
		libraries: {VIDEOS_DIR: 'off'},
		envText: 'APP_PASSWORD=secret\n',
		composeText: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n',
		moveStorage: {choice: 'start', lent: [movies], attachments: [], variables: ['VIDEOS_DIR']},
	})
	assert.equal(again.libraries.VIDEOS_DIR, 'off')
	assert.doesNotMatch(again.composeText, /VIDEOS_DIR/)
})

test('start now drops a child of the saved folder and does not fill the home folder', () => {
	const child = {id: 'folder:/home/chris/Videos/movies', kind: 'folder', path: '/home/chris/Videos/movies', copyable: true}
	const applied = applyMovedApp({
		libraries: {VIDEOS_DIR: '/home/chris/Videos'},
		folders: {clips: '/mnt/media'},
		folderIds: ['clips'],
		envText: 'VIDEOS_DIR=/home/chris/Videos\nHOME=/home/chris\nAPP_PASSWORD=secret\n',
		composeText: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}/movies:/videos\n      - ${FOLDER_CLIPS}/movies:/clips\n      - ${HOME}/.config:/config\n      - ${APP_DATA_DIR}/config:/data\n',
		oldDir: '/var/lib/apps/jellyfin',
		newDir: '/data/apps/jellyfin',
		moveStorage: {choice: 'start', lent: [child, {id: 'folder:/mnt/media/movies', kind: 'folder', path: '/mnt/media/movies', copyable: true}], attachments: []},
	})
	assert.equal(applied.libraries.VIDEOS_DIR, 'off')
	assert.equal(applied.libraries.HOME, undefined)
	assert.equal(applied.folders.clips, undefined)
	assert.doesNotMatch(applied.envText, /\/home\/chris\/Videos/)
	assert.match(applied.envText, /HOME=\/home\/chris/)
	assert.match(applied.envText, /APP_PASSWORD=secret/)
	assert.doesNotMatch(applied.composeText, /VIDEOS_DIR/)
	assert.doesNotMatch(applied.composeText, /FOLDER_CLIPS/)
	assert.match(applied.composeText, /HOME/)
	assert.match(applied.composeText, /APP_DATA_DIR/)
	const neighbor = applyMovedApp({
		libraries: {VIDEOS_DIR: '/mnt/media'},
		envText: 'VIDEOS_DIR=/mnt/media\n',
		composeText: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n',
		moveStorage: {choice: 'start', lent: [{id: 'folder:/mnt/media-other', kind: 'folder', path: '/mnt/media-other', copyable: true}], attachments: []},
	})
	assert.equal(neighbor.libraries.VIDEOS_DIR, '/mnt/media')
	assert.match(neighbor.composeText, /VIDEOS_DIR/)
})

test('a copied folder keeps the old files and fills the folder they named', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-copy-'))
	try {
		const src = join(root, 'movies')
		const dest = join(root, 'new-movies')
		await mkdir(src)
		await mkdir(dest)
		await writeFile(join(src, 'clip.bin'), 'clip')
		await copyFolderInto(src, dest)
		assert.equal(await readFile(join(dest, 'clip.bin'), 'utf8'), 'clip')
		assert.equal(await readFile(join(src, 'clip.bin'), 'utf8'), 'clip')
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a folder archive that steps outside the folder is refused', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-unpack-'))
	try {
		const src = join(root, 'movies')
		const dest = join(root, 'new-movies')
		const archive = join(root, 'folder.tar.gz')
		await mkdir(src)
		await mkdir(dest)
		await writeFile(join(src, 'clip.bin'), 'clip')
		execFileSync('tar', ['-C', src, '-czf', archive, '.'])
		await unpackFolderArchive(archive, dest)
		assert.equal(await readFile(join(dest, 'clip.bin'), 'utf8'), 'clip')
		execFileSync('python3', ['-c', 'import io, tarfile, sys\nwith tarfile.open(sys.argv[1], "w:gz") as tar:\n    info = tarfile.TarInfo("../escape.bin")\n    data = b"nope"\n    info.size = len(data)\n    tar.addfile(info, io.BytesIO(data))\n', archive])
		await assert.rejects(() => unpackFolderArchive(archive, dest), /isn’t safe/)
		assert.equal(await readFile(join(root, 'escape.bin'), 'utf8').catch(() => ''), '')
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a folder archive refuses a link that leaves the folder', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-link-'))
	try {
		const src = join(root, 'movies')
		const dest = join(root, 'new-movies')
		const archive = join(root, 'folder.tar.gz')
		await mkdir(src)
		await mkdir(dest)
		await writeFile(join(src, 'clip.bin'), 'clip')
		await symlink('/etc/passwd', join(src, 'escape'))
		execFileSync('tar', ['-C', src, '-czf', archive, '.'])
		await assert.rejects(() => unpackFolderArchive(archive, dest), /isn’t safe/)
		assert.equal(await lstat(join(dest, 'escape')).then(() => true).catch(() => false), false)
		await rm(join(src, 'escape'))
		await symlink('../outside', join(src, 'rel'))
		execFileSync('tar', ['-C', src, '-czf', archive, '.'])
		await assert.rejects(() => unpackFolderArchive(archive, dest), /isn’t safe/)
		assert.equal(await lstat(join(dest, 'rel')).then(() => true).catch(() => false), false)
		await rm(join(src, 'rel'))
		await symlink('clip.bin', join(src, 'ok'))
		execFileSync('tar', ['-C', src, '-czf', archive, '.'])
		await unpackFolderArchive(archive, dest)
		assert.equal((await lstat(join(dest, 'ok'))).isSymbolicLink(), true)
		assert.equal(await readFile(join(dest, 'clip.bin'), 'utf8'), 'clip')
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a folder copy remembers the names before the new computer finishes unpacking', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-remember-'))
	try {
		const src = join(root, 'movies')
		const dest = join(root, 'new-movies')
		await mkdir(src)
		await mkdir(dest)
		await writeFile(join(src, 'clip.bin'), 'clip')
		const copied = []
		await assert.rejects(() => copyLentFolders({
			choice: 'copy',
			lent: [{id: 'folder:/mnt/media/movies', kind: 'folder', path: src, copyable: true}],
			attachments: [{id: 'folder:/mnt/media/movies', path: dest}],
			sourceHost: 'server',
			destHost: 'abc',
			copied,
			call: async (_host, verb) => {
				if (verb === 'app-folder-begin') return {file: 'folder--1.tar.gz'}
				if (verb === 'app-folder-unpack') throw new Error('extract failed')
				return true
			},
		}), /extract failed/)
		assert.equal(copied.length, 1)
		assert.ok(copied[0].files.includes('clip.bin'))
		assert.equal(copied[0].path, dest)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('copy sends the folder before the app starts and leaves the old files', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-send-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	const destPath = join(root, 'new-movies')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), 'clip')
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n')
	await writeFile(join(dir, '.env'), `VIDEOS_DIR=${movies}\n`)
	await writeFile(join(dir, 'hello.txt'), 'hello')
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies}, permissions: []}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const calls = []
	const blobs = new Map()
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'docker-compose' && args.includes('ps')) return '[{"State":"running"}]'
			if (cmd === 'podman' && args[0] === 'volume' && args[1] === 'ls') return '[]'
			return ''
		},
		callAgent: async (_id, name, args) => {
			calls.push(name)
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name === 'app-storage-check') {
				const place = args.places?.[0]
				return {places: [{id: place.id, exists: true, directory: true, refused: false, resolved: place.path, freeBytes: 10_000_000}]}
			}
			if (name === 'app-folder-begin') {
				const file = 'folder--1700000000000.tar.gz'
				blobs.set(file, Buffer.alloc(0))
				return {file}
			}
			if (name === 'app-import-chunk' || name === 'app-folder-chunk') {
				const buf = Buffer.from(String(args.data ?? ''), 'base64')
				const cur = blobs.get(args.file) ?? Buffer.alloc(0)
				const next = Buffer.alloc(Math.max(cur.length, args.offset + buf.length))
				cur.copy(next)
				buf.copy(next, args.offset)
				blobs.set(args.file, next)
				return true
			}
			if (name === 'app-folder-unpack') {
				const listing = join(root, 'unpacked')
				await mkdir(listing, {recursive: true})
				await writeFile(join(root, 'folder.tar'), blobs.get(args.file) ?? Buffer.alloc(0))
				execFileSync('tar', ['-xf', join(root, 'folder.tar'), '-C', listing])
				return true
			}
			if (name === 'app-import-begin') {
				const file = `${args.appId}--1700000000000.tar.gz`
				blobs.set(file, Buffer.alloc(0))
				return {file}
			}
			if (name === 'app-import-finish') return true
			return true
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false}),
		remoteApps: async () => [],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		await apps.procedures['apps.move'].run({
			appId: 'notes',
			fromHostId: 'server',
			toHostId: 'abc',
			choice: 'copy',
			destinations: {[`folder:${movies}`]: destPath},
		}, {auth: {userId: 'owner'}})
		assert.equal(await readFile(join(movies, 'clip.bin'), 'utf8'), 'clip')
		assert.ok(calls.includes('app-folder-unpack'))
		assert.ok(calls.indexOf('app-folder-unpack') < calls.indexOf('app-import-finish'))
		assert.equal(await readFile(join(root, 'unpacked', 'clip.bin'), 'utf8'), 'clip')
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('a failed copy removes the partial folder files and leaves the old files', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-fail-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	const destPath = join(root, 'new-movies')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await mkdir(destPath, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), 'clip')
	await writeFile(join(destPath, 'keep.txt'), 'keep')
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n')
	await writeFile(join(dir, '.env'), `VIDEOS_DIR=${movies}\n`)
	await writeFile(join(dir, 'hello.txt'), 'hello')
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies}, permissions: []}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const calls = []
	const commands = []
	const blobs = new Map()
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			commands.push([cmd, ...args])
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'docker-compose' && args.includes('ps')) return '[{"State":"running"}]'
			if (cmd === 'podman' && args[0] === 'volume' && args[1] === 'ls') return '[]'
			return ''
		},
		callAgent: async (_id, name, args) => {
			calls.push(name)
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name === 'app-storage-check') {
				const place = args.places?.[0]
				return {places: [{id: place.id, exists: true, directory: true, refused: false, resolved: place.path, freeBytes: 10_000_000}]}
			}
			if (name === 'app-folder-begin') {
				const file = 'folder--1700000000000.tar.gz'
				blobs.set(file, Buffer.alloc(0))
				return {file}
			}
			if (name === 'app-import-chunk' || name === 'app-folder-chunk') {
				const buf = Buffer.from(String(args.data ?? ''), 'base64')
				const cur = blobs.get(args.file) ?? Buffer.alloc(0)
				const next = Buffer.alloc(Math.max(cur.length, args.offset + buf.length))
				cur.copy(next)
				buf.copy(next, args.offset)
				blobs.set(args.file, next)
				return true
			}
			if (name === 'app-folder-unpack') {
				await writeFile(join(root, 'folder.tar'), blobs.get(args.file) ?? Buffer.alloc(0))
				execFileSync('tar', ['-xf', join(root, 'folder.tar'), '-C', destPath])
				return true
			}
			if (name === 'app-folder-clear') {
				for (const rel of args.files ?? []) {
					const name = String(rel)
					if (!name || name === '.' || name === './' || name.startsWith('/') || name.split('/').includes('..')) continue
					await rm(join(args.path, name), {force: true})
				}
				return true
			}
			if (name === 'app-import-begin') {
				const file = `${args.appId}--1700000000000.tar.gz`
				blobs.set(file, Buffer.alloc(0))
				return {file}
			}
			if (name === 'app-import-finish') throw new Error('disk full')
			return true
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false}),
		remoteApps: async () => [],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		await assert.rejects(() => apps.procedures['apps.move'].run({
			appId: 'notes',
			fromHostId: 'server',
			toHostId: 'abc',
			choice: 'copy',
			destinations: {[`folder:${movies}`]: destPath},
		}, {auth: {userId: 'owner'}}), /disk full/)
		assert.equal(await readFile(join(movies, 'clip.bin'), 'utf8'), 'clip')
		assert.equal(await readFile(join(destPath, 'keep.txt'), 'utf8'), 'keep')
		await assert.rejects(() => readFile(join(destPath, 'clip.bin'), 'utf8'))
		assert.equal(calls.includes('app-folder-clear'), true)
		assert.equal(calls.indexOf('app-folder-unpack') < calls.indexOf('app-folder-clear'), true)
		assert.equal(calls.includes('app-remove'), true)
		assert.equal(commands.some((args) => args[0] === 'docker-compose' && args.includes('up') && args.includes('-d')), true)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('the app move sheet asks the server and shows the size', async () => {
	const sheet = await readFile(new URL('../web/src/fleet/MoveAppSheet.tsx', import.meta.url), 'utf8')
	assert.doesNotMatch(sheet, /storageReady:\s*false/)
	assert.match(sheet, /formatMoveBytes/)
	assert.match(sheet, /destinations: placed/)
	assert.match(sheet, /refetchInterval/)
})

test('the preview stays off until the new computer reports the folder', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-preview-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), Buffer.alloc(24))
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n')
	await writeFile(join(dir, '.env'), `VIDEOS_DIR=${movies}\n`)
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies}}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const asked = []
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async () => '',
		callAgent: async (_id, name, args) => {
			asked.push({name, args})
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name !== 'app-storage-check') return true
			const place = args.places?.[0]
			if (!place?.path?.endsWith('new-movies')) return {places: [{id: place?.id, exists: false, directory: false, refused: false, resolved: '', freeBytes: null}]}
			return {places: [{id: place.id, exists: true, directory: true, refused: false, resolved: place.path, freeBytes: 100}]}
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false}),
		remoteApps: async () => [],
	})
	try {
		await apps.ready
		const waiting = await apps.procedures['apps.movePreview'].run({
			appId: 'notes',
			fromHostId: 'server',
			toHostId: 'abc',
			choice: 'copy',
			destinations: {[`folder:${movies}`]: join(root, 'missing')},
		})
		assert.equal(waiting.storage.ready, false)
		assert.equal(waiting.storage.rows[0].bytes, 24)
		const check = asked.find((call) => call.name === 'app-storage-check')
		assert.equal(check.args.places[0].path, join(root, 'missing'))
		assert.equal(check.args.sizes, undefined)
		const ready = await apps.procedures['apps.movePreview'].run({
			appId: 'notes',
			fromHostId: 'server',
			toHostId: 'abc',
			choice: 'copy',
			destinations: {[`folder:${movies}`]: join(root, 'new-movies')},
		})
		assert.equal(ready.storage.ready, true)
		assert.equal(ready.storage.attachments[0].path, join(root, 'new-movies'))
		assert.equal(ready.storage.rows[0].freeBytes, 100)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('start now packs the app without the old folder', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-start-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), 'clip')
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n      - ${APP_DATA_DIR}/config:/config\n')
	await writeFile(join(dir, '.env'), `VIDEOS_DIR=${movies}\nAPP_PASSWORD=secret\n`)
	await writeFile(join(dir, 'hello.txt'), 'hello')
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies}, permissions: []}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const blobs = new Map()
	let finished = null
	let finishArgs = null
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'docker-compose' && args.includes('ps')) return '[{"State":"running"}]'
			if (cmd === 'podman' && args[0] === 'volume' && args[1] === 'ls') return '[]'
			return ''
		},
		callAgent: async (_id, name, args) => {
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name === 'app-import-begin') {
				const file = `${args.appId}--1700000000000.tar.gz`
				blobs.set(file, Buffer.alloc(0))
				return {file}
			}
			if (name === 'app-import-chunk') {
				const buf = Buffer.from(String(args.data ?? ''), 'base64')
				const cur = blobs.get(args.file) ?? Buffer.alloc(0)
				const next = Buffer.alloc(Math.max(cur.length, args.offset + buf.length))
				cur.copy(next)
				buf.copy(next, args.offset)
				blobs.set(args.file, next)
				return true
			}
			if (name === 'app-import-finish') {
				finished = blobs.get(args.file)
				finishArgs = args
				return true
			}
			return true
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false}),
		remoteApps: async () => [],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		await apps.procedures['apps.move'].run({appId: 'notes', fromHostId: 'server', toHostId: 'abc', choice: 'start'}, {auth: {userId: 'owner'}})
		assert.equal(finishArgs.moveStorage.choice, 'start')
		assert.equal(finishArgs.moveStorage.attachments.length, 0)
		assert.equal(await readFile(join(movies, 'clip.bin'), 'utf8'), 'clip')
		const listing = join(root, 'listing')
		await mkdir(listing)
		await writeFile(join(root, 'moved.tar.gz'), finished)
		execFileSync('tar', ['-xzf', join(root, 'moved.tar.gz'), '-C', listing])
		const record = JSON.parse(await readFile(join(listing, 'record.json'), 'utf8'))
		assert.equal(record.libraries.VIDEOS_DIR, 'off')
		assert.equal(record.moveStorage.choice, 'start')
		assert.equal(record.moveStorage.attachments.length, 0)
		assert.ok(record.moveStorage.variables.includes('VIDEOS_DIR'))
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('cancel starts the app on the old computer and leaves the folder', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-cancel-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	const prepared = join(root, 'new-movies')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await mkdir(prepared, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), 'clip')
	await writeFile(join(prepared, 'keep.txt'), 'keep')
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n')
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies}, permissions: []}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const commands = []
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			commands.push([cmd, ...args])
			if (cmd === 'docker-compose' && args.includes('ps')) return '[{"State":"running"}]'
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			return ''
		},
		remoteApps: async () => [],
	})
	try {
		await apps.ready
		const back = await apps.procedures['apps.moveCancel'].run({
			appId: 'notes',
			fromHostId: 'server',
			expected: {libraries: {VIDEOS_DIR: movies}},
		}, {auth: {userId: 'owner'}})
		assert.equal(back.ok, true)
		assert.equal(commands.some((args) => args[0] === 'docker-compose' && args.includes('up') && args.includes('-d')), true)
		assert.equal(await readFile(join(movies, 'clip.bin'), 'utf8'), 'clip')
		assert.equal(await readFile(join(prepared, 'keep.txt'), 'utf8'), 'keep')
		const saved = JSON.parse(await readFile(join(dataDir, 'apps', 'apps.json'), 'utf8'))
		assert.equal(saved.apps.find((app) => app.id === 'notes').libraries.VIDEOS_DIR, movies)
		const changed = await apps.procedures['apps.moveCancel'].run({
			appId: 'notes',
			fromHostId: 'server',
			expected: {libraries: {VIDEOS_DIR: '/mnt/other'}},
		}, {auth: {userId: 'owner'}})
		assert.equal(changed.ok, false)
		assert.equal(await readFile(join(movies, 'clip.bin'), 'utf8'), 'clip')
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('cancel accepts the path shown for a folder inside the app', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-cancel-inside-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), 'clip')
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n')
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies, MUSIC_DIR: 'inside'}, permissions: []}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'docker-compose' && args.includes('ps')) return '[{"State":"running"}]'
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			return ''
		},
		remoteApps: async () => [],
	})
	try {
		await apps.ready
		const back = await apps.procedures['apps.moveCancel'].run({
			appId: 'notes',
			fromHostId: 'server',
			expected: {libraries: {VIDEOS_DIR: movies, MUSIC_DIR: join(dir, 'library', 'music_dir')}},
		}, {auth: {userId: 'owner'}})
		assert.equal(back.ok, true)
		assert.equal(await readFile(join(movies, 'clip.bin'), 'utf8'), 'clip')
		const saved = JSON.parse(await readFile(join(dataDir, 'apps', 'apps.json'), 'utf8'))
		assert.equal(saved.apps.find((app) => app.id === 'notes').libraries.MUSIC_DIR, 'inside')
		assert.equal(saved.apps.find((app) => app.id === 'notes').libraries.VIDEOS_DIR, movies)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('cancel starts the app on the joined computer and checks the saved folder', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-cancel-remote-'))
	const dataDir = join(root, 'data')
	await mkdir(join(dataDir, 'apps'), {recursive: true})
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [], apps: [], recent: [], defaultsAdded: true, storesMoved: true, umbrelStoreRemoved: true, permissionsVersion: 2,
	}))
	const calls = []
	const apps = createApps({
		dataDir,
		home: join(root, 'home'),
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async () => '',
		callAgent: async (_id, name, args) => {
			calls.push([name, args?.verb, args?.appId])
			if (name === 'app-control') return {state: 'running'}
			if (name === 'app-move-sources') return {
				appDir: '/data/apps/notes',
				home: '/home/chris',
				compose: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n',
				env: {VIDEOS_DIR: '/mnt/media'},
			}
			return {ok: true}
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false, connectorCurrent: true}),
		remoteApps: async () => [{id: 'notes', name: 'Notes', computerId: 'abc', state: 'stopped'}],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		const back = await apps.procedures['apps.moveCancel'].run({
			appId: 'notes',
			fromHostId: 'abc',
			expected: {libraries: {VIDEOS_DIR: '/mnt/media'}},
		}, {auth: {userId: 'owner'}})
		assert.equal(back.ok, true)
		assert.ok(calls.some((call) => call[0] === 'app-control' && call[1] === 'start' && call[2] === 'notes'))
		assert.equal(calls.some((call) => call[0] === 'app-remove' || call[0] === 'app-folder-clear'), false)
		const changed = await apps.procedures['apps.moveCancel'].run({
			appId: 'notes',
			fromHostId: 'abc',
			expected: {libraries: {VIDEOS_DIR: '/mnt/other'}},
		}, {auth: {userId: 'owner'}})
		assert.equal(changed.ok, false)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('cancel does not accept a joined computer when its folder was left out', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-cancel-empty-'))
	const dataDir = join(root, 'data')
	await mkdir(join(dataDir, 'apps'), {recursive: true})
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [], apps: [], recent: [], defaultsAdded: true, storesMoved: true, umbrelStoreRemoved: true, permissionsVersion: 2,
	}))
	const apps = createApps({
		dataDir,
		home: join(root, 'home'),
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async () => '',
		callAgent: async (_id, name) => {
			if (name === 'app-control') return {state: 'running'}
			if (name === 'app-move-sources') return {appDir: '/data/apps/notes', home: '/home/chris', compose: '', env: {VIDEOS_DIR: '/mnt/media'}}
			return {ok: true}
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false, connectorCurrent: true}),
		remoteApps: async () => [{id: 'notes', name: 'Notes', computerId: 'abc', state: 'stopped'}],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		const back = await apps.procedures['apps.moveCancel'].run({
			appId: 'notes', fromHostId: 'abc', expected: {libraries: {}},
		}, {auth: {userId: 'owner'}})
		assert.equal(back.ok, false)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('cancel on an older connector stays not ready', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-cancel-old-'))
	const dataDir = join(root, 'data')
	await mkdir(join(dataDir, 'apps'), {recursive: true})
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [], apps: [], recent: [], defaultsAdded: true, storesMoved: true, umbrelStoreRemoved: true, permissionsVersion: 2,
	}))
	const apps = createApps({
		dataDir,
		home: join(root, 'home'),
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async () => '',
		callAgent: async () => { throw new Error('Unknown action') },
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false, connectorCurrent: true}),
		remoteApps: async () => [{id: 'notes', name: 'Notes', computerId: 'abc', state: 'stopped'}],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		const back = await apps.procedures['apps.moveCancel'].run({
			appId: 'notes',
			fromHostId: 'abc',
			expected: {libraries: {VIDEOS_DIR: '/mnt/media'}},
		}, {auth: {userId: 'owner'}})
		assert.equal(back.ok, false)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('an app on a joined computer shows the folder it lends', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-remote-'))
	const dataDir = join(root, 'data')
	await mkdir(join(dataDir, 'apps'), {recursive: true})
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [], apps: [], recent: [], defaultsAdded: true, storesMoved: true, umbrelStoreRemoved: true, permissionsVersion: 2,
	}))
	const calls = []
	const apps = createApps({
		dataDir,
		home: join(root, 'home'),
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'sh') return '/usr/bin/podman'
			return ''
		},
		callAgent: async (_id, name) => {
			calls.push(name)
			if (name === 'app-move-sources') return {
				appDir: '/data/apps/notes',
				home: '/home/chris',
				compose: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}/movies:/videos\n',
				env: {VIDEOS_DIR: '/mnt/media'},
			}
			return {ok: true, missing: []}
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false, connectorCurrent: true}),
		remoteApps: async () => [{id: 'notes', name: 'Notes', computerId: 'abc', state: 'stopped'}],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		const preview = await apps.procedures['apps.movePreview'].run({
			appId: 'notes', fromHostId: 'abc', toHostId: 'server', choice: 'relocate',
		}, {auth: {userId: 'owner'}})
		assert.ok(calls.includes('app-move-sources'))
		assert.equal(preview.lent?.some((item) => item.path === '/mnt/media/movies' && item.copyable === true), true)
		assert.equal(preview.libraries?.VIDEOS_DIR, '/mnt/media')
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('a folder outside home on the new computer asks for host-files again', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-grant-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const theirHome = join(root, 'their-home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	const outside = join(root, 'new-movies')
	const inside = join(theirHome, 'Videos')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await mkdir(theirHome, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), 'clip')
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n')
	await writeFile(join(dir, '.env'), `VIDEOS_DIR=${movies}\n`)
	await writeFile(join(dir, 'hello.txt'), 'hello')
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies}, permissions: ['host-files']}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const calls = []
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'docker-compose' && args.includes('ps')) return '[{"State":"running"}]'
			if (cmd === 'podman' && args[0] === 'volume' && args[1] === 'ls') return '[]'
			return ''
		},
		callAgent: async (_id, name, args) => {
			calls.push(name)
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name === 'app-storage-check') {
				const place = args.places?.[0]
				return {home: theirHome, places: [{id: place.id, exists: true, directory: true, refused: false, resolved: place.path, freeBytes: 10_000_000}]}
			}
			return true
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false}),
		remoteApps: async () => [],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		const asked = await apps.procedures['apps.movePreview'].run({
			appId: 'notes', fromHostId: 'server', toHostId: 'abc', choice: 'copy',
			destinations: {[`folder:${movies}`]: outside},
		})
		const grant = asked.grants?.find((item) => item.id === 'host-files')
		assert.equal(grant?.label, 'Read and change folders on the server')
		assert.ok(grant?.what?.includes(outside))
		const homeFolder = await apps.procedures['apps.movePreview'].run({
			appId: 'notes', fromHostId: 'server', toHostId: 'abc', choice: 'relocate',
			destinations: {[`folder:${movies}`]: inside},
		})
		assert.equal(homeFolder.grants?.some((item) => item.id === 'host-files') ?? false, false)
		const start = await apps.procedures['apps.movePreview'].run({
			appId: 'notes', fromHostId: 'server', toHostId: 'abc', choice: 'start',
		})
		assert.equal(start.grants?.some((item) => item.id === 'host-files') ?? false, false)
		await assert.rejects(() => apps.procedures['apps.move'].run({
			appId: 'notes', fromHostId: 'server', toHostId: 'abc', choice: 'copy',
			destinations: {[`folder:${movies}`]: outside},
		}, {auth: {userId: 'owner'}}), /permission/)
		assert.equal(calls.includes('app-import-begin'), false)
		assert.equal(calls.includes('app-folder-begin'), false)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('a granted move records host-files for a folder outside home', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-granted-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const theirHome = join(root, 'their-home')
	const dir = join(dataDir, 'apps', 'installed', 'notes')
	const movies = join(root, 'movies')
	const outside = join(root, 'new-movies')
	await mkdir(dir, {recursive: true})
	await mkdir(movies, {recursive: true})
	await writeFile(join(movies, 'clip.bin'), 'clip')
	await writeFile(join(dir, 'compose.omarchy.yml'), 'services:\n  web:\n    image: nginx:alpine\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n')
	await writeFile(join(dir, '.env'), `VIDEOS_DIR=${movies}\n`)
	await writeFile(join(dir, 'hello.txt'), 'hello')
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [],
		apps: [{id: 'notes', name: 'Notes', version: '1', state: 'stopped', libraries: {VIDEOS_DIR: movies}, permissions: []}],
		recent: [],
		defaultsAdded: true,
		storesMoved: true,
		umbrelStoreRemoved: true,
		permissionsVersion: 2,
	}))
	const blobs = new Map()
	let finished = null
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'docker-compose' && args.includes('ps')) return '[{"State":"running"}]'
			if (cmd === 'podman' && args[0] === 'volume' && args[1] === 'ls') return '[]'
			return ''
		},
		callAgent: async (_id, name, args) => {
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name === 'app-storage-check') {
				const place = args.places?.[0]
				return {home: theirHome, places: [{id: place.id, exists: true, directory: true, refused: false, resolved: place.path, freeBytes: 10_000_000}]}
			}
			if (name === 'app-folder-begin') return {file: 'folder--1700000000000.tar.gz'}
			if (name === 'app-folder-chunk') return true
			if (name === 'app-folder-unpack') return {ok: true, files: ['clip.bin']}
			if (name === 'app-import-begin') {
				const file = `${args.appId}--1700000000000.tar.gz`
				blobs.set(file, Buffer.alloc(0))
				return {file}
			}
			if (name === 'app-import-chunk') {
				const buf = Buffer.from(String(args.data ?? ''), 'base64')
				const cur = blobs.get(args.file) ?? Buffer.alloc(0)
				const next = Buffer.alloc(Math.max(cur.length, args.offset + buf.length))
				cur.copy(next)
				buf.copy(next, args.offset)
				blobs.set(args.file, next)
				return true
			}
			if (name === 'app-import-finish') {
				finished = blobs.get(args.file)
				return true
			}
			return true
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false}),
		remoteApps: async () => [],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		await apps.procedures['apps.move'].run({
			appId: 'notes', fromHostId: 'server', toHostId: 'abc', choice: 'copy',
			destinations: {[`folder:${movies}`]: outside},
			grant: ['host-files'],
		}, {auth: {userId: 'owner'}})
		const listing = join(root, 'listing')
		await mkdir(listing)
		await writeFile(join(root, 'moved.tar.gz'), finished)
		execFileSync('tar', ['-xzf', join(root, 'moved.tar.gz'), '-C', listing])
		const record = JSON.parse(await readFile(join(listing, 'record.json'), 'utf8'))
		assert.ok(record.permissions.includes('host-files'))
		assert.equal(await readFile(join(movies, 'clip.bin'), 'utf8'), 'clip')
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('this server asks for host-files when the new folder is outside its home', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-local-grant-'))
	const dataDir = join(root, 'data')
	const home = join(root, 'home')
	const outside = join(root, 'new-movies')
	const inside = join(home, 'Videos')
	await mkdir(join(dataDir, 'apps'), {recursive: true})
	await mkdir(outside, {recursive: true})
	await mkdir(inside, {recursive: true})
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [], apps: [], recent: [], defaultsAdded: true, storesMoved: true, umbrelStoreRemoved: true, permissionsVersion: 2,
	}))
	const apps = createApps({
		dataDir,
		home,
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'sh') return '/usr/bin/podman'
			return ''
		},
		callAgent: async (_id, name) => {
			if (name === 'app-move-sources') return {
				appDir: '/data/apps/notes',
				home: '/home/chris',
				compose: 'services:\n  web:\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n',
				env: {VIDEOS_DIR: '/mnt/media/movies'},
			}
			if (name === 'app-runtime') return {ok: true, missing: []}
			return true
		},
		appHost: async () => ({id: 'abc', name: 'Kitchen', online: true, server: false, container: false, connectorCurrent: true}),
		remoteApps: async () => [{id: 'notes', name: 'Notes', computerId: 'abc', state: 'stopped'}],
	})
	try {
		await apps.ready
		const asked = await apps.procedures['apps.movePreview'].run({
			appId: 'notes', fromHostId: 'abc', toHostId: 'server', choice: 'relocate',
			destinations: {'folder:/mnt/media/movies': outside},
		})
		const grant = asked.grants?.find((item) => item.id === 'host-files')
		assert.ok(grant?.what?.includes(await realpath(outside)))
		const homeFolder = await apps.procedures['apps.movePreview'].run({
			appId: 'notes', fromHostId: 'abc', toHostId: 'server', choice: 'relocate',
			destinations: {'folder:/mnt/media/movies': inside},
		})
		assert.equal(homeFolder.grants?.some((item) => item.id === 'host-files') ?? false, false)
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('a failed copy between two joined computers removes the files it wrote', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-both-'))
	const dataDir = join(root, 'data')
	await mkdir(join(dataDir, 'apps'), {recursive: true})
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [], apps: [], recent: [], defaultsAdded: true, storesMoved: true, umbrelStoreRemoved: true, permissionsVersion: 2,
	}))
	const cleared = []
	const apps = createApps({
		dataDir,
		home: join(root, 'home'),
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async (cmd, args = []) => {
			if (cmd === 'podman' && args[0] === 'ps') return '[]'
			if (cmd === 'podman' && args[0] === 'volume' && args[1] === 'ls') return '[]'
			return ''
		},
		callAgent: async (id, name, args) => {
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name === 'app-move-sources') return {
				appDir: '/data/apps/notes',
				home: '/home/chris',
				compose: 'services:\n  web:\n    volumes:\n      - /mnt/media/movies:/videos\n',
				env: {},
			}
			if (name === 'app-storage-check') {
				if (args?.sizes?.length) return {sizes: args.sizes.map((item) => ({id: item.id, bytes: 4}))}
				if (args?.places?.length) return {places: args.places.map((item) => ({id: item.id, exists: true, directory: true, refused: false, resolved: item.path, freeBytes: 10_000_000}))}
				return {places: [], sizes: [], devices: []}
			}
			if (name === 'app-export-begin') return {file: 'notes--1.tar.gz', size: 4}
			if (name === 'app-export-chunk' || name === 'app-folder-pack') {
				if (name === 'app-folder-pack') return {file: 'folder--1.tar.gz', size: 4}
				return {data: Buffer.from('clip').toString('base64'), bytes: 4}
			}
			if (name === 'app-folder-begin') return {file: 'folder--2.tar.gz'}
			if (name === 'app-folder-unpack') return {ok: true, files: ['clip.bin']}
			if (name === 'app-import-begin') return {file: 'notes--2.tar.gz'}
			if (name === 'app-import-finish') throw new Error('import failed')
			if (name === 'app-folder-clear') {
				cleared.push({id, files: args?.files, path: args?.path})
				return true
			}
			return true
		},
		appHost: async (id) => {
			if (id === 'abc') return {id: 'abc', name: 'Kitchen', online: true, server: false, container: false, connectorCurrent: true}
			if (id === 'def') return {id: 'def', name: 'Den', online: true, server: false, container: false, connectorCurrent: true}
			return null
		},
		remoteApps: async () => [{id: 'notes', name: 'Notes', computerId: 'abc', state: 'stopped'}],
		rememberRemoteApp: async () => {},
		forgetRemoteApp: async () => {},
	})
	try {
		await apps.ready
		await assert.rejects(() => apps.procedures['apps.move'].run({
			appId: 'notes',
			fromHostId: 'abc',
			toHostId: 'def',
			choice: 'copy',
			destinations: {'folder:/mnt/media/movies': '/mnt/new/movies'},
		}, {auth: {userId: 'owner'}}), /import failed/)
		assert.equal(cleared.length, 1)
		assert.equal(cleared[0].id, 'def')
		assert.equal(cleared[0].path, '/mnt/new/movies')
		assert.deepEqual(cleared[0].files, ['clip.bin'])
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('a folder outside home on another computer still asks when this computer’s link would hide it', async () => {
	const root = await mkdtemp(join(tmpdir(), 'move-ready-link-home-'))
	const dataDir = join(root, 'data')
	const realHome = join(root, 'real-home')
	const linkHome = join(root, 'link-home')
	const lookedInside = join(realHome, 'Videos')
	await mkdir(join(dataDir, 'apps'), {recursive: true})
	await mkdir(realHome, {recursive: true})
	await symlink(realHome, linkHome)
	await writeFile(join(dataDir, 'apps', 'apps.json'), JSON.stringify({
		stores: [], apps: [], recent: [], defaultsAdded: true, storesMoved: true, umbrelStoreRemoved: true, permissionsVersion: 2,
	}))
	const apps = createApps({
		dataDir,
		home: join(root, 'home'),
		allowFileStores: true,
		gatewayHost: '127.0.0.1',
		defaultStores: [],
		systemApps: null,
		healEveryMs: 24 * 60 * 60 * 1000,
		run: async () => '',
		callAgent: async (_id, name, args) => {
			if (name === 'app-move-sources') return {
				appDir: '/data/apps/notes',
				home: '/home/chris',
				compose: 'services:\n  web:\n    volumes:\n      - /mnt/media/movies:/videos\n',
				env: {},
			}
			if (name === 'app-runtime') return {ok: true, missing: []}
			if (name === 'app-storage-check') {
				if (args?.sizes?.length) return {sizes: args.sizes.map((item) => ({id: item.id, bytes: 4}))}
				const place = args?.places?.[0]
				if (!place) return {places: [], sizes: [], devices: [], home: linkHome}
				return {home: linkHome, places: [{id: place.id, exists: true, directory: true, refused: false, resolved: place.path, freeBytes: 10_000_000}]}
			}
			return true
		},
		appHost: async (id) => {
			if (id === 'abc') return {id: 'abc', name: 'Kitchen', online: true, server: false, container: false, connectorCurrent: true}
			if (id === 'def') return {id: 'def', name: 'Den', online: true, server: false, container: false, connectorCurrent: true}
			return null
		},
		remoteApps: async () => [{id: 'notes', name: 'Notes', computerId: 'abc', state: 'stopped'}],
	})
	try {
		await apps.ready
		const asked = await apps.procedures['apps.movePreview'].run({
			appId: 'notes', fromHostId: 'abc', toHostId: 'def', choice: 'copy',
			destinations: {'folder:/mnt/media/movies': lookedInside},
		})
		const grant = asked.grants?.find((item) => item.id === 'host-files')
		assert.ok(grant?.what?.includes(lookedInside))
	} finally {
		await apps.close()
		await rm(root, {recursive: true, force: true})
	}
})
