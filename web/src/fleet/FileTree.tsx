// Folders that open in place, as a tree, the way Favorites and Recent do. One tree per place:
// a folder on this server, a connected computer's home folder, or a virtual machine's (through
// its connector). Each level is listed only when it's opened.
import {useQuery} from '@tanstack/react-query'
import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'

import {query, type FileEntry, type Listing} from '../api'
import {PasteMenu} from '../clips/PasteMenu'
import {Icon, type IconName} from '../icons'
import {bytes, haptic, usePortalRoot} from '../ui'

export type TreeSource = {kind: 'server'} | {kind: 'computer'; id: string}

type Node = {name: string; path: string; dir: boolean; size?: number; entry?: FileEntry}

const join = (rel: string, name: string) => (rel ? `${rel}/${name}` : name)

const PAGE = 1000

function useChildren(source: TreeSource, path: string, limit: number) {
	return useQuery({
		queryKey: source.kind === 'server' ? ['files.list', path, 'name', limit] : ['swarm.files.list', source.id, path, 0],
		queryFn: async (): Promise<{nodes: Node[]; more: boolean; next: number | null}> => {
			if (source.kind === 'server') {
				const listing = await query<Listing>('files.list', {path, sortBy: 'name', sortOrder: 'ascending', limit})
				return {nodes: listing.files.map((f) => ({name: f.name, path: f.path, dir: f.type === 'directory', size: f.size, entry: f})), more: !!listing.hasMore, next: null}
			}
			const listing = await query<{entries: {name: string; size: number; dir: boolean}[]; truncated?: boolean; next?: number}>('swarm.files.list', {id: source.id, path})
			return {
				nodes: listing.entries.map((e) => ({name: e.name, path: join(path, e.name), dir: e.dir, size: e.size})),
				more: !!listing.truncated && typeof listing.next === 'number',
				next: typeof listing.next === 'number' ? listing.next : null,
			}
		},
		staleTime: 10_000,
		placeholderData: (previous) => previous,
	})
}

export type TreeNodeRef = {path: string; name: string; entry?: FileEntry; size?: number}

export type TreeActions = {
	/** Go into a folder in the main view (with uploads, selection and the rest). */
	onOpenFolder: (source: TreeSource, path: string) => void
	/** Open a file. Server files come with their entry. */
	onOpenFile: (source: TreeSource, node: TreeNodeRef) => void
	onCopy?: (source: TreeSource, node: TreeNodeRef) => void
	onCut?: (source: TreeSource, node: TreeNodeRef) => void
	onDelete?: (source: TreeSource, node: TreeNodeRef) => void
	/** Make a folder inside this one. */
	onNewFolder?: (source: TreeSource, node: TreeNodeRef) => void
	onMore?: (source: TreeSource, node: TreeNodeRef) => void
	/** Paste into a folder. Clipboard is offered only when the newest clip is a file or folder. */
	paste?: {
		clipboard: boolean
		onClipboard: (source: TreeSource, path: string) => void
		onClipBook: (source: TreeSource, path: string) => void
	}
}

function fileGlyph(name: string): IconName {
	const ext = name.split('.').pop()?.toLowerCase() ?? ''
	if (['txt', 'md', 'log', 'json'].includes(ext)) return 'file-text'
	if (['csv', 'ods', 'xls', 'xlsx'].includes(ext)) return 'sheet'
	if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic'].includes(ext)) return 'image'
	if (ext === 'pdf') return 'pdf'
	if (['zip', 'gz', 'tgz', '7z', 'rar'].includes(ext)) return 'zip'
	return 'file'
}

function Act({label, title, icon, later, onClick}: {label: string; title: string; icon: IconName; later?: boolean; onClick: () => void}) {
	return (
		<button
			type="button"
			className={`ftree-go${later ? ' later' : ''}`}
			aria-label={label}
			title={title}
			onPointerDown={(e) => e.stopPropagation()}
			onClick={(e) => (e.stopPropagation(), haptic(5), onClick())}
		>
			<Icon name={icon} size={16} />
		</button>
	)
}

