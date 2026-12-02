-- SPDX-License-Identifier: AGPL-3.0-only

DROP TABLE sign_in_windows;
DROP TABLE sessions;
ALTER TABLE users DROP COLUMN role, DROP COLUMN password_hash;
