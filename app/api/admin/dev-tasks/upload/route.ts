import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { randomUUID } from 'crypto'

const ALLOWED_PREFIXES = ['image/', 'video/']
const MAX_BYTES = 25 * 1024 * 1024 // 25MB

export async function POST(req: NextRequest) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()
    const { data: profile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (!profile || profile.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const formData = await req.formData()
    const file = formData.get('file') as File | null
    if (!file) return NextResponse.json({ error: 'file is required' }, { status: 400 })

    if (!ALLOWED_PREFIXES.some(p => file.type.startsWith(p))) {
        return NextResponse.json({ error: 'Only images or videos are allowed' }, { status: 400 })
    }
    if (file.size > MAX_BYTES) {
        return NextResponse.json({ error: 'File is larger than 25MB' }, { status: 400 })
    }

    // Ensure the bucket exists — migrations may not have been applied in production
    await adminClient.storage.createBucket('dev-task-attachments', { public: true }).catch(() => {
        // Ignore: bucket already exists
    })

    const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')) : ''
    const path = `${randomUUID()}${ext}`
    const buffer = Buffer.from(await file.arrayBuffer())

    const { error } = await adminClient.storage
        .from('dev-task-attachments')
        .upload(path, buffer, { contentType: file.type })

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    const { data: urlData } = adminClient.storage.from('dev-task-attachments').getPublicUrl(path)

    return NextResponse.json({
        url: urlData.publicUrl,
        type: file.type.startsWith('video/') ? 'video' : 'image',
        name: file.name,
    }, { status: 201 })
}
