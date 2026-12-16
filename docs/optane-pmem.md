# Intel Optane persistent memory support

My Own Data Center now recognises Intel Optane persistent memory (PMem) and Intel Optane SSDs automatically. A PMem module appears in Settings - Storage as a normal drive with its real name, serial and health, ready to format, mount or pool like any other disk.

## What you see

An Intel Optane PMem 200 series module (256 GB, id `8089-a2-2214-00005529`) is reported as:

```
name   pmem0
model  Intel Optane DC persistent memory 200 Series
serial 8089-a2-2214-00005529
kind   pmem
health ok, 41 C, 100% spares
```

Without ndctl (or on a machine where the module id cannot be read), the same drive still appears, as `Intel Optane persistent memory`. Intel Optane SSDs get their product name too: a model string `INTEL SSDPE21K375GA` shows as `Intel Optane SSD DC P4800X`.

## How recognition works

- `lsblk` reports a PMem namespace as a plain `pmemN` disk with no model or serial, so it used to look like an unnamed SSD.
- The server asks the root helper for `ndctl list -DRNH` (modules, regions, namespaces, health). The helper is the only part that runs as root, and it takes no arguments.
- Each `/dev/pmemN` is mapped to its region and then to its module. The module id `8089-a2-...` is the Intel Optane PMem 200 series; other `8089-...` ids are earlier Optane PMem. Unreadable ids keep the generic name.
- Health comes from the module itself (`ndctl -H`): health state, media temperature, spares and life used.
- `Storage.tsx` shows a new drive kind `pmem` ("Optane PMem") with a 85 C hot threshold (the module throttles at 82 C media temperature).
- Formatting and mounting work as usual. ext4 and XFS filesystems on a pmem drive are mounted with the `dax` option, so reads and writes go straight to the media, no page cache.
- `install.sh` now installs `ndctl` with the other storage tools.
- The desktop connector's root helper (`connector/helper.py`) has the same support.

Optane SSD model strings are mapped with a small table (`SSDPE21K` = P4800X, `SSDPF21Q` = P5800X, `SSDPED1D` = 900P, `SSDPE21D` = 905P); every other model string is left alone.

## Verification

Unit tests cover the whole path, including a fixture captured from a real four-module Optane PMem 200 system (`test/fixtures/pmem-200.json`): the 200 series label, the generic fallback without ndctl, health mapping, formatting, and the dax mount option.

It was also run for real on a Proxmox host with four 256 GB Optane PMem 200 modules (Ice Lake Xeon Gold 5318Y, DDR4-3200): MODC 0.9.147 ran in a VM whose `/dev/pmem0` was a 128 GiB device backed by one of the modules, and reported it correctly over `storage.disks`:

```json
{
  "path": "/dev/pmem0",
  "name": "pmem0",
  "model": "Intel Optane persistent memory",
  "size": 137438953472,
  "kind": "pmem",
  "role": "blank"
}
```

Formatting it through `storage.format`, mounting through `storage.mount` (which added `dax=always`), and unmounting through `storage.unmount` all worked.

## Measured performance

fio 3.39, libaio, O_DIRECT, 15 s runs. `host` is the Proxmox host itself on the fsdax namespace (dax=always). `VM pmem` is the 128 GiB device inside the MODC test VM, backed by the same module. `VM SSD` is the VM's ordinary virtio system disk. Random reads were measured against written data (populate first), not sparse zeros.

| Test | Host PMem | VM pmem (raw) | VM pmem (ext4 + dax) | VM virtio SSD |
| --- | --- | --- | --- | --- |
| Sequential read 1M | 4.83 GB/s | 3.75 GB/s | 8.98 GB/s | 0.53 GB/s |
| Sequential write 1M | 0.90 GB/s | 1.73 GB/s | 0.78 GB/s | 0.47 GB/s |
| Random read 4K, qd1 | 1.13M IOPS, 3.3 us | 1.11M IOPS, 3.3 us | 0.92M IOPS, 4.0 us | 23K IOPS, 172 us |
| Random write 4K, qd1 | 0.56M IOPS, 6.9 us | 0.77M IOPS, 4.9 us | 27K IOPS, 147 us | 34K IOPS, 119 us |

Notes: the ext4 sequential read of a fresh file (8.98 GB/s) reads unwritten regions at memory speed; after writing the data first it is 3.75 GB/s, matching the media. The ext4 random write number is first-write cost (extent allocation and journal on a fresh file); it is not a steady-state number. The 1.13M IOPS random reads are the real byte-addressable Optane behaviour: 4K in about 3 us, roughly 50x the SSD's latency.

## Specs: Intel Optane PMem 200 series

- 128, 256 and 512 GB modules in a standard DDR4 slot (DDR-T interface, 3D XPoint media).
- Runs beside ordinary DDR4 in the same memory channels; up to 6 TB of total memory per socket on 3rd gen Xeon Scalable.
- Byte-addressable, power-fail safe, in-place writes with no write amplification.
- Average bandwidth about 25-32% above the previous (100 series) generation; 12-15 W per module.
- 5 year warranty, annualised failure rate at or below 0.44% (Intel product brief).

Sources: [Intel Optane PMem 200 series product brief](https://www.intel.com/content/www/us/en/products/details/memory-storage/optane-dc-persistent-memory.html), [Intel Optane PMem DSM interface specification](https://pmem.io/documents/IntelOptanePMem_DSM_Interface-V3.0.pdf), [HPE Optane PMem 200 series user guide](https://support.hpe.com/hpesc/public/docDisplay?docId=a00113042en_us).

## Why it matters for a home server

- One 256 GB module is more fast storage than most homelab SSDs, at byte-addressable latency, in a memory slot that is otherwise free on a used Xeon platform.
- Latency: about 3 us random reads against 170 us for a SATA-class SSD in the same box, and 1M+ IOPS without tuning.
- Endurance: PMem is rated for continuous full-capacity writes; no flash wear curve to watch.
- MODC turns it into something usable from the browser: it is listed with its health, formats, mounts with DAX, and joins Btrfs or ZFS pools like any other drive.

## Try it

1. Boot a machine with Optane PMem in App Direct mode (a module or an interleaved set with a namespace; `ndctl list` shows it).
2. Run the MODC installer once more (it adds `ndctl`).
3. Open Settings - Storage: the module is there as `Optane PMem` with its model, serial, size and health.
