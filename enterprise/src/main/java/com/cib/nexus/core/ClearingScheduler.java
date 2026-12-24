package com.cib.nexus.core;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
class ClearingScheduler {
    private static final Logger log=LoggerFactory.getLogger(ClearingScheduler.class);
    private final ClearingService clearing;
    private final boolean enabled;
    ClearingScheduler(ClearingService clearing,@Value("${cib.clearing.enabled:false}")boolean enabled){this.clearing=clearing;this.enabled=enabled;}
    @Scheduled(fixedDelay=2000)
    void process(){
        if(!enabled)return;
        try{
            for(int n=0;n<10&&clearing.expireOne();n++){}
            for(int n=0;n<10&&clearing.processOne(false);n++){}
        }catch(RuntimeException e){log.error("Synthetic worker transaction failed; no settlement confirmed");}
    }
}
