'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

// HX-53: sends a test error through the real path, so admins can see the alert arrive.
export function TestAlertButton() {
    const router = useRouter()
    const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')
    async function send() {
        setState('sending')
        const res = await fetch('/api/admin/errors/test', { method: 'POST' }).catch(() => null)
        setState(res?.ok ? 'sent' : 'failed')
        if (res?.ok) router.refresh()
    }
    return (
        <button
            type="button"
            onClick={send}
            disabled={state === 'sending'}
            className="text-xs font-semibold px-3 py-1.5 rounded-full border border-border hover:bg-background disabled:opacity-50"
        >
            {state === 'sending' ? 'Sending…' : state === 'sent' ? 'Test alert sent' : state === 'failed' ? 'Failed, try again' : 'Send test alert'}
        </button>
    )
}
