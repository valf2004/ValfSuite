import postgres, { type Sql } from "postgres";
import { alloggiatiReceiptLinks, alloggiatiReceipts, availabilityEvents, availabilityRequests, checkinDocuments } from "./schema";
import type { CheckinSubmissionRecord } from "../app/lib/checkin-submission";
import {paymentStatusForTotal,priceChangeNote} from "../app/lib/stay-price.mjs";
import {requestDeletionBlockSql,type DeleteRequestResult} from "../app/lib/request-deletion.mjs";
import {requestStayLockedSql,requestStayChanged,requestDetailsNote,type RequestDetailsInput} from "../app/lib/request-details.mjs";

export type AvailabilityStatus = "quote_requested" | "quote_sent" | "accepted" | "checked_in" | "police_registered" | "archived";
export type PaymentStatus = "unpaid" | "reported" | "partial" | "paid";
export type ArchiveOutcome = "completed" | "cancelled" | "unavailable";
export type PaymentMethod = "bank_transfer" | "paypal";
export type AvailabilityRecord = typeof availabilityRequests.$inferSelect;
export type NewAvailabilityRecord = typeof availabilityRequests.$inferInsert;
export type AvailabilityEvent = typeof availabilityEvents.$inferSelect;
type NewAvailabilityEvent = Pick<AvailabilityEvent,"requestId"|"eventType"|"createdAt"> & Partial<Omit<AvailabilityEvent,"id"|"requestId"|"eventType"|"createdAt">> & { id?:string };

export type PublicQuote = {
  quoteId:string; requestId:string; name:string; email:string; arrivalDate:string; departureDate:string;
  guestCount:number; language:string; amountCents:number; requestedPaymentCents:number; confirmedAmountCents:number; status:AvailabilityStatus;
};
export type SentQuote = { id:string; requestId:string; amountCents:number; requestedPaymentCents:number; depositPercent:number; balancePercent:number; subject:string; body:string; tokenHash:string; actorEmail?:string };
export type PaymentConfirmationInput = { requestId:string; amountCents:number; subject:string; body:string; actorEmail:string; fullyPaid:boolean; nextPaymentTokenHash?:string|null; targetStatus?:"accepted"|"checked_in"|"police_registered" };
export type GuestCommunicationInput = { requestId:string; eventType:"balance_requested"|"checkin_invited"; subject:string; body:string; note:string; actorEmail:string; paymentTokenHash?:string|null };
export type PaymentSubmissionInput = {
  id:string; quoteId:string; requestId:string; method:PaymentMethod; paidAmountCents:number; paidAt:string;
  paymentReference:string; message:string; receiptKey:string|null; receiptName:string|null;
  receiptContentType:string|null; receiptSize:number|null; createdAt:string;
};
export type AlloggiatiTestAudit={requestId:string;success:boolean;validCount:number;totalCount:number;message:string;details:unknown;actorEmail:string;checkinVersion:number;apartmentId?:string};
export type AlloggiatiSendAudit={requestId:string;success:boolean;validCount:number;totalCount:number;message:string;details:unknown;actorEmail:string;checkinVersion:number;apartmentId?:string;attemptedAt:string};
export type AlloggiatiSendResolution="received"|"not_received";
export type CheckinDocument=typeof checkinDocuments.$inferSelect;
export type CheckinDocumentInput=typeof checkinDocuments.$inferInsert;
export type AlloggiatiReceipt=typeof alloggiatiReceipts.$inferSelect;
export type AlloggiatiReceiptLink=typeof alloggiatiReceiptLinks.$inferSelect;
export type LinkedAlloggiatiReceipt=AlloggiatiReceipt&{requestId:string;linkedAt:string};

const url = process.env["DATABASE_URL"];
if (!url) throw new Error("DATABASE_URL is required in the Docker runtime");
const sql = postgres(url, { max: 10, idle_timeout: 20, connect_timeout: 10 });
let schemaReady: Promise<void> | null = null;
const ready = () => schemaReady ??= initializePostgres(sql);

export async function createAvailabilityRequest(record: NewAvailabilityRecord) {
  await ready();
  const createdAt = record.createdAt ?? new Date().toISOString();
  const updatedAt = record.updatedAt ?? createdAt;
  await sql.begin(async transaction=>{
  if(record.sourceRequestId){const parent=await transaction`SELECT id FROM availability_requests WHERE id=${record.sourceRequestId} FOR KEY SHARE`;if(!parent.length)throw new Error("La pratica di origine non esiste più.");}
  await transaction`INSERT INTO availability_requests
    (id,status,archive_outcome,source_request_id,relation_reason,first_name,last_name,name,email,phone,arrival_date,departure_date,guest_count,message,language,quote_amount_cents,privacy_accepted_at,created_at,updated_at)
    VALUES (${record.id},${record.status ?? "quote_requested"},${record.archiveOutcome ?? null},${record.sourceRequestId ?? null},${record.relationReason ?? null},${record.firstName ?? null},${record.lastName ?? null},${record.name},${record.email},${record.phone??null},${record.arrivalDate},${record.departureDate},${record.guestCount},${record.message ?? ""},${record.language ?? "it"},${record.quoteAmountCents ?? null},${record.privacyAcceptedAt},${createdAt},${updatedAt})`;
  });
}

export async function listAvailabilityRequests(status?: AvailabilityStatus) {
  await ready();
  const rows = status ? await sql`SELECT * FROM availability_requests WHERE status=${status} ORDER BY created_at DESC` : await sql`SELECT * FROM availability_requests ORDER BY created_at DESC`;
  return rows.map(mapRow);
}

