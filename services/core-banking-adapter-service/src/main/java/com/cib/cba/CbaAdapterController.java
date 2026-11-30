package com.cib.cba;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/cib/v1/cba")
public class CbaAdapterController {

  private final JdbcTemplate jdbc;

  public CbaAdapterController(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  public record DispatchRequest(
      String paymentId,
      String messageStandard,
      BigDecimal amount,
      String currency,
      String debtorIban,
      String debtorBic,
      String creditorName,
      String creditorIban,
      String remittanceInfo
  ) {}

  @PostMapping("/postings/dispatch")
  @Transactional
  public ResponseEntity<Map<String, Object>> dispatchToCore(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @RequestHeader("Idempotency-Key") String idempotencyKey,
      @RequestBody DispatchRequest req) {
    List<Map<String, Object>> existing = jdbc.queryForList(
        "SELECT id, dispatch_ref, message_standard, reconciliation_status, iso20022_xml FROM cib_cba.cba_postings WHERE corporate_id = ? AND idempotency_key = ?",
        corporateId, idempotencyKey
    );
    if (!existing.isEmpty()) {
      return ResponseEntity.ok(existing.getFirst());
    }

    String id = "cba-" + UUID.randomUUID().toString().substring(0, 8);
    String dispatchRef = "CBA-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
    String standard = "pain.001".equalsIgnoreCase(req.messageStandard()) ? "pain.001" : "pacs.008";
    String xml = buildIso20022Xml(standard, dispatchRef, req);

    jdbc.update("""
        INSERT INTO cib_cba.cba_postings (
          id, corporate_id, payment_id, idempotency_key, message_standard,
          dispatch_ref, amount, currency, iso20022_xml, reconciliation_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
        """,
        id, corporateId, req.paymentId(), idempotencyKey, standard,
        dispatchRef, req.amount(), req.currency(), xml
    );

    return ResponseEntity.status(201).body(Map.of(
        "id", id,
        "dispatchRef", dispatchRef,
        "messageStandard", standard,
        "reconciliationStatus", "PENDING",
        "iso20022Xml", xml
    ));
  }

  @PostMapping("/postings/{id}/reconcile")
  @Transactional
  public Map<String, Object> reconcilePosting(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @PathVariable String id,
      @RequestBody Map<String, String> body) {
    String status = "FAILED".equalsIgnoreCase(body.get("status")) ? "FAILED" : "MATCHED";
    jdbc.update(
        "UPDATE cib_cba.cba_postings SET reconciliation_status = ?, reconciled_at = NOW() WHERE corporate_id = ? AND id = ?",
        status, corporateId, id
    );
    return Map.of("id", id, "reconciliationStatus", status, "reconciledAt", Instant.now().toString());
  }

  @GetMapping("/postings")
  public Map<String, Object> listPostings(@RequestHeader("X-Corporate-ID") String corporateId) {
    List<Map<String, Object>> postings = jdbc.queryForList(
        "SELECT id, payment_id, message_standard, dispatch_ref, amount, currency, reconciliation_status, created_at, reconciled_at, iso20022_xml FROM cib_cba.cba_postings WHERE corporate_id = ? ORDER BY created_at DESC LIMIT 100",
        corporateId
    );
    return Map.of("corporateId", corporateId, "postings", postings);
  }

  private String buildIso20022Xml(String standard, String ref, DispatchRequest req) {
    String now = Instant.now().toString();
    if ("pain.001".equals(standard)) {
      return """
          <?xml version="1.0" encoding="UTF-8"?>
          <Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
            <CstmrCdtTrfInitn>
              <GrpHdr><MsgId>%s</MsgId><CreDtTm>%s</CreDtTm><NbOfTxs>1</NbOfTxs></GrpHdr>
              <PmtInf>
                <PmtInfId>%s</PmtInfId><PmtMtd>TRF</PmtMtd>
                <DbtrAcct><Id><IBAN>%s</IBAN></Id></DbtrAcct>
                <CdtTrfTxInf>
                  <Amt><InstdAmt Ccy="%s">%s</InstdAmt></Amt>
                  <Cdtr><Nm>%s</Nm></Cdtr>
                  <CdtrAcct><Id><IBAN>%s</IBAN></Id></CdtrAcct>
                  <RmtInf><Ustrd>%s</Ustrd></RmtInf>
                </CdtTrfTxInf>
              </PmtInf>
            </CstmrCdtTrfInitn>
          </Document>
          """.formatted(esc(ref), esc(now), esc(req.paymentId()), esc(req.debtorIban()),
              esc(req.currency()), req.amount(), esc(req.creditorName()), esc(req.creditorIban()), esc(req.remittanceInfo()));
    }
    return """
        <?xml version="1.0" encoding="UTF-8"?>
        <Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.10">
          <FIToFICstmrCdtTrf>
            <GrpHdr><MsgId>%s</MsgId><CreDtTm>%s</CreDtTm><NbOfTxs>1</NbOfTxs></GrpHdr>
            <CdtTrfTxInf>
              <PmtId><EndToEndId>%s</EndToEndId><TxId>%s</TxId></PmtId>
              <IntrBkSttlmAmt Ccy="%s">%s</IntrBkSttlmAmt>
              <DbtrAcct><Id><IBAN>%s</IBAN></Id></DbtrAcct>
              <DbtrAgt><FinInstnId><BICFI>%s</BICFI></FinInstnId></DbtrAgt>
              <Cdtr><Nm>%s</Nm></Cdtr>
              <CdtrAcct><Id><IBAN>%s</IBAN></Id></CdtrAcct>
              <RmtInf><Ustrd>%s</Ustrd></RmtInf>
            </CdtTrfTxInf>
          </FIToFICstmrCdtTrf>
        </Document>
        """.formatted(esc(ref), esc(now), esc(req.paymentId()), esc(ref),
            esc(req.currency()), req.amount(), esc(req.debtorIban()), esc(req.debtorBic()),
            esc(req.creditorName()), esc(req.creditorIban()), esc(req.remittanceInfo()));
  }

  private String esc(String val) {
    if (val == null) return "";
    return val.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
  }
}
