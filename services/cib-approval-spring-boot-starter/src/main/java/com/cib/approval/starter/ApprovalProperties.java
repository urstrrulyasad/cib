package com.cib.approval.starter;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "cib.approval")
public class ApprovalProperties {
  private String baseUrl = "http://127.0.0.1:8084";
  private String callbackPath = "/internal/v1/approvals/callback";
  private String signingSecret = "";
  private boolean failClosed = true;
  private int timeoutMs = 3000;

  public String getBaseUrl() { return baseUrl; }
  public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
  public String getCallbackPath() { return callbackPath; }
  public void setCallbackPath(String callbackPath) { this.callbackPath = callbackPath; }
  public String getSigningSecret() { return signingSecret; }
  public void setSigningSecret(String signingSecret) { this.signingSecret = signingSecret; }
  public boolean isFailClosed() { return failClosed; }
  public void setFailClosed(boolean failClosed) { this.failClosed = failClosed; }
  public int getTimeoutMs() { return timeoutMs; }
  public void setTimeoutMs(int timeoutMs) { this.timeoutMs = timeoutMs; }
}