export async function updateAvailabilityDetails(input:RequestDetailsInput){
  await ready();const {id,values}=input;
  return sql.begin(async transaction=>{
    const practices=await transaction`SELECT * FROM checkin_practices WHERE request_id=${id} FOR UPDATE`;
    const [row]=await transaction`SELECT * FROM availability_requests WHERE id=${id} FOR UPDATE`;
    if(!row)return {error:"missing" as const};
    const current=mapRow(row);
    if(current.updatedAt!==input.updatedAt)return {error:"changed" as const};
    const changed=requestStayChanged(current,values);
    const [guard]=await transaction.unsafe(`SELECT (${requestStayLockedSql}) AS stay_locked FROM availability_requests r WHERE r.id=$1`,[id]);
    if(changed&&guard.stay_locked)return {error:"registered" as const};
    const overlap=changed&&["accepted","checked_in","police_registered"].includes(current.status);
    if(overlap){
      // Serialize changes of confirmed periods so simultaneous edits cannot claim the same dates unnoticed.
      await transaction`SELECT pg_advisory_xact_lock(86204631)`;
      const conflicts=await transaction`SELECT id,name,arrival_date,departure_date FROM availability_requests WHERE id<>${id} AND status IN ('accepted','checked_in','police_registered') AND ${values.arrivalDate}<departure_date AND ${values.departureDate}>arrival_date`;
      if(conflicts.length&&!input.force)return {error:"conflicts" as const,conflicts:conflicts.map(item=>({id:String(item.id),name:String(item.name),arrivalDate:dateValue(item.arrival_date),departureDate:dateValue(item.departure_date)}))};
    }
    const invalidated=changed&&practices.length>0;
    const status=invalidated&&current.status!=="archived"?"accepted":current.status;
    const updatedAt=new Date(Math.max(Date.now(),Date.parse(input.updatedAt)+1)).toISOString();const eventId=crypto.randomUUID();
    const note=requestDetailsNote(current,values)+(invalidated?" Check-in da ricontrollare.":"")+(input.force&&overlap?" Sovrapposizione confermata dall’operatore.":"");
    const [updated]=await transaction`UPDATE availability_requests SET first_name=${values.firstName},last_name=${values.lastName},name=${`${values.firstName} ${values.lastName}`},email=${values.email},phone=${values.phone||null},arrival_date=${values.arrivalDate},departure_date=${values.departureDate},guest_count=${values.guestCount},language=${values.language},message=${values.message},status=${status},archive_outcome=${status==="archived"?current.archiveOutcome:null},updated_at=${updatedAt} WHERE id=${id} RETURNING *`;
    if(invalidated)await transaction`UPDATE checkin_practices SET state='draft',guest_count=${values.guestCount},version=version+1,validated_apartment_id='',last_error=NULL,updated_at=${updatedAt} WHERE request_id=${id}`;
    const [event]=await transaction`INSERT INTO availability_events (id,request_id,event_type,from_status,to_status,actor_email,note,created_at) VALUES (${eventId},${id},'request_updated',${current.status},${status},${input.actorEmail},${note},${updatedAt}) RETURNING *`;
    return {request:mapRow(updated),event:mapEventRow(event),checkinInvalidated:invalidated};
  });
}

export async function updateAvailabilityStatus(id: string, status: AvailabilityStatus, archiveOutcome: ArchiveOutcome | null = null, actorEmail?: string, note?: string) {
  await ready();
  const current=await sql`SELECT status FROM availability_requests WHERE id=${id}`;
  const updatedAt=new Date().toISOString();
  const rows = await sql`UPDATE availability_requests SET status=${status},archive_outcome=${archiveOutcome},updated_at=${updatedAt} WHERE id=${id} RETURNING *`;
  if(rows.length) await insertEvent({requestId:id,eventType:"status_changed",fromStatus:current[0]?.status==null?null:String(current[0].status),toStatus:status,actorEmail:actorEmail??null,note:note?.trim()||null,createdAt:updatedAt});
  return rows.map(mapRow);
}

export async function deleteAvailabilityRequest(id:string,updatedAt:string):Promise<DeleteRequestResult>{
  await ready();
  return sql.begin(async transaction=>{
    await transaction`SELECT request_id FROM checkin_practices WHERE request_id=${id} FOR UPDATE`;
    const [current]=await transaction`SELECT * FROM availability_requests WHERE id=${id} FOR UPDATE`;
    if(!current)return {status:"missing",storageKeys:[]};
    const [guard]=await transaction.unsafe(`SELECT ${requestDeletionBlockSql} AS block_reason FROM availability_requests r WHERE r.id=$1`,[id]);
    if(guard.block_reason)return {status:String(guard.block_reason) as "linked"|"submitted",storageKeys:[]};
    if(mapRow(current).updatedAt!==updatedAt)return {status:"changed",storageKeys:[]};
    const files=await transaction`SELECT storage_key AS key FROM checkin_documents WHERE request_id=${id} UNION SELECT receipt_key AS key FROM payment_submissions WHERE request_id=${id} AND receipt_key IS NOT NULL`;
    await transaction`DELETE FROM availability_requests WHERE id=${id}`;
    return {status:"deleted",storageKeys:files.map(row=>String(row.key))};
  });
}

export async function recordSentQuote(quote:SentQuote) {
  await ready();
  const createdAt = new Date().toISOString();
  await sql`UPDATE availability_quotes SET active=false WHERE request_id=${quote.requestId}`;
  await sql`INSERT INTO availability_quotes (id,request_id,amount_cents,requested_payment_cents,deposit_percent,balance_percent,subject,body,token_hash,active,created_at) VALUES (${quote.id},${quote.requestId},${quote.amountCents},${quote.requestedPaymentCents},${quote.depositPercent},${quote.balancePercent},${quote.subject},${quote.body},${quote.tokenHash},true,${createdAt})`;
  const rows = await sql`UPDATE availability_requests SET status='quote_sent',archive_outcome=NULL,quote_amount_cents=${quote.amountCents},quote_requested_payment_cents=${quote.requestedPaymentCents},quote_deposit_percent=${quote.depositPercent},quote_balance_percent=${quote.balancePercent},quote_subject=${quote.subject},quote_body=${quote.body},quote_sent_at=${createdAt},updated_at=${createdAt} WHERE id=${quote.requestId} RETURNING *`;
  if(rows.length) await insertEvent({requestId:quote.requestId,eventType:"email_sent",toStatus:"quote_sent",actorEmail:quote.actorEmail??null,note:"Preventivo inviato al cliente",subject:quote.subject,body:quote.body,amountCents:quote.amountCents,createdAt});
  return rows.map(mapRow);
}

