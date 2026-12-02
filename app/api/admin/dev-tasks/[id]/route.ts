import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logAuditAction } from '@/lib/audit'
import { isValidAttachments } from '@/lib/dev-tasks'

const VALID_TYPES = ['bug', 'feature', 'change', 'question'] as const
const VALID_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const
const VALID_STATUSES = ['open', 'in_progress', 'done', 'wont_fix'] as const

// Allowlisted fields only — never spread the request body into the update.
const PATCHABLE_FIELDS = ['title', 'description', 'type', 'priority', 'status', 'attachments'] as const

export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()

    const { data: profile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (!profile || profile.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const body = await request.json() as Record<string, unknown>

    const { data: existing } = await adminClient.from('dev_tasks').select('status').eq('id', params.id).single()
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const updates: Record<string, unknown> = {}
    for (const field of PATCHABLE_FIELDS) {
        if (!(field in body)) continue
        const value = body[field]
        if (field === 'type' && !VALID_TYPES.includes(value as typeof VALID_TYPES[number])) {
            return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
        }
        if (field === 'priority' && !VALID_PRIORITIES.includes(value as typeof VALID_PRIORITIES[number])) {
            return NextResponse.json({ error: 'Invalid priority' }, { status: 400 })
        }
        if (field === 'status' && !VALID_STATUSES.includes(value as typeof VALID_STATUSES[number])) {
            return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
        }
        if ((field === 'title' || field === 'description') && typeof value !== 'string') {
            return NextResponse.json({ error: `${field} must be a string` }, { status: 400 })
        }
        if (field === 'attachments' && !isValidAttachments(value)) {
            return NextResponse.json({ error: 'Invalid attachments' }, { status: 400 })
        }
        updates[field] = value
    }

    if (Object.keys(updates).length === 0) return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })

    updates.updated_at = new Date().toISOString()
    if (updates.status === 'done' || updates.status === 'wont_fix') {
        updates.resolved_at = new Date().toISOString()
    } else if ('status' in updates) {
        updates.resolved_at = null
    }

    const { error: updateError } = await adminClient.from('dev_tasks').update(updates).eq('id', params.id)
    if (updateError) return NextResponse.json({ error: 'Failed to update task' }, { status: 500 })

    if ('status' in updates && updates.status !== existing.status) {
        await logAuditAction({
            actorId: user.id,
            action: 'dev_task.status_change',
            entityType: 'dev_task',
            entityId: params.id,
            metadata: { from_status: existing.status, to_status: updates.status },
        })
    }

    return NextResponse.json({ success: true })
}