/** What's inside `path`, folders first, each folder opening in place. */
export function TreeChildren({source, path, depth, actions}: {source: TreeSource; path: string; depth: number; actions: TreeActions}) {
	const [limit, setLimit] = useState(PAGE)
	const [rest, setRest] = useState<Node[]>([])
	const [cursor, setCursor] = useState<number | null>(null)
	const [paging, setPaging] = useState(false)
	const [pageError, setPageError] = useState<string | null>(null)
	const place = source.kind === 'computer' ? source.id : 'server'
	const children = useChildren(source, path, limit)
	useEffect(() => {
		setRest([])
		setCursor(null)
		setPageError(null)
	}, [path, place])
	if (children.isLoading) return <div className="ftree-note" style={{'--depth': depth} as React.CSSProperties}>Loading…</div>
	if (children.error) return <div className="ftree-note error-text" style={{'--depth': depth} as React.CSSProperties}>{(children.error as Error).message}</div>
	const nodes = [...(children.data?.nodes ?? []), ...rest].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, {numeric: true}))
	const next = rest.length ? cursor : (children.data?.next ?? null)
	const more = source.kind === 'server' ? !!children.data?.more : next != null
	const showMore = async () => {
		if (source.kind === 'server') return setLimit((n) => n + PAGE)
		if (next == null || paging) return
		setPaging(true)
		setPageError(null)
		try {
			const listing = await query<{entries: {name: string; size: number; dir: boolean}[]; truncated?: boolean; next?: number}>('swarm.files.list', {id: source.id, path, offset: next})
			setRest((rows) => [...rows, ...listing.entries.map((e) => ({name: e.name, path: join(path, e.name), dir: e.dir, size: e.size}))])
			setCursor(listing.truncated && typeof listing.next === 'number' ? listing.next : null)
		} catch (error) {
			setPageError((error as Error).message)
		} finally {
			setPaging(false)
		}
	}
	if (!nodes.length && !more) return <div className="ftree-note" style={{'--depth': depth} as React.CSSProperties}>Empty folder</div>
	return (
		<ul className="ftree" role="group">
			{nodes.map((n) =>
				n.dir ? (
					<TreeFolder key={n.path} source={source} path={n.path} name={n.name} depth={depth} entry={n.entry} actions={actions} />
				) : (
					<TreeFile key={n.path} source={source} path={n.path} name={n.name} size={n.size} depth={depth} entry={n.entry} actions={actions} />
				),
			)}
			{pageError && (
				<li>
					<div className="ftree-note error-text" style={{'--depth': depth} as React.CSSProperties}>{pageError}</div>
				</li>
			)}
			{more && (
				<li>
					<button type="button" className="ftree-row ftree-more" style={{'--depth': depth} as React.CSSProperties} disabled={paging} onClick={() => void showMore()}>
						<span className="ftree-chev" />
						{paging ? 'Loading…' : 'Show more'}
					</button>
				</li>
			)}
		</ul>
	)
}

/** One file: icon, name, size, then Copy, Cut, Delete, More, and Open last so the Open buttons line up. */
export function TreeFile({source, path, name, size, depth, entry, actions}: {source: TreeSource; path: string; name: string; size?: number; depth: number; entry?: FileEntry; actions: TreeActions}) {
	const node = {path, name, entry}
	return (
		<li>
			<div className="ftree-row" style={{'--depth': depth} as React.CSSProperties}>
				<span className="ftree-chev" />
				<Icon name={fileGlyph(name)} size={16} />
				<span className="ftree-name">{name}</span>
				{size != null && <span className="ftree-size">{bytes(size)}</span>}
				<span className="ftree-acts">
					{actions.onCopy && <Act label={`Copy ${name}`} title="Copy" icon="copy" onClick={() => actions.onCopy?.(source, node)} />}
					{actions.onCut && <Act label={`Cut ${name}`} title="Cut" icon="cut" later onClick={() => actions.onCut?.(source, node)} />}
					{actions.onDelete && <Act label={`Delete ${name}`} title="Delete" icon="trash" later onClick={() => actions.onDelete?.(source, node)} />}
					{actions.onMore && entry && <Act label={`More for ${name}`} title="More" icon="dots" onClick={() => actions.onMore?.(source, node)} />}
					<Act label={`Open ${name}`} title="Open" icon="open" onClick={() => actions.onOpenFile(source, {...node, size})} />
				</span>
			</div>
		</li>
	)
}

