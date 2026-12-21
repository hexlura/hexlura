// Non-transactional emails paused to save Resend quota for transactional mail
// (booking confirmations, refunds, cancellations, payouts). Dec 21, 2026.
// Each stays OFF unless its Vercel env var is set to "on" — set the var and
// redeploy to turn one back on, no code change needed.
export const EMAILS_PAUSED_MESSAGE =
    'Email sending for this feature is paused for now. Please contact support@hexlura.com if you need it.'

export function isOrganiserNewBookingEmailOn(): boolean {
    return process.env.EMAIL_ORGANISER_NEW_BOOKING === 'on'
}

export function isFollowersNewEventEmailOn(): boolean {
    return process.env.EMAIL_FOLLOWERS_NEW_EVENT === 'on'
}

export function isOrganiserCampaignEmailOn(): boolean {
    return process.env.EMAIL_ORGANISER_CAMPAIGNS === 'on'
}
