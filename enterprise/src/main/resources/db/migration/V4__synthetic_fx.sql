-- Explicit synthetic rate cards. Real rates and settlement require a bank adapter.
SET search_path TO cib_core;
CREATE TABLE fx_corridor(
 corporate_id varchar(64) NOT NULL REFERENCES corporate(id), source_currency varchar(3) NOT NULL REFERENCES currency(code),
 destination_currency varchar(3) NOT NULL REFERENCES currency(code), destination_country char(2) NOT NULL,
 rate numeric(20,10) NOT NULL CHECK(rate>0 AND rate<=1000000), valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL,
 active boolean NOT NULL DEFAULT false,
 PRIMARY KEY(corporate_id,source_currency,destination_currency,destination_country),
 CHECK(source_currency<>destination_currency AND valid_until>valid_from)
);
ALTER TABLE payment_quote ADD COLUMN receive_currency varchar(3) REFERENCES currency(code),
 ADD COLUMN receive_minor bigint CHECK(receive_minor BETWEEN 1 AND 9000000000000000),
 ADD COLUMN fx_rate numeric(20,10) CHECK(fx_rate>0 AND fx_rate<=1000000),
 ADD CONSTRAINT quote_fx_complete CHECK((receive_currency IS NULL AND receive_minor IS NULL AND fx_rate IS NULL) OR
 (receive_currency IS NOT NULL AND receive_minor IS NOT NULL AND fx_rate IS NOT NULL));
ALTER TABLE payment ADD COLUMN receive_currency varchar(3) REFERENCES currency(code),
 ADD COLUMN receive_minor bigint CHECK(receive_minor BETWEEN 1 AND 9000000000000000),
 ADD COLUMN fx_rate numeric(20,10) CHECK(fx_rate>0 AND fx_rate<=1000000),
 ADD CONSTRAINT payment_fx_complete CHECK((receive_currency IS NULL AND receive_minor IS NULL AND fx_rate IS NULL) OR
 (receive_currency IS NOT NULL AND receive_minor IS NOT NULL AND fx_rate IS NOT NULL));
CREATE FUNCTION verify_quote_fx() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE src int; dest int;
BEGIN
 IF NEW.receive_currency IS NULL THEN RETURN NEW; END IF; -- Historical same-currency rows.
 SELECT minor_digits INTO STRICT src FROM cib_core.currency WHERE code=NEW.currency;
 SELECT minor_digits INTO STRICT dest FROM cib_core.currency WHERE code=NEW.receive_currency;
 IF NEW.receive_minor<>round(NEW.principal_minor::numeric*NEW.fx_rate*power(10::numeric,dest-src))
 OR (NEW.currency=NEW.receive_currency AND (NEW.fx_rate<>1 OR NEW.receive_minor<>NEW.principal_minor))
 THEN RAISE EXCEPTION 'inconsistent FX quote amounts'; END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER quote_fx_check BEFORE INSERT ON payment_quote FOR EACH ROW EXECUTE FUNCTION verify_quote_fx();
CREATE FUNCTION verify_payment_quote_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q cib_core.payment_quote%ROWTYPE;
BEGIN
 SELECT * INTO STRICT q FROM cib_core.payment_quote WHERE corporate_id=NEW.corporate_id AND id=NEW.quote_id;
 IF (NEW.account_id,NEW.beneficiary_id,NEW.maker_id,NEW.currency,NEW.principal_minor,NEW.fee_minor,NEW.total_minor,NEW.receive_currency,NEW.receive_minor,NEW.fx_rate)
 IS DISTINCT FROM (q.account_id,q.beneficiary_id,q.maker_id,q.currency,q.principal_minor,q.fee_minor,q.total_minor,q.receive_currency,q.receive_minor,q.fx_rate)
 THEN RAISE EXCEPTION 'payment must match locked quote'; END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER payment_quote_match BEFORE INSERT ON payment FOR EACH ROW EXECUTE FUNCTION verify_payment_quote_match();
RESET search_path;
