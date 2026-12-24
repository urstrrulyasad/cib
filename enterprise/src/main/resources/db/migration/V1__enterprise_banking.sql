CREATE SCHEMA cib_core;
SET search_path TO cib_core;

CREATE TABLE currency (
    code varchar(3) PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
    minor_digits smallint NOT NULL CHECK (minor_digits BETWEEN 0 AND 3)
);
INSERT INTO currency VALUES ('AED',2),('SAR',2),('INR',2),('SGD',2),('BHD',3),('KWD',3),('OMR',3),('QAR',2),('HKD',2),('MYR',2),('USD',2),('EUR',2),('GBP',2);

CREATE TABLE corporate (
    id varchar(64) PRIMARY KEY, name varchar(160) NOT NULL,
    country char(2) NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE member (
    corporate_id varchar(64) NOT NULL REFERENCES corporate(id),
    id varchar(64) NOT NULL,
    issuer varchar(400) NOT NULL, subject varchar(250) NOT NULL,
    role varchar(20) NOT NULL CHECK (role IN ('MAKER','CHECKER','TREASURER','VIEWER')),
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY(corporate_id,id), UNIQUE(issuer,subject)
);
CREATE TABLE account (
    corporate_id varchar(64) NOT NULL REFERENCES corporate(id),
    id varchar(64) NOT NULL, name varchar(160) NOT NULL,
    currency varchar(3) NOT NULL REFERENCES currency(code),
    opening_ledger_minor bigint NOT NULL CHECK(opening_ledger_minor BETWEEN 0 AND 9000000000000000),
    ledger_minor bigint NOT NULL CHECK(ledger_minor BETWEEN 0 AND 9000000000000000),
    available_minor bigint NOT NULL CHECK(available_minor BETWEEN 0 AND 9000000000000000),
    reserved_minor bigint NOT NULL CHECK(reserved_minor BETWEEN 0 AND 9000000000000000),
    version bigint NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true,
    PRIMARY KEY(corporate_id,id), UNIQUE(corporate_id,id,currency),
    CHECK(ledger_minor = available_minor + reserved_minor)
);
CREATE TABLE approval_policy (
    corporate_id varchar(64) NOT NULL, account_id varchar(64) NOT NULL,
    second_approval_threshold_minor bigint NOT NULL CHECK(second_approval_threshold_minor>0),
    sla_minutes integer NOT NULL CHECK(sla_minutes BETWEEN 1 AND 10080),
    PRIMARY KEY(corporate_id,account_id), FOREIGN KEY(corporate_id,account_id) REFERENCES account(corporate_id,id)
);
CREATE TABLE entitlement (
    corporate_id varchar(64) NOT NULL,
    member_id varchar(64) NOT NULL, account_id varchar(64) NOT NULL,
    can_view boolean NOT NULL, can_initiate boolean NOT NULL, can_approve boolean NOT NULL,
    approval_limit_minor bigint NOT NULL DEFAULT 0 CHECK(approval_limit_minor >= 0),
    PRIMARY KEY(corporate_id,member_id,account_id),
    FOREIGN KEY(corporate_id,member_id) REFERENCES member(corporate_id,id),
    FOREIGN KEY(corporate_id,account_id) REFERENCES account(corporate_id,id),
    CHECK(can_view OR (NOT can_initiate AND NOT can_approve))
);
CREATE TABLE beneficiary (
    corporate_id varchar(64) NOT NULL REFERENCES corporate(id), id varchar(64) NOT NULL,
    name varchar(160) NOT NULL, country char(2) NOT NULL,
    currency varchar(3) NOT NULL REFERENCES currency(code),
    active boolean NOT NULL DEFAULT false, PRIMARY KEY(corporate_id,id)
);
CREATE TABLE payment_quote (
    corporate_id varchar(64) NOT NULL,
    id uuid NOT NULL, maker_id varchar(64) NOT NULL,
    account_id varchar(64) NOT NULL, beneficiary_id varchar(64) NOT NULL,
    currency varchar(3) NOT NULL,
    principal_minor bigint NOT NULL CHECK(principal_minor > 0),
    fee_minor bigint NOT NULL CHECK(fee_minor >= 0),
    total_minor bigint NOT NULL CHECK(total_minor = principal_minor+fee_minor AND total_minor <= 9000000000000000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
    PRIMARY KEY(corporate_id,id),
    FOREIGN KEY(corporate_id,maker_id) REFERENCES member(corporate_id,id),
    FOREIGN KEY(corporate_id,account_id,currency) REFERENCES account(corporate_id,id,currency),
    FOREIGN KEY(corporate_id,beneficiary_id) REFERENCES beneficiary(corporate_id,id),
    CHECK(expires_at > created_at)
);
CREATE TABLE payment (
    corporate_id varchar(64) NOT NULL, id uuid NOT NULL,
    quote_id uuid NOT NULL,
    account_id varchar(64) NOT NULL, beneficiary_id varchar(64) NOT NULL,
    maker_id varchar(64) NOT NULL, checker_id varchar(64), currency varchar(3) NOT NULL,
    principal_minor bigint NOT NULL CHECK(principal_minor > 0),
    fee_minor bigint NOT NULL CHECK(fee_minor >= 0),
    total_minor bigint NOT NULL CHECK(total_minor = principal_minor+fee_minor AND total_minor <= 9000000000000000),
    purpose varchar(140) NOT NULL CHECK(length(trim(purpose)) > 0),
    idempotency_key varchar(100) NOT NULL, request_digest char(64) NOT NULL,
    required_approvals smallint NOT NULL CHECK(required_approvals IN (1,2)),
    status varchar(24) NOT NULL CHECK(status IN ('PENDING_APPROVAL','WAITING_CLEARING','REJECTED','EXPIRED','SETTLED','FAILED')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    approval_expires_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    version bigint NOT NULL DEFAULT 0,
    PRIMARY KEY(corporate_id,id), UNIQUE(corporate_id,quote_id),
    UNIQUE(corporate_id,maker_id,idempotency_key),
    FOREIGN KEY(corporate_id,quote_id) REFERENCES payment_quote(corporate_id,id),
    FOREIGN KEY(corporate_id,maker_id) REFERENCES member(corporate_id,id),
    FOREIGN KEY(corporate_id,checker_id) REFERENCES member(corporate_id,id),
    FOREIGN KEY(corporate_id,account_id,currency) REFERENCES account(corporate_id,id,currency),
    FOREIGN KEY(corporate_id,beneficiary_id) REFERENCES beneficiary(corporate_id,id),
    CHECK(checker_id IS NULL OR maker_id <> checker_id),
    CHECK(status NOT IN ('WAITING_CLEARING','SETTLED','FAILED','REJECTED') OR checker_id IS NOT NULL)
);
CREATE INDEX payment_account_idx ON payment(corporate_id,account_id,created_at DESC);
CREATE INDEX payment_pending_expiry_idx ON payment(approval_expires_at) WHERE status='PENDING_APPROVAL';

-- A balanced source-currency control journal, not a statutory general ledger.
-- Each row is one posting group: a source debit, a principal credit and optional fee credit.
CREATE TABLE payment_journal (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    corporate_id varchar(64) NOT NULL, payment_id uuid NOT NULL,
    kind varchar(10) NOT NULL CHECK(kind IN ('RESERVE','RELEASE','SETTLE')),
    currency varchar(3) NOT NULL REFERENCES currency(code),
    debit_bucket varchar(12) NOT NULL,
    credit_bucket varchar(12) NOT NULL,
    debit_minor bigint NOT NULL CHECK(debit_minor > 0),
    credit_minor bigint NOT NULL CHECK(credit_minor > 0),
    fee_credit_minor bigint NOT NULL DEFAULT 0 CHECK(fee_credit_minor >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(corporate_id,payment_id,kind), FOREIGN KEY(corporate_id,payment_id) REFERENCES payment(corporate_id,id),
    CHECK(debit_minor=credit_minor+fee_credit_minor),
    CHECK((kind='RESERVE' AND debit_bucket='AVAILABLE' AND credit_bucket='RESERVED' AND fee_credit_minor=0) OR
          (kind='RELEASE' AND debit_bucket='RESERVED' AND credit_bucket='AVAILABLE' AND fee_credit_minor=0) OR
          (kind='SETTLE' AND debit_bucket='RESERVED' AND credit_bucket='CLEARING'))
);
CREATE UNIQUE INDEX only_one_terminal_posting ON payment_journal(corporate_id,payment_id) WHERE kind IN ('RELEASE','SETTLE');

CREATE TABLE payment_decision (
    corporate_id varchar(64) NOT NULL, payment_id uuid NOT NULL, actor_id varchar(64) NOT NULL,
    action varchar(8) NOT NULL CHECK(action IN ('APPROVE','REJECT')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(corporate_id,payment_id,actor_id),
    FOREIGN KEY(corporate_id,payment_id) REFERENCES payment(corporate_id,id),
    FOREIGN KEY(corporate_id,actor_id) REFERENCES member(corporate_id,id)
);
CREATE TABLE payment_event (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    corporate_id varchar(64) NOT NULL, payment_id uuid NOT NULL,
    actor_id varchar(64) NOT NULL, event_type varchar(40) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(corporate_id,payment_id) REFERENCES payment(corporate_id,id)
);
CREATE TABLE clearing_outbox (
    id uuid PRIMARY KEY, corporate_id varchar(64) NOT NULL, payment_id uuid NOT NULL,
    state varchar(12) NOT NULL CHECK(state IN ('PENDING','DONE')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
    clearing_reference varchar(90),
    UNIQUE(corporate_id,payment_id), FOREIGN KEY(corporate_id,payment_id) REFERENCES payment(corporate_id,id),
    CHECK((state='PENDING' AND completed_at IS NULL AND clearing_reference IS NULL) OR
          (state='DONE' AND completed_at IS NOT NULL AND clearing_reference IS NOT NULL))
);
CREATE INDEX clearing_pending_idx ON clearing_outbox(created_at,id) WHERE state='PENDING';

CREATE FUNCTION reject_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable history'; END;
$$;
CREATE TRIGGER journal_immutable BEFORE UPDATE OR DELETE ON payment_journal FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
CREATE TRIGGER decisions_immutable BEFORE UPDATE OR DELETE ON payment_decision FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
CREATE TRIGGER events_immutable BEFORE UPDATE OR DELETE ON payment_event FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
RESET search_path;

-- Enforce payment and posting coherence at the transaction boundary, even if
-- a future controller forgets to insert a posting. Application role is not the schema owner.
CREATE FUNCTION cib_core.verify_payment_postings() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t varchar(64); p uuid; x cib_core.payment%ROWTYPE; reserve_count int; release_count int; settle_count int; approved_count int; rejected_count int;
BEGIN
 t:=NEW.corporate_id;
 IF TG_TABLE_NAME='payment' THEN p:=NEW.id; ELSE p:=NEW.payment_id; END IF;
 SELECT * INTO STRICT x FROM cib_core.payment WHERE corporate_id=t AND id=p;
 SELECT count(*) FILTER(WHERE kind='RESERVE'),count(*) FILTER(WHERE kind='RELEASE'),count(*) FILTER(WHERE kind='SETTLE')
 INTO reserve_count,release_count,settle_count FROM cib_core.payment_journal WHERE corporate_id=t AND payment_id=p;
 SELECT count(*) FILTER(WHERE action='APPROVE'), count(*) FILTER(WHERE action='REJECT')
 INTO approved_count,rejected_count FROM cib_core.payment_decision WHERE corporate_id=t AND payment_id=p;
 IF EXISTS(SELECT 1 FROM cib_core.payment_decision d WHERE d.corporate_id=t AND d.payment_id=p AND d.actor_id=x.maker_id) OR
    approved_count>x.required_approvals OR rejected_count>1 OR
    (x.status IN ('WAITING_CLEARING','SETTLED','FAILED') AND (approved_count<>x.required_approvals OR rejected_count<>0 OR
       NOT EXISTS(SELECT 1 FROM cib_core.payment_decision d WHERE d.corporate_id=t AND d.payment_id=p AND d.actor_id=x.checker_id AND d.action='APPROVE'))) OR
    (x.status='REJECTED' AND (rejected_count<>1 OR NOT EXISTS(SELECT 1 FROM cib_core.payment_decision d WHERE d.corporate_id=t AND d.payment_id=p AND d.actor_id=x.checker_id AND d.action='REJECT'))) OR
    (x.status IN ('PENDING_APPROVAL','EXPIRED') AND (approved_count>=x.required_approvals OR rejected_count<>0))
 THEN RAISE EXCEPTION 'payment approval matrix mismatch'; END IF;
 IF reserve_count<>1 OR
    release_count<>(CASE WHEN x.status IN ('REJECTED','EXPIRED','FAILED') THEN 1 ELSE 0 END) OR
    settle_count<>(CASE WHEN x.status='SETTLED' THEN 1 ELSE 0 END) OR
    EXISTS(SELECT 1 FROM cib_core.payment_journal j WHERE j.corporate_id=t AND j.payment_id=p AND
      (j.currency<>x.currency OR j.debit_minor<>x.total_minor OR
        (j.kind='SETTLE' AND (j.credit_minor<>x.principal_minor OR j.fee_credit_minor<>x.fee_minor)))) THEN
   RAISE EXCEPTION 'payment journal mismatch';
 END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER payment_postings_check AFTER INSERT OR UPDATE ON cib_core.payment
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cib_core.verify_payment_postings();
CREATE CONSTRAINT TRIGGER journal_payment_check AFTER INSERT ON cib_core.payment_journal
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cib_core.verify_payment_postings();
CREATE CONSTRAINT TRIGGER decision_payment_check AFTER INSERT ON cib_core.payment_decision
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cib_core.verify_payment_postings();

CREATE INDEX payment_active_hold_idx ON cib_core.payment(corporate_id,account_id)
 WHERE status IN ('PENDING_APPROVAL','WAITING_CLEARING');
CREATE FUNCTION cib_core.verify_account_holds() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t varchar(64); a varchar(64); expected numeric; actual bigint; baseline bigint; actual_ledger bigint; settled numeric;
BEGIN
 t:=NEW.corporate_id;
 IF TG_TABLE_NAME='account' THEN a:=NEW.id; ELSE a:=NEW.account_id; END IF;
 SELECT reserved_minor,opening_ledger_minor,ledger_minor INTO STRICT actual,baseline,actual_ledger FROM cib_core.account WHERE corporate_id=t AND id=a;
 SELECT coalesce(sum(total_minor),0) INTO expected FROM cib_core.payment
 WHERE corporate_id=t AND account_id=a AND status IN ('PENDING_APPROVAL','WAITING_CLEARING');
 IF actual<>expected THEN RAISE EXCEPTION 'reserved funds do not match active instructions'; END IF;
 SELECT coalesce(sum(j.debit_minor),0) INTO settled FROM cib_core.payment_journal j JOIN cib_core.payment p
 ON p.corporate_id=j.corporate_id AND p.id=j.payment_id
 WHERE p.corporate_id=t AND p.account_id=a AND j.kind='SETTLE';
 IF actual_ledger<>baseline-settled THEN RAISE EXCEPTION 'ledger does not match opening balance and settlement journal'; END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER holds_account_check AFTER INSERT OR UPDATE ON cib_core.account
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cib_core.verify_account_holds();
CREATE CONSTRAINT TRIGGER holds_payment_check AFTER INSERT OR UPDATE ON cib_core.payment
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cib_core.verify_account_holds();

CREATE FUNCTION cib_core.payment_transition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (to_jsonb(OLD)-ARRAY['checker_id','status','updated_at','version']) IS DISTINCT FROM
    (to_jsonb(NEW)-ARRAY['checker_id','status','updated_at','version']) THEN RAISE EXCEPTION 'immutable payment instruction'; END IF;
 IF NOT ((OLD.status='PENDING_APPROVAL' AND NEW.status IN ('REJECTED','EXPIRED','WAITING_CLEARING')) OR
         (OLD.status='WAITING_CLEARING' AND NEW.status IN ('SETTLED','FAILED'))) OR NEW.version<>OLD.version+1 THEN
   RAISE EXCEPTION 'invalid payment transition';
 END IF;
 IF OLD.checker_id IS NOT NULL AND NEW.checker_id IS DISTINCT FROM OLD.checker_id THEN RAISE EXCEPTION 'immutable decision actor'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER payment_transition BEFORE UPDATE ON cib_core.payment FOR EACH ROW EXECUTE FUNCTION cib_core.payment_transition_guard();
CREATE TRIGGER payment_no_delete BEFORE DELETE ON cib_core.payment FOR EACH ROW EXECUTE FUNCTION cib_core.reject_history_mutation();
CREATE TRIGGER quote_immutable BEFORE UPDATE OR DELETE ON cib_core.payment_quote FOR EACH ROW EXECUTE FUNCTION cib_core.reject_history_mutation();

CREATE FUNCTION cib_core.account_baseline_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.corporate_id,OLD.id,OLD.currency,OLD.opening_ledger_minor) IS DISTINCT FROM
    (NEW.corporate_id,NEW.id,NEW.currency,NEW.opening_ledger_minor) THEN RAISE EXCEPTION 'immutable account opening balance'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER account_baseline BEFORE UPDATE ON cib_core.account FOR EACH ROW EXECUTE FUNCTION cib_core.account_baseline_guard();
CREATE TRIGGER account_no_delete BEFORE DELETE ON cib_core.account FOR EACH ROW EXECUTE FUNCTION cib_core.reject_history_mutation();

-- Row locking requires UPDATE on at least one column. Make those identifier
-- columns unchangeable so the runtime role can lock, but cannot reprovision.
CREATE FUNCTION cib_core.guard_key_columns() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key text;
BEGIN
 FOREACH key IN ARRAY TG_ARGV LOOP
   IF (to_jsonb(OLD)->key) IS DISTINCT FROM (to_jsonb(NEW)->key) THEN RAISE EXCEPTION 'immutable provisioning key'; END IF;
 END LOOP;
 RETURN NEW;
END;
$$;
CREATE TRIGGER corporate_key_guard BEFORE UPDATE ON cib_core.corporate FOR EACH ROW EXECUTE FUNCTION cib_core.guard_key_columns('id');
CREATE TRIGGER member_key_guard BEFORE UPDATE ON cib_core.member FOR EACH ROW EXECUTE FUNCTION cib_core.guard_key_columns('corporate_id','id');
CREATE TRIGGER beneficiary_key_guard BEFORE UPDATE ON cib_core.beneficiary FOR EACH ROW EXECUTE FUNCTION cib_core.guard_key_columns('corporate_id','id');
CREATE TRIGGER entitlement_key_guard BEFORE UPDATE ON cib_core.entitlement FOR EACH ROW EXECUTE FUNCTION cib_core.guard_key_columns('corporate_id','member_id','account_id');
CREATE TRIGGER policy_key_guard BEFORE UPDATE ON cib_core.approval_policy FOR EACH ROW EXECUTE FUNCTION cib_core.guard_key_columns('corporate_id','account_id');
