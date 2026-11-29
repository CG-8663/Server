// Read-only look at one file. Text stays in an editor you cannot change. A picture can be
// cropped into the clip book. Anything else shows what we know about the file.
import {useEffect, useRef, useState, type PointerEvent as ReactPointerEvent} from 'react'
import {useQueryClient} from '@tanstack/react-query'

import {query, type FileEntry} from '../api'
import {clipImage, clipText} from '../clips'
import {parseComputerPlace} from '../fleet/filePlaces'
import {Sheet, SheetHeader, bytes, useToast} from '../ui'

const viewUrl = (path: string) => `/api/files/view?path=${encodeURIComponent(path)}`

const IMAGE_EXT = new Set('png jpg jpeg gif webp bmp svg heic heif tif tiff'.split(' '))
const TEXT_EXT = new Set('txt md markdown json jsonc yml yaml log conf cfg ini toml csv tsv xml html htm css js mjs ts tsx jsx py rb go rs sh env'.split(' '))
const TEXT_CAP = 2_000_000

export function readMode(name: string, type: string): 'text' | 'image' | 'meta' {
	const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
	if (type.startsWith('image/') || IMAGE_EXT.has(ext)) return 'image'
	if (type.startsWith('text/') || type.endsWith('+json') || type === 'application/json' || type === 'application/xml' || TEXT_EXT.has(ext)) return 'text'
	return 'meta'
}

function decodeBase64(data: string): Uint8Array {
	const bin = atob(data)
	const bytes = new Uint8Array(bin.length)
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
	return bytes
}

export function FileReadView({f, onClose, onCopyFile}: {f: FileEntry; onClose: () => void; onCopyFile: () => void}) {
	const toast = useToast()
	const qc = useQueryClient()
	const mode = readMode(f.name, f.type || '')
	const [text, setText] = useState('')
	const [imageUrl, setImageUrl] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [loading, setLoading] = useState(mode !== 'meta')
	const [picked, setPicked] = useState('')
	const area = useRef<HTMLTextAreaElement>(null)

	useEffect(() => {
		const computer = parseComputerPlace(f.path)
		const ac = new AbortController()
		let url = ''
		setError(null)
		setPicked('')
		setText('')
		setImageUrl(null)
		if (mode === 'meta') {
			setLoading(false)
			return
		}
		if (!computer && mode === 'text' && (f.size ?? 0) > TEXT_CAP) {
			setError('This file is too large to open here.')
			setLoading(false)
			return
		}
		setLoading(true)
		const finish = (err?: string) => {
			if (ac.signal.aborted) return
			if (err) setError(err)
			setLoading(false)
		}
		const takeBytes = (raw: Uint8Array) => {
			if (mode === 'text') setText(new TextDecoder().decode(raw))
			else {
				const copy = new ArrayBuffer(raw.byteLength)
				new Uint8Array(copy).set(raw)
				url = URL.createObjectURL(new Blob([copy]))
				setImageUrl(url)
			}
			finish()
		}
		if (computer) {
			query<{data?: string}>('swarm.files.read', {id: computer.id, path: computer.rel})
				.then((res) => {
					if (!res.data) throw new Error('That file has nothing to show')
					takeBytes(decodeBase64(res.data))
				})
				.catch((e: Error) => finish(e.message))
		} else if (mode === 'text') {
			fetch(viewUrl(f.path), {credentials: 'same-origin', signal: ac.signal})
				.then((res) => {
					if (!res.ok) throw new Error(res.status === 404 ? 'The file isn’t there any more' : 'Couldn’t open the file')
					return res.arrayBuffer()
				})
				.then((buf) => takeBytes(new Uint8Array(buf)))
				.catch((e: Error) => {
					if (!ac.signal.aborted) finish(e.message)
				})
		} else {
			setImageUrl(viewUrl(f.path))
			finish()
		}
		return () => {
			ac.abort()
			if (url) URL.revokeObjectURL(url)
		}
	}, [f.path, f.size, f.modified, mode])

	const keepText = async (value: string) => {
		try {
			await clipText(value, 'desktop')
			void qc.invalidateQueries({queryKey: ['clips.list']})
			toast('Added to the clip book')
		} catch (e) {
			toast((e as Error).message, true)
		}
	}
	const keepRegion = async (blob: Blob) => {
		try {
			await clipImage(blob)
			void qc.invalidateQueries({queryKey: ['clips.list']})
			toast('Added to the clip book')
		} catch (e) {
			toast((e as Error).message, true)
		}
	}
	const readSelection = () => {
		const el = area.current
		if (!el) return
		setPicked(el.value.slice(el.selectionStart, el.selectionEnd))
	}
	const showMeta = mode === 'meta' || !!error
	return (
		<Sheet open onClose={onClose} label={f.name} tall>
			<SheetHeader title={f.name} subtitle={mode === 'text' ? 'Text' : mode === 'image' ? 'Picture' : 'File'} onClose={onClose} />
			<div className="file-read-actions">
				<button type="button" className="btn" onClick={onCopyFile}>
					Copy
				</button>
				{mode === 'text' && picked.trim() && (
					<button type="button" className="btn" onClick={() => void keepText(picked)}>
						Copy text
					</button>
				)}
			</div>
			{loading && <p className="quiet">Opening…</p>}
			{error && (
				<p className="error" role="alert">
					{error}
				</p>
			)}
			{mode === 'text' && !loading && !error && (
				<textarea ref={area} className="file-read-text" readOnly value={text} aria-label={f.name} onSelect={readSelection} onKeyUp={readSelection} onMouseUp={readSelection} />
			)}
			{mode === 'image' && imageUrl && !error && <ImageRegion src={imageUrl} name={f.name} onCopyRegion={(blob) => void keepRegion(blob)} />}
			{showMeta && (
				<div className="kv glass group" style={{borderRadius: 18}}>
					<div className="row static">
						<span className="k">Size</span>
						<span className="v">{f.size != null ? bytes(f.size) : '–'}</span>
					</div>
					<div className="row static">
						<span className="k">Modified</span>
						<span className="v">{f.modified ? new Date(f.modified).toLocaleString() : '–'}</span>
					</div>
					<div className="row static">
						<span className="k">Kind</span>
						<span className="v">{f.type || 'File'}</span>
					</div>
					<div className="row static">
						<span className="k">Where</span>
						<span className="v">{f.path}</span>
					</div>
				</div>
			)}
		</Sheet>
	)
}

