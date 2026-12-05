// Install the connector into an Incus system container from the host (incus exec),
// pairing it with containerOf. Mirrors guest-install without qemu-ga.
import {connectorKind, guestConnectorExec, guestConnectorPrep, guestReachableUrl, isNixosGuest} from './guest-install.mjs'
import {RpcError} from './rpc.mjs'

export const LXC_CONNECTOR_ALLOW = ['terminal', 'files', 'manage', 'backup', 'services']

export function lxcConnectorAbilities() {
	return Object.fromEntries(LXC_CONNECTOR_ALLOW.map((k) => [k, true]))
}

export function lxcConnectorAllowList(abilities = {}) {
	return LXC_CONNECTOR_ALLOW.filter((k) => abilities[k] === true).join(',')
}

const USER = /^[a-z_][a-z0-9_-]{0,31}$/

function ensureUserCommand(username) {
	const user = String(username ?? '').trim()
	if (!USER.test(user) || user === 'root') throw new Error('Use a lower-case username')
	// Alpine has /bin/sh and adduser. bash and useradd are not on the image yet.
	// /bin/sh is the path the connector helper already allows on a joined computer.
	return {
		path: '/bin/sh',
		args: ['-c', `id ${user} >/dev/null 2>&1 || useradd -m -s /bin/bash ${user} || adduser -D -s /bin/ash ${user}`],
	}
}

// Stock images do not all ship the same tools. Debian is missing Python, Arch and
// openSUSE are missing Python, Alpine is missing bash, curl, and runuser. Install
// whichever of those the template does not already have, with that template's own
// package manager. Skip the manager entirely when the tools are already there, so a
// mirror outage does not stop Fedora or Ubuntu.
export function lxcBasePackagesCommand() {
	const script = [
		'i=0',
		'while [ "$i" -lt 30 ]; do',
		'  if command -v ip >/dev/null 2>&1; then',
		'    if ip route 2>/dev/null | grep -q "^default"; then break; fi',
		'  elif [ -s /etc/resolv.conf ]; then',
		'    break',
		'  fi',
		'  i=$((i + 1))',
		'  sleep 1',
		'done',
		'missing=0',
		'command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1 || missing=1',
		'command -v curl >/dev/null 2>&1 || missing=1',
		'command -v bash >/dev/null 2>&1 || missing=1',
		'command -v runuser >/dev/null 2>&1 || missing=1',
		'if [ "$missing" = 0 ]; then exit 0; fi',
		'if command -v apt-get >/dev/null 2>&1; then',
		'  export DEBIAN_FRONTEND=noninteractive',
		'  apt-get update || true',
		'  apt-get install -y python3 curl ca-certificates',
		'elif command -v dnf >/dev/null 2>&1; then',
		'  dnf install -y python3 curl ca-certificates',
		'elif command -v microdnf >/dev/null 2>&1; then',
		'  microdnf install -y python3 curl ca-certificates',
		'elif command -v pacman >/dev/null 2>&1; then',
		'  pacman -Sy --needed --noconfirm python curl ca-certificates',
		'elif command -v zypper >/dev/null 2>&1; then',
		'  zypper --non-interactive install python3 curl ca-certificates',
		'elif command -v apk >/dev/null 2>&1; then',
		'  apk add --no-cache bash python3 curl runuser ca-certificates',
		'elif command -v xbps-install >/dev/null 2>&1; then',
		'  xbps-install -Sy python3 curl ca-certificates bash',
		'else',
		'  echo "This template has no package manager the connector can use" >&2',
		'  exit 1',
		'fi',
	].join('\n')
	return {path: '/bin/sh', args: ['-c', script]}
}

// Linger does not open the user bus. systemctl --user then fails on Debian, Fedora,
// Arch, and the other systemd templates until this session exists.
export function lxcUserBusCommand(username) {
	const user = String(username ?? '').trim()
	const script = [
		'command -v systemctl >/dev/null 2>&1 || exit 0',
		`uid=$(id -u ${user}) || exit 1`,
		'systemctl start "user@${uid}.service" || exit 1',
		'i=0',
		'while [ "$i" -lt 25 ]; do',
		'  if [ -S "/run/user/${uid}/bus" ]; then exit 0; fi',
		'  i=$((i + 1))',
		'  sleep 0.2',
		'done',
		'echo "The user session did not start" >&2',
		'exit 1',
	].join('\n')
	return {path: '/bin/sh', args: ['-c', script]}
}

