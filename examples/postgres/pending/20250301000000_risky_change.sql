-- An intentionally risky migration used by the tests and the README walkthrough.
ALTER TABLE orders ALTER COLUMN total_cents TYPE bigint;
ALTER TABLE accounts ADD COLUMN tenant_id bigint NOT NULL;
ALTER TABLE orders ADD CONSTRAINT orders_tenant_fk FOREIGN KEY (account_id) REFERENCES accounts (id);
ALTER TABLE accounts DROP COLUMN created_at;
