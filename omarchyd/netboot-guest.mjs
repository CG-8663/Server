// What runs inside a virtual machine when it is published to network boot (omarchyd/netboot-images.mjs).
//
// PREPARE_SCRIPT runs as root through the guest agent, with the owner's go-ahead. It leaves the
// machine working as before and adds:
// - nbd-client, so the machine's start-up (initramfs) can use a disk on this server;
// - an installer step in the initramfs that, only when started with modc.mode=install, copies the
//   image onto a disk the person at that computer names and confirms;
// - a step that gives each started copy its own machine id, SSH keys and name (modc.mode is set);
// - small services: SSH host keys when missing, and growing the disk to fill a bigger one;
// - a fallback UEFI loader (EFI/BOOT/BOOTX64.EFI) so a copied disk starts on a new computer.
// Debian and Ubuntu (initramfs-tools) only, for now. It prints "modc-…" lines that parsePrepare reads.
// The script itself is omarchyd/netboot-prepare.sh.
import {readFileSync} from 'node:fs'

export const PREPARE_SCRIPT = readFileSync(new URL('./netboot-prepare.sh', import.meta.url), 'utf8')

const PREPARE_ERRORS = {
	root: 'The guest agent isn’t running as root inside the machine.',
	unsupported: 'Only Debian and Ubuntu machines can be published so far.',
	'initramfs-tools': 'This machine doesn’t use initramfs-tools, so it can’t be prepared yet.',
	'apt-update': 'The machine couldn’t update its package list. Check that it can reach the internet.',
	'apt-install': 'The machine couldn’t install nbd-client and cloud-guest-utils.',
	'update-initramfs': 'The machine couldn’t rebuild its start-up files (update-initramfs).',
	'no-kernel': 'No kernel was found in /boot.',
	'no-initrd': 'No initrd was found in /boot.',
	'no-root': 'Couldn’t find the system disk in /etc/fstab.',
}

/** Cmdline words that stay as they were: no spaces, quotes or iPXE settings. */
const SAFE_ARG = /^[A-Za-z0-9._,:=/@+%-]+$/

/** What the prepare script printed: the files to copy out and how to start the kernel. */
export function parsePrepare(out) {
	const lines = String(out ?? '').split('\n')
	const value = (key) => {
		const line = lines.find((l) => l.startsWith(`${key} `) || l === key)
		return line === undefined ? null : line.slice(key.length + 1).trim()
	}
	const error = value('modc-error')
	if (error != null) {
		const key = error.split(' ')[0]
		return {ok: false, message: PREPARE_ERRORS[key] ?? `Preparing failed (${error.slice(0, 80)})`}
	}
	if (!lines.includes('modc-ok')) return {ok: false, message: 'Preparing didn’t finish.'}
	const kernel = value('modc-kernel')
	const initrd = value('modc-initrd')
	const root = value('modc-root')
	if (!kernel?.startsWith('/boot/') || !initrd?.startsWith('/boot/') || !root || !SAFE_ARG.test(root)) return {ok: false, message: 'Preparing gave an unexpected answer.'}
	// Only plain words from GRUB_CMDLINE_LINUX: they go on the kernel line in an iPXE script.
	const args = (value('modc-args') ?? '')
		.split(/\s+/)
		.filter((a) => a && SAFE_ARG.test(a) && !/^(root|nbdroot|nbddev|ip|initrd|BOOT_IMAGE|modc\.[a-z]+)=/.test(a))
	return {ok: true, os: (value('modc-os') ?? 'Linux').replace(/[^\x20-\x7e]/g, '').slice(0, 60), kernel, initrd, root, args}
}
