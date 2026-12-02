import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { DevTasksClient, type DevTask } from './dev-tasks-client'

export default async function DevTasksPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const adminClient = createAdminClient()

    const { data, error } = await adminClient
        .from('dev_tasks')
        .select('id, title, description, type, priority, status, attachments, created_at, updated_at, profiles(full_name)')
        .order('created_at', { ascending: false })

    if (error) console.error('[dev-tasks] read failed:', error.message)

    const tasks = (data || []) as unknown as DevTask[]

    return <DevTasksClient initialTasks={tasks} />
}
