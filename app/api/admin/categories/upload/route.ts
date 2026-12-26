import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'

export async function POST(req: NextRequest) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()
    const { data: profile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (profile?.role !== 'admin') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const formData = await req.formData()
    const file = formData.get('file') as File | null
    const path = formData.get('path') as string | null

    if (!file || !path) return NextResponse.json({ error: 'file and path are required' }, { status: 400 })

    // Ensure the bucket exists — migrations may not have been applied in production
    await adminClient.storage.createBucket('category-images', { public: true }).catch(() => {
        // Ignore: bucket already exists
    })

    const buffer = Buffer.from(await file.arrayBuffer())

    const { error } = await adminClient.storage
        .from('category-images')
        .upload(path, buffer, { contentType: file.type, upsert: true })

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    const { data: urlData } = adminClient.storage.from('category-images').getPublicUrl(path)
    return NextResponse.json({ url: `${urlData.publicUrl}?v=${Date.now()}` }, { status: 201 })
}
