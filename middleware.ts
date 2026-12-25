import { NextResponse, type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'

// Hosts that serve only the MCP connector (AI apps). mcp-test is the separate test address.
const MCP_HOSTS = new Set(['mcp.hexlura.com', 'mcp-test.hexlura.com'])

export async function middleware(request: NextRequest) {
    const host = (request.headers.get('host') || '').split(':')[0].toLowerCase()
    const { pathname } = request.nextUrl

    if (MCP_HOSTS.has(host)) {
        if (pathname.startsWith('/.well-known/oauth-')) return NextResponse.next()
        if (pathname === '/' || pathname === '/mcp') {
            const url = request.nextUrl.clone()
            url.pathname = '/api/mcp/mcp'
            return NextResponse.rewrite(url)
        }
        return new NextResponse('Not found', { status: 404 })
    }

    // The MCP endpoint and OAuth metadata use Bearer tokens, not cookies: no session refresh needed.
    if (pathname.startsWith('/api/mcp/') || pathname.startsWith('/.well-known/oauth-')) return NextResponse.next()

    return await updateSession(request)
}

export const config = {
    matcher: [
        /*
         * Match all request paths except for the ones starting with:
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         * Feel free to modify this pattern to include more paths.
         */
        '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    ],
}
