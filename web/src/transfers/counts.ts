// Counts for the closed transfer list, and which finished rows can be deleted.

export function transferCounts(jobs: readonly {state: string; progress?: {done: number; total: number}}[]) {
	let progress = 0
	let failed = 0
	for (const job of jobs) {
		const incomplete = job.state === 'done' && (job.progress?.total ?? 0) > 0 && (job.progress?.done ?? 0) < (job.progress?.total ?? 0)
		if (job.state === 'running' || job.state === 'queued' || job.state === 'paused') progress += 1
		else if (job.state === 'failed' || incomplete) failed += 1
	}
	return {progress, failed, all: jobs.length}
}

export function canClearTransfer(job: {state: string}) {
	return job.state === 'done' || job.state === 'failed' || job.state === 'cancelled'
}
