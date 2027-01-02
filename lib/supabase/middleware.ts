import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { type NextRequest, NextResponse } from 'next/server'
import { brokenSessionCookieNames } from './session-cookie-guard'
import { isOAuthClientToken } from './oauth-token'

export async function updateSession(request: NextRequest) {
    // A session cookie that doesn't decode to a session object makes supabase-js throw and log the
    // whole cookie (tokens included). Hide it from Supabase and expire it on whatever we return.
    const brokenCookies = brokenSessionCookieNames(request.cookies.getAll())
    if (brokenCookies.size > 0) {
        console.warn(`Dropped ${brokenCookies.size} unreadable Supabase session cookie(s)`)
    }
    const response = await handleSession(request, brokenCookies)
    brokenCookies.forEach((name) => response.cookies.set({ name, value: '', maxAge: 0, path: '/' }))
    return response
}

async function handleSession(request: NextRequest, brokenCookies: Set<string>): Promise<NextResponse> {
    // Step 1: Create response and Supabase client to refresh session
    let supabaseResponse = NextResponse.next({
        request: { headers: request.headers },
    })

    const supabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
            cookies: {
                get(name: string) {
                    if (brokenCookies.has(name)) return undefined
                    return request.cookies.get(name)?.value
                },
                set(name: string, value: string, options: CookieOptions) {
                    request.cookies.set({ name, value, ...options })
                    supabaseResponse = NextResponse.next({
                        request: { headers: request.headers },
                    })
                    supabaseResponse.cookies.set({ name, value, ...options })
                },
                remove(name: string, options: CookieOptions) {
                    request.cookies.set({ name, value: '', ...options })
                    supabaseResponse = NextResponse.next({
                        request: { headers: request.headers },
                    })
                    supabaseResponse.cookies.set({ name, value: '', ...options })
                },
            },
        }
    )

    // Step 2: Refresh session and get user
    const { data: { user } } = await supabase.auth.getUser()

    // An AI app's token put into a session cookie must not work as a website login.
    if (user) {
        const { data: { session } } = await supabase.auth.getSession()
        if (isOAuthClientToken(session?.access_token)) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }
    }

    const pathname = request.nextUrl.pathname

    // Classify routes
    const isAdminRoute = pathname.startsWith('/admin')
    // /organiser/signup is the public combined signup + application page — reachable signed out
    const isOrganiserRoute = pathname.startsWith('/organiser/') && pathname !== '/organiser/signup'
    const isPromoterRoute = pathname.startsWith('/promoter') && !pathname.startsWith('/promoter/apply') && !pathname.startsWith('/promoter/invite/accept')
    // /checkout is intentionally excluded from isAccountRoute — it handles its own
    // guest-vs-login choice client-side (silent Supabase anonymous auth for guests).
    const isAccountRoute = pathname.startsWith('/account') || pathname.startsWith('/bookings')
    const isAuthRoute = (pathname.startsWith('/auth/login') || pathname.startsWith('/auth/register'))
    // /checkin routes (excludes /checkin/login which is public)
    const isCheckinRoute = pathname.startsWith('/checkin') && !pathname.startsWith('/checkin/login')
    // /organiser/events/[id]/checkin — door_staff allowed here too
    const isOrganiserCheckinPath = /^\/organiser\/events\/[^/]+\/(checkin|attendees)/.test(pathname)
    const isProtectedRoute = isAdminRoute || isOrganiserRoute || isPromoterRoute || isAccountRoute || isCheckinRoute

    // Helper: redirect while preserving session cookies. With `next`, the query string is replaced
    // by ?next=<that path> (other redirects keep the original query, as before).
    function redirectTo(path: string, next?: string): NextResponse {
        const url = request.nextUrl.clone()
        url.pathname = path
        if (next !== undefined) {
            url.search = ''
            url.searchParams.set('next', next)
        }
        const redirectRes = NextResponse.redirect(url)
        supabaseResponse.cookies.getAll().forEach(cookie => {
            redirectRes.cookies.set(cookie)
        })
        return redirectRes
    }

    // Unauthenticated users trying to access protected routes → login, with ?next= so they come
    // back to the page they asked for once logged in (DEV-31). The login page and actions only
    // follow next through safeNextPath, so only a same-site path is ever used.
    if (!user && isProtectedRoute) {
        return redirectTo('/auth/login', pathname + request.nextUrl.search)
    }

    // Guest (anonymous) sessions are real Supabase sessions that anyone can mint with the public
    // anon key, so being "logged in" proves nothing. They must never reach privileged APIs.
    // (24 Nov 2026: guest sessions were promoted to admin and used /api/admin/*.)
    if (user?.is_anonymous && /^\/api\/(admin|organiser|promoter)(\/|$)/.test(pathname)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // No role checks needed for unauthenticated users on public/auth routes
    if (!user) {
        return supabaseResponse
    }

    // Step 3: Authenticated user — fetch role + team privilege + promoter status
    // in a single round-trip (get_middleware_context RPC, migration 071) instead
    // of up to 3 sequential queries — same data, same downstream decisions below,
    // just fetched once instead of conditionally three times.
    const serviceClient = createSupabaseClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!,
        { auth: { persistSession: false } }
    )

    const { data: ctx, error: ctxError } = await serviceClient
        .rpc('get_middleware_context', { p_user_id: user.id })
        .single() as { data: { role: string; team_privilege: string | null; has_promoter_row: boolean } | null; error: { message?: string } | null }

    // A silent fallback here reads as a routing bug (everyone bounced to '/')
    // rather than the missing-function/permissions issue it actually is — log
    // it loudly so it's obvious in Vercel logs instead of looking like broken RBAC.
    if (ctxError) {
        console.error('get_middleware_context RPC failed — falling back to role "user":', ctxError.message)
    }

    const role = ctx?.role || 'user'

    // Guest (anonymous auth) users get a real session but no profile data — /account would
    // render a broken-looking empty page for them, so send them to /bookings instead.
    if (user.is_anonymous && pathname.startsWith('/account')) {
        return redirectTo('/bookings')
    }

    const isTeamDoorStaff = ctx?.team_privilege === 'door_staff'
    const hasPromoterRow = !!ctx?.has_promoter_row

    // Authenticated user on auth pages → redirect to their dashboard
    if (isAuthRoute) {
        if (role === 'admin') return redirectTo('/admin')
        if (role === 'organiser') return redirectTo('/organiser')
        if (role === 'door_staff' || isTeamDoorStaff) return redirectTo('/checkin')
        if (hasPromoterRow) return redirectTo('/promoter')
        // no special redirect for non-door-staff team members
        return redirectTo('/account')
    }

    // Door staff: only allowed on /checkin routes and organiser event checkin
    if (role === 'door_staff' && !isCheckinRoute && !isOrganiserCheckinPath) {
        return redirectTo('/checkin')
    }

    // /checkin routes: require door_staff, organiser, admin, or team door_staff
    if (isCheckinRoute) {
        if (role !== 'door_staff' && role !== 'organiser' && role !== 'admin' && !isTeamDoorStaff) {
            return redirectTo('/')
        }
        return supabaseResponse
    }

    // Admin routes: must be admin
    if (isAdminRoute) {
        if (role !== 'admin') return redirectTo('/')
    }

    // Organiser routes (except /organiser/apply)
    if (isOrganiserRoute) {
        const isExempt = pathname === '/organiser/apply'

        if (!isExempt) {
            if (isOrganiserCheckinPath) {
                // Checkin scanner: organiser, admin, door_staff, or team door_staff
                if (role !== 'organiser' && role !== 'admin' && role !== 'door_staff' && !isTeamDoorStaff) {
                    return redirectTo('/')
                }
            } else if (role !== 'organiser' && role !== 'admin') {
                return redirectTo('/')
            }
        }
    }

    // Promoter routes: must have a promoter_profiles row (admin can access too)
    if (isPromoterRoute) {
        if (role !== 'admin' && !hasPromoterRow) {
            return redirectTo('/promoter/apply')
        }
    }

    // Account routes: already checked auth above, allow through
    // All other routes: allow through

    return supabaseResponse
}
