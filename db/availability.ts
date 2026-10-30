import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { alloggiatiReceiptLinks, alloggiatiReceipts, availabilityEvents, availabilityQuotes, availabilityRequests, checkinDocuments, checkinGuests, checkinPractices, paymentSubmissions } from "./schema";
import type { CheckinSubmissionRecord } from "../app/lib/checkin-submission";
import {priceChangeNote} from "../app/lib/stay-price.mjs";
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
export type PublicQuote = { quoteId:string; requestId:string; name:string; email:string; arrivalDate:string; departureDate:string; guestCount:number; language:string; amountCents:number; requestedPaymentCents:number; confirmedAmountCents:number; status:AvailabilityStatus };
export type SentQuote = { id:string; requestId:string; amountCents:number; requestedPaymentCents:number; depositPercent:number; balancePercent:number; subject:string; body:string; tokenHash:string; actorEmail?:string };
export type PaymentConfirmationInput = { requestId:string; amountCents:number; subject:string; body:string; actorEmail:string; fullyPaid:boolean; nextPaymentTokenHash?:string|null; targetStatus?:"accepted"|"checked_in"|"police_registered" };
export type GuestCommunicationInput = { requestId:string; eventType:"balance_requested"|"checkin_invited"; subject:string; body:string; note:string; actorEmail:string; paymentTokenHash?:string|null };
export type PaymentSubmissionInput = { id:string; quoteId:string; requestId:string; method:PaymentMethod; paidAmountCents:number; paidAt:string; paymentReference:string; message:string; receiptKey:string|null; receiptName:string|null; receiptContentType:string|null; receiptSize:number|null; createdAt:string };
export type AlloggiatiTestAudit={requestId:string;success:boolean;validCount:number;totalCount:number;message:string;details:unknown;actorEmail:string;checkinVersion:number;apartmentId?:string};
export type AlloggiatiSendAudit={requestId:string;success:boolean;validCount:number;totalCount:number;message:string;details:unknown;actorEmail:string;checkinVersion:number;apartmentId?:string;attemptedAt:string};
export type AlloggiatiSendResolution="received"|"not_received";
export type CheckinDocument=typeof checkinDocuments.$inferSelect;
export type CheckinDocumentInput=typeof checkinDocuments.$inferInsert;
export type AlloggiatiReceipt=typeof alloggiatiReceipts.$inferSelect;
export type AlloggiatiReceiptLink=typeof alloggiatiReceiptLinks.$inferSelect;
export type LinkedAlloggiatiReceipt=AlloggiatiReceipt&{requestId:string;linkedAt:string};

const usesPostgres=()=>Boolean(process.env["DATABASE_URL"]?.trim());
const postgresRepository=()=>import("./availability.postgres");

export async function createAvailabilityRequest(record:NewAvailabilityRecord){
  if(usesPostgres())return (await postgresRepository()).createAvailabilityRequest(record);
  if(record.sourceRequestId){
    const {getD1}=await import(".");const createdAt=record.createdAt??new Date().toISOString();
    const result=await getD1().prepare(`INSERT INTO availability_requests (id,status,payment_status,archive_outcome,source_request_id,relation_reason,first_name,last_name,name,email,phone,arrival_date,departure_date,guest_count,message,language,quote_amount_cents,privacy_accepted_at,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM availability_requests WHERE id=?)`)
      .bind(record.id,record.status??"quote_requested",record.paymentStatus??"unpaid",record.archiveOutcome??null,record.sourceRequestId,record.relationReason??null,record.firstName??null,record.lastName??null,record.name,record.email,record.phone??null,record.arrivalDate,record.departureDate,record.guestCount,record.message??"",record.language??"it",record.quoteAmountCents??null,record.privacyAcceptedAt,createdAt,record.updatedAt??createdAt,record.sourceRequestId).run();
    if(!result.meta.changes)throw new Error("La pratica di origine non esiste più.");
    return result;
  }
  const {getDb}=await import(".");return getDb().insert(availabilityRequests).values(record);
}

export async function listAvailabilityRequests(status?:AvailabilityStatus){
  if(usesPostgres())return (await postgresRepository()).listAvailabilityRequests(status);
  const {getDb}=await import(".");const db=getDb();
  return status?db.select().from(availabilityRequests).where(eq(availabilityRequests.status,status)).orderBy(desc(availabilityRequests.createdAt)):db.select().from(availabilityRequests).orderBy(desc(availabilityRequests.createdAt));
}