export async function updateStayPrice(id:string,amountCents:number,previousAmountCents:number|null,actorEmail:string){
  await ready();
  return sql.begin(async transaction=>{
    const [current]=await transaction`SELECT * FROM availability_requests WHERE id=${id} FOR UPDATE`;
    if(!current)return null;
    const previous=current.quote_amount_cents==null?null:Number(current.quote_amount_cents);
    if(previous!==previousAmountCents)return null;
    if(previous===amountCents)return {request:mapRow(current),event:null};
    const [payments]=await transaction`SELECT COALESCE(SUM(amount_cents),0) AS confirmed FROM availability_events WHERE request_id=${id} AND event_type='payment_confirmed'`;
    const paymentStatus=paymentStatusForTotal(String(current.payment_status) as PaymentStatus,amountCents,Number(payments.confirmed));
    const createdAt=new Date().toISOString();const eventId=crypto.randomUUID();
    const [updated]=await transaction`UPDATE availability_requests SET quote_amount_cents=${amountCents},payment_status=${paymentStatus},updated_at=${createdAt} WHERE id=${id} RETURNING *`;
    const [event]=await transaction`INSERT INTO availability_events (id,request_id,event_type,from_status,to_status,actor_email,note,amount_cents,created_at) VALUES (${eventId},${id},'amount_updated',${current.status},${current.status},${actorEmail},${priceChangeNote(previous,amountCents)},${amountCents},${createdAt}) RETURNING *`;
    return {request:mapRow(updated),event:mapEventRow(event)};
  });
}

export async function recordPaymentConfirmation(input:PaymentConfirmationInput) {
  await ready();
  const current=await sql`SELECT status FROM availability_requests WHERE id=${input.requestId}`;
  const createdAt=new Date().toISOString();
  if(input.fullyPaid)await sql`UPDATE availability_quotes SET active=false WHERE request_id=${input.requestId}`;
  else if(input.nextPaymentTokenHash)await sql`UPDATE availability_quotes SET token_hash=${input.nextPaymentTokenHash} WHERE request_id=${input.requestId} AND active=true`;
  const targetStatus=input.targetStatus||"accepted";
  const paymentStatus=input.fullyPaid?"paid":"partial";
  const rows=await sql`UPDATE availability_requests SET status=${targetStatus},payment_status=${paymentStatus},archive_outcome=NULL,updated_at=${createdAt} WHERE id=${input.requestId} RETURNING *`;
  if(rows.length)await insertEvent({requestId:input.requestId,eventType:"payment_confirmed",fromStatus:current[0]?.status==null?null:String(current[0].status),toStatus:targetStatus,actorEmail:input.actorEmail,note:"Pagamento verificato e conferma inviata al cliente",subject:input.subject,body:input.body,amountCents:input.amountCents,createdAt});
  return rows.map(mapRow);
}

export async function recordGuestCommunication(input:GuestCommunicationInput) {
  await ready();
  const createdAt=new Date().toISOString();
  if(input.paymentTokenHash)await sql`UPDATE availability_quotes SET token_hash=${input.paymentTokenHash},active=true WHERE id=(SELECT id FROM availability_quotes WHERE request_id=${input.requestId} ORDER BY created_at DESC LIMIT 1)`;
  const rows=await sql`UPDATE availability_requests SET updated_at=${createdAt} WHERE id=${input.requestId} RETURNING *`;
  if(rows.length)await insertEvent({requestId:input.requestId,eventType:input.eventType,toStatus:String(rows[0].status),actorEmail:input.actorEmail,note:input.note,subject:input.subject,body:input.body,createdAt});
  return rows.map(mapRow);
}

export async function recordCheckinSubmission(requestId:string,submission:CheckinSubmissionRecord,actorEmail?:string) {
  await ready();
  const current=await sql`SELECT status FROM availability_requests WHERE id=${requestId}`;const existing=await sql`SELECT version FROM checkin_practices WHERE request_id=${requestId}`;const createdAt=new Date().toISOString();
  const rows=await sql.begin(async transaction=>{
    await transaction`INSERT INTO checkin_practices (request_id,state,language,guest_count,group_type,arrival_time,transport,tourism_type,arrival_notes,privacy_accepted_at,source,version,validated_apartment_id,created_at,updated_at) VALUES (${requestId},'ready',${submission.language},${submission.guestCount},${submission.groupType},${submission.arrivalTime},${submission.transport},${submission.tourismType},${submission.arrivalNotes},${submission.privacyAcceptedAt},${actorEmail?"operator":"guest"},1,'',${createdAt},${createdAt}) ON CONFLICT (request_id) DO UPDATE SET state='ready',language=EXCLUDED.language,guest_count=EXCLUDED.guest_count,group_type=EXCLUDED.group_type,arrival_time=EXCLUDED.arrival_time,transport=EXCLUDED.transport,tourism_type=EXCLUDED.tourism_type,arrival_notes=EXCLUDED.arrival_notes,privacy_accepted_at=EXCLUDED.privacy_accepted_at,source=EXCLUDED.source,version=checkin_practices.version+1,last_error=NULL,validated_apartment_id='',send_attempted_at=NULL,send_outcome_json=NULL,sent_at=NULL,updated_at=EXCLUDED.updated_at`;
    await transaction`DELETE FROM checkin_guests WHERE request_id=${requestId}`;
    for(const guest of submission.guests)await transaction`INSERT INTO checkin_guests (id,request_id,ordinal,alloggiati_type,first_name,last_name,birth_date,sex_code,citizenship_code,birth_country_code,birth_place_code,residence_country_code,residence_place_code,document_type_code,document_number,issue_place_code) VALUES (${`${requestId}:${guest.ordinal}`},${requestId},${guest.ordinal},${guest.alloggiatiType},${guest.firstName},${guest.lastName},${guest.birthDate},${guest.sexCode},${guest.citizenshipCode},${guest.birthCountryCode},${guest.birthPlaceCode},${guest.residenceCountryCode},${guest.residencePlaceCode},${guest.documentTypeCode},${guest.documentNumber},${guest.issuePlaceCode})`;
    return transaction`UPDATE availability_requests SET status='checked_in',archive_outcome=NULL,updated_at=${createdAt} WHERE id=${requestId} RETURNING *`;
  });
  if(rows.length)await insertEvent({requestId,eventType:existing.length?"checkin_updated":"checkin_submitted",fromStatus:current[0]?.status==null?null:String(current[0].status),toStatus:"checked_in",actorEmail:actorEmail??null,note:existing.length?(actorEmail?"Check-in aggiornato dall’operatore":"Check-in aggiornato dall’ospite"):(actorEmail?"Check-in compilato dall’operatore":"Check-in online completato dall’ospite"),body:JSON.stringify(submission),createdAt});
  return rows.map(mapRow);
}

