# Lift and shift: move VMs and system containers between hosts

Date: 2026-11-28  
Status: ready for planning  
Repo: omarchy-server. Implement on `feat/lift-and-shift` (or stacked feature branches per PR below). Do not bump `package.json` / `OMARCHYD_VERSION` / changelog in these PRs; leave that to the maintainer.

## 1. Goal

The owner can move a virtual machine or a system container from one capable host to another (this server or any joined computer that already runs that guest type) when resources allow. **Live** is preferred when helpers can converge memory (and non-shared disk) with a short final pause. **Offline** is always an explicit alternative: stop, stream state over the existing connector file-transfer path, start on the destination. The inventory row keeps the **same id and name**; only `hostId` and host-local paths change.

## 2. Why

Guests are created on a chosen `hostId` and stay there. Fleet already hosts VMs and LXC on joined computers, but there is no relocate path. Owners who rebalance load, free a machine, or bring a new computer online need a product move—not recreate-from-scratch. Shared storage is not assumed; bytes move through the connector stream the product already uses for files.

## 3. Non-goals (v1)

- Using a **guest VM** as an Incus/libvirt host for further guests (physical swarm computers + this server only).
- Cross-type moves (VM ↔ LXC).
- Member-initiated moves (owner-only, same as other host mutations).
- Bridged networking or changing the guest’s network model as part of move.
- Guaranteeing Live on every pair: qemu:///session + passt + no shared disk may leave Live disabled with a plain reason until helpers grow a real migrate path.
- Assistant tools in the first cut.
- Version / What’s New bumps.

## 4. Decisions (locked)

| Topic | Choice |
|--------|--------|
| Mode | Live preferred; Offline always offered; Live disabled with reason when preflight says no |
| Guest types | VMs and LXC; separate PRs; parallel implementation OK |
| Topology | Any capable host pair (server ↔ swarm, swarm ↔ swarm) |
| Identity | Same inventory row (same id/name); only `hostId` / host-local paths change |
| Bytes | Connector streaming; no shared filesystem required |
| Preflight | Live: **hard** resource/grant/runtime gates. Offline: **soft** warnings; owner may continue |
| Pin orphan bug | Fix in a **separate parallel PR** (pins are client-side today) |

## 5. Architecture

```
SPA  Move to… (host picker, Live | Offline, preflight, progress)
        │
        ▼
omarchyd  machines.movePreview / machines.move
          containers.movePreview / containers.move
        │
        ├─ local helpers (this server)
        └─ connector.call(source|dest, vm-* | lxc-* | file transfer)
```

**Control plane:** this server orchestrates. It is not the long-term home of disks unless it is source or destination.

**Two engines, one UX contract**

| | VMs | LXC |
|---|---|---|
| Live | Session-libvirt migrate when both ends can converge memory (+ disk over stream) | Incus move/migrate when both ends support it |
| Offline | Stop → stream qcow/seed + NixOS share → define/start on dest → undefine/cleanup source → flip `hostId` | Stop → export/stream rootfs + share → import/launch on dest → delete source → update routing |
| Preflight | Live hard; Offline soft | Same |

**Live mechanics (product language):** while the guest runs, iteratively copy memory and dirty disk blocks; then a **short pause** to send the last dirty set and resume on the destination. If dirty rate exceeds transfer rate, Live fails preflight or mid-move and the owner uses Offline. Offline copies disks only (no memory).

## 6. Preflight, move flow, failures

### 6.1 `movePreview` (no side effects beyond probes)

Inputs: guest identity + destination `hostId` + intended mode.

Returns:
- Destination online; correct grant (`vms` / `containers`) and runtime ready
- Estimated bytes; free space on destination
- Live: whether helpers can attempt converge; required free RAM (**hard** if insufficient)
- Offline: space/grant warnings only (**soft**)
- Plain reasons when Live is disabled

### 6.2 `move`

Modes: `live` | `offline`.

1. Re-run preflight; refuse Live on hard failure; Offline may proceed after soft warnings.
2. Mark guest busy (`moving`).
3. **Live:** iterative transfer → short stun → resume on dest → verify → tear down source → commit `hostId`.
4. **Offline:** stop if needed → stream disks/config/NixOS share via connector transfer → define/import + start on dest → verify → remove source artifacts → commit `hostId`.
5. Progress: percent + short step text.

### 6.3 Commit rule

Flip `hostId` only after the destination is defined and verified runnable (or running, for Live). Until then inventory still points at the source.

### 6.4 Failure / cancel

- Prefer **source still authoritative**: clean destination partials; guest remains on source.
- If source was removed but dest not verified → error state with recovery copy; do not drop the row.
- Cancel at transfer boundaries; never half-flip `hostId`.

### 6.5 What moves with the guest

- Disks / root filesystem
- NixOS config share and cache fragment (when present)
- VM layout basenames re-resolved on the destination
- Port forwards stay in inventory; UI notes if live forwards must be re-applied on the new host
- Guest connector identity unchanged (same machine id)

## 7. APIs and UI

### 7.1 RPCs (owner-only)

- `machines.movePreview` / `machines.move` — `{id, hostId, mode: 'live'|'offline'}`
- `containers.movePreview` / `containers.move` — `{name, hostId?, toHostId, mode}`  
  (`hostId` disambiguates source when the same name exists on more than one computer)

`move` is a slow mutation (long timeout); progress uses existing busy/job channels.

### 7.2 Helpers

Extend `vm-helper` / `lxc-helper` with migrate/export/import verbs as each engine needs. Offline may ship before Live in the same series if session-libvirt Live is not ready. Offline bytes use the existing connector file-transfer path (server-orchestrated source → dest).

### 7.3 UI

Machine / container detail: **Move to…** sheet — host picker (same physical-host rules as create), Live/Offline, preflight text, progress.

## 8. Parallel: pin cleanup PR

Pins live in the browser (`web/src/fleet/pins`). When `machines.uninstall` or `containers.delete` succeeds, remove matching pins so Home does not keep broken tiles. Separate PR; not a dependency of move.

## 9. Testing

- Unit: hard vs soft preflight; `hostId` commit only after verify; cancel/failure leaves source authoritative; ambiguous container names require source `hostId`.
- Mocked connector: Offline stream + redefine/import.
- Live: helper unit tests; LAN manual documented (CI may lack two full nodes).

## 10. Suggested PR split

1. Pin cleanup (parallel)  
2. Shared Move UX + preview types  
3. VM Offline move  
4. LXC Offline move  
5. VM Live (when helpers allow)  
6. LXC Live (when helpers allow)

## 11. Open implementation notes (not product undecided)

- Exact libvirt session migrate flags and whether a dedicated migrate channel is needed beyond general file transfer for the Live memory stream.
- Incus verb choice (`move` vs export/import) per version on Omarchy hosts.
- How aggressively Offline soft-warns when destination free space is below estimate + margin.