export async function updateAvailabilityDetails(input:RequestDetailsInput){
  if(usesPostgres())return (await postgresRepository()).updateAvailabilityDetails(input);
  const {getDb,getD1}=await import(".");const db=getDb();const d1=getD1();const {id,values}=input;
  const [current]=await db.select().from(availabilityRequests).where(eq(availabilityRequests.id,id));
  if(!current)return {error:"missing" as const};
  if(current.updatedAt!==input.updatedAt)return {error:"changed" as const};
  const changed=requestStayChanged(current,values);
  const [practice]=await db.select().from(checkinPractices).where(eq(checkinPractices.requestId,id)).limit(1);
  const guarded=await d1.prepare(`SELECT (${requestStayLockedSql}) AS stay_locked FROM availability_requests r WHERE r.id=?`).bind(id).first() as {stay_locked:number};
  if(changed&&guarded.stay_locked)return {error:"registered" as const};
  const overlap=changed&&["accepted","checked_in","police_registered"].includes(current.status);
  const conflicts=overlap&&!input.force?await listAvailabilityRequests():[];
  const overlapping=conflicts.filter(row=>row.id!==id&&["accepted","checked_in","police_registered"].includes(row.status)&&values.arrivalDate<row.departureDate&&values.departureDate>row.arrivalDate).map(row=>({id:row.id,name:row.name,arrivalDate:row.arrivalDate,departureDate:row.departureDate}));
  if(overlapping.length)return {error:"conflicts" as const,conflicts:overlapping};
  const invalidated=changed&&Boolean(practice);
  const status=invalidated&&current.status!=="archived"?"accepted":current.status;
  const archiveOutcome=status==="archived"?current.archiveOutcome:null;
  const eventId=crypto.randomUUID();const updatedAt=new Date(Math.max(Date.now(),Date.parse(input.updatedAt)+1)).toISOString();
  const note=requestDetailsNote(current,values)+(invalidated?" Check-in da ricontrollare.":"")+(input.force&&overlap?" Sovrapposizione confermata dall’operatore.":"");
  const results=await d1.batch([
    d1.prepare(`INSERT INTO availability_events (id,request_id,event_type,from_status,to_status,actor_email,note,created_at)
      SELECT ?,r.id,'request_updated',r.status,?,?,?,? FROM availability_requests r WHERE r.id=? AND r.updated_at=?
      AND (?=0 OR NOT (${requestStayLockedSql}))
      AND (?=0 OR ?=1 OR NOT EXISTS (SELECT 1 FROM availability_requests other WHERE other.id<>r.id AND other.status IN ('accepted','checked_in','police_registered') AND ?<other.departure_date AND ?>other.arrival_date))`)
      .bind(eventId,status,input.actorEmail,note,updatedAt,id,input.updatedAt,Number(changed),Number(overlap),Number(input.force),values.arrivalDate,values.departureDate),
    d1.prepare(`UPDATE availability_requests SET first_name=?,last_name=?,name=?,email=?,phone=?,arrival_date=?,departure_date=?,guest_count=?,language=?,message=?,status=?,archive_outcome=?,updated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM availability_events WHERE id=?)`)
      .bind(values.firstName,values.lastName,`${values.firstName} ${values.lastName}`,values.email,values.phone||null,values.arrivalDate,values.departureDate,values.guestCount,values.language,values.message,status,archiveOutcome,updatedAt,id,eventId),
    d1.prepare(`UPDATE checkin_practices SET state='draft',guest_count=?,version=version+1,validated_apartment_id='',last_error=NULL,updated_at=? WHERE request_id=? AND ?=1 AND EXISTS (SELECT 1 FROM availability_events WHERE id=?)`)
      .bind(values.guestCount,updatedAt,id,Number(invalidated),eventId),
  ]);
  if(!results[0].meta.changes)return {error:"changed" as const};
  const [request]=await db.select().from(availabilityRequests).where(eq(availabilityRequests.id,id));
  const [event]=await db.select().from(availabilityEvents).where(eq(availabilityEvents.id,eventId));
  return {request,event,checkinInvalidated:invalidated};
}