export async function getCheckinSubmission(requestId:string){
  await ready();const practices=await sql`SELECT * FROM checkin_practices WHERE request_id=${requestId} LIMIT 1`;const practice=practices[0];if(!practice)return null;
  const guests=await sql`SELECT * FROM checkin_guests WHERE request_id=${requestId} ORDER BY ordinal`;const values:Record<string,string>={"arrival-time":String(practice.arrival_time),transport:String(practice.transport),tourismType:String(practice.tourism_type||"NON SPECIFICATO"),"arrival-notes":String(practice.arrival_notes||"")};
  for(const guest of guests){const ordinal=Number(guest.ordinal);const prefix=ordinal===0?"lead":`guest-${ordinal}`;values[`${prefix}-name`]=String(guest.first_name);values[`${prefix}-surname`]=String(guest.last_name);values[`${prefix}-birth`]=dateValue(guest.birth_date);values[`${prefix}-sex`]=String(guest.sex_code);values[`${prefix}-citizenship`]=String(guest.citizenship_code);values[`${prefix}-birthCountry`]=String(guest.birth_country_code);if(guest.birth_place_code!=null)values[`${prefix}-birthPlace`]=String(guest.birth_place_code);if(guest.residence_country_code!=null)values[`${prefix}-residenceCountry`]=String(guest.residence_country_code);if(guest.residence_place_code!=null)values[`${prefix}-residencePlace`]=String(guest.residence_place_code);if(guest.document_type_code!=null)values[`${prefix}-documentType`]=String(guest.document_type_code);if(guest.document_number!=null)values[`${prefix}-documentNumber`]=String(guest.document_number);if(guest.issue_place_code!=null)values[`${prefix}-issuePlace`]=String(guest.issue_place_code);}
  return {state:String(practice.state),language:String(practice.language),guestCount:Number(practice.guest_count),groupType:String(practice.group_type),version:Number(practice.version),lastError:practice.last_error==null?null:String(practice.last_error),validatedApartmentId:String(practice.validated_apartment_id||""),sendAttemptedAt:practice.send_attempted_at==null?null:(practice.send_attempted_at instanceof Date?practice.send_attempted_at.toISOString():String(practice.send_attempted_at)),sentAt:practice.sent_at==null?null:(practice.sent_at instanceof Date?practice.sent_at.toISOString():String(practice.sent_at)),values};
}

export async function listCheckinDocuments(requestId:string):Promise<CheckinDocument[]>{
  await ready();const rows=await sql`SELECT * FROM checkin_documents WHERE request_id=${requestId} ORDER BY created_at`;
  return rows.map(mapCheckinDocument);
}

export async function replaceCheckinDocuments(requestId:string,documents:CheckinDocumentInput[]){
  await ready();await sql.begin(async transaction=>{await transaction`DELETE FROM checkin_documents WHERE request_id=${requestId}`;for(const document of documents)await transaction`INSERT INTO checkin_documents (id,request_id,guest_ordinal,storage_key,original_name,content_type,size,uploaded_by,created_at) VALUES (${document.id},${document.requestId},${document.guestOrdinal??0},${document.storageKey},${document.originalName},${document.contentType},${document.size},${document.uploadedBy},${document.createdAt??new Date().toISOString()})`;});return documents;
}

export async function getCheckinDocument(id:string):Promise<CheckinDocument|null>{
  await ready();const rows=await sql`SELECT * FROM checkin_documents WHERE id=${id} LIMIT 1`;return rows[0]?mapCheckinDocument(rows[0]):null;
}

export async function deleteCheckinDocumentMetadata(id:string):Promise<CheckinDocument|null>{
  await ready();const rows=await sql`DELETE FROM checkin_documents WHERE id=${id} RETURNING *`;return rows[0]?mapCheckinDocument(rows[0]):null;
}

export async function recordAlloggiatiTestResult(input:AlloggiatiTestAudit){
  await ready();const createdAt=new Date().toISOString();
  await sql`UPDATE checkin_practices SET state=${input.success?"validated":"error"},last_error=${input.success?null:input.message},validated_apartment_id=${input.success?(input.apartmentId||""):""},updated_at=${createdAt} WHERE request_id=${input.requestId} AND version=${input.checkinVersion} AND send_attempted_at IS NULL`;
  return insertEvent({requestId:input.requestId,eventType:"alloggiati_tested",actorEmail:input.actorEmail,note:input.success?`Test Alloggiati superato: ${input.validCount}/${input.totalCount} schedine valide`:`Test Alloggiati non superato: ${input.validCount}/${input.totalCount} schedine valide`,body:JSON.stringify({success:input.success,validCount:input.validCount,totalCount:input.totalCount,message:input.message,details:input.details,checkinVersion:input.checkinVersion,apartmentId:input.apartmentId||null}),createdAt});
}

export async function beginAlloggiatiSend(requestId:string,checkinVersion:number,apartmentId:string,attemptedAt:string){
  await ready();const rows=await sql`UPDATE checkin_practices SET state='sending',send_attempted_at=${attemptedAt},send_outcome_json=NULL,last_error=NULL,updated_at=${attemptedAt} WHERE request_id=${requestId} AND version=${checkinVersion} AND state='validated' AND validated_apartment_id=${apartmentId} AND send_attempted_at IS NULL RETURNING request_id`;return rows.length===1;
}

