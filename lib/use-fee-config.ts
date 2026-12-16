'use client'

import { useState, useEffect } from 'react'
import { DEFAULT_FEE_CONFIG } from '@/lib/fees'
import type { FeeConfig } from '@/lib/fees'

/**
 * Fee settings for one event's checkout.
 *
 * DEV-25: this used to fetch the platform-wide fees as soon as checkout mounted (before
 * the event was known) and again once the event loaded. The platform-wide answer includes
 * the 49p order fee, so a fee-exempt organiser's checkout showed e.g. £10.39 for a second
 * before dropping to £9.90 — and a slow first response could even land last and stick.
 * Now nothing is fetched until the event is known, stale responses are ignored, and
 * `ready` tells the page when the numbers are final.
 */
export function useFeeConfig(eventId?: string): { config: FeeConfig; ready: boolean } {
    const [state, setState] = useState<{ eventId: string | null; config: FeeConfig }>({
        eventId: null,
        config: DEFAULT_FEE_CONFIG,
    })

    useEffect(() => {
        if (!eventId) return
        let alive = true
        fetch(`/api/settings/fees?event_id=${encodeURIComponent(eventId)}`)
            .then((res) => (res.ok ? res.json() : null))
            .then((data: FeeConfig | null) => {
                if (alive) setState({ eventId, config: data ?? DEFAULT_FEE_CONFIG })
            })
            .catch(() => {
                // Don't leave checkout spinning; the server still charges the right amount.
                if (alive) setState({ eventId, config: DEFAULT_FEE_CONFIG })
            })
        return () => { alive = false }
    }, [eventId])

    const ready = !!eventId && state.eventId === eventId
    return { config: state.config, ready }
}
