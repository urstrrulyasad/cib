package com.cib.nexus.core;

import org.springframework.http.HttpStatus;

final class BankingException extends RuntimeException {
    final HttpStatus status;
    BankingException(HttpStatus status,String message) { super(message); this.status=status; }
    static BankingException bad(String m){return new BankingException(HttpStatus.BAD_REQUEST,m);}
    static BankingException forbidden(){return new BankingException(HttpStatus.FORBIDDEN,"Action is not permitted");}
    static BankingException missing(){return new BankingException(HttpStatus.NOT_FOUND,"Resource is not available");}
    static BankingException conflict(String m){return new BankingException(HttpStatus.CONFLICT,m);}
}
