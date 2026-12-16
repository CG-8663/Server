// Your own images for network boot: a virtual machine on this server, published, then started on
// real computers over the network. Any operating system, any distribution, custom ones too: nothing
// inside the machine is changed or needs to be prepared.
//
// A computer that picks an image starts MODC's loader first (netboot-loader/, built by
// scripts/build-netboot-loader.sh and downloaded from this project's GitHub releases). The loader
// reaches the image over NBD and then either:
// - installs it: copies it onto the disk the person at that computer names and confirms, fits it to
//   the disk and adds a boot entry (any OS); a Linux copy also gets its own name, id and SSH keys;
// - runs it from this server (Linux): with the image's own kernel when it has one, else the
//   loader's. The computer's disk is its own small qcow2 layer here on top of the image, so its
//   changes are kept.
//
// Publishing shuts the machine down if it runs, copies its disk, and starts it again.
//
// Served while network boot is on, to the home network only:
// - NBD (qemu-storage-daemon, as this user, on localhost). The public port (10809) is a guard.
//   A private disk is forwarded only to the address using it. The shared install image can be
//   forwarded to every address that was given it. The export name is a random token, written only
//   into the start script sent to that address. The loader can claim the token from a new address.
// - HTTP (port 8069): the loader's kernel and start-up, that claim, and a one-time account bundle.
import {spawn, execFile} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {createHash, randomBytes as rb} from 'node:crypto'
import {mkdir, readFile, readdir, rename, rm, stat} from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import {join} from 'node:path'

import {readJsonState, writeAtomic} from './atomic.mjs'
import {RpcError} from './rpc.mjs'

export const IMAGE_ID = /^[0-9a-f]{10}$/
const TOKEN = /^[0-9a-f]{32}$/
const token = () => rb(16).toString('hex')
const NAME = /^[\p{L}\p{N} ._'()+&-]{1,40}$/u

/**
 * MODC's network boot loader, from this project's GitHub releases. Its files are checked against
 * SHA256SUMS from the same release (and against `sha256` here once a release is pinned).
 */
export const LOADER = {
	// 2: drivers uncompressed (1's network drivers didn't load on most real computers), and it says why
	// when there's no network. 3: running an Arch-based image (Omarchy) no longer loops forever
	// looking for its init.
	release: 'netboot-loader-3',
	base: 'https://github.com/MyOwnDataCenter/Server/releases/download/netboot-loader-3',
	files: ['vmlinuz', 'loader.img'],
	sha256: null,
	maxBytes: 400 * 1024 * 1024,
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
/** SHA256SUMS text → {file: sum}. */
export function parseSums(text) {
	const out = {}
	for (const line of String(text ?? '').split('\n')) {
		const m = /^([0-9a-f]{64})\s+\*?([\w.-]+)$/.exec(line.trim())
		if (m) out[m[2]] = m[1]
	}
	return out
}
/** Kernel arguments safe to pass on: plain words, nothing about where the system is. */
export function safeArgs(text) {
	return String(text ?? '')
		.split(/\s+/)
		.filter((a) => a && a.length <= 200 && /^[A-Za-z0-9._,:=/@+%-]+$/.test(a) && !/^(root|rootflags|rootfstype|initrd|BOOT_IMAGE|nbdroot|ip|BOOTIF|modc\.[a-z]+)=/.test(a))
		.slice(0, 40)
}

/** A computer name from a person's label: letters, digits and dashes, as a hostname allows. */
export function hostName(label, mac) {
	const clean = String(label ?? '')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40)
		.replace(/-+$/, '')
	return clean || `modc-${String(mac ?? '').replace(/:/g, '').slice(-6) || 'computer'}`
}

/** A name safe on an iPXE menu line: printable ASCII, nothing iPXE would expand. */
export const menuLabel = (name) =>
	String(name ?? '')
		.normalize('NFKD')
		.replace(/[^\x20-\x7e]/g, '')
		.replace(/[${}\\]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 40) || 'Image'

/**
 * The iPXE script that starts the loader for one image on one computer. mode is 'run' (its own layer
 * on this server) or 'install' (the image, read-only). args are the image's own kernel arguments.
 */
export function imageScript({serverIp, httpPort, nbdPort, exportName, mode, name, id, label, firmware = 'efi', args = [], console: consoleArgs = 'console=tty0', join = ''}) {
	const base = `http://${serverIp}:${httpPort}/loader`
	const hex = Buffer.from(args.join(' ').slice(0, 600)).toString('hex')
	const words = ['initrd=loader.img', consoleArgs, 'quiet', `modc.mode=${mode}`, `modc.nbd=${serverIp}:${nbdPort}:${exportName}`, `modc.name=${name}`, `modc.id=${id}`, `modc.label=${menuLabel(label).replace(/ /g, '_')}`, `modc.fw=${firmware === 'bios' ? 'bios' : 'efi'}`, `modc.http=${serverIp}:${httpPort}`]
	// The join id is a ticket. The username and password hash are fetched from this server, not put here.
	if (/^[0-9a-f]{16,64}$/.test(join)) words.push(`modc.join=${join}`)
	if (hex) words.push(`modc.args=${hex}`)
	words.push('BOOTIF=01-${netX/mac:hexhyp}')
	return [
		'#!ipxe',
		`# Made by My Own Data Center: ${mode === 'run' ? 'run an image from this server' : 'install an image on this computer'}.`,
		`echo Loading ${menuLabel(label)} from ${serverIp}...`,
		`kernel ${base}/vmlinuz ${words.join(' ')} || goto failed`,
		`initrd ${base}/loader.img || goto failed`,
		'boot || goto refused',
		':failed',
		'echo This server did not send the loader. Check that network boot is on.',
		'goto back',
		// Downloaded, then the computer wouldn't start it: on UEFI that's Secure Boot (the loader isn't signed).
		':refused',
		...(firmware === 'bios'
			? ['echo This computer would not start the loader.']
			: [
					'echo This computer would not start the loader. Secure Boot is probably on.',
					'echo The menu starts with Secure Boot on, but this image needs it off:',
					'echo Turn Secure Boot off in the firmware settings of this computer, then start from the network again.',
				]),
		':back',
		'prompt --timeout 30000 Press any key to go back ||',
		'exit 1',
		'',
	].join('\n')
}

const GRANT_MS = 2 * 60 * 60 * 1000

function normalizeIp(ip) {
	const s = String(ip ?? '').replace(/^::ffff:/, '')
	if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s) || s === '0.0.0.0') return ''
	return s.split('.').some((p) => Number(p) > 255) ? '' : s
}

/**
 * Which address may open which export. A private disk stays with the address that is using it:
 * a reconnect from that address keeps working. A different address does not open it until this
 * computer's new address has been learned and the start script is fetched again. A shared install
 * image can be opened by every address that was admitted.
 */
