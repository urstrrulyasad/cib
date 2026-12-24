-- Opt-in synthetic-only fixture. No production identity, beneficiary bank details or secrets.
INSERT INTO cib_core.corporate VALUES ('gulf-demo','Synthetic Gulf Holdings','AE',true),('asia-demo','Synthetic Asia Holdings','SG',true);
-- Issuer must match the isolated synthetic test identity provider, never a production issuer.
INSERT INTO cib_core.member VALUES
 ('gulf-demo','maker','https://idp.example.invalid','gulf-maker','MAKER',true),
 ('gulf-demo','checker','https://idp.example.invalid','gulf-checker','CHECKER',true),
 ('gulf-demo','viewer','https://idp.example.invalid','gulf-viewer','VIEWER',true),
 ('gulf-demo','limited','https://idp.example.invalid','limited-checker','CHECKER',true),
 ('gulf-demo','treasurer','https://idp.example.invalid','gulf-treasurer','TREASURER',true),
 ('asia-demo','maker','https://idp.example.invalid','asia-maker','MAKER',true);
INSERT INTO cib_core.account(corporate_id,id,name,currency,opening_ledger_minor,ledger_minor,available_minor,reserved_minor) VALUES
 ('gulf-demo','operating','Synthetic AED account','AED',1000000,1000000,1000000,0),
 ('gulf-demo','bahrain','Synthetic BHD account','BHD',5000000,5000000,5000000,0),
 ('asia-demo','operating','Synthetic SGD account','SGD',999999,999999,999999,0);
INSERT INTO cib_core.approval_policy(corporate_id,account_id,second_approval_threshold_minor,sla_minutes) VALUES ('gulf-demo','operating',200000,1440),('gulf-demo','bahrain',1000000,1440),('asia-demo','operating',100000,1440);
INSERT INTO cib_core.entitlement VALUES
 ('gulf-demo','maker','operating',true,true,false,0),
 ('gulf-demo','maker','bahrain',true,true,false,0),
 ('gulf-demo','checker','operating',true,false,true,1000000),
 ('gulf-demo','checker','bahrain',true,false,true,5000000),
 ('gulf-demo','viewer','operating',true,false,false,0),
 ('gulf-demo','limited','operating',true,false,true,1000),
 ('gulf-demo','treasurer','operating',true,true,true,1000000),
 ('asia-demo','maker','operating',true,true,false,0);
INSERT INTO cib_core.beneficiary VALUES
 ('gulf-demo','supplier','Synthetic Gulf Supplier','AE','AED',true),
 ('gulf-demo','bh-supplier','Synthetic Bahrain Supplier','BH','BHD',true),
 ('gulf-demo','blocked','Synthetic disabled beneficiary','AE','AED',false),
 ('asia-demo','supplier','Synthetic Asian Supplier','SG','SGD',true);
INSERT INTO cib_core.member VALUES
 ('gulf-demo','admin-maker','https://idp.example.invalid','gulf-admin-maker','ADMIN_MAKER',true),
 ('gulf-demo','admin-checker','https://idp.example.invalid','gulf-admin-checker','ADMIN_CHECKER',true),
 ('asia-demo','admin-maker','https://idp.example.invalid','asia-admin-maker','ADMIN_MAKER',true),
 ('asia-demo','admin-checker','https://idp.example.invalid','asia-admin-checker','ADMIN_CHECKER',true);
-- Illustrative rate card; intentionally not market data. Explicit AED->INR corridor.
INSERT INTO cib_core.beneficiary VALUES ('gulf-demo','india-supplier','Synthetic India Supplier','IN','INR',true);
INSERT INTO cib_core.fx_corridor VALUES ('gulf-demo','AED','INR','IN',22.5000000000,clock_timestamp()-interval '1 day',clock_timestamp()+interval '30 days',true);
