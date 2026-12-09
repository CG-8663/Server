// The last day is the history this server and joined computers already keep.
// This does not sample the machines again.

import {query} from '../api.ts'

export type PerformanceDial = 'cpu' | 'memory' | 'storage' | 'gpu' | 'battery'

export type PerformanceReading = {label: string; caption: string | null; opens: 'list'}

export type SystemHistoryPoint = {t: number; cpu: number; memPct: number | null; diskPct: number | null; gpuPct: number | null; netRx: number | null; netTx: number | null}

export type SwarmHistoryPoint = {at: number; cpu: number | null; memPct: number | null; diskPct: number | null; gpuPct: number | null; netRx: number | null; netTx: number | null}

type SystemHistory = {range: '24h'; points: SystemHistoryPoint[]}

type SwarmHistory = {id: string; range: '24h'; points: SwarmHistoryPoint[]}

const LABELS: Record<PerformanceDial, string> = {
	cpu: 'CPU',
	memory: 'Memory',
	storage: 'Storage',
	gpu: 'GPU',
	battery: 'Battery',
}

/** The dial opens the machine list and stays on Home. An empty dial is omitted. */
export function performanceReading(id: PerformanceDial, caption: string | null = null, present = true): PerformanceReading | null {
	if (!present) return null
	return {label: LABELS[id], caption, opens: 'list'}
}

/** Last day already stored for this server and the named joined computers. */
export async function loadPerformanceHistory(ids: readonly string[]) {
	const system = await query<SystemHistory>('system.history', {range: '24h'})
	const swarm = await Promise.all(ids.map((id) => query<SwarmHistory>('swarm.history', {id, range: '24h'})))
	return {system: system.points, swarm}
}
