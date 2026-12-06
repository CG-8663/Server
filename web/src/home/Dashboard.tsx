import {useState, type CSSProperties, type ReactNode} from 'react'

import {useStatView} from '../fleet/StatRegion'
import {Icon} from '../icons'
import {Sheet, SheetHeader, Switch} from '../ui'
import {DASHBOARD_WIDGETS, dashboardShown, toggleDashboardWidget, type DashboardWidgetId} from './widgets'

/** Four slots, in order. A slot with nothing to show is left out. Pins stay last. */
export function Dashboard({
	performance,
	activity,
	places,
	pins,
	readings,
	children,
}: {
	performance?: ReactNode
	activity?: ReactNode
	places?: ReactNode
	pins?: ReactNode
	readings?: Partial<Record<DashboardWidgetId, string | null>>
	children?: ReactNode
}) {
	const {dashboardWidgets, setDashboardWidgets} = useStatView()
	const [open, setOpen] = useState(false)
	const allOff = DASHBOARD_WIDGETS.every((w) => !dashboardShown(w.id, dashboardWidgets ?? null))
	const blank = allOff || (performance == null && activity == null && places == null)
	return (
		<div className="home-dashboard">
			<div className="section-head" style={{justifyContent: 'flex-end', marginTop: 0}}>
				<button type="button" className="icon-btn" aria-label="Choose what Home shows" onClick={() => setOpen(true)}>
					<Icon name="pencil" size={16} />
				</button>
			</div>
			{blank ? (
				<>
					<div className="glass empty">
						<b>Nothing shown</b>
					</div>
					{children}
				</>
			) : (
				<>
					{performance != null && (
						<section>
							<div className="section-head">
								<h2>Performance</h2>
							</div>
							{performance}
						</section>
					)}
					{activity != null && (
						<section>
							<div className="section-head">
								<h2>Activity</h2>
							</div>
							{activity}
						</section>
					)}
					{places != null && (
						<section>
							<div className="section-head">
								<h2>Places</h2>
							</div>
							{places}
						</section>
					)}
				</>
			)}
			<section aria-label="Pins">{pins}</section>
			{open && (
				<Sheet open onClose={() => setOpen(false)} label="Dashboard">
					<SheetHeader title="Dashboard" onClose={() => setOpen(false)} />
					<div className="glass group" style={{marginTop: 12, '--inset': '16px'} as CSSProperties}>
						{DASHBOARD_WIDGETS.map((w) => {
							const reading = readings?.[w.id]
							return (
								<div className="row static" key={w.id}>
									<span className="main">
										<b>{w.name}</b>
										{reading ? <span>{reading}</span> : null}
									</span>
									<Switch on={dashboardShown(w.id, dashboardWidgets ?? null)} label={w.name} onChange={(on) => setDashboardWidgets(toggleDashboardWidget(dashboardWidgets ?? null, w.id, on))} />
								</div>
							)
						})}
					</div>
				</Sheet>
			)}
		</div>
	)
}