// The container user has no nixos channel. Root's channel is the one the image ships.
function nixosPythonCommand(username) {
	const user = String(username)
	const script = [
		'export PATH="/run/current-system/sw/bin:$PATH"',
		'export NIX_PATH="nixos=/nix/var/nix/profiles/per-user/root/channels/nixos${NIX_PATH:+:$NIX_PATH}"',
		`home=$(getent passwd ${user} | cut -d: -f6)`,
		'[ -n "$home" ] || exit 1',
		`mkdir -p /nix/var/nix/profiles/per-user/${user}`,
		`profile=/nix/var/nix/profiles/per-user/${user}/profile`,
		`if ! runuser -u ${user} -- bash -lc 'export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"; command -v python3 >/dev/null 2>&1'; then`,
		'  nix-env -p "$profile" -iA nixos.python3 || exit 1',
		'fi',
		'ln -sfn "$profile" "$home/.nix-profile"',
		'mkdir -p "$home/.config/environment.d"',
		'printf \'%s\\n\' "PATH=$home/.nix-profile/bin:/run/current-system/sw/bin:/usr/bin:/bin" > "$home/.config/environment.d/99-modc-path.conf"',
		`chown -R ${user} "$home/.config" || true`,
		`uid=$(id -u ${user})`,
		'systemctl restart "user@${uid}.service"',
		`runuser -u ${user} -- bash -lc 'export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"; command -v python3 >/dev/null 2>&1'`,
	].join('\n')
	return {path: '/bin/sh', args: ['-lc', script]}
}

function lxcFlagCommand(username) {
	const user = String(username ?? '').trim()
	return {
		path: 'bash',
		args: [
			'-lc',
			`runuser -u ${user} -- bash -lc 'mkdir -p "$HOME/.local/share/omarchy-connector" && touch "$HOME/.local/share/omarchy-connector/lxc"'`,
		],
	}
}

async function incusExec(run, name, cmd, {timeout = 120_000} = {}) {
	const args = ['exec', name, '--', cmd.path, ...(cmd.args ?? [])]
	try {
		await run(args, cmd.input !== undefined ? {input: cmd.input, timeout} : {timeout})
		return {exitcode: 0}
	} catch (error) {
		return {exitcode: error?.code ?? 1, stderr: error?.stderr ?? error?.message ?? String(error)}
	}
}

/** loginctl and apt fail while the container is still booting. A later try is the same command. */
async function incusExecRetry(run, name, cmd, {sleep, attempts = 10, timeout} = {}) {
	let last = {exitcode: 1, stderr: ''}
	for (let i = 0; i < attempts; i++) {
		last = await incusExec(run, name, cmd, timeout ? {timeout} : {})
		if (last.exitcode === 0) return last
		if (i + 1 < attempts) await sleep(1500)
	}
	return last
}

/**
 * Pair with containerOf, prepare the guest account, install the connector via incus exec, then
 * wait until swarm.list shows the linked agent.
 */
