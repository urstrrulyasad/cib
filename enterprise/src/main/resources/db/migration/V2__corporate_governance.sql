-- Corporate changes use separately provisioned maker and checker roles.
SET search_path TO cib_core;
ALTER TABLE member DROP CONSTRAINT member_role_check,
 ADD CONSTRAINT member_role_check CHECK(role IN ('MAKER','CHECKER','TREASURER','VIEWER','ADMIN_MAKER','ADMIN_CHECKER'));
ALTER TABLE approval_policy ADD COLUMN high_value_approvals smallint NOT NULL DEFAULT 2 CHECK(high_value_approvals BETWEEN 1 AND 5);
ALTER TABLE payment DROP CONSTRAINT payment_required_approvals_check,
 ADD CONSTRAINT payment_required_approvals_check CHECK(required_approvals BETWEEN 1 AND 5);

CREATE TABLE governance_request(
 corporate_id varchar(64) NOT NULL REFERENCES corporate(id), id uuid NOT NULL,
 maker_id varchar(64) NOT NULL, checker_id varchar(64),
 kind varchar(20) NOT NULL CHECK(kind IN ('MEMBER','ENTITLEMENT','BENEFICIARY','POLICY')),
 target varchar(130) NOT NULL, payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','EXPIRED')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
 decided_at timestamptz,
 PRIMARY KEY(corporate_id,id),
 FOREIGN KEY(corporate_id,maker_id) REFERENCES member(corporate_id,id),
 FOREIGN KEY(corporate_id,checker_id) REFERENCES member(corporate_id,id),
 CHECK(checker_id IS NULL OR checker_id<>maker_id),
 CHECK((status='PENDING' AND checker_id IS NULL AND decided_at IS NULL) OR
       (status='EXPIRED' AND checker_id IS NULL AND decided_at IS NOT NULL) OR
       (status IN ('APPROVED','REJECTED') AND checker_id IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_pending_governance_target ON governance_request(corporate_id,kind,target) WHERE status='PENDING';
CREATE INDEX governance_history ON governance_request(corporate_id,created_at DESC);

CREATE FUNCTION governance_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='EXPIRED' AND OLD.expires_at>clock_timestamp() THEN RAISE EXCEPTION 'cannot expire an active request'; END IF;
 IF OLD.status<>'PENDING' OR NEW.status='PENDING' OR
    (to_jsonb(OLD)-ARRAY['status','checker_id','decided_at']) IS DISTINCT FROM
    (to_jsonb(NEW)-ARRAY['status','checker_id','decided_at']) THEN
  RAISE EXCEPTION 'immutable governance request';
 END IF;
 RETURN NEW;
END;$$;
CREATE FUNCTION governance_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status<>'PENDING' OR NEW.checker_id IS NOT NULL OR NEW.decided_at IS NOT NULL OR
    NOT EXISTS(SELECT 1 FROM cib_core.member WHERE corporate_id=NEW.corporate_id AND id=NEW.maker_id AND role='ADMIN_MAKER' AND active) THEN
    RAISE EXCEPTION 'invalid new governance request';
 END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER governance_insert BEFORE INSERT ON governance_request FOR EACH ROW EXECUTE FUNCTION governance_insert_guard();
CREATE TRIGGER governance_guard BEFORE UPDATE ON governance_request FOR EACH ROW EXECUTE FUNCTION governance_history_guard();
CREATE TRIGGER governance_no_delete BEFORE DELETE ON governance_request FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();

-- Runtime role cannot directly change provisioning tables. Only this fixed,
-- schema-qualified function applies independently authorized changes.
CREATE FUNCTION decide_governance(t varchar, request_id uuid, checker varchar, action varchar)
RETURNS varchar LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,cib_core AS $$
DECLARE q cib_core.governance_request%ROWTYPE; p jsonb; result varchar; actual varchar;
BEGIN
 SELECT * INTO STRICT q FROM cib_core.governance_request WHERE corporate_id=t AND id=request_id FOR UPDATE;
 IF q.status<>'PENDING' OR q.maker_id=checker OR action NOT IN ('APPROVE','REJECT') THEN RAISE EXCEPTION 'invalid governance decision' USING ERRCODE='P0001'; END IF;
 -- Lock the two members so concurrent deactivation or reassignment cannot race authorization.
 IF NOT EXISTS(SELECT 1 FROM cib_core.member WHERE corporate_id=t AND id=q.maker_id AND role='ADMIN_MAKER' AND active FOR SHARE)
 OR NOT EXISTS(SELECT 1 FROM cib_core.member WHERE corporate_id=t AND id=checker AND role='ADMIN_CHECKER' AND active FOR SHARE)
 OR NOT EXISTS(SELECT 1 FROM cib_core.corporate WHERE id=t AND active FOR SHARE) THEN
  RAISE EXCEPTION 'invalid governance actors' USING ERRCODE='P0001';
 END IF;
 IF q.expires_at<=clock_timestamp() THEN
  UPDATE cib_core.governance_request SET status='EXPIRED',decided_at=clock_timestamp() WHERE corporate_id=t AND id=request_id;
  RETURN 'EXPIRED';
 END IF;
 result:='REJECTED';p:=q.payload;
 IF action='APPROVE' THEN
  CASE q.kind
   WHEN 'MEMBER' THEN
    -- Admin roles/identity provider trust remain bank-admin-only. An existing
    -- normal member may be disabled, enabled or reassigned, not rebound.
    IF p->>'role' NOT IN ('MAKER','CHECKER','TREASURER','VIEWER') THEN RAISE EXCEPTION 'role not assignable'; END IF;
    INSERT INTO cib_core.member(corporate_id,id,issuer,subject,role,active) VALUES
      (t,p->>'id',p->>'issuer',p->>'subject',p->>'role',(p->>'active')::boolean)
    ON CONFLICT(corporate_id,id) DO UPDATE SET role=excluded.role,active=excluded.active
      WHERE member.role IN ('MAKER','CHECKER','TREASURER','VIEWER') AND member.issuer=excluded.issuer AND member.subject=excluded.subject;
    IF NOT FOUND THEN RAISE EXCEPTION 'member identity immutable'; END IF;
   WHEN 'ENTITLEMENT' THEN
    SELECT role INTO STRICT actual FROM cib_core.member WHERE corporate_id=t AND id=p->>'memberId' AND active FOR SHARE;
    IF actual IN ('ADMIN_MAKER','ADMIN_CHECKER') OR ((p->>'canInitiate')::boolean AND actual NOT IN ('MAKER','TREASURER'))
       OR ((p->>'canApprove')::boolean AND actual NOT IN ('CHECKER','TREASURER')) THEN RAISE EXCEPTION 'entitlement incompatible with member role'; END IF;
    INSERT INTO cib_core.entitlement VALUES(t,p->>'memberId',p->>'accountId',(p->>'canView')::boolean,(p->>'canInitiate')::boolean,
      (p->>'canApprove')::boolean,(p->>'approvalLimitMinor')::bigint)
    ON CONFLICT(corporate_id,member_id,account_id) DO UPDATE SET can_view=excluded.can_view,can_initiate=excluded.can_initiate,can_approve=excluded.can_approve,approval_limit_minor=excluded.approval_limit_minor;
   WHEN 'BENEFICIARY' THEN
    INSERT INTO cib_core.beneficiary VALUES(t,p->>'id',p->>'name',p->>'country',p->>'currency',(p->>'active')::boolean)
    ON CONFLICT(corporate_id,id) DO UPDATE SET active=excluded.active
      WHERE beneficiary.name=excluded.name AND beneficiary.country=excluded.country AND beneficiary.currency=excluded.currency;
    IF NOT FOUND THEN RAISE EXCEPTION 'beneficiary details immutable'; END IF;
   WHEN 'POLICY' THEN
    INSERT INTO cib_core.approval_policy(corporate_id,account_id,second_approval_threshold_minor,sla_minutes,high_value_approvals)
     VALUES(t,p->>'accountId',(p->>'thresholdMinor')::bigint,(p->>'slaMinutes')::integer,(p->>'approvals')::smallint)
    ON CONFLICT(corporate_id,account_id) DO UPDATE SET second_approval_threshold_minor=excluded.second_approval_threshold_minor,
      sla_minutes=excluded.sla_minutes,high_value_approvals=excluded.high_value_approvals;
  END CASE;
  result:='APPROVED';
 END IF;
 UPDATE cib_core.governance_request SET status=result,checker_id=checker,decided_at=clock_timestamp() WHERE corporate_id=t AND id=request_id;
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION decide_governance(varchar,uuid,varchar,varchar) FROM PUBLIC;
RESET search_path;
