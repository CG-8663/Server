import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises'
import os from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {gitArgv} from './git-nosign.mjs'
import {createApps, gateForwardedCompose, libraryFoldersIn, resolveLibraryEnv, userDirEnv} from '../omarchyd/apps.mjs'

const compose = (body) => `services:\n  web:\n    image: x\n${body}`

test('library folders are only the media variables the compose file uses', () => {
	assert.deepEqual(libraryFoldersIn(compose('    volumes:\n      - ${VIDEOS_DIR}:/v\n      - ${MUSIC_DIR:-/m}:/m\n')), [
		{id: 'videos_dir', variable: 'VIDEOS_DIR', label: 'Videos', suggest: 'Videos'},
		{id: 'music_dir', variable: 'MUSIC_DIR', label: 'Music', suggest: 'Music'},
	])
	assert.deepEqual(libraryFoldersIn(compose('    image: x\n')), [])
	assert.deepEqual(libraryFoldersIn('# ${VIDEOS_DIR}\nservices:\n  web:\n    image: x\n'), [])
	assert.deepEqual(libraryFoldersIn(compose('    environment:\n      EXTRA: ${VIDEOS_DIR_EXTRA}\n')), [])
})

test('a saved library path replaces that one home folder', () => {
	const home = '/home/chris'
	const env = userDirEnv(home, {VIDEOS_DIR: '/mnt/media/movies/'})
	assert.equal(env.VIDEOS_DIR, '/mnt/media/movies')
	assert.equal(env.MUSIC_DIR, `${home}/Music`)
	assert.equal(userDirEnv(home).VIDEOS_DIR, `${home}/Videos`)
	const resolved = resolveLibraryEnv(home, '/var/lib/apps/jellyfin', {VIDEOS_DIR: 'inside', MUSIC_DIR: '/mnt/media/music/'})
	assert.equal(resolved.VIDEOS_DIR, '/var/lib/apps/jellyfin/library/videos_dir')
	assert.equal(resolved.MUSIC_DIR, '/mnt/media/music')
	assert.equal(resolved.DOWNLOADS_DIR, `${home}/Downloads`)
})

test('a library folder on another disk asks for that folder, and this server does not need it to exist', () => {
	const home = '/home/chris'
	const dataDir = '/tmp/os-library-gate'
	const body = compose('    volumes:\n      - ${VIDEOS_DIR}:/videos\n')
	assert.throws(() => gateForwardedCompose('jellyfin', body, {home, dataDir, libraries: {VIDEOS_DIR: '/mnt/media/movies'}}), /read and change folders/)
	const text = gateForwardedCompose('jellyfin', body, {grant: ['host-files'], home, dataDir, libraries: {VIDEOS_DIR: '/mnt/media/movies'}})
	assert.match(text, /\$\{VIDEOS_DIR\}/)
	assert.throws(
		() => gateForwardedCompose('jellyfin', body, {grant: ['host-files'], home, dataDir, libraries: {VIDEOS_DIR: '/etc/cron.d'}}),
		/never gives an app/,
	)
})

test('a subfolder of a library on another disk still asks to read that disk', () => {
	const home = '/home/chris'
	const dataDir = '/tmp/os-library-gate'
	const body = compose('    volumes:\n      - ${VIDEOS_DIR}/movies:/videos\n')
	assert.throws(
		() => gateForwardedCompose('jellyfin', body, {home, dataDir, libraries: {VIDEOS_DIR: '/mnt/media'}}),
		/read and change folders/,
	)
	const text = gateForwardedCompose('jellyfin', body, {grant: ['host-files'], home, dataDir, libraries: {VIDEOS_DIR: '/mnt/media'}})
	assert.match(text, /\$\{VIDEOS_DIR\}/)
})