export async function recordAlloggiatiSendResult(input:AlloggiatiSendAudit){
  await ready();const completedAt=new Date().toISOString();const outcome=JSON.stringify({success:input.success,validCount:input.validCount,totalCount:input.totalCount,message:input.message,details:input.details,checkinVersion:input.checkinVersion,apartmentId:input.apartmentId||null,attemptedAt:input.attemptedAt,completedAt});
  const updated=await sql.begin(async transaction=>{const practice=await transaction`UPDATE checkin_practices SET state=${input.success?"sent":"error"},last_error=${input.success?null:input.message},send_outcome_json=${outcome},sent_at=${input.success?completedAt:null},updated_at=${completedAt} WHERE request_id=${input.requestId} AND version=${input.checkinVersion} AND state='sending' AND send_attempted_at=${input.attemptedAt} RETURNING request_id`;if(!practice.length)return false;if(input.success)await transaction`UPDATE availability_requests SET status='police_registered',archive_outcome=NULL,updated_at=${completedAt} WHERE id=${input.requestId}`;return true;});
  if(!updated)return false;await insertEvent({requestId:input.requestId,eventType:input.success?"alloggiati_sent":"alloggiati_send_failed",fromStatus:"checked_in",toStatus:input.success?"police_registered":"checked_in",actorEmail:input.actorEmail,note:input.success?`Invio Alloggiati Web completato: ${input.validCount}/${input.totalCount} schedine acquisite`:`Invio Alloggiati Web da verificare: ${input.message}`,body:outcome,createdAt:completedAt});return true;
}

export async function resolveAlloggiatiSendAttempt(requestId:string,resolution:AlloggiatiSendResolution,actorEmail:string){
  await ready();const current=await sql`SELECT state,send_attempted_at FROM checkin_practices WHERE request_id=${requestId} LIMIT 1`;if(!current.length||current[0].send_attempted_at==null||!["sending","error"].includes(String(current[0].state)))return false;const resolvedAt=new Date().toISOString();
  await sql.begin(async transaction=>{if(resolution==="received"){await transaction`UPDATE checkin_practices SET state='sent',sent_at=${resolvedAt},last_error=NULL,updated_at=${resolvedAt} WHERE request_id=${requestId}`;await transaction`UPDATE availability_requests SET status='police_registered',archive_outcome=NULL,updated_at=${resolvedAt} WHERE id=${requestId}`;}else await transaction`UPDATE checkin_practices SET state='ready',validated_apartment_id='',send_attempted_at=NULL,send_outcome_json=NULL,last_error=NULL,sent_at=NULL,updated_at=${resolvedAt} WHERE request_id=${requestId}`;});
  const previousAttemptedAt=current[0].send_attempted_at instanceof Date?current[0].send_attempted_at.toISOString():String(current[0].send_attempted_at);await insertEvent({requestId,eventType:"alloggiati_send_resolved",fromStatus:"checked_in",toStatus:resolution==="received"?"police_registered":"checked_in",actorEmail,note:resolution==="received"?"Esito verificato manualmente sul portale: schedine acquisite":"Esito verificato manualmente sul portale: nessuna schedina acquisita, nuovo test richiesto",body:JSON.stringify({resolution,previousAttemptedAt,resolvedAt}),createdAt:resolvedAt});return true;
}

export async function findActiveQuoteByTokenHash(tokenHash:string):Promise<PublicQuote|null> {
  await ready();
  const rows=await sql`SELECT q.id AS quote_id,q.request_id,r.quote_amount_cents AS amount_cents,LEAST(r.quote_amount_cents,COALESCE(q.requested_payment_cents,ROUND(r.quote_amount_cents*.3))) AS requested_payment_cents,r.name,r.email,r.arrival_date,r.departure_date,r.guest_count,r.language,r.status,COALESCE((SELECT SUM(e.amount_cents) FROM availability_events e WHERE e.request_id=q.request_id AND e.event_type='payment_confirmed'),0) AS confirmed_amount_cents FROM availability_quotes q JOIN availability_requests r ON r.id=q.request_id WHERE q.token_hash=${tokenHash} AND q.active=true AND r.quote_amount_cents IS NOT NULL LIMIT 1`;
  if(!rows.length)return null;
  const row=rows[0];
  return {quoteId:String(row.quote_id),requestId:String(row.request_id),name:String(row.name),email:String(row.email),arrivalDate:dateValue(row.arrival_date),departureDate:dateValue(row.departure_date),guestCount:Number(row.guest_count),language:String(row.language),amountCents:Number(row.amount_cents),requestedPaymentCents:row.requested_payment_cents==null?Math.round(Number(row.amount_cents)*.3):Number(row.requested_payment_cents),confirmedAmountCents:Number(row.confirmed_amount_cents),status:String(row.status) as AvailabilityStatus};
}

export async function createPaymentSubmission(input:PaymentSubmissionInput) {
  await ready();
  const current=await sql`SELECT status FROM availability_requests WHERE id=${input.requestId}`;
  await sql`INSERT INTO payment_submissions (id,quote_id,request_id,method,paid_amount_cents,paid_at,payment_reference,message,receipt_key,receipt_name,receipt_content_type,receipt_size,created_at) VALUES (${input.id},${input.quoteId},${input.requestId},${input.method},${input.paidAmountCents},${input.paidAt},${input.paymentReference},${input.message},${input.receiptKey},${input.receiptName},${input.receiptContentType},${input.receiptSize},${input.createdAt})`;
  const rows=await sql`UPDATE availability_requests SET payment_status='reported',archive_outcome=NULL,updated_at=${input.createdAt} WHERE id=${input.requestId} RETURNING *`;
  const methodLabel=input.method==="paypal"?"PayPal":"bonifico bancario";
  const reference=input.paymentReference?` · Riferimento: ${input.paymentReference}`:"";
  await insertEvent({id:crypto.randomUUID(),requestId:input.requestId,eventType:"payment_reported",fromStatus:current[0]?.status==null?null:String(current[0].status),toStatus:current[0]?.status==null?null:String(current[0].status),note:`Pagamento comunicato tramite ${methodLabel} · Data: ${input.paidAt}${reference}`,body:input.message||null,amountCents:input.paidAmountCents,attachmentId:input.receiptKey?input.id:null,attachmentName:input.receiptName,createdAt:input.createdAt});
  return rows.map(mapRow);
}

export async function getPaymentReceipt(id:string) {
  await ready();
  const rows=await sql`SELECT receipt_key,receipt_name,receipt_content_type,receipt_size FROM payment_submissions WHERE id=${id} LIMIT 1`;
  if(!rows.length||rows[0].receipt_key==null)return null;
  return {key:String(rows[0].receipt_key),name:String(rows[0].receipt_name||"ricevuta"),contentType:String(rows[0].receipt_content_type||"application/octet-stream"),size:rows[0].receipt_size==null?null:Number(rows[0].receipt_size)};
}

