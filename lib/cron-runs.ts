import { createServiceClient } from '@/lib/supabase/service'

export async function recordCronRun(jobName: string, status: 'success' | 'error', detail?: Record<string, unknown>) {
    const supabase = createServiceClient()
    const { error } = await supabase.from('cron_runs').upsert({
        job_name: jobName,
        last_run_at: new Date().toISOString(),
        last_status: status,
        detail: detail ?? null,
    })
    if (error) {
        console.error(`[cron-runs] failed to record run for ${jobName}:`, error)
    }
}