export async function updateAvailabilityStatus(id:string,status:AvailabilityStatus,archiveOutcome:ArchiveOutcome|null=null,actorEmail?:string,note?:string){
  if(usesPostgres())return (await postgresRepository()).updateAvailabilityStatus(id,status,archiveOutcome,actorEmail,note);
  const {getDb}=await import(".");const db=getDb();const current=await db.select().from(availabilityRequests).where(eq(availabilityRequests.id,id));const updatedAt=new Date().toISOString();
  const updated=await db.update(availabilityRequests).set({status,archiveOutcome,updatedAt}).where(eq(availabilityRequests.id,id)).returning();
  if(updated.length)await recordAvailabilityEvent({requestId:id,eventType:"status_changed",fromStatus:current[0]?.status??null,toStatus:status,actorEmail:actorEmail??null,note:note?.trim()||null,createdAt:updatedAt});
  return updated;
}

export async function deleteAvailabilityRequest(id:string,updatedAt:string):Promise<DeleteRequestResult>{
  if(usesPostgres())return (await postgresRepository()).deleteAvailabilityRequest(id,updatedAt);
  const {getD1}=await import(".");const d1=getD1();
  const results=await d1.batch([
    d1.prepare(`SELECT r.id,r.updated_at,${requestDeletionBlockSql} AS block_reason FROM availability_requests r WHERE r.id=?`).bind(id),
    d1.prepare(`SELECT storage_key AS key FROM checkin_documents WHERE request_id=? UNION SELECT receipt_key AS key FROM payment_submissions WHERE request_id=? AND receipt_key IS NOT NULL`).bind(id,id),
    d1.prepare(`DELETE FROM availability_requests AS r WHERE r.id=? AND r.updated_at=? AND (${requestDeletionBlockSql}) IS NULL RETURNING id`).bind(id,updatedAt),
  ]);
  if(results[2].results.length)return {status:"deleted",storageKeys:results[1].results.map((row:{key:unknown})=>String(row.key))};
  const current=results[0].results[0];
  if(!current)return {status:"missing",storageKeys:[]};
  return {status:current.block_reason?current.block_reason as "linked"|"submitted":"changed",storageKeys:[]};
}

export async function updateStayPrice(id:string,amountCents:number,previousAmountCents:number|null,actorEmail:string){
  if(usesPostgres())return (await postgresRepository()).updateStayPrice(id,amountCents,previousAmountCents,actorEmail);
  const {getD1,getDb}=await import(".");const d1=getD1();const db=getDb();
  const createdAt=new Date().toISOString();const eventId=crypto.randomUUID();
  const results=await d1.batch([
    d1.prepare(`INSERT INTO availability_events (id,request_id,event_type,from_status,to_status,actor_email,note,amount_cents,created_at)
      SELECT ?,id,'amount_updated',status,status,?,?,?,? FROM availability_requests WHERE id=? AND quote_amount_cents IS ? AND quote_amount_cents IS NOT ?`)
      .bind(eventId,actorEmail,priceChangeNote(previousAmountCents,amountCents),amountCents,createdAt,id,previousAmountCents,amountCents),
    d1.prepare(`UPDATE availability_requests SET quote_amount_cents=?,updated_at=?,payment_status=CASE
      WHEN payment_status='reported' THEN 'reported'
      WHEN COALESCE((SELECT SUM(amount_cents) FROM availability_events WHERE request_id=? AND event_type='payment_confirmed'),0)>=? THEN 'paid'
      WHEN COALESCE((SELECT SUM(amount_cents) FROM availability_events WHERE request_id=? AND event_type='payment_confirmed'),0)>0 THEN 'partial'
      ELSE 'unpaid' END WHERE id=? AND quote_amount_cents IS ? RETURNING id`)
      .bind(amountCents,createdAt,id,amountCents,id,id,previousAmountCents),
  ]);
  if(!results[1].results.length)return null;
  const [request]=await db.select().from(availabilityRequests).where(eq(availabilityRequests.id,id));
  const [event]=await db.select().from(availabilityEvents).where(eq(availabilityEvents.id,eventId));
  return {request,event:event??null};
}

