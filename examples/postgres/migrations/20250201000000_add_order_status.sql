-- Safe: nullable column, constant default, index built concurrently with a lock timeout.
-- CONCURRENTLY cannot run in a transaction: disable your migration tool's per-file transaction for this file.
SET lock_timeout = '5s';

ALTER TABLE orders ADD COLUMN status text DEFAULT 'pending';

CREATE INDEX CONCURRENTLY orders_status_idx ON orders (status);
