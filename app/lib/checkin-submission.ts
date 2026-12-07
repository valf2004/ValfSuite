import type { AvailabilityRecord } from "../../db/availability";
import type {AlloggiatiLookupValue} from "../../db/alloggiati-lookups";

const languages = new Set(["it", "en", "fr", "es", "de"]);
const personFields = ["name", "surname", "birth", "sex", "citizenship", "birthCountry", "residenceCountry", "residencePlace"];
const leadFields = [...personFields, "documentType", "documentNumber", "issuePlace"];

export type CheckinGuestRecord = {
  ordinal:number;alloggiatiType:string;firstName:string;lastName:string;birthDate:string;sexCode:string;
  citizenshipCode:string;birthCountryCode:string;birthPlaceCode:string|null;documentTypeCode:string|null;
  documentNumber:string|null;issuePlaceCode:string|null;residenceCountryCode:string;residencePlaceCode:string;
};
export type CheckinSubmissionRecord = {
  language:string;guestCount:number;groupType:"single"|"family"|"group";arrivalTime:string;transport:string;tourismType:string;
  arrivalNotes:string;privacyAcceptedAt:string;values:Record<string,string>;guests:CheckinGuestRecord[];
};

type CheckinData = { guestCount?:unknown; language?:unknown; groupType?:unknown; values?:unknown; privacyAccepted?:unknown } | null;

export function prepareCheckinSubmission(data:CheckinData,item:AvailabilityRecord){
  if(!data||data.guestCount!==item.guestCount||typeof data.language!=="string"||!languages.has(data.language)||data.privacyAccepted!==true||!data.values||typeof data.values!=="object")return {error:"Controlla i dati del check-in."};
  const values=sanitizeValues(data.values as Record<string,unknown>);
  if(values["arrival-date"]!==item.arrivalDate||values["departure-date"]!==item.departureDate||!required(values,"lead",leadFields)||!values["arrival-time"]||!values.transport||!values.tourismType)return {error:"Completa tutti i dati richiesti."};
  for(let index=1;index<item.guestCount;index++)if(!required(values,`guest-${index}`,personFields))return {error:"Completa i dati di tutti gli ospiti."};
  const groupType=item.guestCount===1?"single":data.groupType==="family"||data.groupType==="group"?data.groupType:null;
  if(!groupType)return {error:"Indica se gli ospiti formano una famiglia o un gruppo."};
  const submittedAt=new Date().toISOString();
  const guests=Array.from({length:item.guestCount},(_,ordinal)=>guestRecord(values,ordinal,groupType));
  return {saved:{language:data.language,guestCount:item.guestCount,groupType,arrivalTime:values["arrival-time"],transport:values.transport,tourismType:values.tourismType,arrivalNotes:values["arrival-notes"]||"",values,guests,privacyAcceptedAt:submittedAt} satisfies CheckinSubmissionRecord};
}

export function validateCheckinLookupCodes(submission:CheckinSubmissionRecord,lookups:AlloggiatiLookupValue[]){
  const places=new Set(lookups.filter(row=>row.tableName==="Luoghi").map(row=>row.itemKey));
  const countries=new Set(lookups.filter(row=>row.tableName==="Luoghi"&&Object.values(row.metadata).some(value=>/^(EE|ES)$/i.test(value.trim()))).map(row=>row.itemKey));
  const documents=new Set(lookups.filter(row=>row.tableName==="Tipi_Documento").map(row=>row.itemKey));
  for(const guest of submission.guests){
    const who=guestLabel(guest);
    if(guest.documentNumber&&guest.documentNumber.length>20)return `${who}: il numero del documento può contenere al massimo 20 caratteri.`;
    if(!["1","2"].includes(guest.sexCode))return `${who}: seleziona il sesso usando i codici previsti da Alloggiati Web.`;
    if(countries.size&&!countries.has(guest.citizenshipCode))return `${who}: la cittadinanza non è presente nella tabella Alloggiati Web.`;
    if(countries.size&&!countries.has(guest.birthCountryCode))return `${who}: lo Stato di nascita non è presente nella tabella Alloggiati Web.`;
    if(guest.birthCountryCode==="100000100"&&places.size&&(!guest.birthPlaceCode||!places.has(guest.birthPlaceCode)))return `${who}: il Comune di nascita non è presente nella tabella Alloggiati Web.`;
    if(places.size&&Boolean(guest.birthPlaceCode&&!places.has(guest.birthPlaceCode)))return `${who}: il luogo di nascita non è presente nella tabella Alloggiati Web.`;
    if((guest.ordinal===0||guest.issuePlaceCode)&&places.size&&(!guest.issuePlaceCode||!places.has(guest.issuePlaceCode)))return `${who}: il luogo di rilascio del documento non è presente nella tabella Alloggiati Web.`;
    if((guest.ordinal===0||guest.documentTypeCode)&&documents.size&&(!guest.documentTypeCode||!documents.has(guest.documentTypeCode)))return `${who}: il tipo di documento non è presente nella tabella Alloggiati Web.`;
    if(countries.size&&!countries.has(guest.residenceCountryCode))return `${who}: lo Stato di residenza non è presente nella tabella Alloggiati Web.`;
    if(guest.residenceCountryCode==="100000100"&&places.size&&!places.has(guest.residencePlaceCode))return `${who}: il Comune di residenza non è presente nella tabella Alloggiati Web.`;
  }
  return "";
}

function guestLabel(guest:CheckinGuestRecord){const name=[guest.firstName,guest.lastName].filter(Boolean).join(" ");return guest.ordinal===0?`Ospite principale${name?` (${name})`:""}`:`Ospite ${guest.ordinal+1}${name?` (${name})`:""}`;}

function required(values:Record<string,string>,prefix:string,fields:string[]){return fields.every(field=>Boolean(values[`${prefix}-${field}`]));}
function sanitizeValues(input:Record<string,unknown>){
  const result:Record<string,string>={};
  for(const [key,value] of Object.entries(input)){
    if(typeof value!=="string"||value.length>1000||!allowedKey(key))continue;
    result[key]=value.trim();
  }
  return result;
}
function allowedKey(key:string){return ["arrival-date","departure-date","reference","arrival-time","transport","tourismType","arrival-notes"].includes(key)||/^lead-(name|surname|birth|sex|citizenship|birthCountry|birthPlace|residenceCountry|residencePlace|documentType|documentNumber|issuePlace)$/.test(key)||/^guest-[1-3]-(name|surname|birth|sex|citizenship|birthCountry|birthPlace|residenceCountry|residencePlace|documentType|documentNumber|issuePlace)$/.test(key);}
function guestRecord(values:Record<string,string>,ordinal:number,groupType:"single"|"family"|"group"):CheckinGuestRecord{
  const prefix=ordinal===0?"lead":`guest-${ordinal}`;const value=(field:string)=>values[`${prefix}-${field}`]||"";
  const alloggiatiType=ordinal===0?(groupType==="single"?"16":groupType==="family"?"17":"18"):groupType==="family"?"19":"20";
  return {ordinal,alloggiatiType,firstName:value("name"),lastName:value("surname"),birthDate:value("birth"),sexCode:value("sex"),citizenshipCode:value("citizenship"),birthCountryCode:value("birthCountry"),birthPlaceCode:value("birthPlace")||null,documentTypeCode:value("documentType")||null,documentNumber:value("documentNumber")||null,issuePlaceCode:value("issuePlace")||null,residenceCountryCode:value("residenceCountry"),residencePlaceCode:value("residencePlace")};
}