export async function getAlloggiatiReceipt(receiptDate:string):Promise<AlloggiatiReceipt|null>{
  await ready();const rows=await sql`SELECT * FROM alloggiati_receipts WHERE receipt_date=${receiptDate} LIMIT 1`;return rows[0]?mapAlloggiatiReceipt(rows[0]):null;
}

export async function saveAlloggiatiReceipt(receipt:AlloggiatiReceipt):Promise<AlloggiatiReceipt>{
  await ready();const rows=await sql`INSERT INTO alloggiati_receipts (receipt_date,storage_key,content_type,size,archived_at) VALUES (${receipt.receiptDate},${receipt.storageKey},${receipt.contentType},${receipt.size},${receipt.archivedAt}) ON CONFLICT (receipt_date) DO UPDATE SET storage_key=EXCLUDED.storage_key,content_type=EXCLUDED.content_type,size=EXCLUDED.size,archived_at=EXCLUDED.archived_at RETURNING *`;return mapAlloggiatiReceipt(rows[0]);
}

export async function getAlloggiatiReceiptForRequest(requestId:string):Promise<LinkedAlloggiatiReceipt|null>{
  await ready();const rows=await sql`SELECT l.request_id,l.linked_at,r.* FROM alloggiati_receipt_links l JOIN alloggiati_receipts r ON r.receipt_date=l.receipt_date WHERE l.request_id=${requestId} LIMIT 1`;if(!rows[0])return null;return{...mapAlloggiatiReceipt(rows[0]),requestId:String(rows[0].request_id),linkedAt:rows[0].linked_at instanceof Date?rows[0].linked_at.toISOString():String(rows[0].linked_at)};
}

export async function linkAlloggiatiReceiptToRequest(link:AlloggiatiReceiptLink):Promise<AlloggiatiReceiptLink>{
  await ready();const rows=await sql`INSERT INTO alloggiati_receipt_links (request_id,receipt_date,linked_at) VALUES (${link.requestId},${link.receiptDate},${link.linkedAt}) ON CONFLICT (request_id) DO UPDATE SET receipt_date=EXCLUDED.receipt_date,linked_at=EXCLUDED.linked_at RETURNING *`;return{requestId:String(rows[0].request_id),receiptDate:dateValue(rows[0].receipt_date),linkedAt:rows[0].linked_at instanceof Date?rows[0].linked_at.toISOString():String(rows[0].linked_at)};
}

export async function recordAvailabilityEvent(event:NewAvailabilityEvent){await ready();await insertEvent(event);return event;}
export async function listAvailabilityEvents(){await ready();const rows=await sql`SELECT * FROM availability_events ORDER BY created_at ASC`;return rows.map(mapEventRow);}

