import assert from 'node:assert/strict'
import {test} from 'node:test'

import {lentAttachments, moveChoices} from '../omarchyd/lentStorage.mjs'

function folder(path) {
	return {id: `folder:${path}`, kind: 'folder', label: path, path, copyable: true}
}

function disk(path) {
	return {id: `disk:${path}`, kind: 'disk', label: path, path, copyable: false}
}

function usb(id, label, path = '') {
	return {id: `usb:${id}`, kind: 'usb', label, path, copyable: false}
}

test('an app lists library folders outside its own directory', () => {
	const lent = lentAttachments({
		kind: 'app',
		appDir: '/var/lib/apps/jellyfin',
		home: '/home/chris',
		binds: ['/var/lib/apps/jellyfin/config', '/home/chris/Videos', '/mnt/media/movies'],
		folders: {movies: '/mnt/media/movies'},
		usb: [],
	})
	assert.deepEqual(lent, [
		folder('/home/chris/Videos'),
		folder('/mnt/media/movies'),
	])
	assert.deepEqual(moveChoices(lent), {
		hasLent: true,
		defaultChoice: 'relocate',
		choices: ['start', 'copy', 'relocate'],
	})
})

test('a saved folder is kept once when the same path is also a bind', () => {
	const lent = lentAttachments({
		kind: 'app',
		appDir: '/var/lib/apps/jellyfin',
		binds: ['/mnt/media/movies/', '/home/chris/Videos'],
		folders: {movies: '/mnt/media/movies', clips: '/home/chris/Videos'},
	})
	assert.deepEqual(lent, [
		folder('/home/chris/Videos'),
		folder('/mnt/media/movies'),
	])
})

test('paths inside the app directory are own data', () => {
	assert.deepEqual(lentAttachments({
		kind: 'app',
		appDir: '/var/lib/apps/jellyfin/',
		binds: ['/var/lib/apps/jellyfin', '/var/lib/apps/jellyfin/config', '${VIDEOS_DIR}', '~/Videos'],
		folders: {library: '/var/lib/apps/jellyfin/library'},
		usb: [],
	}), [])
})

test('a directory that only shares the app prefix is still lent', () => {
	assert.deepEqual(lentAttachments({
		kind: 'app',
		appDir: '/var/lib/apps/jellyfin',
		binds: ['/var/lib/apps/jellyfin-other'],
		folders: {},
	}), [folder('/var/lib/apps/jellyfin-other')])
})

test('several app folders are sorted by path and a usb device is not copyable', () => {
	const lent = lentAttachments({
		kind: 'app',
		appDir: '/var/lib/apps/jellyfin',
		binds: ['/home/chris/Music'],
		folders: {videos: '/home/chris/Videos'},
		usb: [{id: 'usb-9', name: 'Scanner', path: '/dev/bus/usb/001/003'}],
	})
	assert.deepEqual(lent, [
		folder('/home/chris/Music'),
		folder('/home/chris/Videos'),
		usb('usb-9', 'Scanner', '/dev/bus/usb/001/003'),
	])
	assert.deepEqual(moveChoices(lent), {
		hasLent: true,
		defaultChoice: 'relocate',
		choices: ['start', 'relocate'],
	})
})

test('a usb device with no name is labeled by its path', () => {
	assert.deepEqual(lentAttachments({
		kind: 'vm',
		guestDir: '/var/lib/machines/win',
		disks: [],
		filesystems: [],
		usbDevices: [
			{id: 'usb-2', path: '/dev/bus/usb/001/005'},
			{id: 'usb-1'},
		],
	}), [
		usb('usb-1', 'usb-1'),
		usb('usb-2', '/dev/bus/usb/001/005', '/dev/bus/usb/001/005'),
	])
})

test('a virtual machine lists shared folders, passed-through disks, and usb', () => {
	const lent = lentAttachments({
		kind: 'vm',
		guestDir: '/var/lib/machines/win',
		disks: [
			{id: 'disk0', file: '/var/lib/machines/win/disk.qcow2', device: 'disk', format: 'qcow2'},
			{id: 'data', file: '/dev/sdb', device: 'disk', format: 'raw'},
		],
		usbDevices: [{id: 'usb-1', name: 'Backup disk'}],
		filesystems: [{source: '/mnt/media/movies'}],
	})
	assert.deepEqual(lent, [
		folder('/mnt/media/movies'),
		disk('/dev/sdb'),
		usb('usb-1', 'Backup disk'),
	])
	assert.deepEqual(moveChoices(lent), {
		hasLent: true,
		defaultChoice: 'relocate',
		choices: ['start', 'relocate'],
	})
})

