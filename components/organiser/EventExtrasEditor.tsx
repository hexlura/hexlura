'use client'

import { MAX_FAQS, MAX_LINEUP, FAQ_Q_MAX, FAQ_A_MAX, LINEUP_NAME_MAX, LINEUP_NOTE_MAX, type EventFaq, type LineupEntry } from '@/lib/event-extras'

interface Props {
    faqs: EventFaq[]
    setFaqs: (f: EventFaq[]) => void
    lineup: LineupEntry[]
    setLineup: (l: LineupEntry[]) => void
    inputClass: string
    labelClass: string
}

// HX-20: organiser adds line-up and FAQs in the event form. Both optional; empty sections
// don't show on the event page.
export function EventExtrasEditor({ faqs, setFaqs, lineup, setLineup, inputClass, labelClass }: Props) {
    const smallBtn = 'text-xs font-semibold text-accent hover:underline disabled:opacity-40'
    const removeBtn = 'text-xs text-muted hover:text-warm-red shrink-0'

    function moveLineup(i: number, dir: -1 | 1) {
        const j = i + dir
        if (j < 0 || j >= lineup.length) return
        const next = [...lineup]
        ;[next[i], next[j]] = [next[j], next[i]]
        setLineup(next)
    }

    return (
        <div className="space-y-6">
            <div>
                <label className={labelClass}>Line-up <span className="font-normal">(optional)</span></label>
                <div className="space-y-2">
                    {lineup.map((l, i) => (
                        <div key={i} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                            <input
                                value={l.time}
                                onChange={e => setLineup(lineup.map((x, k) => k === i ? { ...x, time: e.target.value.slice(0, 20) } : x))}
                                placeholder="22:00"
                                aria-label="Time"
                                className={`${inputClass} sm:w-24`}
                            />
                            <input
                                value={l.name}
                                onChange={e => setLineup(lineup.map((x, k) => k === i ? { ...x, name: e.target.value.slice(0, LINEUP_NAME_MAX) } : x))}
                                placeholder="Artist or DJ name"
                                aria-label="Artist or DJ name"
                                className={inputClass}
                            />
                            <input
                                value={l.note}
                                onChange={e => setLineup(lineup.map((x, k) => k === i ? { ...x, note: e.target.value.slice(0, LINEUP_NOTE_MAX) } : x))}
                                placeholder="Note (optional), e.g. Headliner"
                                aria-label="Note"
                                className={inputClass}
                            />
                            <div className="flex items-center gap-2 shrink-0">
                                <button type="button" onClick={() => moveLineup(i, -1)} disabled={i === 0} className="text-xs text-muted disabled:opacity-30" aria-label="Move up">↑</button>
                                <button type="button" onClick={() => moveLineup(i, 1)} disabled={i === lineup.length - 1} className="text-xs text-muted disabled:opacity-30" aria-label="Move down">↓</button>
                                <button type="button" onClick={() => setLineup(lineup.filter((_, k) => k !== i))} className={removeBtn}>Remove</button>
                            </div>
                        </div>
                    ))}
                </div>
                <button
                    type="button"
                    disabled={lineup.length >= MAX_LINEUP}
                    onClick={() => setLineup([...lineup, { name: '', time: '', note: '' }])}
                    className={`${smallBtn} mt-2`}
                >
                    + Add an act
                </button>
            </div>

            <div>
                <label className={labelClass}>FAQs <span className="font-normal">(optional)</span></label>
                <div className="space-y-3">
                    {faqs.map((f, i) => (
                        <div key={i} className="rounded-xl border border-border p-3 space-y-2">
                            <div className="flex items-center gap-2">
                                <input
                                    value={f.q}
                                    onChange={e => setFaqs(faqs.map((x, k) => k === i ? { ...x, q: e.target.value.slice(0, FAQ_Q_MAX) } : x))}
                                    placeholder="Question, e.g. Is there a dress code?"
                                    aria-label="Question"
                                    className={inputClass}
                                />
                                <button type="button" onClick={() => setFaqs(faqs.filter((_, k) => k !== i))} className={removeBtn}>Remove</button>
                            </div>
                            <textarea
                                value={f.a}
                                onChange={e => setFaqs(faqs.map((x, k) => k === i ? { ...x, a: e.target.value.slice(0, FAQ_A_MAX) } : x))}
                                placeholder="Answer"
                                aria-label="Answer"
                                rows={2}
                                className={inputClass}
                            />
                        </div>
                    ))}
                </div>
                <button
                    type="button"
                    disabled={faqs.length >= MAX_FAQS}
                    onClick={() => setFaqs([...faqs, { q: '', a: '' }])}
                    className={`${smallBtn} mt-2`}
                >
                    + Add a question
                </button>
            </div>
        </div>
    )
}