export function createShareGrants({ttl = GRANT_MS, now = () => Date.now(), onChange} = {}) {
	const map = new Map()
	const changed = () => {
		try {
			onChange?.()
		} catch {
			/* the caller logs a failed save */
		}
	}
	return {
		admit(name, ip, {shared = false} = {}) {
			if (!name || !ip) return false
			const cur = map.get(name)
			const t = now()
			if (shared) {
				const ips = cur?.shared ? new Set(cur.ips) : new Set()
				ips.add(ip)
				map.set(name, {shared: true, ips, at: t})
				changed()
				return true
			}
			if (cur?.shared) return false
			if (cur && cur.ip !== ip && t - cur.at < ttl) return false
			map.set(name, {ip, at: t})
			changed()
			return true
		},
		allows(name, ip) {
			const cur = map.get(name)
			if (!cur) return false
			if (cur.shared) return cur.ips.has(ip)
			if (cur.ip !== ip) return false
			cur.at = now()
			return true
		},
		/** The computer that has the export name now has this address. */
		claim(name, ip) {
			if (!name || !ip) return false
			const cur = map.get(name)
			if (!cur) return false
			if (cur.shared) cur.ips.add(ip)
			else cur.ip = ip
			cur.at = now()
			changed()
			return true
		},
		clear() {
			map.clear()
		},
		/** What to keep across a restart: the export and the address, not when it was last used. */
		snapshot() {
			return [...map.entries()].map(([name, cur]) => (cur.shared ? {name, shared: true, ips: [...cur.ips]} : {name, ip: cur.ip}))
		},
		/** A restart starts the quiet time again, so the computer using the disk can reconnect. */
		restore(rows) {
			if (!Array.isArray(rows)) return
			const t = now()
			for (const row of rows) {
				if (!row || typeof row.name !== 'string' || !/^(run|img)-[0-9a-f]{32}$/.test(row.name)) continue
				if (row.shared) {
					const ips = [...new Set((Array.isArray(row.ips) ? row.ips : []).map((ip) => normalizeIp(ip)).filter(Boolean))]
					if (ips.length) map.set(row.name, {shared: true, ips: new Set(ips), at: t})
				} else {
					const ip = normalizeIp(row.ip)
					if (ip) map.set(row.name, {ip, at: t})
				}
			}
		},
	}
}

/** Point one computer's join ticket at its new address. A shared image has several tickets; only the one named moves. */
export function moveJoinTicket(tickets, name, ip, joinId) {
	if (joinId) {
		const t = tickets.get(joinId)
		if (t && t.exportName === name && !t.used) t.ip = ip
		return
	}
	const mine = [...tickets.values()].filter((t) => t.exportName === name && !t.used)
	if (mine.length === 1) mine[0].ip = ip
}

/**
 * This computer's unused join ticket, '' when a new one should be made, or null when too many are
 * still unfinished. Finished and expired tickets are dropped. An unfinished one is never dropped:
 * that computer is still booting, and an install retry asks for the same ticket.
 */
export function reserveJoinTicket(tickets, {mac, exportName, username, ip, now = Date.now(), ttl = GRANT_MS, limit = 64} = {}) {
	const t = now()
	for (const [id, ticket] of [...tickets]) {
		if (ticket.used || t - ticket.at > ttl) tickets.delete(id)
	}
	for (const [id, ticket] of tickets) {
		if (!ticket.used && ticket.mac === mac && ticket.exportName === exportName && ticket.username === username) {
			ticket.ip = ip
			ticket.at = t
			return id
		}
	}
	return tickets.size >= limit ? null : ''
}

const IHAVEOPT = Buffer.from('IHAVEOPT')

/**
 * The export name in an NBD client's handshake, or null while the handshake is still arriving.
 * '' means the bytes are not a handshake we will forward.
 */
export function nbdExportName(buf) {
	if (!Buffer.isBuffer(buf) || buf.length < 4) return null
	let i = 4
	while (i + 16 <= buf.length) {
		if (!buf.subarray(i, i + 8).equals(IHAVEOPT)) return ''
		const opt = buf.readUInt32BE(i + 8)
		const len = buf.readUInt32BE(i + 12)
		if (len > 4096) return ''
		if (buf.length < i + 16 + len) return null
		const data = buf.subarray(i + 16, i + 16 + len)
		if (opt === 1 || opt === 4) return data.toString('utf8')
		if (opt === 6 || opt === 7) {
			if (data.length < 4) return ''
			const nlen = data.readUInt32BE(0)
			if (nlen > 256 || data.length < 4 + nlen) return ''
			return data.subarray(4, 4 + nlen).toString('utf8')
		}
		i += 16 + len
	}
	return null
}

function byteReader(socket) {
	let buf = Buffer.alloc(0)
	let pending = null
	const onData = (b) => {
		buf = Buffer.concat([buf, b])
		pending?.()
	}
	socket.on('data', onData)
	return {
		read(n) {
			return new Promise((resolve, reject) => {
				const onErr = (e) => done(() => reject(e))
				const onClose = () => done(() => reject(new Error('closed')))
				const done = (fn) => {
					socket.off('error', onErr)
					socket.off('close', onClose)
					if (pending === take) pending = null
					fn()
				}
				const take = () => {
					if (buf.length < n) return
					const out = Buffer.from(buf.subarray(0, n))
					buf = Buffer.from(buf.subarray(n))
					done(() => resolve(out))
				}
				socket.on('error', onErr)
				socket.on('close', onClose)
				pending = take
				take()
			})
		},
		rest() {
			const out = buf
			buf = Buffer.alloc(0)
			return out
		},
		stop() {
			socket.off('data', onData)
		},
	}
}

const exportNameOf = (opt, data) => {
	// 1 names the export and starts it. 4 only asks about it. 6 asks, and 7 starts it, both with a length.
	if (opt === 1 || opt === 4) return data.toString('utf8')
	if (opt === 6 || opt === 7) {
		if (data.length < 4) return ''
		const nlen = data.readUInt32BE(0)
		if (nlen > 256 || data.length < 4 + nlen) return ''
		return data.subarray(4, 4 + nlen).toString('utf8')
	}
	return null
}

