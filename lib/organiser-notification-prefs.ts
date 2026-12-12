import type { SupabaseClient } from '@supabase/supabase-js'

// DEV-45: in-app alert switches in /organiser/settings. Stored in
// organiser_profiles.notification_prefs (migration 095). A missing key means "on".
export type OrganiserNotificationPrefs = {
    new_booking: boolean
    stock_alerts: boolean
}

export const DEFAULT_ORGANISER_NOTIFICATION_PREFS: OrganiserNotificationPrefs = {
    new_booking: true,
    stock_alerts: true,
}

export function parseOrganiserNotificationPrefs(raw: unknown): OrganiserNotificationPrefs {
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    return {
        new_booking: obj.new_booking !== false,
        stock_alerts: obj.stock_alerts !== false,
    }
}

/**
 * Reads an organiser's alert switches. Read on its own (not joined into other selects) so that,
 * if migration 095 hasn't been applied yet, only this lookup fails and alerts stay on.
 */
export async function getOrganiserNotificationPrefs(
    client: SupabaseClient,
    organiserProfileId: string,
): Promise<OrganiserNotificationPrefs> {
    const { data, error } = await client
        .from('organiser_profiles')
        .select('notification_prefs')
        .eq('id', organiserProfileId)
        .maybeSingle()
    if (error) {
        console.error('[notification-prefs] read failed, using defaults:', error.message)
        return DEFAULT_ORGANISER_NOTIFICATION_PREFS
    }
    return parseOrganiserNotificationPrefs((data as { notification_prefs?: unknown } | null)?.notification_prefs)
}
