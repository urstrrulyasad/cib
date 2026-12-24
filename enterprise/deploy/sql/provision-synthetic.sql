-- Run ONLY against a fresh synthetic lab database after migration, using the
-- administrator/migration role, and explicit opaque subjects from a sandbox IdP.
-- psql -v issuer=... -v gulf_maker=... -v gulf_checker=... -v gulf_viewer=... \
--   -v limited_checker=... -v gulf_treasurer=... -v asia_maker=... -f provision-synthetic.sql
\set ON_ERROR_STOP on
BEGIN;
\ir ../../src/test/resources/db/synthetic/V1000__synthetic_example.sql
UPDATE cib_core.member SET issuer=:'issuer',subject=CASE subject
 WHEN 'gulf-maker' THEN :'gulf_maker'
 WHEN 'gulf-checker' THEN :'gulf_checker'
 WHEN 'gulf-viewer' THEN :'gulf_viewer'
 WHEN 'limited-checker' THEN :'limited_checker'
 WHEN 'gulf-treasurer' THEN :'gulf_treasurer'
 WHEN 'asia-maker' THEN :'asia_maker'
 END
 WHERE issuer='https://idp.example.invalid';
COMMIT;