async function initializePostgres(client: Sql) {
  await client`CREATE TABLE IF NOT EXISTS alloggiati_lookup_values (id text PRIMARY KEY,table_name text NOT NULL,item_key text NOT NULL,item_value text NOT NULL,UNIQUE(table_name,item_key))`;
  await client`CREATE INDEX IF NOT EXISTS idx_alloggiati_lookup_table ON alloggiati_lookup_values (table_name)`;
  await client`ALTER TABLE alloggiati_lookup_values ADD COLUMN IF NOT EXISTS metadata_json text NOT NULL DEFAULT '{}'`;
  await client`ALTER TABLE alloggiati_lookup_values ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true`;
  await client`ALTER TABLE alloggiati_lookup_values ADD COLUMN IF NOT EXISTS synced_at timestamptz NOT NULL DEFAULT now()`;
  await client`CREATE TABLE IF NOT EXISTS availability_requests (
    id text PRIMARY KEY,status text NOT NULL DEFAULT 'quote_requested',archive_outcome text,
    first_name text,last_name text,name text NOT NULL,email text NOT NULL,arrival_date date NOT NULL,departure_date date NOT NULL,
    guest_count integer NOT NULL CHECK (guest_count BETWEEN 1 AND 4),message text NOT NULL DEFAULT '',language text NOT NULL DEFAULT 'it',
    privacy_accepted_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),CHECK (departure_date > arrival_date))`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS archive_outcome text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid'`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS source_request_id text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS relation_reason text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS first_name text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS last_name text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS phone text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS quote_amount_cents integer`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS quote_requested_payment_cents integer`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS quote_deposit_percent integer`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS quote_balance_percent integer`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS quote_subject text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS quote_body text`;
  await client`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS quote_sent_at timestamptz`;
  await client`CREATE TABLE IF NOT EXISTS checkin_practices (request_id text PRIMARY KEY REFERENCES availability_requests(id) ON DELETE CASCADE,state text NOT NULL DEFAULT 'draft',language text NOT NULL DEFAULT 'it',guest_count integer NOT NULL,group_type text NOT NULL,arrival_time text NOT NULL,transport text NOT NULL,tourism_type text NOT NULL DEFAULT 'NON SPECIFICATO',arrival_notes text NOT NULL DEFAULT '',privacy_accepted_at timestamptz NOT NULL,source text NOT NULL,version integer NOT NULL DEFAULT 1,last_error text,sent_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now())`;
  await client`ALTER TABLE checkin_practices ADD COLUMN IF NOT EXISTS tourism_type text NOT NULL DEFAULT 'NON SPECIFICATO'`;
  await client`ALTER TABLE checkin_practices ADD COLUMN IF NOT EXISTS send_attempted_at timestamptz`;
  await client`ALTER TABLE checkin_practices ADD COLUMN IF NOT EXISTS send_outcome_json text`;
  await client`ALTER TABLE checkin_practices ADD COLUMN IF NOT EXISTS validated_apartment_id text NOT NULL DEFAULT ''`;
  await client`CREATE TABLE IF NOT EXISTS checkin_guests (id text PRIMARY KEY,request_id text NOT NULL REFERENCES checkin_practices(request_id) ON DELETE CASCADE,ordinal integer NOT NULL,alloggiati_type text NOT NULL,first_name text NOT NULL,last_name text NOT NULL,birth_date date NOT NULL,sex_code text NOT NULL,citizenship_code text NOT NULL,birth_country_code text NOT NULL,birth_place_code text,residence_country_code text,residence_place_code text,document_type_code text,document_number text,issue_place_code text,UNIQUE(request_id,ordinal))`;
  await client`ALTER TABLE checkin_guests ADD COLUMN IF NOT EXISTS residence_country_code text`;
  await client`ALTER TABLE checkin_guests ADD COLUMN IF NOT EXISTS residence_place_code text`;
  await client`CREATE INDEX IF NOT EXISTS idx_checkin_guests_request ON checkin_guests (request_id)`;
  await client`CREATE TABLE IF NOT EXISTS checkin_documents (id text PRIMARY KEY,request_id text NOT NULL REFERENCES availability_requests(id) ON DELETE CASCADE,guest_ordinal integer NOT NULL DEFAULT 0,storage_key text NOT NULL,original_name text NOT NULL,content_type text NOT NULL,size integer NOT NULL,uploaded_by text NOT NULL CHECK (uploaded_by IN ('guest','operator')),created_at timestamptz NOT NULL DEFAULT now())`;
  await client`CREATE INDEX IF NOT EXISTS idx_checkin_documents_request_created ON checkin_documents (request_id,created_at)`;
  await client`CREATE TABLE IF NOT EXISTS alloggiati_receipts (receipt_date date PRIMARY KEY,storage_key text NOT NULL,content_type text NOT NULL DEFAULT 'application/pdf',size integer NOT NULL,archived_at timestamptz NOT NULL DEFAULT now())`;
  await client`CREATE TABLE IF NOT EXISTS alloggiati_receipt_links (request_id text PRIMARY KEY REFERENCES availability_requests(id) ON DELETE CASCADE,receipt_date date NOT NULL REFERENCES alloggiati_receipts(receipt_date) ON DELETE CASCADE,linked_at timestamptz NOT NULL DEFAULT now())`;
  await client`CREATE INDEX IF NOT EXISTS idx_alloggiati_receipt_links_date ON alloggiati_receipt_links (receipt_date)`;
  await client`INSERT INTO alloggiati_receipt_links (request_id,receipt_date,linked_at)
    SELECT c.request_id,r.receipt_date,r.archived_at FROM alloggiati_receipts r JOIN checkin_practices c ON (c.send_attempted_at AT TIME ZONE 'Europe/Rome')::date=r.receipt_date
    WHERE NOT EXISTS (SELECT 1 FROM alloggiati_receipt_links l WHERE l.request_id=c.request_id)
      AND (SELECT COUNT(*) FROM checkin_practices matches WHERE (matches.send_attempted_at AT TIME ZONE 'Europe/Rome')::date=r.receipt_date)=1
    ON CONFLICT (request_id) DO NOTHING`;
  await client`CREATE TABLE IF NOT EXISTS availability_events (id text PRIMARY KEY,request_id text NOT NULL REFERENCES availability_requests(id) ON DELETE CASCADE,event_type text NOT NULL,from_status text,to_status text,actor_email text,note text,subject text,body text,amount_cents integer,attachment_id text,attachment_name text,created_at timestamptz NOT NULL DEFAULT now())`;
  await client`ALTER TABLE availability_events ADD COLUMN IF NOT EXISTS attachment_id text`;
  await client`ALTER TABLE availability_events ADD COLUMN IF NOT EXISTS attachment_name text`;
  await client`CREATE TABLE IF NOT EXISTS availability_quotes (id text PRIMARY KEY,request_id text NOT NULL REFERENCES availability_requests(id) ON DELETE CASCADE,amount_cents integer NOT NULL,requested_payment_cents integer,deposit_percent integer,balance_percent integer,subject text NOT NULL,body text NOT NULL,token_hash text NOT NULL UNIQUE,active boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL DEFAULT now())`;
  await client`ALTER TABLE availability_quotes ADD COLUMN IF NOT EXISTS requested_payment_cents integer`;
  await client`ALTER TABLE availability_quotes ADD COLUMN IF NOT EXISTS deposit_percent integer`;
  await client`ALTER TABLE availability_quotes ADD COLUMN IF NOT EXISTS balance_percent integer`;
  await client`CREATE TABLE IF NOT EXISTS payment_submissions (id text PRIMARY KEY,quote_id text NOT NULL REFERENCES availability_quotes(id) ON DELETE CASCADE,request_id text NOT NULL REFERENCES availability_requests(id) ON DELETE CASCADE,method text NOT NULL CHECK (method IN ('bank_transfer','paypal')),paid_amount_cents integer NOT NULL,paid_at date NOT NULL,payment_reference text NOT NULL DEFAULT '',message text NOT NULL DEFAULT '',receipt_key text,receipt_name text,receipt_content_type text,receipt_size integer,created_at timestamptz NOT NULL DEFAULT now())`;
  await client`ALTER TABLE availability_requests DROP CONSTRAINT IF EXISTS availability_requests_status_check`;
  await client`ALTER TABLE availability_requests DROP CONSTRAINT IF EXISTS availability_requests_archive_outcome_check`;
  await client`ALTER TABLE availability_requests DROP CONSTRAINT IF EXISTS availability_requests_payment_status_check`;
  await client`ALTER TABLE availability_requests DROP CONSTRAINT IF EXISTS availability_requests_relation_reason_check`;
  await client`UPDATE availability_requests SET payment_status='reported' WHERE status='payment_reported'`;
  await client`UPDATE availability_requests r SET status=COALESCE((SELECT e.from_status FROM availability_events e WHERE e.request_id=r.id AND e.event_type='payment_reported' AND e.from_status IS NOT NULL AND e.from_status<>'payment_reported' ORDER BY e.created_at DESC LIMIT 1),'quote_sent') WHERE r.status='payment_reported'`;
  await client`UPDATE availability_requests r SET payment_status='paid' WHERE r.payment_status='unpaid' AND r.quote_amount_cents IS NOT NULL AND COALESCE((SELECT SUM(e.amount_cents) FROM availability_events e WHERE e.request_id=r.id AND e.event_type='payment_confirmed'),0)>=r.quote_amount_cents`;
  await client`UPDATE availability_requests r SET payment_status='partial' WHERE r.payment_status='unpaid' AND COALESCE((SELECT SUM(e.amount_cents) FROM availability_events e WHERE e.request_id=r.id AND e.event_type='payment_confirmed'),0)>0`;
  await client`UPDATE availability_requests SET status=CASE WHEN status='new' THEN 'quote_requested' WHEN status='contacted' THEN 'quote_sent' WHEN status='confirmed' THEN 'accepted' WHEN status='declined' THEN 'archived' ELSE status END`;
  await client`UPDATE availability_requests SET archive_outcome='unavailable' WHERE status='archived' AND archive_outcome IS NULL`;
  await client`ALTER TABLE availability_requests ADD CONSTRAINT availability_requests_status_check CHECK (status IN ('quote_requested','quote_sent','accepted','checked_in','police_registered','archived'))`;
  await client`ALTER TABLE availability_requests ADD CONSTRAINT availability_requests_payment_status_check CHECK (payment_status IN ('unpaid','reported','partial','paid'))`;
  await client`ALTER TABLE availability_requests ADD CONSTRAINT availability_requests_relation_reason_check CHECK (relation_reason IS NULL OR relation_reason IN ('new_stay','stay_change'))`;
  await client`ALTER TABLE availability_requests ADD CONSTRAINT availability_requests_archive_outcome_check CHECK (archive_outcome IS NULL OR archive_outcome IN ('completed','cancelled','unavailable'))`;
  await client`CREATE INDEX IF NOT EXISTS idx_availability_events_request_created ON availability_events (request_id,created_at)`;
  await client`CREATE INDEX IF NOT EXISTS idx_availability_quotes_request_active ON availability_quotes (request_id,active)`;
  await client`CREATE INDEX IF NOT EXISTS idx_payment_submissions_request_created ON payment_submissions (request_id,created_at)`;
  await client`CREATE INDEX IF NOT EXISTS idx_payment_submissions_quote ON payment_submissions (quote_id)`;
  await client`CREATE INDEX IF NOT EXISTS idx_availability_requests_status_created ON availability_requests (status,created_at DESC)`;
  await client`CREATE INDEX IF NOT EXISTS idx_availability_requests_arrival ON availability_requests (arrival_date)`;
}

