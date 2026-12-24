import type { EventFaq } from '@/lib/event-extras'

// HX-20: organiser's FAQs. Plain text (React escapes it); <details> needs no JavaScript.
export default function EventFaqs({ faqs, headingClass }: { faqs: EventFaq[]; headingClass: string }) {
    return (
        <section className="mb-8">
            <h2 className={headingClass}>FAQS</h2>
            <div className="bg-card rounded-2xl border border-border shadow-soft divide-y divide-border">
                {faqs.map((f, i) => (
                    <details key={i} className="group px-4 py-3">
                        <summary className="flex items-start justify-between gap-3 cursor-pointer list-none text-sm font-semibold [&::-webkit-details-marker]:hidden">
                            <span className="min-w-0 break-words">{f.q}</span>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 mt-0.5 text-muted transition-transform group-open:rotate-180" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                        </summary>
                        <p className="text-sm text-muted mt-2 whitespace-pre-line break-words">{f.a}</p>
                    </details>
                ))}
            </div>
        </section>
    )
}
