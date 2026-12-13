// Whether a machine is likely to have room for an install.
// Listings record a download size only, so cores and memory are what the machine has.
// Storage is the check: free space against that download.

import {rootDisk, type SwarmMetrics} from '../swarm/gauges.ts'

export type MachineCapacity = {
	cores: number | null
	memoryBytes: number | null
	freeBytes: number | null
}

export type StorageFit = 'unknown' | 'enough' | 'tight' | 'short'

const positive = (n: number | null | undefined) => (typeof n === 'number' && n > 0 ? n : null)

export function serverCapacity(input: {threads?: number | null; memoryBytes?: number | null; freeBytes?: number | null}): MachineCapacity {
	return {
		cores: positive(input.threads),
		memoryBytes: positive(input.memoryBytes),
		freeBytes: input.freeBytes == null || !Number.isFinite(input.freeBytes) ? null : Math.max(0, input.freeBytes),
	}
}

export function swarmCapacity(metrics: SwarmMetrics | null | undefined): MachineCapacity {
	const disk = rootDisk(metrics?.disks ?? [])
	const free = disk && Number.isFinite(disk.total) && Number.isFinite(disk.used) && disk.total >= disk.used ? disk.total - disk.used : null
	return {
		cores: positive(metrics?.cores),
		memoryBytes: positive(metrics?.mem?.total),
		freeBytes: free,
	}
}

/** Configured size of a virtual machine. Free space inside it is not known until its connector reports disks. */
export function configuredGuestCapacity(machine: {cores?: number; memoryMb?: number; memoryGb?: number} | null | undefined): MachineCapacity {
	const memoryBytes = positive(machine?.memoryMb) != null ? machine!.memoryMb! * 1024 * 1024 : positive(machine?.memoryGb) != null ? machine!.memoryGb! * 1024 * 1024 * 1024 : null
	return {cores: positive(machine?.cores), memoryBytes, freeBytes: null}
}

/** Measured disks win. Configured cores and memory fill in only what the connector did not report. */
export function mergeCapacity(measured: MachineCapacity, configured: MachineCapacity): MachineCapacity {
	if (measured.cores == null && measured.memoryBytes == null && measured.freeBytes == null) return configured
	return {
		cores: measured.cores ?? configured.cores,
		memoryBytes: measured.memoryBytes ?? configured.memoryBytes,
		freeBytes: measured.freeBytes,
	}
}

/** Enough means free space is at least twice the download. Tight is at least the download. Short is under it. */
export function storageFit(freeBytes: number | null, downloadBytes: number | null | undefined): StorageFit {
	if (freeBytes == null || downloadBytes == null || !(downloadBytes > 0)) return 'unknown'
	if (freeBytes < downloadBytes) return 'short'
	if (freeBytes < downloadBytes * 2) return 'tight'
	return 'enough'
}

export function storageFitText(fit: StorageFit, downloadKnown: boolean): string {
	if (fit === 'enough') return 'Likely enough room'
	if (fit === 'tight') return 'Tight. The download is close to the free space.'
	if (fit === 'short') return 'Looks short. Free space is under the download size.'
	if (!downloadKnown) return 'This listing doesn’t say a download size.'
	return 'Free space isn’t known yet.'
}