export async function recordSentQuote(quote:SentQuote){
  if(usesPostgres())return (await postgresRepository()).recordSentQuote(quote);
  const {getDb}=await import(".");const db=getDb();const createdAt=new Date().toISOString();
  await db.update(availabilityQuotes).set({active:false}).where(eq(availabilityQuotes.requestId,quote.requestId));
  await db.insert(availabilityQuotes).values({id:quote.id,requestId:quote.requestId,amountCents:quote.amountCents,requestedPaymentCents:quote.requestedPaymentCents,depositPercent:quote.depositPercent,balancePercent:quote.balancePercent,subject:quote.subject,body:quote.body,tokenHash:quote.tokenHash,active:true,createdAt});
  const updated=await db.update(availabilityRequests).set({status:"quote_sent",archiveOutcome:null,quoteAmountCents:quote.amountCents,quoteRequestedPaymentCents:quote.requestedPaymentCents,quoteDepositPercent:quote.depositPercent,quoteBalancePercent:quote.balancePercent,quoteSubject:quote.subject,quoteBody:quote.body,quoteSentAt:createdAt,updatedAt:createdAt}).where(eq(availabilityRequests.id,quote.requestId)).returning();
  if(updated.length)await recordAvailabilityEvent({requestId:quote.requestId,eventType:"email_sent",toStatus:"quote_sent",actorEmail:quote.actorEmail??null,note:"Preventivo inviato al cliente",subject:quote.subject,body:quote.body,amountCents:quote.amountCents,createdAt});
  return updated;
}

export async function recordPaymentConfirmation(input:PaymentConfirmationInput){
  if(usesPostgres())return (await postgresRepository()).recordPaymentConfirmation(input);
  const {getDb}=await import(".");const db=getDb();const current=await db.select().from(availabilityRequests).where(eq(availabilityRequests.id,input.requestId));const createdAt=new Date().toISOString();
  if(input.fullyPaid)await db.update(availabilityQuotes).set({active:false}).where(eq(availabilityQuotes.requestId,input.requestId));
  else if(input.nextPaymentTokenHash)await db.update(availabilityQuotes).set({tokenHash:input.nextPaymentTokenHash}).where(and(eq(availabilityQuotes.requestId,input.requestId),eq(availabilityQuotes.active,true)));
  const targetStatus=input.targetStatus||"accepted";
  const updated=await db.update(availabilityRequests).set({status:targetStatus,paymentStatus:input.fullyPaid?"paid":"partial",archiveOutcome:null,updatedAt:createdAt}).where(eq(availabilityRequests.id,input.requestId)).returning();
  if(updated.length)await recordAvailabilityEvent({requestId:input.requestId,eventType:"payment_confirmed",fromStatus:current[0]?.status??null,toStatus:targetStatus,actorEmail:input.actorEmail,note:"Pagamento verificato e conferma inviata al cliente",subject:input.subject,body:input.body,amountCents:input.amountCents,createdAt});
  return updated;
}

export async function recordGuestCommunication(input:GuestCommunicationInput){
  if(usesPostgres())return (await postgresRepository()).recordGuestCommunication(input);
  const {getDb}=await import(".");const db=getDb();const createdAt=new Date().toISOString();
  if(input.paymentTokenHash){
    const [latest]=await db.select({id:availabilityQuotes.id}).from(availabilityQuotes).where(eq(availabilityQuotes.requestId,input.requestId)).orderBy(desc(availabilityQuotes.createdAt)).limit(1);
    if(latest)await db.update(availabilityQuotes).set({tokenHash:input.paymentTokenHash,active:true}).where(eq(availabilityQuotes.id,latest.id));
  }
  const updated=await db.update(availabilityRequests).set({updatedAt:createdAt}).where(eq(availabilityRequests.id,input.requestId)).returning();
  if(updated.length)await recordAvailabilityEvent({requestId:input.requestId,eventType:input.eventType,toStatus:updated[0].status,actorEmail:input.actorEmail,note:input.note,subject:input.subject,body:input.body,createdAt});
  return updated;
}

