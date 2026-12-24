SET search_path TO cib_core;
CREATE TABLE payment_batch(
 corporate_id varchar(64) NOT NULL REFERENCES corporate(id), id uuid NOT NULL, maker_id varchar(64) NOT NULL,
 account_id varchar(64) NOT NULL, idempotency_key varchar(100) NOT NULL, digest char(64) NOT NULL,
 item_count integer NOT NULL CHECK(item_count BETWEEN 1 AND 30), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(corporate_id,id), UNIQUE(corporate_id,maker_id,idempotency_key),
 FOREIGN KEY(corporate_id,maker_id) REFERENCES member(corporate_id,id),
 FOREIGN KEY(corporate_id,account_id) REFERENCES account(corporate_id,id)
);
CREATE TABLE payment_batch_item(
 corporate_id varchar(64) NOT NULL, batch_id uuid NOT NULL, position integer NOT NULL CHECK(position BETWEEN 1 AND 30),
 payment_id uuid NOT NULL,
 PRIMARY KEY(corporate_id,batch_id,position), UNIQUE(corporate_id,payment_id),
 FOREIGN KEY(corporate_id,batch_id) REFERENCES payment_batch(corporate_id,id),
 FOREIGN KEY(corporate_id,payment_id) REFERENCES payment(corporate_id,id)
);
CREATE TRIGGER batch_immutable BEFORE UPDATE OR DELETE ON payment_batch FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
CREATE TRIGGER batch_item_immutable BEFORE UPDATE OR DELETE ON payment_batch_item FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
CREATE FUNCTION verify_batch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t varchar; b uuid; x cib_core.payment_batch%ROWTYPE; n integer;
BEGIN
 t:=NEW.corporate_id; IF TG_TABLE_NAME='payment_batch' THEN b:=NEW.id; ELSE b:=NEW.batch_id; END IF;
 SELECT * INTO STRICT x FROM cib_core.payment_batch WHERE corporate_id=t AND id=b;
 SELECT count(*) INTO n FROM cib_core.payment_batch_item WHERE corporate_id=t AND batch_id=b;
 IF n<>x.item_count OR EXISTS(
  SELECT 1 FROM cib_core.payment_batch_item i JOIN cib_core.payment p ON i.corporate_id=p.corporate_id AND i.payment_id=p.id
  WHERE i.corporate_id=t AND i.batch_id=b AND (p.account_id<>x.account_id OR p.maker_id<>x.maker_id OR i.position>x.item_count)
 ) THEN RAISE EXCEPTION 'batch items do not match header'; END IF;
 RETURN NULL;
END;$$;
CREATE CONSTRAINT TRIGGER batch_complete AFTER INSERT ON payment_batch DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_batch();
CREATE CONSTRAINT TRIGGER batch_item_complete AFTER INSERT ON payment_batch_item DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_batch();
RESET search_path;
