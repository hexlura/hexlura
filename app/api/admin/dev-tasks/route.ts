import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logAuditAction } from '@/lib/audit'
import { isValidAttachments } from '@/lib/dev-tasks'

const VALID_TYPES = ['bug', 'feature', 'change', 'question'] as const
const VALID_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const

export async function POST(request: NextRequest) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()

    const { data: profile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (!profile || profile.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const body = await request.json() as { title?: string; description?: string; type?: string; priority?: string; attachments?: unknown }

    const title = (body.title ?? '').trim()
    const description = (body.description ?? '').trim()
    const type = body.type
    const priority = body.priority
    const attachments = body.attachments ?? []

    if (!title) return NextResponse.json({ error: 'Title is required' }, { status: 400 })
    if (!VALID_TYPES.includes(type as typeof VALID_TYPES[number])) return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
    if (!VALID_PRIORITIES.includes(priority as typeof VALID_PRIORITIES[number])) return NextResponse.json({ error: 'Invalid priority' }, { status: 400 })
    if (!isValidAttachments(attachments)) return NextResponse.json({ error: 'Invalid attachments' }, { status: 400 })

    const { data, error } = await adminClient
        .from('dev_tasks')
        .insert({ title, description, type, priority, attachments, created_by: user.id })
        .select('id')
        .single()

    if (error) return NextResponse.json({ error: 'Failed to create task' }, { status: 500 })

    await logAuditAction({
        actorId: user.id,
        action: 'dev_task.create',
        entityType: 'dev_task',
        entityId: data.id,
        metadata: { title, type, priority },
    })

    return NextResponse.json({ success: true, id: data.id })
}