export async function recordCheckinSubmission(requestId:string,submission:CheckinSubmissionRecord,actorEmail?:string){
  if(usesPostgres())return (await postgresRepository()).recordCheckinSubmission(requestId,submission,actorEmail);
  const {getDb}=await import(".");const db=getDb();const current=await db.select().from(availabilityRequests).where(eq(availabilityRequests.id,requestId));const existing=await db.select().from(checkinPractices).where(eq(checkinPractices.requestId,requestId));const createdAt=new Date().toISOString();
  const practice={requestId,state:"ready" as const,language:submission.language,guestCount:submission.guestCount,groupType:submission.groupType,arrivalTime:submission.arrivalTime,transport:submission.transport,tourismType:submission.tourismType,arrivalNotes:submission.arrivalNotes,privacyAcceptedAt:submission.privacyAcceptedAt,source:actorEmail?"operator" as const:"guest" as const,version:(existing[0]?.version||0)+1,lastError:null,validatedApartmentId:"",updatedAt:createdAt};
  await db.insert(checkinPractices).values({...practice,createdAt:existing[0]?.createdAt||createdAt}).onConflictDoUpdate({target:checkinPractices.requestId,set:practice});
  await db.delete(checkinGuests).where(eq(checkinGuests.requestId,requestId));
  if(submission.guests.length)await db.insert(checkinGuests).values(submission.guests.map(guest=>({id:`${requestId}:${guest.ordinal}`,requestId,...guest})));
  const updated=await db.update(availabilityRequests).set({status:"checked_in",archiveOutcome:null,updatedAt:createdAt}).where(eq(availabilityRequests.id,requestId)).returning();
  if(updated.length)await recordAvailabilityEvent({requestId,eventType:existing.length?"checkin_updated":"checkin_submitted",fromStatus:current[0]?.status??null,toStatus:"checked_in",actorEmail:actorEmail??null,note:existing.length?(actorEmail?"Check-in aggiornato dall’operatore":"Check-in aggiornato dall’ospite"):(actorEmail?"Check-in compilato dall’operatore":"Check-in online completato dall’ospite"),body:JSON.stringify(submission),createdAt});
  return updated;
}

export async function getCheckinSubmission(requestId:string){
  if(usesPostgres())return (await postgresRepository()).getCheckinSubmission(requestId);
  const {getDb}=await import(".");const db=getDb();const practices=await db.select().from(checkinPractices).where(eq(checkinPractices.requestId,requestId));const practice=practices[0];if(!practice)return null;
  const guests=await db.select().from(checkinGuests).where(eq(checkinGuests.requestId,requestId)).orderBy(asc(checkinGuests.ordinal));
  return checkinDraft(practice,guests);
}

export async function listCheckinDocuments(requestId:string):Promise<CheckinDocument[]>{
  if(usesPostgres())return (await postgresRepository()).listCheckinDocuments(requestId);
  const {getDb}=await import(".");return getDb().select().from(checkinDocuments).where(eq(checkinDocuments.requestId,requestId)).orderBy(asc(checkinDocuments.createdAt));
}

export async function replaceCheckinDocuments(requestId:string,documents:CheckinDocumentInput[]){
  if(usesPostgres())return (await postgresRepository()).replaceCheckinDocuments(requestId,documents);
  const {getDb}=await import(".");const db=getDb();await db.delete(checkinDocuments).where(eq(checkinDocuments.requestId,requestId));if(documents.length)await db.insert(checkinDocuments).values(documents);return documents;
}

export async function getCheckinDocument(id:string):Promise<CheckinDocument|null>{
  if(usesPostgres())return (await postgresRepository()).getCheckinDocument(id);
  const {getDb}=await import(".");return (await getDb().select().from(checkinDocuments).where(eq(checkinDocuments.id,id)).limit(1))[0]||null;
}

export async function deleteCheckinDocumentMetadata(id:string):Promise<CheckinDocument|null>{
  if(usesPostgres())return (await postgresRepository()).deleteCheckinDocumentMetadata(id);
  const {getDb}=await import(".");return (await getDb().delete(checkinDocuments).where(eq(checkinDocuments.id,id)).returning())[0]||null;
}

export async function recordAlloggiatiTestResult(input:AlloggiatiTestAudit){
  if(usesPostgres())return (await postgresRepository()).recordAlloggiatiTestResult(input);
  const {getDb}=await import(".");const db=getDb();const createdAt=new Date().toISOString();
  await db.update(checkinPractices).set({state:input.success?"validated":"error",lastError:input.success?null:input.message,validatedApartmentId:input.success?(input.apartmentId||""):"",updatedAt:createdAt}).where(and(eq(checkinPractices.requestId,input.requestId),eq(checkinPractices.version,input.checkinVersion),isNull(checkinPractices.sendAttemptedAt)));
  return recordAvailabilityEvent({requestId:input.requestId,eventType:"alloggiati_tested",actorEmail:input.actorEmail,note:input.success?`Test Alloggiati superato: ${input.validCount}/${input.totalCount} schedine valide`:`Test Alloggiati non superato: ${input.validCount}/${input.totalCount} schedine valide`,body:JSON.stringify({success:input.success,validCount:input.validCount,totalCount:input.totalCount,message:input.message,details:input.details,checkinVersion:input.checkinVersion,apartmentId:input.apartmentId||null}),createdAt});
}

