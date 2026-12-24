'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export default function ClaimButton({ token }: { token: string }) {
    const router = useRouter()
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')

    async function claim() {
        setLoading(true)
        setError('')
        try {
            const res = await fetch('/api/transfers/claim', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token }),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) {
                setError(data.error || 'Something went wrong. Please try again.')
                setLoading(false)
                return
            }
            router.push(data.booking_ref ? `/bookings/${data.booking_ref}` : '/bookings')
            router.refresh()
        } catch {
            setError('Something went wrong. Please try again.')
            setLoading(false)
        }
    }

    return (
        <div>
            <button
                type="button"
                onClick={claim}
                disabled={loading}
                className="w-full rounded-full bg-accent text-white font-semibold py-3 disabled:opacity-60"
            >
                {loading ? 'Claiming…' : 'Claim ticket'}
            </button>
            {error && <p role="alert" className="text-sm text-warm-red mt-3 text-center">{error}</p>}
        </div>
    )
}
