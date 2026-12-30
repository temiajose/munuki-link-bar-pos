-- Munuki link Bar POS — staff roster update
-- Run in the Supabase SQL editor for the POS project (kwqtivdjafmfmvfffmdi).
-- Two cashiers only: Yom and Achot. Both role = attendant (POS-only access).

UPDATE staff SET
  first_name = 'Yom',
  last_name = '',
  role = 'attendant',
  email = 'yom@munuki-link-bar.online'
WHERE id = 'a0000000-0000-0000-0000-000000000002';

UPDATE staff SET
  first_name = 'Achot',
  last_name = '',
  role = 'attendant',
  email = 'achot@munuki-link-bar.online'
WHERE id = 'a0000000-0000-0000-0000-000000000004';

-- Make sure the two cashiers are the only active attendant accounts, and that
-- every active staff member has an active PIN record so they can sign in.
UPDATE staff SET is_active = true
WHERE id IN ('a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000004');

INSERT INTO staff_pins (staff_id, pin, is_active)
SELECT id, CASE id
  WHEN 'a0000000-0000-0000-0000-000000000002' THEN '5184'
  WHEN 'a0000000-0000-0000-0000-000000000004' THEN '2741'
END, true
FROM staff
WHERE id IN ('a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000004')
ON CONFLICT (staff_id) DO UPDATE SET pin = EXCLUDED.pin, is_active = true;