/** One folder: the triangle opens it in place; Open goes into it. New folder and Delete hide on a narrow row and stay in More. */
export function TreeFolder({source, path, name, depth, entry, actions, icon = 'folder', sub, open: startOpen = false}: {source: TreeSource; path: string; name: string; depth: number; entry?: FileEntry; actions: TreeActions; icon?: IconName; sub?: string; open?: boolean}) {
	const [open, setOpen] = useState(startOpen)
	const glyph = open && icon === 'folder' ? 'folder-open' : icon
	const node = {path, name, entry}
	const canMake = !!actions.onNewFolder && (source.kind === 'computer' || !entry || entry.operations.includes('writable'))
	const canTrash = !!actions.onDelete && (source.kind === 'computer' || !!entry?.operations.includes('trash'))
	return (
		<li>
			<div className={`ftree-row ftree-folder${open ? ' open' : ''}`} style={{'--depth': depth} as React.CSSProperties}>
				<button type="button" className="ftree-toggle" aria-expanded={open} onClick={() => (haptic(5), setOpen(!open))}>
					<Icon name="chevron" size={14} className="ftree-chev" />
					<Icon name={glyph} size={16} />
					<span className="ftree-name">{name}</span>
					{sub && <span className="ftree-size">{sub}</span>}
				</button>
				<span className="ftree-acts">
					{actions.onCopy && <Act label={`Copy ${name}`} title="Copy" icon="copy" onClick={() => actions.onCopy?.(source, node)} />}
					{canMake && <Act label={`New folder in ${name}`} title="New folder" icon="folder-plus" later onClick={() => actions.onNewFolder?.(source, node)} />}
					{canTrash && <Act label={`Delete ${name}`} title="Delete" icon="trash" later onClick={() => actions.onDelete?.(source, node)} />}
					{actions.paste && (
						<PasteMenu
							name={name}
							clipboard={actions.paste.clipboard}
							onClipboard={() => actions.paste?.onClipboard(source, path)}
							onClipBook={() => actions.paste?.onClipBook(source, path)}
						/>
					)}
					{entry && actions.onMore ? (
						<Act label={`More for ${name}`} title="More" icon="dots" onClick={() => actions.onMore?.(source, node)} />
					) : (
						(canMake || canTrash) && (
							<FolderOverflow
								name={name}
								onNewFolder={canMake ? () => actions.onNewFolder?.(source, node) : undefined}
								onDelete={canTrash ? () => actions.onDelete?.(source, node) : undefined}
							/>
						)
					)}
					<Act label={`Open ${name}`} title="Open" icon="open" onClick={() => actions.onOpenFolder(source, path)} />
				</span>
			</div>
			{open && <TreeChildren source={source} path={path} depth={depth + 1} actions={actions} />}
		</li>
	)
}

/** The actions a narrow folder row hides, reached from More. */
function FolderOverflow({name, onNewFolder, onDelete}: {name: string; onNewFolder?: () => void; onDelete?: () => void}) {
	const [open, setOpen] = useState(false)
	const btn = useRef<HTMLButtonElement>(null)
	return (
		<>
			<button
				ref={btn}
				type="button"
				className="ftree-go"
				aria-label={`More for ${name}`}
				aria-haspopup="menu"
				aria-expanded={open}
				title="More"
				onPointerDown={(e) => e.stopPropagation()}
				onClick={(e) => {
					e.stopPropagation()
					haptic(5)
					setOpen((v) => !v)
				}}
			>
				<Icon name="dots" size={16} />
			</button>
			{open && (
				<OverflowFly
					button={btn}
					name={name}
					onClose={() => setOpen(false)}
					onNewFolder={
						onNewFolder
							? () => {
									setOpen(false)
									onNewFolder()
								}
							: undefined
					}
					onDelete={
						onDelete
							? () => {
									setOpen(false)
									onDelete()
								}
							: undefined
					}
				/>
			)}
		</>
	)
}

