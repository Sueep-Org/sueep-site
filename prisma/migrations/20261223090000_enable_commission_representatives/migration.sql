-- Enable commission eligibility for the four existing sales representatives.
-- This changes only their employee eligibility flags; it does not create
-- employees, rewrite stored assignments or payouts, or alter commission rules.
-- Existing owner/creator matching may now resolve otherwise-unassigned work
-- to these employees, as intended by the commission eligibility setting.
DO $commission_representatives$
DECLARE
  representative RECORD;
  match_count INTEGER;
BEGIN
  FOR representative IN
    SELECT * FROM (VALUES
      ('Nick', 'Wehr'),
      ('Jeremy', 'Curry'),
      ('Jerrel', 'Miller'),
      ('Brandon', 'Odonnell')
    ) AS required(first_name, last_name)
  LOOP
    SELECT COUNT(*) INTO match_count
    FROM "Employee" employee
    WHERE regexp_replace(lower(employee."firstName" || employee."lastName"), '[^a-z0-9]', '', 'g')
      = regexp_replace(lower(representative.first_name || representative.last_name), '[^a-z0-9]', '', 'g');

    IF match_count <> 1 THEN
      RAISE EXCEPTION 'Expected exactly one Employee record for commission representative % %, found %',
        representative.first_name, representative.last_name, match_count;
    END IF;
  END LOOP;

  UPDATE "Employee" employee
  SET "commissionEligible" = TRUE
  WHERE EXISTS (
    SELECT 1
    FROM (VALUES
      ('Nick', 'Wehr'),
      ('Jeremy', 'Curry'),
      ('Jerrel', 'Miller'),
      ('Brandon', 'Odonnell')
    ) AS required(first_name, last_name)
    WHERE regexp_replace(lower(employee."firstName" || employee."lastName"), '[^a-z0-9]', '', 'g')
      = regexp_replace(lower(required.first_name || required.last_name), '[^a-z0-9]', '', 'g')
  );
END
$commission_representatives$;
