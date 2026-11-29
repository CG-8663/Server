import {useEffect, useRef, useState} from 'react'

import {NAME_CAP, extraActionCount} from './rowFit'

// Measures the row and the name. A short name leaves room for more icons. A long name stops at NAME_CAP.
export function useExtraActions(reserved: number) {
	const rowRef = useRef<HTMLDivElement>(null)
	const nameRef = useRef<HTMLElement>(null)
	const [extra, setExtra] = useState(0)
	useEffect(() => {
		const row = rowRef.current
		if (!row) return
		const measure = () => {
			const name = nameRef.current
			const rowBox = row.getBoundingClientRect()
			const nameBox = name?.getBoundingClientRect()
			const leading = nameBox ? nameBox.left - rowBox.left : 0
			const nameWidth = name ? name.scrollWidth : NAME_CAP
			const sizeEl = row.querySelector('.ftree-size')
			const sizeW = sizeEl ? sizeEl.getBoundingClientRect().width + 8 : 0
			setExtra(extraActionCount(rowBox.width - sizeW - 8, nameWidth, leading, reserved))
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(row)
		return () => observer.disconnect()
	}, [reserved])
	return {rowRef, nameRef, extra}
}
