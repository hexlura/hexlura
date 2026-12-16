import { getStaticPageMetadata } from '@/lib/seo'
import { createClient } from '@/lib/supabase/server'
import type { Metadata } from 'next'
import BusinessClient from './business-client'
import { onlyOfferedPaymentLogos } from '@/lib/payment-brands'

export async function generateMetadata(): Promise<Metadata> {
    return getStaticPageMetadata('/business')
}

export default async function BusinessPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()

    let ctaHref = '/organiser/signup'

    if (user) {
        const { data: profile } = await supabase
            .from('profiles').select('role').eq('id', user.id).single()

        if (profile?.role === 'organiser') ctaHref = '/organiser'
        else if (profile?.role === 'admin') ctaHref = '/admin'
        else ctaHref = '/organiser/apply'
    }

    // Fetch the organiser guide storage details from the assets table
    const { data: asset } = await supabase
        .from('assets')
        .select('bucket_name, storage_path')
        .eq('file_name', 'hexlura-organiser-guide.pdf')
        .eq('is_active', true)
        .maybeSingle()

    const bucketName = asset?.bucket_name || 'terms-and-guidelines'
    const storagePath = asset?.storage_path || 'terms-and-guidelines/organiser/guidelines/hexlura-organiser-guide.pdf'

    // Fetch trusted partners
    const { data: partnersRaw } = await supabase
        .from('trusted_parterns')
        .select('name, image_url')
        .eq('is_active', true)
        .order('display_order', { ascending: true })

    // NEW-7: same rule as the homepage, only payment methods checkout offers (no Meta, Klarna, Onelink)
    const partners = onlyOfferedPaymentLogos(partnersRaw)

    return (
        <BusinessClient
            ctaHref={ctaHref}
            bucketName={bucketName}
            storagePath={storagePath}
            partners={partners}
        />
    )
}
