import type { LineupEntry } from '@/lib/event-extras'

// HX-20: line-up, in the organiser's own order. Plain text only.
export default function EventLineup({ lineup, headingClass }: { lineup: LineupEntry[]; headingClass: string }) {
    return (
        <section className="mb-8">
            <h2 className={headingClass}>LINE-UP</h2>
            <ul className="bg-card rounded-2xl border border-border shadow-soft divide-y divide-border">
                {lineup.map((l, i) => (
                    <li key={i} className="flex items-start gap-3 px-4 py-3">
                        {l.time && (
                            <span className="shrink-0 min-w-[3.5rem] text-xs font-semibold text-accent pt-0.5">{l.time}</span>
                        )}
                        <div className="min-w-0">
                            <p className="text-sm font-semibold break-words">{l.name}</p>
                            {l.note && <p className="text-xs text-muted break-words">{l.note}</p>}
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    )
}
