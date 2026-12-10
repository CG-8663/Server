// This server's last day and week for the charts on its machine page and the day line on Home.
// The live sampler (stats.mjs) only runs while a screen is reading, so on its own the day has a gap
// for every hour nobody looked, and a restart empties it. This keeps one point a minute whether or
// not anyone is looking, as a joined computer's history already does. A point costs two small /proc
// reads, /proc/meminfo and one statfs: nothing that wakes a GPU or a drive.
// GPU percent and watts are not read here. They are taken from the live sampler's own points for
// that minute, so they are the gauges' numbers while a screen is reading and missing while none is.
//   1 min points for the last day, 5 min points for the last week.
// Saved to <dataDir>/day-history.json every 5 minutes, so a restart keeps the charts. systemd stops
// omarchyd without a chance to save, so a restart can lose up to the last 5 minutes.
import {readFile, rename, statfs, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {cpuFromStat, memoryUsage, ratesFromNetDev} from './system.mjs'

export const DAY = {stepMs: 60_000, keep: 1440}
export const WEEK = {stepMs: 300_000, keep: 2016}
const SAVE_EVERY_MS = 5 * 60_000
// A longer gap than this is a suspend or a stalled clock: the average across it would be wrong.
const MAX_GAP_MS = 3 * DAY.stepMs
const KEYS = ['cpu', 'memPct', 'diskPct', 'gpuPct', 'netRx', 'netTx', 'power']
// Readings the live sampler already took. This never asks it for a new one.
const LIVE_KEYS = ['gpuPct', 'power']

const tenth = (n) => Math.round(n * 10) / 10
const pct = (used, size) => (size > 0 ? tenth(Math.max(0, Math.min(100, (100 * used) / size))) : null)

/** The raw readings one point is made from. Counters (CPU time, network bytes) become rates in pointFrom. */
export async function readNow(home) {
	const text = (path) => readFile(path, 'utf8').catch(() => '')
	const [stat, netDev, memory, fs] = await Promise.all([text('/proc/stat'), text('/proc/net/dev'), memoryUsage().catch(() => null), statfs(home).catch(() => null)])
	return {
		stat,
		netDev,
		memory: memory ? {size: memory.size, used: memory.totalUsed} : null,
		// Used and available as the gauges count them: space only root may use is neither.
		disk: fs ? {used: (fs.blocks - fs.bfree) * fs.bsize, available: fs.bavail * fs.bsize} : null,
	}
}

/** One point from two readings. CPU and network are the average since the earlier reading. */
export function pointFrom(prev, cur, t) {
	const a = prev.cpu
	const b = cur.cpu
	const dTotal = a && b ? b.total - a.total : 0
	const net = ratesFromNetDev(cur.netDev, prev.net, t)
	return {
		t,
		cpu: dTotal > 0 ? pct(dTotal - (b.idle - a.idle), dTotal) : null,
		memPct: cur.memory ? pct(cur.memory.used, cur.memory.size) : null,
		diskPct: cur.disk ? pct(cur.disk.used, cur.disk.used + cur.disk.available) : null,
		netRx: net.rx,
		netTx: net.tx,
	}
}

/** GPU percent and watts for the minute ending at `t`: the mean of the live sampler's points in it, or null. */
export function liveFor(points, after, t) {
	const inMinute = (Array.isArray(points) ? points : []).filter((p) => p && p.t > after && p.t <= t)
	const out = {}
	for (const key of LIVE_KEYS) {
		const vals = inMinute.map((p) => p[key]).filter((v) => typeof v === 'number' && Number.isFinite(v))
		out[key] = vals.length ? tenth(vals.reduce((x, y) => x + y, 0) / vals.length) : null
	}
	return out
}

/** The mean of several points, for the week. A reading that is missing from all of them stays missing. */
export function averagePoints(points, t) {
	const out = {t}
	for (const key of KEYS) {
		const vals = points.map((p) => p[key]).filter((v) => typeof v === 'number')
		const mean = vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null
		out[key] = mean == null ? null : key.startsWith('net') ? Math.round(mean) : tenth(mean)
	}
	return out
}

function cleanPoint(p) {
	if (!p || typeof p !== 'object' || !Number.isFinite(p.t)) return null
	const out = {t: p.t}
	for (const key of KEYS) out[key] = typeof p[key] === 'number' && Number.isFinite(p[key]) && p[key] >= 0 ? p[key] : null
	return out
}

export function createDayHistory({dataDir, home, now = Date.now, read = () => readNow(home), live = () => [], setIntervalFn = setInterval, clearIntervalFn = clearInterval} = {}) {
	const file = dataDir ? join(dataDir, 'day-history.json') : null
	let day = []
	let week = []
	let pending = []
	let prev = null
	let timer = null
	let lastSave = now()

	function push(point) {
		day.push(point)
		if (day.length > DAY.keep) day.splice(0, day.length - DAY.keep)
		pending.push(point)
		if (pending.length < WEEK.stepMs / DAY.stepMs) return
		week.push(averagePoints(pending, point.t))
		pending = []
		if (week.length > WEEK.keep) week.splice(0, week.length - WEEK.keep)
	}

	async function sample() {
		const raw = await read()
		const t = now()
		const line = String(raw.stat ?? '').split('\n')[0]
		const cur = {...raw, t, cpu: line.startsWith('cpu') ? cpuFromStat(line) : null}
		if (prev && t > prev.t && t - prev.t <= MAX_GAP_MS) {
			let seen = []
			try {
				seen = live()
			} catch {}
			push({...pointFrom(prev, cur, t), ...liveFor(seen, prev.t, t)})
		}
		else pending = []
		// The network mark is the counters this reading saw, so the next point is the rate since now.
		cur.net = ratesFromNetDev(raw.netDev, null, t).mark
		prev = cur
		if (t - lastSave >= SAVE_EVERY_MS) await save().catch(() => {})
	}

	async function save() {
		lastSave = now()
		if (!file) return
		const tmp = `${file}.tmp`
		await writeFile(tmp, JSON.stringify({v: 1, day, week}), {mode: 0o600})
		await rename(tmp, file)
	}

	// No file yet, or one that cannot be read: the charts start empty and fill again. Nothing else
	// depends on this file, so a damaged one is replaced at the next save.
	async function load() {
		if (!file) return
		try {
			const saved = JSON.parse(await readFile(file, 'utf8'))
			if (saved?.v !== 1) return
			const keep = (list, tier) => {
				const t = now()
				const oldest = t - tier.stepMs * tier.keep
				return (Array.isArray(list) ? list : []).map(cleanPoint).filter((p) => p && p.t >= oldest && p.t <= t).slice(-tier.keep)
			}
			day = keep(saved.day, DAY)
			week = keep(saved.week, WEEK)
		} catch {
			/* start fresh */
		}
	}

	function points(range) {
		const tier = range === '7d' ? WEEK : DAY
		const cutoff = now() - tier.stepMs * tier.keep
		return (range === '7d' ? week : day).filter((p) => p.t >= cutoff)
	}

	async function start() {
		await load()
		await sample().catch(() => {})
		timer = setIntervalFn(() => void sample().catch(() => {}), DAY.stepMs)
		timer?.unref?.()
	}

	async function stop() {
		if (timer != null) clearIntervalFn(timer)
		timer = null
		await save().catch(() => {})
	}

	return {start, stop, sample, save, load, points}
}
