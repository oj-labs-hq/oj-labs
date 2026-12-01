SET lock_timeout = '5s';

ALTER TABLE accounts ADD COLUMN plan text DEFAULT 'free';

CREATE INDEX CONCURRENTLY accounts_plan_idx ON accounts (plan);