/** Public NBD port. Forwards only when `allows(export, source address)` says this boot may have it. */
export function createNbdGuard({port, host = '0.0.0.0', upstreamPort, allows}) {
	const server = net.createServer((socket) => {
		const ip = normalizeIp(socket.remoteAddress)
		const up = net.connect(upstreamPort, '127.0.0.1')
		const kill = () => {
			socket.destroy()
			up.destroy()
		}
		up.on('error', kill)
		socket.on('error', kill)
		up.once('connect', async () => {
			const client = byteReader(socket)
			const upstream = byteReader(up)
			try {
				// The client negotiates options before it names the export, and waits for each reply.
				// Those options are proxied. Listing is answered here, empty: the disk server would name
				// every export, and a name is enough to claim that disk. Asking about an export (info)
				// is checked and answered, then the client may send another option. Starting an export
				// is forwarded only when this address was given it, and that ends the handshake.
				socket.write(await upstream.read(18))
				up.write(await client.read(4))
				for (;;) {
					const hdr = await client.read(16)
					if (!hdr.subarray(0, 8).equals(IHAVEOPT)) return kill()
					const opt = hdr.readUInt32BE(8)
					const len = hdr.readUInt32BE(12)
					if (len > 4096) return kill()
					const data = len ? await client.read(len) : Buffer.alloc(0)
					if (opt === 3) {
						const ack = Buffer.alloc(20)
						ack.writeBigUInt64BE(0x3e8890457a1cn, 0)
						ack.writeUInt32BE(opt, 8)
						ack.writeUInt32BE(1, 12)
						socket.write(ack)
						continue
					}
					const name = exportNameOf(opt, data)
					if (name != null && (!name || !allows(name, ip))) return kill()
					up.write(Buffer.concat([hdr, data]))
					if (opt === 1 || opt === 7) {
						client.stop()
						upstream.stop()
						const extraClient = client.rest()
						const extraUp = upstream.rest()
						if (extraClient.length) up.write(extraClient)
						if (extraUp.length) socket.write(extraUp)
						socket.pipe(up)
						up.pipe(socket)
						return
					}
					// One option can be answered with several replies. The last is an ack or an error.
					for (;;) {
						const rep = await upstream.read(20)
						const rlen = rep.readUInt32BE(16)
						if (rlen > 1_048_576) return kill()
						const rdata = rlen ? await upstream.read(rlen) : Buffer.alloc(0)
						socket.write(Buffer.concat([rep, rdata]))
						const kind = rep.readUInt32BE(12)
						if (kind === 1 || kind >= 0x80000000) break
					}
				}
			} catch {
				kill()
			}
		})
	})
	return new Promise((resolve, reject) => {
		server.once('error', reject)
		server.listen(port, host, () => {
			server.removeListener('error', reject)
			resolve({
				close: () =>
					new Promise((done) => {
						server.close(() => done())
						server.closeAllConnections?.()
					}),
			})
		})
	})
}