function mapRow(row: Record<string, unknown>): AvailabilityRecord {
  const iso=(value:unknown)=>value instanceof Date?value.toISOString():String(value);
  return {id:String(row.id),status:String(row.status) as AvailabilityStatus,paymentStatus:String(row.payment_status||"unpaid") as PaymentStatus,archiveOutcome:row.archive_outcome?String(row.archive_outcome) as ArchiveOutcome:null,sourceRequestId:row.source_request_id==null?null:String(row.source_request_id),relationReason:row.relation_reason==null?null:String(row.relation_reason) as "new_stay"|"stay_change",firstName:row.first_name==null?null:String(row.first_name),lastName:row.last_name==null?null:String(row.last_name),name:String(row.name),email:String(row.email),phone:row.phone==null?null:String(row.phone),arrivalDate:dateValue(row.arrival_date),departureDate:dateValue(row.departure_date),guestCount:Number(row.guest_count),message:String(row.message??""),language:String(row.language),quoteAmountCents:row.quote_amount_cents==null?null:Number(row.quote_amount_cents),quoteRequestedPaymentCents:row.quote_requested_payment_cents==null?null:Number(row.quote_requested_payment_cents),quoteDepositPercent:row.quote_deposit_percent==null?null:Number(row.quote_deposit_percent),quoteBalancePercent:row.quote_balance_percent==null?null:Number(row.quote_balance_percent),quoteSubject:row.quote_subject==null?null:String(row.quote_subject),quoteBody:row.quote_body==null?null:String(row.quote_body),quoteSentAt:row.quote_sent_at==null?null:iso(row.quote_sent_at),privacyAcceptedAt:iso(row.privacy_accepted_at),createdAt:iso(row.created_at),updatedAt:iso(row.updated_at)};
}

async function insertEvent(event:NewAvailabilityEvent){await sql`INSERT INTO availability_events (id,request_id,event_type,from_status,to_status,actor_email,note,subject,body,amount_cents,attachment_id,attachment_name,created_at) VALUES (${event.id??crypto.randomUUID()},${event.requestId},${event.eventType},${event.fromStatus??null},${event.toStatus??null},${event.actorEmail??null},${event.note??null},${event.subject??null},${event.body??null},${event.amountCents??null},${event.attachmentId??null},${event.attachmentName??null},${event.createdAt})`;}
function mapEventRow(row:Record<string,unknown>):AvailabilityEvent{const iso=(value:unknown)=>value instanceof Date?value.toISOString():String(value);return{id:String(row.id),requestId:String(row.request_id),eventType:String(row.event_type) as AvailabilityEvent["eventType"],fromStatus:row.from_status==null?null:String(row.from_status),toStatus:row.to_status==null?null:String(row.to_status),actorEmail:row.actor_email==null?null:String(row.actor_email),note:row.note==null?null:String(row.note),subject:row.subject==null?null:String(row.subject),body:row.body==null?null:String(row.body),amountCents:row.amount_cents==null?null:Number(row.amount_cents),attachmentId:row.attachment_id==null?null:String(row.attachment_id),attachmentName:row.attachment_name==null?null:String(row.attachment_name),createdAt:iso(row.created_at)};}
function dateValue(value:unknown){return value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);}
function mapCheckinDocument(row:Record<string,unknown>):CheckinDocument{return{id:String(row.id),requestId:String(row.request_id),guestOrdinal:Number(row.guest_ordinal),storageKey:String(row.storage_key),originalName:String(row.original_name),contentType:String(row.content_type),size:Number(row.size),uploadedBy:String(row.uploaded_by) as "guest"|"operator",createdAt:row.created_at instanceof Date?row.created_at.toISOString():String(row.created_at)};}
function mapAlloggiatiReceipt(row:Record<string,unknown>):AlloggiatiReceipt{return{receiptDate:dateValue(row.receipt_date),storageKey:String(row.storage_key),contentType:String(row.content_type||"application/pdf"),size:Number(row.size),archivedAt:row.archived_at instanceof Date?row.archived_at.toISOString():String(row.archived_at)};}