export async function beginAlloggiatiSend(requestId:string,checkinVersion:number,apartmentId:string,attemptedAt:string){
  if(usesPostgres())return (await postgresRepository()).beginAlloggiatiSend(requestId,checkinVersion,apartmentId,attemptedAt);
  const {getDb}=await import(".");const rows=await getDb().update(checkinPractices).set({state:"sending",sendAttemptedAt:attemptedAt,sendOutcomeJson:null,lastError:null,updatedAt:attemptedAt}).where(and(eq(checkinPractices.requestId,requestId),eq(checkinPractices.version,checkinVersion),eq(checkinPractices.state,"validated"),eq(checkinPractices.validatedApartmentId,apartmentId),isNull(checkinPractices.sendAttemptedAt))).returning();return rows.length===1;
}

export async function recordAlloggiatiSendResult(input:AlloggiatiSendAudit){
  if(usesPostgres())return (await postgresRepository()).recordAlloggiatiSendResult(input);
  const {getDb}=await import(".");const db=getDb();const completedAt=new Date().toISOString();const outcome=JSON.stringify({success:input.success,validCount:input.validCount,totalCount:input.totalCount,message:input.message,details:input.details,checkinVersion:input.checkinVersion,apartmentId:input.apartmentId||null,attemptedAt:input.attemptedAt,completedAt});
  const practice=await db.update(checkinPractices).set({state:input.success?"sent":"error",lastError:input.success?null:input.message,sendOutcomeJson:outcome,sentAt:input.success?completedAt:null,updatedAt:completedAt}).where(and(eq(checkinPractices.requestId,input.requestId),eq(checkinPractices.version,input.checkinVersion),eq(checkinPractices.state,"sending"),eq(checkinPractices.sendAttemptedAt,input.attemptedAt))).returning();
  if(!practice.length)return false;
  if(input.success)await db.update(availabilityRequests).set({status:"police_registered",archiveOutcome:null,updatedAt:completedAt}).where(eq(availabilityRequests.id,input.requestId));
  await recordAvailabilityEvent({requestId:input.requestId,eventType:input.success?"alloggiati_sent":"alloggiati_send_failed",fromStatus:"checked_in",toStatus:input.success?"police_registered":"checked_in",actorEmail:input.actorEmail,note:input.success?`Invio Alloggiati Web completato: ${input.validCount}/${input.totalCount} schedine acquisite`:`Invio Alloggiati Web da verificare: ${input.message}`,body:outcome,createdAt:completedAt});
  return true;
}

export async function resolveAlloggiatiSendAttempt(requestId:string,resolution:AlloggiatiSendResolution,actorEmail:string){
  if(usesPostgres())return (await postgresRepository()).resolveAlloggiatiSendAttempt(requestId,resolution,actorEmail);
  const {getDb}=await import(".");const db=getDb();const current=(await db.select().from(checkinPractices).where(eq(checkinPractices.requestId,requestId)).limit(1))[0];if(!current?.sendAttemptedAt||!["sending","error"].includes(current.state))return false;const resolvedAt=new Date().toISOString();
  if(resolution==="received"){await db.update(checkinPractices).set({state:"sent",sentAt:resolvedAt,lastError:null,updatedAt:resolvedAt}).where(eq(checkinPractices.requestId,requestId));await db.update(availabilityRequests).set({status:"police_registered",archiveOutcome:null,updatedAt:resolvedAt}).where(eq(availabilityRequests.id,requestId));}
  else await db.update(checkinPractices).set({state:"ready",validatedApartmentId:"",sendAttemptedAt:null,sendOutcomeJson:null,lastError:null,sentAt:null,updatedAt:resolvedAt}).where(eq(checkinPractices.requestId,requestId));
  await recordAvailabilityEvent({requestId,eventType:"alloggiati_send_resolved",fromStatus:"checked_in",toStatus:resolution==="received"?"police_registered":"checked_in",actorEmail,note:resolution==="received"?"Esito verificato manualmente sul portale: schedine acquisite":"Esito verificato manualmente sul portale: nessuna schedina acquisita, nuovo test richiesto",body:JSON.stringify({resolution,previousAttemptedAt:current.sendAttemptedAt,resolvedAt}),createdAt:resolvedAt});return true;
}