export function shQuote(s) {
	return `'${String(s).replace(/'/g, `'\\''`)}'`
}

/**
 * A shell script the loader runs against the mounted disk: create the account, and leave a one-time
 * join that runs as that user on the first boot of the real system. The password is already a hash.
 */
export function joinScript({username, hash, command = '', input = ''}) {
	if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(username) || username === 'root') throw new Error('username')
	if (!String(hash).startsWith('$6$') || /[\r\n']/.test(hash)) throw new Error('hash')
	const home = `/home/${username}`
	const lines = [
		'#!/bin/sh',
		'set -eu',
		'R="$1"',
		'[ -d "$R" ] || exit 1',
		`U=${shQuote(username)}`,
		`H=${shQuote(hash)}`,
		'mkdir -p "$R/etc" "$R/home/$U"',
		'if [ ! -f "$R/etc/passwd" ] || ! grep -q "^$U:" "$R/etc/passwd"; then',
		'  uid=1000',
		'  while [ -f "$R/etc/passwd" ] && grep -q ":$uid:" "$R/etc/passwd"; do uid=$((uid + 1)); done',
		'  echo "$U:x:$uid:$uid:$U:/home/$U:/bin/bash" >> "$R/etc/passwd"',
		'  echo "$U:x:$uid:" >> "$R/etc/group"',
		'fi',
		`uid=$(awk -F: -v u="$U" '$1==u {print $3; exit}' "$R/etc/passwd")`,
		'[ -n "$uid" ]',
		'if [ -f "$R/etc/shadow" ] && grep -q "^$U:" "$R/etc/shadow"; then',
		'  grep -v "^$U:" "$R/etc/shadow" > "$R/etc/shadow.new" || [ -f "$R/etc/shadow.new" ]',
		'  echo "$U:$H:19000:0:99999:7:::" >> "$R/etc/shadow.new"',
		'  cat "$R/etc/shadow.new" > "$R/etc/shadow"',
		'  rm -f "$R/etc/shadow.new"',
		'else',
		'  echo "$U:$H:19000:0:99999:7:::" >> "$R/etc/shadow"',
		'fi',
		'chmod 640 "$R/etc/shadow" 2>/dev/null || true',
		'for g in sudo wheel; do',
		'  if [ -f "$R/etc/group" ] && grep -q "^$g:" "$R/etc/group"; then',
		'    line=$(grep "^$g:" "$R/etc/group")',
		'    case "$line" in',
		`      *",$U"|*",$U,"*|*:$U|*:$U,*) ;;`,
		'      *)',
		'        rest=${line#*:}; rest=${rest#*:}; rest=${rest#*:}',
		'        grep -v "^$g:" "$R/etc/group" > "$R/etc/group.new" || [ -f "$R/etc/group.new" ]',
		'        if [ -n "$rest" ]; then echo "$line,$U" >> "$R/etc/group.new"; else echo "$line$U" >> "$R/etc/group.new"; fi',
		'        cat "$R/etc/group.new" > "$R/etc/group"',
		'        rm -f "$R/etc/group.new"',
		'      ;;',
		'    esac',
		'  fi',
		'done',
	]
	if (command) {
		lines.push(
			`mkdir -p "$R${home}/.config/modc-join" "$R/etc/systemd/system" "$R/etc/systemd/system/multi-user.target.wants" "$R/var/lib/systemd/linger" "$R/etc/sudoers.d"`,
			`printf '%s\\n' ${shQuote(Buffer.from(command).toString('base64'))} > "$R${home}/.config/modc-join/cmd.b64"`,
			`: > "$R/var/lib/systemd/linger/$U"`,
			`rm -f "$R/etc/sudoers.d/modc-join"`,
			`printf '%s\\n' "$U ALL=(root) NOPASSWD: /usr/bin/loginctl enable-linger $U, /bin/loginctl enable-linger $U" > "$R/etc/sudoers.d/modc-join"`,
			`chmod 440 "$R/etc/sudoers.d/modc-join" 2>/dev/null || true`,
		)
		if (input) lines.push(`printf '%s\\n' ${shQuote(Buffer.from(input).toString('base64'))} > "$R${home}/.config/modc-join/ca.b64"`)
		lines.push(
			`cat > "$R/etc/systemd/system/modc-join.service" << 'ENDUNIT'`,
			'[Unit]',
			'Description=Join My Own Data Center',
			'After=network-online.target systemd-logind.service',
			'Wants=network-online.target',
			`ConditionPathExists=${home}/.config/modc-join/cmd.b64`,
			'',
			'[Service]',
			'Type=oneshot',
			`ExecStart=/bin/sh ${home}/.config/modc-join/run.sh`,
			'Restart=on-failure',
			'RestartSec=15',
			'',
			'[Install]',
			'WantedBy=multi-user.target',
			'ENDUNIT',
			`ln -sf ../modc-join.service "$R/etc/systemd/system/multi-user.target.wants/modc-join.service"`,
			`cat > "$R${home}/.config/modc-join/run.sh" << 'ENDRUN'`,
			'#!/bin/sh',
			'set -eu',
			`U=${username}`,
			"trap 'rm -f /etc/sudoers.d/modc-join' EXIT",
			'uid=$(id -u "$U")',
			'mkdir -p /var/lib/systemd/linger',
			'touch "/var/lib/systemd/linger/$U"',
			'if command -v systemctl >/dev/null 2>&1; then',
			'  systemctl start "user@${uid}.service" || true',
			'fi',
			'rt="/run/user/$uid"',
			'mkdir -p "$rt"',
			'chown "$U" "$rt" 2>/dev/null || true',
			'D="/home/$U/.config/modc-join"',
			'base64 -d "$D/cmd.b64" > "$D/cmd.sh"',
			'chmod 700 "$D/cmd.sh"',
			'chown "$U" "$D/cmd.sh" 2>/dev/null || true',
			'if [ -f "$D/ca.b64" ]; then',
			'  base64 -d "$D/ca.b64" | su -s /bin/sh "$U" -c "export HOME=/home/$U XDG_RUNTIME_DIR=$rt; sh $D/cmd.sh"',
			'else',
			'  su -s /bin/sh "$U" -c "export HOME=/home/$U XDG_RUNTIME_DIR=$rt; sh $D/cmd.sh"',
			'fi',
			'rm -rf "$D"',
			'rm -f /etc/sudoers.d/modc-join',
			'ENDRUN',
			`chmod 755 "$R${home}/.config/modc-join/run.sh"`,
		)
	}
	lines.push(`chown -R "$uid:$uid" "$R/home/$U" 2>/dev/null || true`, '')
	return lines.join('\n')
}

/** An iPXE script that only says something, then goes back to the menu. Lines are plain ASCII. */
export function messageScript(lines) {
	const safe = (l) => String(l).replace(/[^\x20-\x7e]/g, '').replace(/[${}\\'"]/g, '').trim()
	return ['#!ipxe', ...lines.map((l) => `echo ${safe(l)}`), 'prompt --timeout 30000 Press any key to go back ||', 'exit 1', ''].join('\n')
}

// ---- QMP: talking to qemu-storage-daemon -----------------------------------------------------

export function createQmp(path) {
	let sock = null
	let buf = ''
	let ready = null
	const waiting = []
	function connect() {
		ready ??= new Promise((resolve, reject) => {
			sock = net.connect(path)
			let greeted = false
			sock.on('error', (e) => {
				ready = null
				reject(e)
				while (waiting.length) waiting.shift().reject(e)
			})
			sock.on('close', () => {
				ready = null
				const e = new Error('The disk sharing service closed')
				while (waiting.length) waiting.shift().reject(e)
			})
			sock.on('data', (d) => {
				buf += d.toString('utf8')
				let i
				while ((i = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, i).trim()
					buf = buf.slice(i + 1)
					if (!line) continue
					let msg
					try {
						msg = JSON.parse(line)
					} catch {
						continue
					}
					if (msg.QMP && !greeted) {
						greeted = true
						send({execute: 'qmp_capabilities'}).then(() => resolve(), reject)
						continue
					}
					if (msg.event) continue
					const w = waiting.shift()
					if (!w) continue
					if (msg.error) w.reject(Object.assign(new Error(msg.error.desc ?? 'QMP error'), {qmpClass: msg.error.class}))
					else w.resolve(msg.return)
				}
			})
		})
		return ready
	}
	function send(cmd) {
		return new Promise((resolve, reject) => {
			waiting.push({resolve, reject})
			sock.write(`${JSON.stringify(cmd)}\n`)
		})
	}
	return {
		async run(execute, args) {
			await connect()
			return send(args ? {execute, arguments: args} : {execute})
		},
		close() {
			try {
				sock?.destroy()
			} catch {
				/* closed */
			}
			ready = null
		},
	}
}

// ---- the service ------------------------------------------------------------------------------

function execP(cmd, args, {timeout = 60 * 60_000} = {}) {
	return new Promise((resolve, reject) => {
		execFile(cmd, args, {timeout, maxBuffer: 4 * 1024 * 1024, env: {...process.env, LC_ALL: 'C'}}, (error, stdout, stderr) => {
			if (error) {
				error.message = `${cmd}: ${(stderr || error.message).toString().trim().split('\n').slice(-2).join(' ')}`
				return reject(error)
			}
			resolve(stdout.toString())
		})
	})
}

const sleep = (ms) =>
	new Promise((r) => {
		const t = setTimeout(r, ms)
		t.unref?.()
	})

function cleanState(raw) {
	const s = raw && typeof raw === 'object' ? raw : {}
	const images = (Array.isArray(s.images) ? s.images : [])
		.filter((i) => IMAGE_ID.test(i?.id) && typeof i.name === 'string')
		.map((i) => ({
			id: i.id,
			name: i.name,
			machineId: typeof i.machineId === 'string' ? i.machineId : null,
			os: typeof i.os === 'string' ? i.os : '',
			firmware: i.firmware === 'bios' ? 'bios' : 'efi',
			versions: (Array.isArray(i.versions) ? i.versions : [])
				.filter((v) => Number.isInteger(v?.v) && v.v > 0 && TOKEN.test(v.token))
				.map((v) => ({v: v.v, at: v.at, token: v.token, args: Array.isArray(v.args) ? v.args.filter((a) => typeof a === 'string') : []})),
		}))
		.filter((i) => i.versions.length)
	const disks = (Array.isArray(s.disks) ? s.disks : []).filter((d) => /^[0-9a-f]{12}$/.test(d?.mac) && IMAGE_ID.test(d.imageId) && Number.isInteger(d.v) && TOKEN.test(d.token))
	return {images, disks}
}

export function createNetbootImages({
	dataDir,
	machineSource = null, // async (machineId) => {name, state(), firmware, disk: {file}, agent, shutdown(), start()}
	ports = {nbd: 10809, http: 8069},
	run = execP,
	spawnImpl = spawn,
	log = (m) => console.error(m),
	now = () => Date.now(),
	waitMs = {shutdown: 5 * 60_000, poll: 2_000},
	fetchImpl = globalThis.fetch,
	loader = LOADER,
	console: consoleArgs = 'console=tty0',
	enroll = null, // async ({mac, name, username, serverIp}) => ({command, input})
}) {
	const root = join(dataDir, 'netboot', 'images')
	const disksDir = join(dataDir, 'netboot', 'disks')
	const stateFile = join(dataDir, 'netboot', 'images.json')
	const grantsFile = join(dataDir, 'netboot', 'grants.json')
	const qmpPath = join(dataDir, 'netboot', 'disks.qmp')
	const loaderDir = join(dataDir, 'netboot', 'loader')
	let state = {images: [], disks: []}
	let loaded = null
	let daemon = null
	let qmp = null
	let httpServer = null
	let serving = false
	let ready = false // sharing has started: disks can be shared and the loader is here
	let liveLoader = null // the folder computers get the loader from
	let loaderUpgrade = null // a newer loader downloading while the one here keeps working
	let stopping = false
	let guard = null
	let localPort = 0
	const exported = new Set()
	let grantsLoaded = false
	let grantsSaved = Promise.resolve()
	function rememberGrants() {
		const rows = grants.snapshot()
		grantsSaved = grantsSaved
			.then(async () => {
				await mkdir(join(dataDir, 'netboot'), {recursive: true, mode: 0o700})
				await writeAtomic(grantsFile, `${JSON.stringify(rows)}\n`, {mode: 0o600})
			})
			.catch((e) => log(`[netboot] grants: ${e?.message ?? e}`))
	}
	async function recallGrants() {
		if (grantsLoaded) return
		grantsLoaded = true
		const text = await readFile(grantsFile, 'utf8').catch(() => '')
		if (!text) return
		try {
			grants.restore(JSON.parse(text))
		} catch {
			/* a damaged file is ignored; the next boot learns the address again */
		}
	}
	const grants = createShareGrants({now, onChange: rememberGrants})
	const tickets = new Map()
	let job = null // {imageId?, machineId, name, phase, percent, error, done}

	const load = () =>
		(loaded ??= (async () => {
			const r = await readJsonState(stateFile, {label: 'netboot images', log})
			if (r.status === 'ok') state = cleanState(r.value)
		})())
	const save = () => writeAtomic(stateFile, () => JSON.stringify(state))
	const versionDir = (id, v) => join(root, id, `v${v}`)
	const diskFile = (d) => join(disksDir, `${d.mac}-${d.imageId}.qcow2`)
	const image = (id) => state.images.find((i) => i.id === id)
	const latest = (img) => img.versions[img.versions.length - 1]

	// ---- sharing ----

	async function localNbdPort() {
		if (localPort) return localPort
		localPort = await new Promise((resolve, reject) => {
			const s = net.createServer()
			s.once('error', reject)
			s.listen(0, '127.0.0.1', () => {
				const p = s.address().port
				s.close(() => resolve(p))
			})
		})
		return localPort
	}

	async function startDaemon() {
		await mkdir(join(dataDir, 'netboot'), {recursive: true, mode: 0o700})
		await rm(qmpPath, {force: true})
		const nbdPort = await localNbdPort()
		// The daemon answers only on localhost. The public port is the guard in front of it.
		const child = spawnImpl('qemu-storage-daemon', ['--nbd-server', `addr.type=inet,addr.host=127.0.0.1,addr.port=${nbdPort},max-connections=128`, '--chardev', `socket,id=qmp,path=${qmpPath},server=on,wait=off`, '--monitor', 'chardev=qmp'], {stdio: ['ignore', 'ignore', 'pipe']})
		let errText = ''
		child.stderr?.on('data', (d) => (errText = (errText + d.toString()).slice(-600)))
		const exited = new Promise((resolve) => child.once('exit', resolve))
		child.once('error', (e) => {
			errText = e.code === 'ENOENT' ? 'qemu-storage-daemon isn’t installed. Install QEMU on this server.' : e.message
		})
		daemon = child
		exported.clear()
		for (let i = 0; i < 50; i++) {
			if (child.exitCode != null || child.signalCode) break
			if (await stat(qmpPath).catch(() => null)) break
			await sleep(100)
		}
		if (child.exitCode != null || child.signalCode || !(await stat(qmpPath).catch(() => null))) {
			daemon = null
			throw new Error(errText.trim().split('\n').pop() || 'The disk sharing service didn’t start')
		}
		qmp = createQmp(qmpPath)
		if (!guard) {
			try {
				guard = await createNbdGuard({port: ports.nbd, upstreamPort: nbdPort, allows: (name, ip) => grants.allows(name, ip)})
			} catch (e) {
				if (e?.code === 'EADDRINUSE') e.port = ports.nbd
				throw e
			}
		}
		exited.then(async () => {
			qmp?.close()
			qmp = null
			daemon = null
			exported.clear()
			if (serving && !stopping) {
				log(`[netboot] disk sharing stopped (${errText.trim().split('\n').pop() ?? ''}); starting it again`)
				await sleep(3000)
				if (serving && !stopping) await startDaemon().then(shareAll).catch((e) => log(`[netboot] disk sharing: ${e.message}`))
			}
		})
	}

	async function addExport(name, file, writable) {
		if (exported.has(name)) return
		if (!qmp) throw new Error('Disk sharing isn’t running')
		const node = `n${name.slice(-28)}`
		await qmp.run('blockdev-add', {driver: 'qcow2', 'node-name': node, 'read-only': !writable, file: {driver: 'file', filename: file}})
		await qmp.run('block-export-add', {type: 'nbd', id: node, 'node-name': node, name, writable})
		exported.add(name)
	}

	async function dropExport(name) {
		if (!exported.has(name) || !qmp) return exported.delete(name)
		const node = `n${name.slice(-28)}`
		await qmp.run('block-export-del', {id: node, mode: 'hard'}).catch(() => {})
		for (let i = 0; i < 50; i++) {
			try {
				await qmp.run('blockdev-del', {'node-name': node})
				break
			} catch {
				await sleep(100)
			}
		}
		exported.delete(name)
	}

	const baseExport = (v) => `img-${v.token}`
	const diskExport = (d) => `run-${d.token}`

	async function shareAll() {
		for (const img of state.images) for (const v of img.versions) await addExport(baseExport(v), join(versionDir(img.id, v.v), 'disk.qcow2'), false).catch((e) => log(`[netboot] ${img.name} v${v.v}: ${e.message}`))
		for (const d of state.disks) await addExport(diskExport(d), diskFile(d), true).catch((e) => log(`[netboot] disk ${d.mac}: ${e.message}`))
	}

	function startHttp() {
		return new Promise((resolve, reject) => {
			const server = http.createServer(async (req, res) => {
				const url = (req.url ?? '').split('?')[0]
				const claimPath = /^\/claim\/((?:run|img)-[0-9a-f]{32})(?:\/([0-9a-f]{16,64}))?$/.exec(url)
				if (claimPath && req.method === 'GET') {
					if (!claimExport(claimPath[1], req.socket.remoteAddress, claimPath[2])) return void res.writeHead(404, {'content-type': 'text/plain', 'cache-control': 'no-store'}).end('Not found\n')
					return void res.writeHead(204, {'cache-control': 'no-store'}).end()
				}
				const joinPath = /^\/join\/([0-9a-f]{16,64})$/.exec(url)
				if (joinPath && req.method === 'GET') {
					const body = await redeem(joinPath[1], req.socket.remoteAddress).catch((e) => {
						log(`[netboot] join: ${e?.message ?? e}`)
						return null
					})
					if (!body) return void res.writeHead(404, {'content-type': 'text/plain', 'cache-control': 'no-store'}).end('Not found\n')
					return void res.writeHead(200, {'content-type': 'text/plain', 'cache-control': 'no-store'}).end(body)
				}
				const m = /^\/loader\/(vmlinuz|loader\.img)$/.exec(url)
				if (!m || (req.method !== 'GET' && req.method !== 'HEAD')) {
					res.writeHead(404, {'content-type': 'text/plain'}).end('Not found\n')
					return
				}
				if (!liveLoader) return void res.writeHead(503).end()
				const file = join(liveLoader, m[1])
				const st = await stat(file).catch(() => null)
				if (!st?.isFile()) return void res.writeHead(404).end()
				res.writeHead(200, {'content-type': 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-store'})
				if (req.method === 'HEAD') return void res.end()
				createReadStream(file).on('error', () => res.destroy()).pipe(res)
			})
			server.once('error', reject)
			server.listen(ports.http, '0.0.0.0', () => {
				server.removeListener('error', reject)
				httpServer = server
				resolve()
			})
		})
	}

	/** Start sharing (network boot turned on). Throws with a message when it can't. */
	async function startServing() {
		await load()
		if (serving) return
		await recallGrants()
		stopping = false
		serving = true
		try {
			await ensureLoader()
			await startHttp()
			await startDaemon()
			await shareAll()
			ready = true
		} catch (e) {
			await stopServing()
			if (e?.code === 'EADDRINUSE') throw new Error(`Something else on this server already uses port ${e.port ?? ports.http}.`)
			throw e
		}
	}

	async function stopServing() {
		stopping = true
		serving = false
		ready = false
		qmp?.close()
		qmp = null
		if (daemon) {
			const d = daemon
			daemon = null
			d.kill('SIGTERM')
		}
		exported.clear()
		grants.clear()
		grantsLoaded = false
		await grantsSaved
		tickets.clear()
		if (guard) {
			const g = guard
			guard = null
			localPort = 0
			await g.close()
		}
		await new Promise((r) => (httpServer ? httpServer.close(() => r()) : r()))
		httpServer?.closeAllConnections?.()
		httpServer = null
	}

	// ---- boot scripts ----

	/**
	 * The start script for one computer: tftp name modc/run/<image>/<mac>.ipxe or
	 * modc/install/<image>/<mac>.ipxe. `who` says whether that computer is answered and its name.
	 */
	function deliver({exportName, mode, host, id, label, firmware, args, ip, allowed, serverIp, mac}) {
		// A private disk follows this card when its learned address changes. The caller already checked that.
		if (!grants.admit(exportName, ip, {shared: mode === 'install'}) && !grants.claim(exportName, ip)) return null
		let join = ''
		const account = allowed.account
		if (account?.username && typeof account.hash === 'string' && account.hash.startsWith('$6$')) {
			const reused = reserveJoinTicket(tickets, {mac, exportName, username: account.username, ip, now})
			if (reused === null) log(`[netboot] ${mac}: too many accounts are still being created`)
			else {
				join = reused || token()
				if (!reused) tickets.set(join, {ip, username: account.username, hash: account.hash, name: allowed.name ?? '', serverIp, mac, exportName, at: now(), used: false})
				else {
					const held = tickets.get(join)
					held.hash = account.hash
					held.name = allowed.name ?? ''
					held.serverIp = serverIp
				}
			}
		}
		return imageScript({serverIp, httpPort: ports.http, nbdPort: ports.nbd, exportName, mode, name: host, id, label, firmware, args, console: consoleArgs, join})
	}

	function claimExport(name, ip, joinId) {
		const from = normalizeIp(ip)
		if (!from || !grants.claim(name, from)) return false
		moveJoinTicket(tickets, name, from, joinId)
		return true
	}

	async function redeem(id, ip) {
		const t = tickets.get(id)
		const from = normalizeIp(ip)
		if (!t || t.used || !from || from !== t.ip || now() - t.at > GRANT_MS) return null
		t.used = true
		let command = ''
		let input = ''
		if (typeof enroll === 'function') {
			try {
				const got = await enroll({mac: t.mac, name: t.name, username: t.username, serverIp: t.serverIp})
				command = typeof got?.command === 'string' ? got.command : ''
				input = typeof got?.input === 'string' ? got.input : ''
			} catch (e) {
				t.used = false
				log(`[netboot] join: ${e?.message ?? e}`)
				return null
			}
		}
		try {
			return joinScript({username: t.username, hash: t.hash, command, input})
		} catch (e) {
			t.used = false
			log(`[netboot] join: ${e?.message ?? e}`)
			return null
		}
	}

	async function script(name, {serverIp, who, clientIp, knownIp}) {
		await load()
		const m = /^modc\/(run|install)\/([0-9a-f]{10})\/([0-9a-f]{12})\.ipxe$/.exec(name)
		if (!m || !serverIp) return null
		const [, mode, imageId, machex] = m
		const mac = machex.match(/../g).join(':')
		const allowed = who(mac)
		if (!allowed) return null
		const img = image(imageId)
		if (!img) return null
		// Asked before sharing is ready (the loader downloading, say) or while it isn't working: say so,
		// rather than "Not found". These lines carry no export name, so they don't need the learned address.
		if (!serving) return messageScript(['Your own images are not being shared by this server right now.', 'In MODC, open Network boot to see why.'])
		if (!ready) return messageScript(['This server is still getting ready to share images.', 'Try again in a minute.'])
		const ip = normalizeIp(clientIp)
		// The script carries the export name. Only the address this card asked from receives it.
		if (!ip || ip !== normalizeIp(knownIp)) return null
		try {
			return await scriptFor({mode, img, machex, mac, host: hostName(allowed.name, mac), serverIp, ip, allowed})
		} catch (e) {
			log(`[netboot] ${img.name} for ${mac}: ${e?.message ?? e}`)
			return messageScript([`This server could not share ${menuLabel(img.name)}.`, 'In MODC, open Network boot to see why.'])
		}
	}

	async function scriptFor({mode, img, machex, mac, host, serverIp, ip, allowed}) {
		const imageId = img.id
		if (mode === 'install') {
			const v = latest(img)
			await addExport(baseExport(v), join(versionDir(img.id, v.v), 'disk.qcow2'), false)
			return deliver({exportName: baseExport(v), mode, host, id: token().slice(0, 16), label: img.name, firmware: img.firmware, args: v.args, ip, allowed, serverIp, mac})
		}
		let d = state.disks.find((x) => x.mac === machex && x.imageId === imageId)
		if (!d) {
			const v = latest(img)
			d = {mac: machex, imageId, v: v.v, token: token(), at: now()}
			await mkdir(disksDir, {recursive: true, mode: 0o700})
			await run('qemu-img', ['create', '-q', '-f', 'qcow2', '-b', join(versionDir(img.id, v.v), 'disk.qcow2'), '-F', 'qcow2', diskFile(d)], {timeout: 60_000})
			state.disks.push(d)
			await save()
			log(`[netboot] ${mac} runs ${img.name} from this server`)
		}
		const v = img.versions.find((x) => x.v === d.v) ?? latest(img)
		await addExport(diskExport(d), diskFile(d), true)
		return deliver({exportName: diskExport(d), mode, host, id: d.token.slice(0, 16), label: img.name, firmware: img.firmware, args: v.args, ip, allowed, serverIp, mac})
	}

	// ---- publishing ----

	// The loader's kernel and start-up: downloaded once per release, checked, kept. Each release has
	// its own folder (older servers kept one in the loader folder itself). A server that holds an older
	// release keeps starting computers with it while the new one downloads, then switches; if the
	// download fails it keeps the old one. Only a server with no loader at all waits for it.
	const releaseName = /^[\w.-]{1,64}$/
	async function validIn(dir) {
		const sums = parseSums(await readFile(join(dir, 'SHA256SUMS'), 'utf8').catch(() => ''))
		for (const f of loader.files) {
			const want = loader.sha256?.[f] ?? sums[f]
			const buf = want ? await readFile(join(dir, f)).catch(() => null) : null
			if (!buf || sha256(buf) !== want) return false
		}
		return true
	}
	async function ensureLoader() {
		await mkdir(loaderDir, {recursive: true, mode: 0o755})
		const want = loader.release && releaseName.test(loader.release) ? loader.release : null
		const held = (await readFile(join(loaderDir, 'RELEASE'), 'utf8').catch(() => '')).trim()
		if (want && held === want && (await validIn(join(loaderDir, want)))) {
			liveLoader = join(loaderDir, want)
			return
		}
		// What there is to start computers with now.
		if (held && releaseName.test(held) && (await validIn(join(loaderDir, held)))) liveLoader = join(loaderDir, held)
		else if (await validIn(loaderDir)) liveLoader = loaderDir
		else liveLoader = null
		if (liveLoader && (!want || !loader.base)) return
		if (!loader.base) throw new Error('The network boot loader isn’t on this server')
		const target = want ? join(loaderDir, want) : loaderDir
		const job = download(target).then(async () => {
			const old = liveLoader
			liveLoader = target
			if (want) await writeAtomic(join(loaderDir, 'RELEASE'), `${want}\n`, {mode: 0o644})
			if (old && old !== target) log(`[netboot] loader ${want ?? ''} is ready`)
			if (old === loaderDir && target !== loaderDir) for (const f of [...loader.files, 'SHA256SUMS']) await rm(join(loaderDir, f), {force: true})
			else if (old && old !== target) await rm(old, {recursive: true, force: true})
		})
		if (!liveLoader) return job
		loaderUpgrade = job
			.catch((e) => log(`[netboot] keeping the loader already here: ${want} didn’t download (${e?.message ?? e})`))
			.finally(() => (loaderUpgrade = null))
	}
	async function download(dir) {
		await mkdir(dir, {recursive: true, mode: 0o755})
		if (!loader.base) throw new Error('The network boot loader isn’t on this server')
		const get = async (name) => {
			const res = await fetchImpl(`${loader.base}/${name}`, {redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000)})
			if (!res.ok) throw new Error(`The network boot loader didn’t download (${res.status})`)
			const buf = Buffer.from(await res.arrayBuffer())
			if (buf.length > loader.maxBytes) throw new Error('The network boot loader is bigger than expected')
			return buf
		}
		const sumsText = (await get('SHA256SUMS')).toString('utf8')
		const sums = parseSums(sumsText)
		const got = {}
		for (const f of loader.files) {
			const want = loader.sha256?.[f] ?? sums[f]
			if (!want) throw new Error(`The loader release doesn’t list ${f}`)
			const buf = await get(f)
			if (sha256(buf) !== want) throw new Error(`The loader’s ${f} doesn’t match its checksum`)
			got[f] = buf
		}
		for (const f of loader.files) await writeAtomic(join(dir, f), got[f], {mode: 0o644})
		await writeAtomic(join(dir, 'SHA256SUMS'), sumsText, {mode: 0o644})
	}

	// The machine's own kernel arguments, when its guest agent can say (nice to have, not needed).
	async function guestArgs(agent) {
		try {
			const started = await Promise.race([agent.exec({path: '/bin/cat', args: ['/proc/cmdline']}), sleep(10_000).then(() => null)])
			if (!started?.pid) return []
			for (let i = 0; i < 20; i++) {
				const r = await agent.status(started.pid)
				if (r?.exited) return safeArgs(r.out)
				await sleep(250)
			}
		} catch {
			/* no agent, or it can't run commands: fine */
		}
		return []
	}

	function setJob(patch) {
		job = {...job, ...patch}
	}

	async function publishJob({machineId, imageId, name}) {
		const src = await machineSource(machineId)
		const img = imageId ? image(imageId) : null
		const id = img?.id ?? rb(5).toString('hex')
		const v = (img ? latest(img).v : 0) + 1
		const dir = versionDir(id, v)
		const part = `${dir}.part`
		await rm(part, {recursive: true, force: true})
		await mkdir(part, {recursive: true, mode: 0o755})
		let restart = false
		try {
			let args = img ? latest(img).args : []
			let os = img?.os ?? ''
			const vmState = await src.state()
			if (vmState === 'running') {
				if (src.agent) {
					const seen = await guestArgs(src.agent)
					if (seen.length) args = seen
					const info = await Promise.race([src.agent.osInfo?.().catch(() => null), sleep(5000).then(() => null)])
					const pretty = String(info?.['pretty-name'] ?? info?.name ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 60)
					if (pretty) os = pretty
				}
				setJob({phase: 'stopping', message: `Shutting down ${src.name} to copy its disk`})
				restart = true
				await src.shutdown()
				const until = now() + waitMs.shutdown
				while ((await src.state()) !== 'stopped') {
					if (now() > until) throw new RpcError('GATEWAY_TIMEOUT', `${src.name} didn’t shut down. Shut it down yourself and publish again.`)
					await sleep(waitMs.poll)
				}
			} else if (vmState !== 'stopped') throw new RpcError('PRECONDITION_FAILED', `${src.name} is ${vmState}. Publish it when it’s running or shut down.`)
			setJob({phase: 'copying', message: 'Copying its disk'})
			await run('qemu-img', ['convert', '-O', 'qcow2', src.disk.file, join(part, 'disk.qcow2')], {timeout: 6 * 60 * 60_000})
			await rm(dir, {recursive: true, force: true})
			await rename(part, dir)
			const entry = {v, at: now(), token: token(), args}
			if (img) {
				img.versions.push(entry)
				img.os = os
				img.firmware = src.firmware === 'bios' ? 'bios' : 'efi'
			} else state.images.push({id, name, machineId, os, firmware: src.firmware === 'bios' ? 'bios' : 'efi', versions: [entry]})
			await save()
			await pruneVersions(id)
			if (serving) await addExport(baseExport(entry), join(dir, 'disk.qcow2'), false).catch((e) => log(`[netboot] ${e.message}`))
			if (restart) setJob({imageId: id, phase: 'starting', message: `Starting ${src.name} again`})
		} catch (e) {
			await rm(part, {recursive: true, force: true})
			throw e
		} finally {
			if (restart && (await src.state().catch(() => null)) === 'stopped') await src.start().catch((e) => log(`[netboot] start ${src.name}: ${e.message}`))
		}
	}

	async function publish(input = {}) {
		await load()
		if (!machineSource) throw new RpcError('PRECONDITION_FAILED', 'Virtual machines aren’t available on this server')
		if (job && !job.done) throw new RpcError('CONFLICT', 'An image is already being published')
		const machineId = String(input.machineId ?? '')
		const img = input.imageId ? image(input.imageId) : null
		if (input.imageId && !img) throw new RpcError('NOT_FOUND', 'That image is gone')
		const name = String(input.name ?? img?.name ?? '').trim()
		if (!img && !NAME.test(name)) throw new RpcError('BAD_REQUEST', 'Give the image a name of up to 40 letters and numbers')
		if (!img && state.images.some((i) => i.name.toLowerCase() === name.toLowerCase())) throw new RpcError('CONFLICT', 'There’s already an image with that name')
		const ticket = token()
		job = {ticket, machineId, imageId: img?.id ?? null, name: img?.name ?? name, phase: 'starting', message: 'Starting', at: now(), done: false, error: null}
		publishJob({machineId, imageId: img?.id, name})
			.then(() => {
				if (job?.ticket === ticket) setJob({done: true, phase: 'done', message: 'Published'})
			})
			.catch((e) => {
				if (job?.ticket === ticket) setJob({done: true, phase: 'failed', error: String(e?.message ?? e)})
				log(`[netboot] publish: ${e?.message ?? e}`)
			})
		return status()
	}

	// Keep the newest version and any version a computer's own disk still builds on.
	async function pruneVersions(id) {
		const img = image(id)
		if (!img) return
		const keep = new Set([latest(img).v, ...state.disks.filter((d) => d.imageId === id).map((d) => d.v)])
		const gone = img.versions.filter((v) => !keep.has(v.v))
		img.versions = img.versions.filter((v) => keep.has(v.v))
		for (const v of gone) {
			await dropExport(baseExport(v)).catch(() => {})
			await rm(versionDir(id, v.v), {recursive: true, force: true})
		}
		if (gone.length) await save()
	}

	async function remove(input = {}) {
		await load()
		const img = image(String(input.imageId ?? ''))
		if (!img) throw new RpcError('NOT_FOUND', 'That image is gone')
		if (job && !job.done && job.imageId === img.id) throw new RpcError('CONFLICT', 'That image is being published')
		for (const d of state.disks.filter((x) => x.imageId === img.id)) await forgetDisk(d)
		for (const v of img.versions) await dropExport(baseExport(v)).catch(() => {})
		state.images = state.images.filter((i) => i !== img)
		await save()
		await rm(join(root, img.id), {recursive: true, force: true})
		return status()
	}

	async function forgetDisk(d) {
		await dropExport(diskExport(d)).catch(() => {})
		state.disks = state.disks.filter((x) => x !== d)
		await save()
		await rm(diskFile(d), {force: true})
	}

	/** Delete one computer's own layer: its next start from the server is fresh, on the newest version. */
	async function resetDisk(input = {}) {
		await load()
		const mac = String(input.mac ?? '')
			.toLowerCase()
			.replace(/[^0-9a-f]/g, '')
		const d = state.disks.find((x) => x.mac === mac && x.imageId === input.imageId)
		if (!d) throw new RpcError('NOT_FOUND', 'That computer has no disk on this server for that image')
		await forgetDisk(d)
		await pruneVersions(d.imageId)
		return status()
	}

	async function rename_(input = {}) {
		await load()
		const img = image(String(input.imageId ?? ''))
		if (!img) throw new RpcError('NOT_FOUND', 'That image is gone')
		const name = String(input.name ?? '').trim()
		if (!NAME.test(name)) throw new RpcError('BAD_REQUEST', 'Give the image a name of up to 40 letters and numbers')
		img.name = name
		await save()
		return status()
	}

	const sizeOf = async (file) => (await stat(file).catch(() => null))?.blocks * 512 || 0

	async function status() {
		await load()
		const images = []
		for (const img of state.images) {
			const v = latest(img)
			images.push({
				id: img.id,
				name: img.name,
				machineId: img.machineId,
				os: img.os,
				firmware: img.firmware,
				version: v.v,
				publishedAt: v.at,
				bytes: await sizeOf(join(versionDir(img.id, v.v), 'disk.qcow2')),
			})
		}
		const disks = []
		for (const d of state.disks) {
			const img = image(d.imageId)
			disks.push({mac: d.mac.match(/../g).join(':'), imageId: d.imageId, version: d.v, behind: img ? latest(img).v > d.v : false, at: d.at, bytes: await sizeOf(diskFile(d))})
		}
		return {images, disks, job: job && {...job, ticket: undefined}, serving, ports}
	}

	/** Menu entries: id, label, firmware. */
	const menuImages = () => state.images.map((i) => ({id: i.id, name: menuLabel(i.name), firmware: i.firmware}))

	/** Files nobody points at any more, left by a stop part way through. */
	async function sweep() {
		await load()
		for (const id of await readdir(root).catch(() => [])) {
			if (!image(id)) {
				if (job && !job.done) continue
				await rm(join(root, id), {recursive: true, force: true})
				continue
			}
			for (const v of await readdir(join(root, id)).catch(() => [])) if (v.endsWith('.part') && !(job && !job.done)) await rm(join(root, id, v), {recursive: true, force: true})
		}
	}

	return {load, status, publish, remove, rename: rename_, resetDisk, startServing, stopServing, script, menuImages, sweep, ports, isServing: () => serving, loaderSettled: () => loaderUpgrade ?? Promise.resolve()}
}