test('qcow2 disks and cdrom media are the virtual machine’s own data', () => {
	assert.deepEqual(lentAttachments({
		kind: 'vm',
		guestDir: '/var/lib/machines/win',
		disks: [
			{id: 'disk0', file: '/var/lib/machines/win/disk.qcow2', device: 'disk', format: 'qcow2'},
			{id: 'extra', file: '/var/lib/images/win.qcow2', device: 'disk', format: 'qcow2'},
			{id: 'bare', file: 'disk.qcow2', device: 'disk', format: 'qcow2'},
			{id: 'cd', file: '/mnt/iso/win.iso', device: 'cdrom', format: 'raw'},
			{id: 'seed', file: '/var/lib/machines/win/seed.iso', device: 'cdrom', role: 'seed'},
		],
		usbDevices: [],
		filesystems: [{source: 'nixos-config'}],
	}), [])
})

test('a raw disk outside the guest folder is lent and not a folder copy', () => {
	const lent = lentAttachments({
		kind: 'vm',
		guestDir: '/var/lib/machines/win',
		disks: [
			{id: 'data', file: '/dev/sdc', device: 'disk', format: 'raw'},
			{id: 'older', file: '/dev/sdb', device: 'disk', format: 'raw'},
			{id: 'image', file: '/var/lib/machines/win/data.img', device: 'disk', format: 'raw'},
		],
		filesystems: [
			{source: '/mnt/media/music'},
			{source: '/home/chris/Videos'},
		],
	})
	assert.deepEqual(lent, [
		folder('/home/chris/Videos'),
		folder('/mnt/media/music'),
		disk('/dev/sdb'),
		disk('/dev/sdc'),
	])
})

test('a system container lists host folders and skips its root disk', () => {
	const lent = lentAttachments({
		kind: 'container',
		devices: [
			{name: 'root', type: 'disk', source: '/var/lib/incus/containers/web'},
			{name: 'media', type: 'disk', source: '/mnt/media/movies'},
			{name: 'eth0', type: 'nic', source: '/dev/net'},
			{name: 'proxy', type: 'proxy', source: 'tcp:80'},
		],
	})
	assert.deepEqual(lent, [folder('/mnt/media/movies')])
	assert.deepEqual(moveChoices(lent), {
		hasLent: true,
		defaultChoice: 'relocate',
		choices: ['start', 'copy', 'relocate'],
	})
})

test('a container path under the root disk is own data, and a sibling is lent', () => {
	assert.deepEqual(lentAttachments({
		kind: 'container',
		devices: [
			{name: 'root', type: 'disk', source: '/var/lib/incus/containers/web/'},
			{name: 'extra', type: 'disk', source: '/var/lib/incus/containers/web/extra'},
			{name: 'pool', type: 'disk', source: 'default/web'},
			{name: 'other', type: 'disk', source: '/var/lib/incus/containers/web-other'},
			{name: 'music', type: 'disk', source: '/mnt/media/music'},
		],
	}), [
		folder('/mnt/media/music'),
		folder('/var/lib/incus/containers/web-other'),
	])
})

test('a guest with only its own data has nothing lent', () => {
	assert.deepEqual(lentAttachments(null), [])
	assert.deepEqual(lentAttachments({kind: 'other'}), [])
	assert.deepEqual(lentAttachments({kind: 'app', appDir: '/var/lib/apps/jellyfin', binds: [], folders: {}, usb: []}), [])
	assert.deepEqual(lentAttachments({kind: 'vm', guestDir: '/var/lib/machines/win', disks: [], usbDevices: [], filesystems: []}), [])
	assert.deepEqual(lentAttachments({kind: 'container', devices: [{name: 'root', type: 'disk', source: '/var/lib/incus/containers/web'}]}), [])
	assert.deepEqual(moveChoices([]), {hasLent: false, choices: []})
	assert.deepEqual(moveChoices(undefined), {hasLent: false, choices: []})
})
