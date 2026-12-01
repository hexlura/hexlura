import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export async function POST(req: NextRequest) {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { organiser_id } = await req.json();
    if (!organiser_id) return NextResponse.json({ error: 'organiser_id required' }, { status: 400 });

    const { data: existing } = await supabase
        .from('follows')
        .select('id')
        .eq('user_id', user.id)
        .eq('organiser_id', organiser_id)
        .single();

    if (existing) {
        const { error: deleteError } = await supabase.from('follows').delete().eq('id', existing.id);
        if (deleteError) return NextResponse.json({ error: 'Failed to unfollow' }, { status: 500 });
    } else {
        const { error: insertError } = await supabase.from('follows').insert({ user_id: user.id, organiser_id });
        // 23505 = unique_violation — a concurrent request already created this follow; treat as success.
        if (insertError && insertError.code !== '23505') {
            return NextResponse.json({ error: 'Failed to follow' }, { status: 500 });
        }

        // Notify the organiser about new follower
        const adminClient = createAdminClient();
        const { data: orgProfile } = await adminClient
            .from('organiser_profiles')
            .select('user_id, org_name')
            .eq('id', organiser_id)
            .single();

        const { data: followerProfile } = await adminClient
            .from('profiles')
            .select('full_name')
            .eq('id', user.id)
            .single();

        if (orgProfile?.user_id) {
            const followerName = followerProfile?.full_name || 'Someone';
            void adminClient.from('notifications').insert({
                user_id: orgProfile.user_id,
                type: 'new_follower',
                title: 'New follower',
                body: `${followerName} started following ${orgProfile.org_name}`,
                link: `/organiser/analytics`,
            });
        }
    }

    const { count } = await supabase
        .from('follows')
        .select('*', { count: 'exact', head: true })
        .eq('organiser_id', organiser_id);

    return NextResponse.json({ following: !existing, count: count ?? 0 });
}
