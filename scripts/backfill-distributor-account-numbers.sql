-- One-off data step for distributor account numbers. Run once on production after the
-- deploy that adds customers.account_number has succeeded. Safe to run again.
--
-- Numbers every distributor 1, 2, 3 in the order they were added (oldest first, id breaks
-- ties), then sets the counter to the highest number so new distributors continue from it.
-- Distributors deleted before this runs are already gone from the table, so they take no
-- number. Non-distributor customers keep no number.
--
-- All distributor numbers are cleared first, inside the same transaction, so the unique index
-- cannot trip while numbers move (for example if a distributor was added after the deploy
-- and already took number 1 from the counter).

BEGIN;

LOCK TABLE customers IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO credit_note_counters (id, last_number)
VALUES ('distributor_account', 0)
ON CONFLICT (id) DO NOTHING;

SELECT 1 FROM credit_note_counters WHERE id = 'distributor_account' FOR UPDATE;

UPDATE customers SET account_number = NULL WHERE customer_type = 'distributor';

WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS n
  FROM customers
  WHERE customer_type = 'distributor'
)
UPDATE customers c
SET account_number = numbered.n
FROM numbered
WHERE c.id = numbered.id;

UPDATE credit_note_counters
SET last_number = GREATEST(
      last_number,
      COALESCE((SELECT max(account_number) FROM customers), 0)
    ),
    updated_at = now()
WHERE id = 'distributor_account';

SELECT name, account_number
FROM customers
WHERE customer_type = 'distributor'
ORDER BY account_number;

COMMIT;
