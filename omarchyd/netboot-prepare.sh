#!/bin/sh
# My Own Data Center: get this machine ready to start over the network.
set -u
fail() { printf 'modc-error %s\n' "$1"; exit 3; }
[ "$(id -u)" = 0 ] || fail root
[ -r /etc/os-release ] && . /etc/os-release
case " ${ID:-} ${ID_LIKE:-} " in *" debian "*|*" ubuntu "*) ;; *) fail "unsupported ${ID:-unknown}" ;; esac
command -v update-initramfs >/dev/null 2>&1 || fail initramfs-tools

need=""
for p in nbd-client cloud-guest-utils; do
	dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || need="$need $p"
done
if [ -n "$need" ]; then
	export DEBIAN_FRONTEND=noninteractive
	apt-get update -qq >/dev/null 2>&1 || fail apt-update
	# shellcheck disable=SC2086
	apt-get install -y -qq $need >/dev/null 2>&1 || fail apt-install
fi

mkdir -p /usr/local/lib/modc-netboot /var/lib/modc-netboot

# ---- initramfs: the installer (after nbd has connected the image as /dev/nbd0) ----
cat > /etc/initramfs-tools/scripts/local-top/modc-netboot <<'MODC_EOF'
#!/bin/sh
# My Own Data Center: install this image onto a disk of this computer (modc.mode=install).
PREREQ="nbd"
prereqs() { echo "$PREREQ"; }
case "$1" in prereqs) prereqs; exit 0 ;; esac
mode=""; label="this image"
for x in $(cat /proc/cmdline); do
	case "$x" in
		modc.mode=*) mode="${x#modc.mode=}" ;;
		modc.label=*) label="$(echo "${x#modc.label=}" | tr '_' ' ')" ;;
	esac
done
[ "$mode" = install ] || exit 0
. /scripts/functions
PATH="/usr/libexec/modc-netboot:$PATH"
src=/dev/nbd0
stop() {
	echo
	echo "$1"
	echo "Restarting in 30 seconds."
	sleep 30
	reboot -f
}
[ -b "$src" ] || stop "Couldn't reach the image on the server."
need=$(blockdev --getsize64 "$src" 2>/dev/null)
[ -n "$need" ] && [ "$need" -gt 0 ] 2>/dev/null || stop "Couldn't read the image on the server."
gb() { echo $(( $1 / 1000000000 )); }
while :; do
	echo
	echo "=============================================================="
	echo " My Own Data Center: install $label on this computer"
	echo " This erases the whole disk you choose. Image size: $(gb "$need") GB"
	echo "=============================================================="
	found=""
	for d in /sys/block/*; do
		n="${d##*/}"
		case "$n" in nbd*|loop*|ram*|zram*|sr*|dm-*|md*|fd*|mtdblock*) continue ;; esac
		[ -r "$d/size" ] || continue
		bytes=$(( $(cat "$d/size") * 512 ))
		[ "$bytes" -gt 0 ] || continue
		model="$(cat "$d/device/model" 2>/dev/null | tr -s ' ')"
		extra=""
		[ "$(cat "$d/removable" 2>/dev/null)" = 1 ] && extra=" (removable)"
		[ "$bytes" -lt "$need" ] && extra="$extra (too small)"
		printf '  %-10s %6s GB  %s%s\n' "$n" "$(gb "$bytes")" "$model" "$extra"
		found="$found $n"
	done
	[ -n "$found" ] || stop "No disks found on this computer."
	echo
	printf 'Type the disk name to install on, or press Enter to cancel: '
	read -r disk
	[ -n "$disk" ] || stop "Cancelled. Nothing was changed."
	case " $found " in *" $disk "*) ;; *) echo "There's no disk called $disk."; continue ;; esac
	bytes=$(( $(cat "/sys/block/$disk/size") * 512 ))
	if [ "$bytes" -lt "$need" ]; then echo "$disk is smaller than the image."; continue; fi
	printf 'Everything on %s (%s GB) will be erased. Type ERASE to continue: ' "$disk" "$(gb "$bytes")"
	read -r ok
	[ "$ok" = ERASE ] && break
	echo "Not erased."
