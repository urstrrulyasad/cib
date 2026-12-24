import { MARKETS } from './store.ts';
import { minorDigits } from './money.ts';
const regional:Record<string,{locale:string;rails:string[];payroll:string|null}>={
 AE:{locale:'ar-AE',rails:['UAEFTS','Aani'],payroll:'WPS'},
 SA:{locale:'ar-SA',rails:['SARIE','SADAD'],payroll:'WPS'},
 BH:{locale:'ar-BH',rails:[],payroll:'WPS'},
 KW:{locale:'ar-KW',rails:[],payroll:null},
 OM:{locale:'ar-OM',rails:[],payroll:'WPS'},
 QA:{locale:'ar-QA',rails:[],payroll:'WPS'},
 IN:{locale:'en-IN',rails:['NEFT','RTGS','IMPS','UPI','NACH'],payroll:null},
 SG:{locale:'en-SG',rails:['FAST','PayNow','MEPS+'],payroll:null},
 MY:{locale:'ms-MY',rails:[],payroll:null},
 HK:{locale:'zh-HK',rails:[],payroll:null},
};
export const countryPacks=MARKETS.map(m=>({...m,minorDigits:minorDigits(m.currency),locale:regional[m.code]?.locale??'en',targetRails:regional[m.code]?.rails??[],targetPayroll:regional[m.code]?.payroll??null,connectionStatus:'SIMULATION_ONLY' as const}));