export async function findActiveQuoteByTokenHash(tokenHash:string):Promise<PublicQuote|null>{
  if(usesPostgres())return (await postgresRepository()).findActiveQuoteByTokenHash(tokenHash);
  const {getDb}=await import(".");const db=getDb();const rows=await db.select({quoteId:availabilityQuotes.id,requestId:availabilityQuotes.requestId,amountCents:availabilityRequests.quoteAmountCents,requestedPaymentCents:availabilityQuotes.requestedPaymentCents,name:availabilityRequests.name,email:availabilityRequests.email,arrivalDate:availabilityRequests.arrivalDate,departureDate:availabilityRequests.departureDate,guestCount:availabilityRequests.guestCount,language:availabilityRequests.language,status:availabilityRequests.status}).from(availabilityQuotes).innerJoin(availabilityRequests,eq(availabilityQuotes.requestId,availabilityRequests.id)).where(and(eq(availabilityQuotes.tokenHash,tokenHash),eq(availabilityQuotes.active,true))).limit(1);
  if(!rows[0])return null;const row=rows[0];const confirmed=await db.select({amountCents:availabilityEvents.amountCents}).from(availabilityEvents).where(and(eq(availabilityEvents.requestId,rows[0].requestId),eq(availabilityEvents.eventType,"payment_confirmed")));
  if(row.amountCents==null)return null;
  return {...row,amountCents:row.amountCents,requestedPaymentCents:Math.min(row.amountCents,row.requestedPaymentCents??Math.round(row.amountCents*.3)),confirmedAmountCents:confirmed.reduce((total,event)=>total+(event.amountCents||0),0)};
}

export async function createPaymentSubmission(input:PaymentSubmissionInput){
  if(usesPostgres())return (await postgresRepository()).createPaymentSubmission(input);
  const {getDb}=await import(".");const db=getDb();const current=await db.select().from(availabilityRequests).where(eq(availabilityRequests.id,input.requestId));
  await db.insert(paymentSubmissions).values(input);
  const updated=await db.update(availabilityRequests).set({paymentStatus:"reported",archiveOutcome:null,updatedAt:input.createdAt}).where(eq(availabilityRequests.id,input.requestId)).returning();
  const methodLabel=input.method==="paypal"?"PayPal":"bonifico bancario";const reference=input.paymentReference?` · Riferimento: ${input.paymentReference}`:"";
  await recordAvailabilityEvent({requestId:input.requestId,eventType:"payment_reported",fromStatus:current[0]?.status??null,toStatus:current[0]?.status??null,note:`Pagamento comunicato tramite ${methodLabel} · Data: ${input.paidAt}${reference}`,body:input.message||null,amountCents:input.paidAmountCents,attachmentId:input.receiptKey?input.id:null,attachmentName:input.receiptName,createdAt:input.createdAt});
  return updated;
}

export async function getPaymentReceipt(id:string){
  if(usesPostgres())return (await postgresRepository()).getPaymentReceipt(id);
  const {getDb}=await import(".");const rows=await getDb().select({key:paymentSubmissions.receiptKey,name:paymentSubmissions.receiptName,contentType:paymentSubmissions.receiptContentType,size:paymentSubmissions.receiptSize}).from(paymentSubmissions).where(eq(paymentSubmissions.id,id)).limit(1);const row=rows[0];
  return !row?.key?null:{key:row.key,name:row.name||"ricevuta",contentType:row.contentType||"application/octet-stream",size:row.size};
}

export async function getAlloggiatiReceipt(receiptDate:string):Promise<AlloggiatiReceipt|null>{
  if(usesPostgres())return (await postgresRepository()).getAlloggiatiReceipt(receiptDate);
  const {getDb}=await import(".");return (await getDb().select().from(alloggiatiReceipts).where(eq(alloggiatiReceipts.receiptDate,receiptDate)).limit(1))[0]||null;
}

