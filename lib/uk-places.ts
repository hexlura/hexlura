// DEV-02: events created before the postcode Look Up was fixed saved the London borough
// (e.g. "Camden", "Hillingdon") as venue_city instead of "London". Until those rows are
// corrected (see supabase/scripts/dev-02-london-borough-cities.sql), filtering by "London"
// also matches any of the 32 boroughs or the City of London.
export const LONDON_BOROUGHS = [
    'Barking and Dagenham', 'Barnet', 'Bexley', 'Brent', 'Bromley', 'Camden', 'City of London',
    'Croydon', 'Ealing', 'Enfield', 'Greenwich', 'Hackney', 'Hammersmith and Fulham', 'Haringey',
    'Harrow', 'Havering', 'Hillingdon', 'Hounslow', 'Islington', 'Kensington and Chelsea',
    'Kingston upon Thames', 'Lambeth', 'Lewisham', 'Merton', 'Newham', 'Redbridge',
    'Richmond upon Thames', 'Southwark', 'Sutton', 'Tower Hamlets', 'Waltham Forest',
    'Wandsworth', 'Westminster',
] as const

/** True when the typed city filter means London (so boroughs should match too). */
export function isLondon(city: string): boolean {
    return city.trim().toLowerCase() === 'london'
}
