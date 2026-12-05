import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'

import {folderStayWarning, previewStorage} from '../omarchyd/moveWalk.mjs'
import {moveWalk, restoreGate} from '../web/src/fleet/moveWalk.ts'

const videos = {id: 'folder:/home/chris/Videos', kind: 'folder', label: '/home/chris/Videos', path: '/home/chris/Videos', copyable: true}
const movies = {id: 'folder:/mnt/media/movies', kind: 'folder', label: '/mnt/media/movies', path: '/mnt/media/movies', copyable: true}
const disk = {id: 'disk:/dev/sdb', kind: 'disk', label: '/dev/sdb', path: '/dev/sdb', copyable: false}
const usb = {id: 'usb:usb-9', kind: 'usb', label: 'Scanner', path: '/dev/bus/usb/001/003', copyable: false}

test('cancel keeps the sheet until the app is back', () => {
	assert.deepEqual(restoreGate({}), {locked: false})
	assert.deepEqual(restoreGate({holding: true}), {locked: true})
	assert.deepEqual(restoreGate({holding: true, ok: false}), {locked: true})
	assert.deepEqual(restoreGate({holding: true, ok: true}), {locked: false})
})

test('no lent storage keeps today’s move', () => {
	const walk = moveWalk({kind: 'vm', lent: [], liveOk: true, previewOk: true})
	assert.equal(walk.show, false)
	assert.equal(walk.live, true)
})

test('lent storage defaults to moving the disk yourself', () => {
	const walk = moveWalk({kind: 'app', lent: [videos, movies], previewOk: true})
	assert.equal(walk.show, true)
	assert.equal(walk.choice, 'relocate')
	assert.deepEqual(walk.choices.map((choice) => choice.label), ['Start now', 'Copy the files', 'Move the disk yourself'])
	assert.match(walk.choices.find((choice) => choice.id === 'relocate').description, /mount the disk/i)
	assert.equal(walk.stop, true)
	assert.equal(walk.live, false)
	assert.match(walk.instructions, /Mount the disk/)
	assert.deepEqual(walk.paths.map((path) => path.id), [videos.id, movies.id])
	assert.equal(walk.proceed, false)
})

test('a usb device drops copying files, and start now leaves it behind', () => {
	const offered = moveWalk({kind: 'vm', lent: [movies, usb], liveOk: true, previewOk: true})
	assert.deepEqual(offered.choices.map((choice) => choice.id), ['start', 'relocate'])
	const started = moveWalk({kind: 'vm', lent: [movies, usb], choice: 'start', liveOk: true, previewOk: true})
	assert.equal(started.stop, false)
	assert.equal(started.live, true)
	assert.equal(started.paths.length, 0)
	assert.equal(started.proceed, true)
	const stopped = moveWalk({kind: 'app', lent: [usb], choice: 'start', liveOk: true, previewOk: true})
	assert.equal(stopped.stop, true)
	assert.equal(stopped.live, false)
	assert.equal(stopped.proceed, true)
})

