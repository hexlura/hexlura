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

        // insertError here can only be 23505: a concurrent request made this follow and sends the alert.
        if (orgProfile?.user_id && !insertError) {
            const followerName = followerProfile?.full_name || 'Someone';
            const body = `${followerName} started following ${orgProfile.org_name}`;
            // Follow -> unfollow -> follow again should not alert the organiser every time. Only
            // possible when the follower has a name: "Someone" could be several different people.
            let recentSame = 0;
            if (followerProfile?.full_name) {
                const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
                const { count } = await adminClient
                    .from('notifications')
                    .select('id', { count: 'exact', head: true })
                    .eq('user_id', orgProfile.user_id)
                    .eq('type', 'new_follower')
                    .eq('body', body)
                    .gte('created_at', since);
                recentSame = count ?? 0;
            }
            if (!recentSame) {
                // Awaited: a Supabase query only runs when awaited, so the old `void` insert never saved.
                // A failed alert is logged and does not undo the follow itself.
                const { error: newFollowerNotifyErr } = await adminClient.from('notifications').insert({
                    user_id: orgProfile.user_id,
                    type: 'new_follower',
                    title: 'New follower',
                    body,
                    link: `/organiser/analytics`,
                })
                if (newFollowerNotifyErr) console.error('Failed to insert new_follower notification:', newFollowerNotifyErr.message)
            }
        }
    }

    const { count } = await supabase
        .from('follows')
        .select('*', { count: 'exact', head: true })
        .eq('organiser_id', organiser_id);

    return NextResponse.json({ following: !existing, count: count ?? 0 });
}
