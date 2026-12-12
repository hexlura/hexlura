-- DEV-02 (audit recheck 9 Dec 2026) — RUN ONLY AFTER AGHIL APPROVES.
-- Events created before the postcode Look Up fix saved the London borough (e.g. "Camden",
-- "Hillingdon") as venue_city, so /events?city=london missed them. This sets them to "London".

-- 1) Preview: which events would change
SELECT id, title, status, venue_city, venue_postcode
FROM events
WHERE venue_city IN (
  'Barking and Dagenham','Barnet','Bexley','Brent','Bromley','Camden','City of London',
  'Croydon','Ealing','Enfield','Greenwich','Hackney','Hammersmith and Fulham','Haringey',
  'Harrow','Havering','Hillingdon','Hounslow','Islington','Kensington and Chelsea',
  'Kingston upon Thames','Lambeth','Lewisham','Merton','Newham','Redbridge',
  'Richmond upon Thames','Southwark','Sutton','Tower Hamlets','Waltham Forest',
  'Wandsworth','Westminster'
)
ORDER BY start_at;

-- 2) Fix (run after checking the preview)
BEGIN;
UPDATE events
SET venue_city = 'London'
WHERE venue_city IN (
  'Barking and Dagenham','Barnet','Bexley','Brent','Bromley','Camden','City of London',
  'Croydon','Ealing','Enfield','Greenwich','Hackney','Hammersmith and Fulham','Haringey',
  'Harrow','Havering','Hillingdon','Hounslow','Islington','Kensington and Chelsea',
  'Kingston upon Thames','Lambeth','Lewisham','Merton','Newham','Redbridge',
  'Richmond upon Thames','Southwark','Sutton','Tower Hamlets','Waltham Forest',
  'Wandsworth','Westminster'
);
COMMIT;