test('copy and relocate ask for one destination each and stay off until the check passes', () => {
	const waiting = moveWalk({
		kind: 'app',
		lent: [videos, movies],
		choice: 'copy',
		previewOk: true,
		storageReady: true,
		destinations: {[videos.id]: '/mnt/new/videos'},
	})
	assert.match(waiting.instructions, /Create a folder/)
	assert.equal(waiting.proceed, false)
	const ready = moveWalk({
		kind: 'container',
		lent: [videos, movies],
		choice: 'copy',
		liveOk: true,
		previewOk: true,
		storageReady: true,
		guestStopped: true,
		destinations: {[videos.id]: '/mnt/new/videos', [movies.id]: '/mnt/new/movies'},
	})
	assert.equal(ready.stop, true)
	assert.equal(ready.live, false)
	assert.equal(ready.proceed, true)
	const stillUp = moveWalk({
		kind: 'container',
		lent: [videos, movies],
		choice: 'copy',
		previewOk: true,
		storageReady: true,
		guestStopped: false,
		destinations: {[videos.id]: '/mnt/new/videos', [movies.id]: '/mnt/new/movies'},
	})
	assert.equal(stillUp.proceed, false)
	const unchecked = moveWalk({
		kind: 'app',
		lent: [disk],
		choice: 'relocate',
		previewOk: true,
		storageReady: false,
		destinations: {[disk.id]: '/dev/sdb'},
	})
	assert.equal(unchecked.proceed, false)
	assert.equal(unchecked.paths[0].prompt, 'path')
	const plugged = moveWalk({
		kind: 'vm',
		lent: [usb],
		choice: 'relocate',
		previewOk: true,
		storageReady: true,
		destinations: {[usb.id]: 'usb-9'},
	})
	assert.equal(plugged.paths[0].prompt, 'device')
	assert.equal(plugged.proceed, false, 'a virtual machine stays stopped before relocate can proceed')
})

test('a running virtual machine must be stopped before the disk is moved', () => {
	const running = moveWalk({kind: 'vm', lent: [movies], choice: 'relocate', liveOk: true, previewOk: true, storageReady: true, guestStopped: false, destinations: {[movies.id]: '/mnt/new'}})
	assert.equal(running.proceed, false)
	const stopped = moveWalk({kind: 'vm', lent: [movies], choice: 'relocate', previewOk: true, storageReady: true, guestStopped: true, destinations: {[movies.id]: '/mnt/new'}})
	assert.equal(stopped.proceed, true)
})

test('the old folder warning stays only for paths the walkthrough does not cover', () => {
	assert.equal(folderStayWarning(['/home/chris/Videos', '/mnt/media/movies'], []), 'These folders stay on the old computer: /home/chris/Videos, /mnt/media/movies')
	assert.equal(folderStayWarning(['/mnt/media/movies'], [movies]), '')
	assert.equal(folderStayWarning(['/mnt/media/movies', '/srv/other'], [movies]), 'These folders stay on the old computer: /srv/other')
	const stored = previewStorage({
		kind: 'app',
		appDir: '/var/lib/apps/jellyfin',
		home: '/home/chris',
		binds: ['${VIDEOS_DIR}', '~/Videos', '/var/lib/apps/jellyfin/config'],
		folders: {clips: '/home/chris/Videos'},
		outside: ['/srv/other'],
		expand: (src) => src.replace('${VIDEOS_DIR}', '/mnt/media/movies'),
	})
	assert.deepEqual(stored.lent.map((item) => item.path), ['/home/chris/Videos', '/mnt/media/movies'])
	assert.equal(stored.warning, 'These folders stay on the old computer: /srv/other')
	const skipped = previewStorage({
		kind: 'app',
		appDir: '/var/lib/apps/jellyfin',
		home: '/home/chris',
		binds: ['${VIDEOS_DIR}'],
		outside: [],
	})
	assert.deepEqual(skipped.lent, [])
})

test('the app move sheet shows the three choices and still says you can leave', async () => {
	const sheet = await readFile(new URL('../web/src/fleet/MoveAppSheet.tsx', import.meta.url), 'utf8')
	assert.match(sheet, /moveWalk\(/)
	assert.match(sheet, /You can leave this screen/)
	assert.match(sheet, /data\?\.libraries/)
	assert.match(sheet, /holding: true, libraries/)
	assert.match(sheet, /walk\.choices/)
	assert.match(sheet, /walk\.instructions/)
})

test('the app move sheet asks again before a folder outside home', async () => {
	const sheet = await readFile(new URL('../web/src/fleet/MoveAppSheet.tsx', import.meta.url), 'utf8')
	assert.match(sheet, /Read and change folders on the server/)
	assert.match(sheet, /grant: \['host-files'\]/)
	assert.match(sheet, /data\?\.grants/)
	assert.match(sheet, /!needsHostFiles \|\| allowed/)
})