done
echo
echo "Copying $label to $disk..."
chunks=$(( need / 1073741824 + 1 ))
i=0
while [ "$i" -lt "$chunks" ]; do
	if ! err=$(dd if="$src" of="/dev/$disk" bs=4M count=256 skip=$((i * 256)) seek=$((i * 256)) conv=notrunc 2>&1); then
		stop "Copying failed at $i GB ($(echo "$err" | head -n1)). The disk may be unusable until you install again."
	fi
	i=$((i + 1))
	printf '\r  %d%% (%d of %d GB)' $((i * 100 / chunks)) "$i" "$chunks"
done
# The old partition table's backup copy sits at the end of the disk: clear it so nothing reads it.
sectors=$(cat "/sys/block/$disk/size")
dd if=/dev/zero of="/dev/$disk" bs=512 seek=$((sectors - 2048)) count=2048 conv=notrunc 2>/dev/null
sync
echo
nbd-client -d "$src" >/dev/null 2>&1
blockdev --rereadpt "/dev/$disk" 2>/dev/null
wait_for_udev 10
echo "Installed. Starting it for the first time..."
exit 0
MODC_EOF

# ---- initramfs: a started copy gets its own identity (once per copy) ----
cat > /etc/initramfs-tools/scripts/local-bottom/modc-netboot <<'MODC_EOF'
#!/bin/sh
# My Own Data Center: give this copy its own machine id, SSH keys and name.
PREREQ=""
prereqs() { echo "$PREREQ"; }
case "$1" in prereqs) prereqs; exit 0 ;; esac
mode=""; name=""; id=""
for x in $(cat /proc/cmdline); do
	case "$x" in
		modc.mode=*) mode="${x#modc.mode=}" ;;
		modc.name=*) name="${x#modc.name=}" ;;
		modc.id=*) id="${x#modc.id=}" ;;
	esac
done
[ -n "$mode" ] && [ -n "$id" ] || exit 0
PATH="/usr/libexec/modc-netboot:$PATH"
r="${rootmnt:-/root}"
[ "$(cat "$r/var/lib/modc-netboot/identity" 2>/dev/null)" = "$id" ] && exit 0
mount -o remount,rw "$r" 2>/dev/null || exit 0
new=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
[ ${#new} -eq 32 ] && printf '%s\n' "$new" > "$r/etc/machine-id"
[ -f "$r/var/lib/dbus/machine-id" ] && [ ! -L "$r/var/lib/dbus/machine-id" ] && printf '%s\n' "$new" > "$r/var/lib/dbus/machine-id"
rm -f "$r"/etc/ssh/ssh_host_*
if [ -n "$name" ]; then
	printf '%s\n' "$name" > "$r/etc/hostname"
	if grep -q '^127\.0\.1\.1[[:space:]]' "$r/etc/hosts" 2>/dev/null; then
		sed -i "s/^127\.0\.1\.1[[:space:]].*/127.0.1.1 $name/" "$r/etc/hosts"
	else
		printf '127.0.1.1\t%s\n' "$name" >> "$r/etc/hosts"
	fi
fi
mkdir -p "$r/var/lib/modc-netboot"
[ "$mode" = install ] && : > "$r/var/lib/modc-netboot/grow"
printf '%s\n' "$id" > "$r/var/lib/modc-netboot/identity"
sync
mount -o remount,ro "$r" 2>/dev/null
exit 0
MODC_EOF

# ---- initramfs: the tools those two use ----
cat > /etc/initramfs-tools/hooks/modc-netboot <<'MODC_EOF'
#!/bin/sh
PREREQ=""
prereqs() { echo "$PREREQ"; }
case "$1" in prereqs) prereqs; exit 0 ;; esac
. /usr/share/initramfs-tools/hook-functions
# Their own copies, in their own folder: the initramfs's busybox and klibc versions lack options.
for t in dd blockdev od tr head sed grep sync; do
	p=$(command -v "$t" 2>/dev/null) && [ -x "$p" ] && copy_exec "$p" "/usr/libexec/modc-netboot/$t"
done
exit 0
MODC_EOF
chmod 755 /etc/initramfs-tools/scripts/local-top/modc-netboot /etc/initramfs-tools/scripts/local-bottom/modc-netboot /etc/initramfs-tools/hooks/modc-netboot

# ---- after start-up: SSH host keys when missing, and growing to fill a bigger disk ----
cat > /usr/local/lib/modc-netboot/grow <<'MODC_EOF'
#!/bin/sh
# My Own Data Center: grow the system partition and file system to fill the disk, once.
set -u
root=$(findmnt -no SOURCE /)
part="$root"
lvm=0
if [ "$(lsblk -no TYPE "$root" 2>/dev/null | head -n1)" = lvm ]; then
	lvm=1
	part=$(lsblk -no PKNAME -p "$root" 2>/dev/null | head -n1)
	part=$(pvs --noheadings -o pv_name 2>/dev/null | awk 'NR==1 {print $1}')
fi
base=$(basename "$part")
disk=$(lsblk -no PKNAME -p "$part" 2>/dev/null | head -n1)
num=$(cat "/sys/class/block/$base/partition" 2>/dev/null)
if [ -n "$disk" ] && [ -n "$num" ]; then
	growpart "$disk" "$num" || true
	if [ "$lvm" = 1 ]; then
		pvresize "$part" || true
		lvextend -r -l +100%FREE "$root" || true
	else
		case "$(findmnt -no FSTYPE /)" in
			ext2|ext3|ext4) resize2fs "$root" || true ;;
			xfs) xfs_growfs / || true ;;
			btrfs) btrfs filesystem resize max / || true ;;
		esac
	fi