export async function saveAlloggiatiReceipt(receipt:AlloggiatiReceipt):Promise<AlloggiatiReceipt>{
  if(usesPostgres())return (await postgresRepository()).saveAlloggiatiReceipt(receipt);
  const {getDb}=await import(".");const rows=await getDb().insert(alloggiatiReceipts).values(receipt).onConflictDoUpdate({target:alloggiatiReceipts.receiptDate,set:{storageKey:receipt.storageKey,contentType:receipt.contentType,size:receipt.size,archivedAt:receipt.archivedAt}}).returning();return rows[0];
}

export async function getAlloggiatiReceiptForRequest(requestId:string):Promise<LinkedAlloggiatiReceipt|null>{
  if(usesPostgres())return (await postgresRepository()).getAlloggiatiReceiptForRequest(requestId);
  const {getDb}=await import(".");const rows=await getDb().select({requestId:alloggiatiReceiptLinks.requestId,linkedAt:alloggiatiReceiptLinks.linkedAt,receiptDate:alloggiatiReceipts.receiptDate,storageKey:alloggiatiReceipts.storageKey,contentType:alloggiatiReceipts.contentType,size:alloggiatiReceipts.size,archivedAt:alloggiatiReceipts.archivedAt}).from(alloggiatiReceiptLinks).innerJoin(alloggiatiReceipts,eq(alloggiatiReceiptLinks.receiptDate,alloggiatiReceipts.receiptDate)).where(eq(alloggiatiReceiptLinks.requestId,requestId)).limit(1);return rows[0]||null;
}

export async function linkAlloggiatiReceiptToRequest(link:AlloggiatiReceiptLink):Promise<AlloggiatiReceiptLink>{
  if(usesPostgres())return (await postgresRepository()).linkAlloggiatiReceiptToRequest(link);
  const {getDb}=await import(".");const rows=await getDb().insert(alloggiatiReceiptLinks).values(link).onConflictDoUpdate({target:alloggiatiReceiptLinks.requestId,set:{receiptDate:link.receiptDate,linkedAt:link.linkedAt}}).returning();return rows[0];
}

export async function recordAvailabilityEvent(event:NewAvailabilityEvent){
  if(usesPostgres())return (await postgresRepository()).recordAvailabilityEvent(event);
  const record={...event,id:event.id??crypto.randomUUID()};const {getDb}=await import(".");await getDb().insert(availabilityEvents).values(record);return record;
}
export async function listAvailabilityEvents(){
  if(usesPostgres())return (await postgresRepository()).listAvailabilityEvents();
  const {getDb}=await import(".");return getDb().select().from(availabilityEvents).orderBy(asc(availabilityEvents.createdAt));
}

function checkinDraft(practice:typeof checkinPractices.$inferSelect,guests:Array<typeof checkinGuests.$inferSelect>){
  const values:Record<string,string>={"arrival-time":practice.arrivalTime,transport:practice.transport,tourismType:practice.tourismType,"arrival-notes":practice.arrivalNotes};
  for(const guest of guests){const prefix=guest.ordinal===0?"lead":`guest-${guest.ordinal}`;values[`${prefix}-name`]=guest.firstName;values[`${prefix}-surname`]=guest.lastName;values[`${prefix}-birth`]=guest.birthDate;values[`${prefix}-sex`]=guest.sexCode;values[`${prefix}-citizenship`]=guest.citizenshipCode;values[`${prefix}-birthCountry`]=guest.birthCountryCode;if(guest.birthPlaceCode)values[`${prefix}-birthPlace`]=guest.birthPlaceCode;if(guest.residenceCountryCode)values[`${prefix}-residenceCountry`]=guest.residenceCountryCode;if(guest.residencePlaceCode)values[`${prefix}-residencePlace`]=guest.residencePlaceCode;if(guest.documentTypeCode)values[`${prefix}-documentType`]=guest.documentTypeCode;if(guest.documentNumber)values[`${prefix}-documentNumber`]=guest.documentNumber;if(guest.issuePlaceCode)values[`${prefix}-issuePlace`]=guest.issuePlaceCode;}
  return {state:practice.state,language:practice.language,guestCount:practice.guestCount,groupType:practice.groupType,version:practice.version,lastError:practice.lastError,validatedApartmentId:practice.validatedApartmentId,sendAttemptedAt:practice.sendAttemptedAt,sentAt:practice.sentAt,values};
}
