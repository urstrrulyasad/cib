package com.cib.database;

/** Only fixed diagnostic codes, never environment values, SQL or server error messages. */
final class FoundationException extends RuntimeException {
    FoundationException(String code) {
        super(code);
    }
}