fi
rm -f /var/lib/modc-netboot/grow
MODC_EOF
chmod 755 /usr/local/lib/modc-netboot/grow
cat > /etc/systemd/system/modc-netboot-grow.service <<'MODC_EOF'
[Unit]
Description=Grow the system disk to fill this computer's disk (My Own Data Center)
ConditionPathExists=/var/lib/modc-netboot/grow
After=local-fs.target

[Service]
Type=oneshot
ExecStart=/usr/local/lib/modc-netboot/grow

[Install]
WantedBy=multi-user.target
MODC_EOF
cat > /etc/systemd/system/modc-netboot-sshkeys.service <<'MODC_EOF'
[Unit]
Description=Create this computer's SSH host keys (My Own Data Center)
ConditionPathExists=/usr/bin/ssh-keygen
ConditionPathExists=!/etc/ssh/ssh_host_ed25519_key
Before=ssh.service sshd.service

[Service]
Type=oneshot
ExecStart=/usr/bin/ssh-keygen -A

[Install]
WantedBy=multi-user.target
MODC_EOF
systemctl enable modc-netboot-grow.service modc-netboot-sshkeys.service >/dev/null 2>&1 || {
	mkdir -p /etc/systemd/system/multi-user.target.wants
	ln -sf /etc/systemd/system/modc-netboot-grow.service /etc/systemd/system/multi-user.target.wants/
	ln -sf /etc/systemd/system/modc-netboot-sshkeys.service /etc/systemd/system/multi-user.target.wants/
}

# ---- a copied disk has no boot entry on its new computer: add the fallback UEFI loader ----
efi=/boot/efi/EFI
if [ -d "$efi" ] && [ ! -e "$efi/BOOT/BOOTX64.EFI" ]; then
	for shim in "$efi"/*/shimx64.efi; do
		[ -f "$shim" ] || continue
		mkdir -p "$efi/BOOT"
		cp "$shim" "$efi/BOOT/BOOTX64.EFI"
		[ -f "${shim%/*}/fbx64.efi" ] && cp "${shim%/*}/fbx64.efi" "$efi/BOOT/fbx64.efi"
		[ -f "${shim%/*}/mmx64.efi" ] && cp "${shim%/*}/mmx64.efi" "$efi/BOOT/mmx64.efi"
		break
	done
fi

update-initramfs -u -k all >/dev/null 2>&1 || fail update-initramfs

kernel=$(readlink -f /boot/vmlinuz 2>/dev/null)
[ -f "$kernel" ] || kernel=$(ls /boot/vmlinuz-* 2>/dev/null | sort -V | tail -n1)
[ -f "$kernel" ] || fail no-kernel
version="${kernel##*/vmlinuz-}"
initrd="/boot/initrd.img-$version"
[ -f "$initrd" ] || fail no-initrd
root=$(awk '$1 !~ /^#/ && $2 == "/" {print $1; exit}' /etc/fstab)
[ -n "$root" ] || fail no-root
extra=""
if [ -r /etc/default/grub ]; then
	extra=$(sh -c '. /etc/default/grub >/dev/null 2>&1; printf "%s" "${GRUB_CMDLINE_LINUX:-}"')
fi
printf 'modc-os %s\n' "${PRETTY_NAME:-${ID:-Linux}}"
printf 'modc-kernel %s\n' "$kernel"
printf 'modc-initrd %s\n' "$initrd"
printf 'modc-root %s\n' "$root"
printf 'modc-args %s\n' "$extra"
printf 'modc-ok\n'