function OverflowFly({
	button,
	name,
	onClose,
	onNewFolder,
	onDelete,
}: {
	button: {current: HTMLButtonElement | null}
	name: string
	onClose: () => void
	onNewFolder?: () => void
	onDelete?: () => void
}) {
	const root = usePortalRoot()
	const ref = useRef<HTMLDivElement>(null)
	const closeRef = useRef(onClose)
	const [pos, setPos] = useState<{top: number; left: number} | null>(null)
	closeRef.current = onClose
	useLayoutEffect(() => {
		const el = ref.current
		const anchor = button.current?.getBoundingClientRect()
		if (!el || !anchor) return
		const width = el.offsetWidth
		const height = el.offsetHeight
		let left = anchor.right - width
		left = Math.max(8, Math.min(left, window.innerWidth - width - 8))
		let top = anchor.bottom + 6
		if (top + height > window.innerHeight - 8) top = Math.max(8, anchor.top - height - 6)
		setPos({top, left})
	}, [button])
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') closeRef.current()
		}
		const onPointer = (event: PointerEvent) => {
			const target = event.target
			if (target instanceof Element && (ref.current?.contains(target) || button.current?.contains(target))) return
			closeRef.current()
		}
		document.addEventListener('keydown', onKey)
		document.addEventListener('pointerdown', onPointer)
		return () => {
			document.removeEventListener('keydown', onKey)
			document.removeEventListener('pointerdown', onPointer)
		}
	}, [button])
	return createPortal(
		<div ref={ref} className="paste-fly" role="menu" aria-label={`More for ${name}`} style={{top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden'}}>
			{onNewFolder && (
				<button type="button" role="menuitem" onClick={onNewFolder}>
					New folder
				</button>
			)}
			{onDelete && (
				<button type="button" role="menuitem" onClick={onDelete}>
					Move to Trash
				</button>
			)}
		</div>,
		root,
	)
}

export type PlaceRow = {key: string; name: string; path: string; icon: IconName}

/** This server's places. A real folder expands in place; Open shows it on its own. */
export function PlaceList({places, actions, plain = false, depth = 0}: {places: PlaceRow[]; actions: TreeActions; plain?: boolean; depth?: number}) {
	return (
		<ul className={plain ? 'ftree' : 'ftree glass ftree-root'} role="group">
			{places.map((p) =>
				p.path.startsWith('::') ? (
					<li key={p.key}>
						<div className="ftree-row ftree-folder" style={{'--depth': depth} as React.CSSProperties}>
							<span className="ftree-chev" />
							<Icon name={p.icon} size={16} />
							<span className="ftree-name">{p.name}</span>
							<span className="ftree-acts">
								<Act label={`Open ${p.name}`} title="Open" icon="open" onClick={() => actions.onOpenFolder({kind: 'server'}, p.path)} />
							</span>
						</div>
					</li>
				) : (
					<TreeFolder key={p.key} source={{kind: 'server'}} path={p.path} name={p.name} depth={depth} actions={actions} icon={p.icon} />
				),
			)}
		</ul>
	)
}

export type FileRoot = {
	key: string
	name: string
	note?: string
	icon: IconName
	ready: boolean
	onOpen: () => void
	startOpen?: boolean
	tree?: {source: TreeSource; path: string}
	places?: PlaceRow[]
}

function RootRow({root, actions}: {root: FileRoot; actions: TreeActions}) {
	const [open, setOpen] = useState(!!root.startOpen)
	if (!root.ready || (!root.tree && !root.places)) {
		return (
			<li>
				<div className="ftree-row ftree-off">
					<span className="ftree-chev" />
					<Icon name={root.icon} size={16} />
					<span className="ftree-name">{root.name}</span>
					{root.note && <span className="ftree-size">{root.note}</span>}
				</div>
			</li>
		)
	}
	return (
		<li>
			<div className={`ftree-row ftree-folder${open ? ' open' : ''}`}>
				<button type="button" className="ftree-toggle" aria-expanded={open} onClick={() => (haptic(5), setOpen(!open))}>
					<Icon name="chevron" size={14} className="ftree-chev" />
					<Icon name={root.icon} size={16} />
					<span className="ftree-name">{root.name}</span>
					{root.note && <span className="ftree-size">{root.note}</span>}
				</button>
				<span className="ftree-acts">
					<Act label={`Open ${root.name}`} title="Open" icon="open" onClick={root.onOpen} />
				</span>
			</div>
			{open && root.places && <PlaceList places={root.places} actions={actions} plain depth={1} />}
			{open && root.tree && <TreeChildren source={root.tree.source} path={root.tree.path} depth={1} actions={actions} />}
		</li>
	)
}

/** One list. The Files home includes every machine. A machine card includes only its own. */
export function FileRoots({roots, actions}: {roots: FileRoot[]; actions: TreeActions}) {
	if (!roots.length) return null
	return (
		<ul className="ftree glass ftree-root" role="tree">
			{roots.map((root) => (
				<RootRow key={root.key} root={root} actions={actions} />
			))}
		</ul>
	)
}

export type TreeMachine = {key: string; name: string; kind: 'computer' | 'vm'; agentId?: string; ready: boolean; note: string}