test('a library folder in home is created, and a missing folder through a home link is not', async () => {
	const root = await mkdtemp(join(os.tmpdir(), 'library-home-'))
	const home = join(root, 'home')
	const movies = join(root, 'mnt', 'movies')
	const media = join(home, 'Media')
	const store = join(root, 'store')
	await mkdir(home, {recursive: true})
	await mkdir(movies, {recursive: true})
	await mkdir(join(store, 'jellyfin'), {recursive: true})
	await symlink(movies, join(home, 'out'))
	await writeListing(store, 8097)
	const sock = join(root, 'podman.sock')
	const prevDocker = process.env.DOCKER_HOST
	process.env.DOCKER_HOST = `unix://${sock}`
	await writeFile(sock, '')
	const apps = createApps({dataDir: join(root, 'data'), home, allowFileStores: true, gatewayHost: '127.0.0.1', defaultStores: [{url: `file://${store}`}], run: fakeRun, systemApps: null})
	try {
		await assert.rejects(
			apps.procedures['apps.install'].run({appId: 'jellyfin', folders: [{appId: 'jellyfin', id: 'videos_dir', path: join(home, 'out', 'new')}]}),
			/isn’t a folder|leads outside/,
		)
		await assert.rejects(stat(join(movies, 'new')))
		await apps.procedures['apps.install'].run({appId: 'jellyfin', folders: [{appId: 'jellyfin', id: 'videos_dir', path: media}]})
		const saved = await readInstalled(root)
		assert.equal(saved.libraries.VIDEOS_DIR, media)
		assert.equal((await stat(media)).isDirectory(), true)
	} finally {
		if (prevDocker === undefined) delete process.env.DOCKER_HOST
		else process.env.DOCKER_HOST = prevDocker
		apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

test('install review offers a used library folder, and install keeps the path it was given', async () => {
	const root = await mkdtemp(join(os.tmpdir(), 'library-app-'))
	const home = join(root, 'home')
	const movies = join(root, 'mnt', 'movies')
	const store = join(root, 'store')
	await mkdir(join(home, 'Videos'), {recursive: true})
	await mkdir(movies, {recursive: true})
	await mkdir(join(store, 'jellyfin'), {recursive: true})
	await writeListing(store)
	const sock = join(root, 'podman.sock')
	const prevDocker = process.env.DOCKER_HOST
	process.env.DOCKER_HOST = `unix://${sock}`
	await writeFile(sock, '')
	const apps = createApps({dataDir: join(root, 'data'), home, allowFileStores: true, gatewayHost: '127.0.0.1', defaultStores: [{url: `file://${store}`}], run: fakeRun, systemApps: null})
	try {
		const review = await apps.procedures['apps.installReview'].run({appId: 'jellyfin'})
		const videos = review.folders.find((f) => f.id === 'videos_dir')
		assert.equal(videos.initial, 'home')
		assert.equal(videos.suggest, join(home, 'Videos'))
		assert.equal(review.permissions.some((p) => p.id === 'host-files'), false)
		const again = await apps.procedures['apps.installReview'].run({appId: 'jellyfin', folders: [{appId: 'jellyfin', id: 'videos_dir', path: movies}]})
		const host = again.permissions.find((p) => p.id === 'host-files')
		assert.ok(host.what.includes(movies))
		await assert.rejects(
			apps.procedures['apps.install'].run({appId: 'jellyfin', grant: ['host-files'], folders: [{appId: 'jellyfin', id: 'videos_dir', path: join(root, 'mnt', 'missing')}]}),
			/isn’t a folder/,
		)
		await apps.procedures['apps.install'].run({appId: 'jellyfin', grant: ['host-files'], folders: [{appId: 'jellyfin', id: 'videos_dir', path: movies}]})
		const saved = await readInstalled(root)
		assert.equal(saved.libraries.VIDEOS_DIR, movies)
		await assert.rejects(stat(join(root, 'mnt', 'missing')))
	} finally {
		if (prevDocker === undefined) delete process.env.DOCKER_HOST
		else process.env.DOCKER_HOST = prevDocker
		apps.close()
		await rm(root, {recursive: true, force: true})
	}
})

async function writeListing(store, port = 8096) {
	await import('node:fs/promises').then(({writeFile}) => Promise.all([
		writeFile(join(store, 'omarchy-app-store.yml'), 'id: demo\nname: Demo\n'),
		writeFile(join(store, 'jellyfin/omarchy-app.yml'), `manifestVersion: 1\nid: jellyfin\nname: Jellyfin\nversion: "1"\nport: ${port}\nweb:\n  service: web\n  port: ${port}\n`),
		writeFile(join(store, 'jellyfin/docker-compose.yml'), 'services:\n  web:\n    image: example/jellyfin:1\n    volumes:\n      - ${VIDEOS_DIR}:/videos\n'),
	]))
	const git = (...args) => execFileSync('git', gitArgv(['-c', 'user.name=t', '-c', 'user.email=t@t', ...args]), {cwd: store, stdio: 'pipe'})
	git('init', '-q', '-b', 'main')
	git('add', '.')
	git('commit', '-qm', 'store')
}

const fakeRun = async (cmd, args, opts = {}) => {
	if (cmd === 'git') return execFileSync('git', args, {cwd: opts.cwd, stdio: 'pipe'}).toString()
	if (cmd === 'systemctl' || cmd === 'setfacl' || cmd === 'bwrap') return ''
	if (cmd === 'podman') return args[0] === 'info' ? '{}' : ''
	if (cmd === 'docker-compose') {
		if (args[0] === 'version') return 'Docker Compose version v2.30.0'
		if (args.includes('ps')) return '[]'
		return ''
	}
	throw new Error(`${cmd} not simulated`)
}

async function readInstalled(root) {
	const end = Date.now() + 5000
	for (;;) {
		const saved = JSON.parse(await readFile(join(root, 'data/apps/apps.json'), 'utf8').catch(() => '{"apps":[]}'))
		const app = saved.apps.find((a) => a.id === 'jellyfin')
		if (app && app.state !== 'installing') return app
		if (Date.now() > end) throw new Error('install did not finish')
		await new Promise((r) => setTimeout(r, 20))
	}
}
