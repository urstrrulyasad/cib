import { DomainHttpError } from './approval-engine.ts';
const units:Record<string,number>={AED:2,SAR:2,BHD:3,KWD:3,OMR:3,QAR:2,INR:2,SGD:2,MYR:2,HKD:2,USD:2,GBP:2,EUR:2};
export function minorDigits(currency:string):number{
  if(!Object.hasOwn(units,currency))throw new DomainHttpError(400,'Unsupported currency');
  return units[currency];
}
export function parseMinor(value:unknown,currency:string):bigint{
  const digits=minorDigits(currency);
  if(typeof value!=='string'&&typeof value!=='number')throw new DomainHttpError(400,'Enter a decimal monetary amount');
  const str=String(value);
  const match=/^(\d{1,15})(?:\.(\d+))?$/.exec(str);
  if(!match || (match[2]?.length??0)>digits)throw new DomainHttpError(400,'Invalid amount precision for '+currency+' ('+digits+' minor digits)');
  const minor=BigInt(match[1])*10n**BigInt(digits)+BigInt((match[2]||'').padEnd(digits,'0'));
  if(minor>BigInt(Number.MAX_SAFE_INTEGER))throw new DomainHttpError(400,'Amount exceeds safe demo bounds');
  return minor;
}
export function fromMinor(value:bigint,currency:string):number{
  if(value>BigInt(Number.MAX_SAFE_INTEGER)||value< -BigInt(Number.MAX_SAFE_INTEGER))throw new DomainHttpError(409,'Money balance exceeds safe demo bounds');
  return Number(value)/10**minorDigits(currency);
}
export function positiveMoney(value:unknown,currency:string):number{
  const minor=parseMinor(value,currency);
  if(minor<=0n||minor>1000000n*10n**BigInt(minorDigits(currency)))throw new DomainHttpError(400,'Amount must be positive and up to 1,000,000');
  return fromMinor(minor,currency);
}
// Stored numeric values are converted to exact integer minor units at payment boundaries.
function storedMinor(value:number,currency:string):bigint{
  const factor=10**minorDigits(currency), rounded=Math.round(value*factor);
  if(!Number.isSafeInteger(rounded)||Math.abs(value*factor-rounded)>0.00001)throw new DomainHttpError(409,'Stored monetary precision is inconsistent');
  return BigInt(rounded);
}
export function addMoney(a:number,b:number,currency:string){return fromMinor(storedMinor(a,currency)+storedMinor(b,currency),currency);}
export function subtractMoney(a:number,b:number,currency:string){return fromMinor(storedMinor(a,currency)-storedMinor(b,currency),currency);}
export function roundMoney(value:number,currency:string):number{
  const n=Math.round(value*10**minorDigits(currency));if(!Number.isSafeInteger(n))throw new DomainHttpError(400,'Monetary conversion out of bounds');
  return fromMinor(BigInt(n),currency);
}
export function debitTotal(amount:number,fee:number,chargeBearer:unknown,currency:string){return addMoney(amount,chargeBearer==='BEN'?0:fee,currency);}
