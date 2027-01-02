// AI apps connected through Supabase's OAuth server get a user token with a client_id claim. That
// token is for the MCP connector only: the website and its API routes must refuse it.
export function isOAuthClientToken(token: string | null | undefined): boolean {
    const part = token?.split('.')[1]
    if (!part) return false
    try {
        const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'))
        return typeof JSON.parse(json)?.client_id === 'string'
    } catch {
        return false
    }
}
