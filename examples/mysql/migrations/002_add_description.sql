-- ALGORITHM=INSTANT makes MySQL refuse the change instead of silently copying the table.
ALTER TABLE products ADD COLUMN description TEXT NULL, ALGORITHM=INSTANT;
