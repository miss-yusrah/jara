// Default dates and amounts of the airtime campaign (airtime-campaign.ts), safe to use in the browser
// for copy shown before sign-in. The server's dates can be moved with AIRTIME_CAMPAIGN_START_AT /
// AIRTIME_CAMPAIGN_END_AT; signed-in screens use the server's.
export const CAMPAIGN_DEFAULT_START = '2026-12-09T00:00:00+01:00'
export const CAMPAIGN_DEFAULT_END = '2027-01-09T00:00:00+01:00'
export const WELCOME_NGN = 100
export const DAILY_NGN = 50

/** Whether the campaign runs at this time on its default dates. */
export const campaignLiveByDefault = (now = Date.now()) => now >= Date.parse(CAMPAIGN_DEFAULT_START) && now < Date.parse(CAMPAIGN_DEFAULT_END)

/** Jara's community channels, offered after the practice step. Joining is encouraged, never checked. */
export const COMMUNITY_LINKS = [
  { id: 'telegram', label: 'Join our Telegram', href: 'https://t.me/+o-Ek9WM5A48zNmI0' },
  { id: 'whatsapp', label: 'Join our WhatsApp', href: 'https://chat.whatsapp.com/CnMxScXoBAe6b0GSokdx89' },
  { id: 'x', label: 'Follow us on X', href: 'https://x.com/jara_agent' },
] as const
