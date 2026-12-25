// Where Supabase Auth's OAuth 2.1 server lives (issuer) and its metadata document.
export function supabaseIssuer(): string {
    return `${process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/$/, '')}/auth/v1`
}
export function supabaseAuthServerMetadataUrl(): string {
    return `${process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/$/, '')}/.well-known/oauth-authorization-server/auth/v1`
}