function ImageRegion({src, name, onCopyRegion}: {src: string; name: string; onCopyRegion: (blob: Blob) => void}) {
	const imgRef = useRef<HTMLImageElement>(null)
	const start = useRef<{x: number; y: number} | null>(null)
	const [box, setBox] = useState<{left: number; top: number; width: number; height: number} | null>(null)
	const local = (e: ReactPointerEvent) => {
		const img = imgRef.current
		if (!img) return null
		const rect = img.getBoundingClientRect()
		return {x: Math.min(rect.width, Math.max(0, e.clientX - rect.left)), y: Math.min(rect.height, Math.max(0, e.clientY - rect.top))}
	}
	const onDown = (e: ReactPointerEvent) => {
		const at = local(e)
		if (!at) return
		start.current = at
		setBox({left: at.x, top: at.y, width: 0, height: 0})
		e.currentTarget.setPointerCapture(e.pointerId)
	}
	const onMove = (e: ReactPointerEvent) => {
		const origin = start.current
		const at = local(e)
		if (!origin || !at) return
		setBox({left: Math.min(origin.x, at.x), top: Math.min(origin.y, at.y), width: Math.abs(at.x - origin.x), height: Math.abs(at.y - origin.y)})
	}
	const onUp = () => {
		start.current = null
		setBox((current) => (current && current.width >= 8 && current.height >= 8 ? current : null))
	}
	const copyRegion = () => {
		const img = imgRef.current
		if (!img || !box || !img.naturalWidth || !img.clientWidth) return
		const scaleX = img.naturalWidth / img.clientWidth
		const scaleY = img.naturalHeight / img.clientHeight
		const canvas = document.createElement('canvas')
		canvas.width = Math.max(1, Math.round(box.width * scaleX))
		canvas.height = Math.max(1, Math.round(box.height * scaleY))
		const ctx = canvas.getContext('2d')
		if (!ctx) return
		ctx.drawImage(img, box.left * scaleX, box.top * scaleY, box.width * scaleX, box.height * scaleY, 0, 0, canvas.width, canvas.height)
		canvas.toBlob((blob) => {
			if (blob) onCopyRegion(blob)
		}, 'image/png')
	}
	const ready = !!box && box.width >= 8 && box.height >= 8
	return (
		<div className="file-read-image">
			<img ref={imgRef} src={src} alt={name} draggable={false} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
			{box && <span className="file-read-box" style={{left: box.left, top: box.top, width: box.width, height: box.height}} />}
			{ready && (
				<button type="button" className="btn" onClick={copyRegion}>
					Copy region
				</button>
			)}
		</div>
	)
}
