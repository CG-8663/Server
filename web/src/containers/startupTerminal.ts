// The in-page terminal watches the container start and the connector install.
// A failure already shown on the page does not also keep that terminal.

export function showEmbeddedContainerTerminal(c: {status?: string | null; job?: string | null; error?: string | null} = {}): boolean {
	if (String(c.error ?? '').trim()) return false
	if (c.status !== 'running') return false
	return c.job === 'creating' || c.job === 'setting up' || c.job === 'installing connector'
}
