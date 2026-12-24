package com.cib.nexus.core;

import java.math.BigDecimal;
import java.util.regex.Pattern;

final class Money {
    private static final Pattern DECIMAL=Pattern.compile("^[0-9]{1,7}(\\.[0-9]{1,3})?$");
    private Money(){}
    static long positiveMinor(String raw,int scale){
        if(raw==null||!DECIMAL.matcher(raw).matches())throw BankingException.bad("Use a positive decimal amount");
        try{
            BigDecimal n=new BigDecimal(raw);
            if(n.scale()>scale||n.signum()<=0||n.compareTo(BigDecimal.valueOf(1_000_000))>0)throw BankingException.bad("Invalid amount or currency precision");
            return n.movePointRight(scale).longValueExact();
        }catch(ArithmeticException e){throw BankingException.bad("Invalid amount");}
    }
    static String display(long minor,int scale){return BigDecimal.valueOf(minor,scale).toPlainString();}
    static long fee(int scale){return switch(scale){case 0->1;case 1->10;case 2->100;case 3->1000;default->throw new IllegalArgumentException("Invalid scale");};}
}
