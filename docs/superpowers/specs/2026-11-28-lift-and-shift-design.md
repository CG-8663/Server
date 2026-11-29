# Lift and shift: move VMs and system containers between hosts

Date: 2026-11-28  
Revised: 2026-11-29 (against UAT stack `#1171` / `feat/connector-refresh` on `#1170`)  
Status: ready for planning  
Repo: omarchy-server. Implement stacked on **`feat/connector-refresh` (#1171)** once that lands on `feat/fleet-lxc` / `main` (do not re-implement remote parity). Do not bump `package.json` / `OMARCHYD_VERSION` / changelog in these PRs.

## 0. Revision notes (UAT / #1171)

User-acceptance work on joined computers changed the base this feature builds on. The original draft assumed many remote actions were still “not available there yet.” **`#1171` gives joined computers the same container and VM actions as this server**, with files staying on the host that runs the guest.

Relevant facts for move:

| Area | After #1171 |
|------|-------------|
| Remote VM disks / snapshots / hibernate / USB / monitor | Routed through `vm-helper` on that computer |
| Remote VM backup | `vm-backup` / `vm-backup-import` / `vm-backup-list` on the host; live push backup supported |
| Same-host VM clone | `vm-guest-copy` + `adoptOnHost` (always allocates a **new** guest id) |
| Remote LXC | Full power, ports, resources, files, snapshots, backups (`incus export`), clone (`lxc-copy` / `incus copy`) on that host |
| NixOS 9p | Domain XML uses filesystem **`driver type='path'`** (libvirt rejects `virtio-9p`) |
| Connector currency | Joined computers **refresh agent + helpers from this server**; older connectors must update before new verbs exist |
| Name ambiguity | Container actions without `hostId` still **CONFLICT** when the same name exists on more than one computer |
| Pin orphans | Still broken on delete (client-side pins); fix remains a parallel PR |

**Implication:** Offline move should **reuse backup / export / copy primitives** and add **cross-host streaming + same-id adopt**, not invent a second disk pipeline. Live migrate remains new helper work. Same-host `vm-guest-copy` / `lxc-copy` are **not** sufficient for swarm↔swarm by themselves.

## 1. Goal

The owner can move a virtual machine or a system container from one capable host to another (this server or any joined computer that already runs that guest type) when resources allow. **Live** is preferred when helpers can converge memory (and non-shared disk) with a short final pause. **Offline** is always an explicit alternative: stop (or use a consistent export), stream state between hosts via the connector, start on the destination. The inventory row keeps the **same id and name**; only `hostId` and host-local paths change.

## 2. Why

Guests are created on a chosen `hostId` and stay there. After fleet LXC and remote VM parity, owners can run full lifecycles on each host but still cannot **relocate** a guest. Rebalancing load or retiring a computer should be a move—not recreate-from-scratch. Shared storage is not assumed; bytes move through connector streaming (and, where useful, host-local backup folders as the unit of transfer).

## 3. Non-goals (v1)

- Using a **guest VM** as an Incus/libvirt host for further guests (physical swarm computers + this server only; unchanged product rule).
- Cross-type moves (VM ↔ LXC).
- Member-initiated moves (owner-only).
- Bridged networking or changing the guest’s network model as part of move.
- Guaranteeing Live on every pair: qemu:///session + passt + no shared disk may leave Live disabled with a plain reason until helpers grow a real migrate path.
- Replacing `#1171` remote parity work.
- Assistant tools in the first cut.
- Version / What’s New bumps.

## 4. Decisions (locked)

| Topic | Choice |
|--------|--------|
| Mode | Live preferred; Offline always offered; Live disabled with reason when preflight says no |
| Guest types | VMs and LXC; separate PRs; parallel implementation OK |
| Topology | Any capable host pair (server ↔ swarm, swarm ↔ swarm) |
| Identity | Same inventory row (same id/name); only `hostId` / host-local paths change |
| Bytes | Connector streaming between hosts; prefer transferring **backup/export artifacts** produced by existing helpers |
| Preflight | Live: **hard** resource/grant/runtime/helper-freshness gates. Offline: **soft** warnings; owner may continue |
| Stack base | `#1171` connector refresh + remote parity |
| Pin orphan bug | Fix in a **separate parallel PR** |

## 5. Architecture

```
SPA  Move to… (host picker, Live | Offline, preflight, progress)
        │
        ▼
omarchyd  machines.movePreview / machines.move
          containers.movePreview / containers.move
        │
        ├─ this server local virsh / Incus
        └─ connector.call(source|dest, vm-* | lxc-* | file transfer)
              helpers must match this server (#1171 refresh)
```

**Control plane:** this server orchestrates. Disks remain host-local except while streaming.

**Offline engines (preferred implementation shape)**

| | VMs | LXC |
|---|---|---|
| Prepare | Stop if required (or use live `vm-backup` / export policy decided in plan); produce backup/export on **source** host | `incus export` / `lxc-backup` on source |
| Transfer | Stream backup folder (or disk set) source → dest via connector file transfer | Stream export tarball source → dest |
| Adopt | Import on dest **under the same guest id**; redefine domain; restore NixOS share (`vm-write-nixos-config`); `driver type='path'` for 9p | `restore-backup` / import **same name**; re-attach NixOS share; re-apply ports/resources from inventory |
| Commit | Flip `hostId`; delete source guest + leftover backup | Flip routing/`hostId`; delete source instance + leftover export |
| Contrast with clone | `adoptOnHost` / `machines.clone` today allocate a **new** id and stay on one host | `containers.clone` stays on one host and picks a new name |

**Live engines (later PRs in the same series)**

| | VMs | LXC |
|---|---|---|
| Live | New `vm-helper` migrate path: iterative memory (+ disk) converge, short stun, resume on dest | Incus move/migrate when both connector helpers support it |
| Fallback | Same Offline path | Same Offline path |

**Live mechanics (product language):** while running, iteratively copy memory and dirty disk blocks; short pause for the last dirty set; resume on destination. If dirty rate exceeds transfer, Live fails and the owner uses Offline.

## 6. Preflight, move flow, failures

### 6.1 `movePreview`

Inputs: guest identity + destination `hostId` + intended mode.

Checks:
- Destination online; grant (`vms` / `containers`) and runtime ready (libvirt / Incus)
- **Both** source and destination connectors are current enough for the verbs Offline/Live need (reuse `#1171` checksum comparison; plain reason if Update connector is required)
- Estimated bytes; free space on destination
- Live: converge capability + free RAM (**hard**)
- Offline: space/grant warnings (**soft**)
- Container source `hostId` when names collide

### 6.2 `move`

1. Re-run preflight; refuse Live on hard failure; Offline may proceed after soft warnings.
2. Mark guest busy (`moving`).
3. Live or Offline engine as above.
4. Progress: percent + short step text (including “update connector on …” when blocked only in preview—not mid-move).

### 6.3 Commit rule

Flip `hostId` only after destination is defined/imported and verified runnable (or running for Live). Until then inventory points at the source.

### 6.4 Failure / cancel

- Prefer **source still authoritative**; clean destination partials and transfer temps.
- If source removed but dest not verified → error row with recovery copy; do not drop the inventory id.
- Cancel at transfer boundaries; never half-flip `hostId`.

### 6.5 What moves with the guest

- Disks / root filesystem (via backup/export or live converge)
- NixOS config share and cache fragment
- VM layout basenames; 9p share remounted with **`driver type='path'`**
- Port forwards / published ports: re-apply on destination from inventory (UI notes downtime of host ports)
- Guest connector pairing identity unchanged (same machine id); may need reconnect after stun

## 7. APIs and UI

### 7.1 RPCs (owner-only)

- `machines.movePreview` / `machines.move` — `{id, hostId, mode: 'live'|'offline'}`
- `containers.movePreview` / `containers.move` — `{name, hostId?, toHostId, mode}`

`move` is slow; progress via existing busy/job channels.

### 7.2 Helpers

- Prefer extending existing backup/export/import/copy verbs with **cross-host transfer orchestration** in omarchyd.
- Add Live migrate verbs only in Live PRs.
- Do not regress `#1171` remote action parity.

### 7.3 UI

**Move to…** on machine/container detail: host picker (physical hosts + this server, same as create), Live/Offline, preflight reasons (including “Update connector on …”), progress.

## 8. Parallel: pin cleanup PR

On successful `machines.uninstall` / `containers.delete`, remove matching client pins (`web/src/fleet/pins`). Separate PR.

## 9. Testing

- Unit: hard/soft preflight; connector freshness gate; same-id commit; cancel leaves source authoritative; ambiguous container `hostId`.
- Mocked two-host connector: Offline backup/export → stream → import → source delete.
- Regression: remote clone/backup/snapshot from `#1171` still pass.
- Live: helper tests + LAN manual; CI may lack two hypervisors.
- 9p define still emits `driver type='path'`.

## 10. Suggested PR split

1. Pin cleanup (parallel; can land on `main` / fleet tip independently)  
2. Shared Move UX + preview types (stacked on `#1171`)  
3. VM Offline move (reuse backup/import + cross-host stream + same-id adopt)  
4. LXC Offline move (reuse export/restore + cross-host stream + same name)  
5. VM Live  
6. LXC Live  

## 11. Open implementation notes

- Whether Offline VM prefers stopped backup vs live `domainbackup` then stop for cutover.
- Exact connector file-transfer API for multi-file backup directories (may need a small helper “send tree” on top of existing transfer).
- Whether Live memory stream needs a dedicated channel vs general transfer.
- Incus version floors on Omarchy for any Live move verb.