export async function installLxcConnector({
	name,
	hostId = 'server',
	username,
	osId = '',
	run,
	pair,
	listAgents,
	caCertificate,
	sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
	enrollTimeoutMs = 10 * 60_000,
	excludeAddresses = [],
} = {}) {
	const n = String(name ?? '')
	const host = String(hostId ?? '').trim() || 'server'
	const user = String(username ?? '').trim()
	if (!n) throw new RpcError('BAD_REQUEST', 'Name a container')
	if (!USER.test(user) || user === 'root') throw new RpcError('BAD_REQUEST', 'Use a lower-case username')
	const os = connectorKind(osId)
	if (os === 'unsupported') throw new RpcError('PRECONDITION_FAILED', 'This operating system can’t run the connector.')

	const abilities = lxcConnectorAbilities()
	const pairOut = await pair({containerOf: n, containerHost: host, ...abilities})
	const url = guestReachableUrl({addresses: pairOut.addresses, port: pairOut.port, exclude: excludeAddresses})
	if (!url) throw new RpcError('PRECONDITION_FAILED', 'This server has no address the container can reach.')

	const ensure = await incusExecRetry(run, n, ensureUserCommand(user), {sleep})
	if (ensure.exitcode !== 0) {
		const why = String(ensure.stderr || '').trim().split('\n').filter(Boolean).pop() || 'still not ready'
		throw new RpcError('PRECONDITION_FAILED', `${n} couldn’t prepare an account for the connector. ${why}`.slice(0, 300))
	}
	if (!isNixosGuest(osId)) {
		const base = await incusExecRetry(run, n, lxcBasePackagesCommand(), {sleep, attempts: 2, timeout: 10 * 60_000})
		if (base.exitcode !== 0) {
			const why = String(base.stderr || '').trim().split('\n').filter(Boolean).pop() || 'still not ready'
			throw new RpcError('PRECONDITION_FAILED', `${n} couldn’t prepare the connector installer. ${why}`.slice(0, 300))
		}
	}

	for (const cmd of guestConnectorPrep({username: user, osId})) {
		const prepared = await incusExecRetry(run, n, cmd, {sleep})
		if (prepared.exitcode !== 0) {
			const why = String(prepared.stderr || '').trim().split('\n').filter(Boolean).pop() || 'still not ready'
			throw new RpcError('PRECONDITION_FAILED', `${n} couldn’t prepare the connector installer. ${why}`.slice(0, 300))
		}
	}
	if (isNixosGuest(osId)) {
		const py = await incusExec(run, n, nixosPythonCommand(user), {timeout: 15 * 60_000})
		if (py.exitcode !== 0) {
			const why = String(py.stderr || '').trim().split('\n').filter(Boolean).pop() || 'still not ready'
			throw new RpcError('PRECONDITION_FAILED', `${n} couldn’t install Python for the connector. ${why}`.slice(0, 300))
		}
	}

	const bus = await incusExecRetry(run, n, lxcUserBusCommand(user), {sleep, attempts: 5})
	if (bus.exitcode !== 0) {
		const why = String(bus.stderr || '').trim().split('\n').filter(Boolean).pop() || 'the user session did not start'
		throw new RpcError('PRECONDITION_FAILED', `${n} couldn’t prepare the connector installer. ${why}`.slice(0, 300))
	}

	const flag = await incusExec(run, n, lxcFlagCommand(user))
	if (flag.exitcode !== 0) throw new RpcError('PRECONDITION_FAILED', `${n} couldn’t mark itself as an LXC connector.`)

	const caPem = /^https:\/\//i.test(String(pairOut.source ?? '')) ? undefined : await caCertificate?.()
	const exec = guestConnectorExec({
		os,
		osId,
		username: user,
		source: pairOut.source,
		server: url,
		ca: pairOut.ca,
		token: pairOut.token,
		allow: lxcConnectorAllowList(abilities),
		caPem,
	})
	const installed = await incusExec(run, n, exec, {timeout: 10 * 60_000})
	if (installed.exitcode !== 0) {
		const why = String(installed.stderr || '').trim().split('\n').filter(Boolean).pop() || 'the installer failed'
		throw new RpcError('PRECONDITION_FAILED', `${n} couldn’t install the connector. ${why}`.slice(0, 300))
	}

	const tick = Math.min(1_000, Math.max(25, Math.floor(enrollTimeoutMs / 4)))
	const until = Date.now() + enrollTimeoutMs
	while (Date.now() < until) {
		const agents = await listAgents().catch(() => [])
		// An older connector on this server has no containerHost. One on another computer must name that computer.
		if ((Array.isArray(agents) ? agents : []).some((a) => a?.containerOf === n && (a.containerHost === host || (!a.containerHost && host === 'server')))) return {status: 'ok'}
		await sleep(tick)
	}
	throw new RpcError('PRECONDITION_FAILED', 'The connector didn’t join in time')
}
