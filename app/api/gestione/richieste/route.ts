import { headers } from "next/headers";
import { createAvailabilityRequest, deleteAvailabilityRequest, listAvailabilityEvents, listAvailabilityRequests, recordAvailabilityEvent, updateAvailabilityStatus, updateStayPrice, updateAvailabilityDetails, type AvailabilityStatus } from "../../../../db/availability";
import { privateUserFromCookie } from "../../../lib/google-auth";
import { todayAtProperty } from "../../../lib/property-date";
import {normalizeRequestDetails,validRequestPhone,requestDetailsErrors} from "../../../lib/request-details.mjs";
import {parseStayPrice} from "../../../lib/stay-price.mjs";
import {removeRequestAttachments,requestDeletionMessages} from "../../../lib/request-deletion.mjs";
import {deleteReceipt} from "../../../lib/receipt-storage";

const statuses = ["quote_requested", "quote_sent", "accepted", "checked_in", "police_registered", "archived"] as const;
const outcomes = ["completed", "cancelled", "unavailable"] as const;
type RequestStatus = typeof statuses[number];

export async function DELETE(request:Request){
  const user=await authorizedUser();
  if(!user)return Response.json({message:"Accesso non autorizzato."},{status:401});
  const data=await request.json().catch(()=>null) as {id?:unknown;updatedAt?:unknown;confirmation?:unknown}|null;
  if(!data||typeof data.id!=="string"||!data.id||data.id.length>128||typeof data.updatedAt!=="string"||!Number.isFinite(Date.parse(data.updatedAt))||data.confirmation!=="ELIMINA DEFINITIVAMENTE")return Response.json({message:"Conferma esplicita di eliminazione mancante o richiesta non valida."},{status:400});
  try{
    const result=await deleteAvailabilityRequest(data.id,data.updatedAt);
    if(result.status!=="deleted"&&result.status!=="missing")return Response.json({message:requestDeletionMessages[result.status]},{status:409});
    const failed=await removeRequestAttachments(result.storageKeys,data.id,deleteReceipt);
    if(failed.length)console.error("request_attachment_cleanup_failed",{requestId:data.id,keys:failed,actorEmail:user.email});
    return Response.json({deletedId:data.id,message:failed.length?"Richiesta eliminata definitivamente. Alcuni allegati non sono stati rimossi dall’archivio file: la pulizia richiede un controllo tecnico.":"Richiesta eliminata definitivamente."});
  }catch(error){console.error("request_delete_failed",error instanceof Error?error.message:"unknown");return Response.json({message:"Non è stato possibile confermare l’eliminazione. Ricarica la pagina per verificare e riprova."},{status:500});}
}

async function authorizedUser() {
  const requestHeaders = await headers();
  return privateUserFromCookie(requestHeaders.get("cookie"));
}

function isIsoDate(value:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const date=new Date(`${value}T12:00:00Z`);return !Number.isNaN(date.valueOf())&&date.toISOString().slice(0,10)===value;}

const blockingStatuses:AvailabilityStatus[]=["accepted","checked_in","police_registered"];
function findConflicts(rows:Awaited<ReturnType<typeof listAvailabilityRequests>>,arrivalDate:string,departureDate:string,excludeId?:string){
  return rows.filter(item=>item.id!==excludeId&&blockingStatuses.includes(item.status)&&arrivalDate<item.departureDate&&departureDate>item.arrivalDate).map(item=>({id:item.id,name:item.name,arrivalDate:item.arrivalDate,departureDate:item.departureDate,status:item.status}));
}

export async function GET(request: Request) {
  if (!await authorizedUser()) return Response.json({ message: "Accesso non autorizzato." }, { status: 401 });
  const status = new URL(request.url).searchParams.get("status");
  const rows = await listAvailabilityRequests(status && statuses.includes(status as RequestStatus) ? status as AvailabilityStatus : undefined);
  return Response.json({ requests: rows });
}

export async function POST(request: Request) {
  const user = await authorizedUser();
  if (!user) return Response.json({ message: "Accesso non autorizzato." }, { status: 401 });
  const data = await request.json().catch(() => null) as { mode?:unknown; sourceId?:unknown; relationReason?:unknown; firstName?:unknown; lastName?:unknown; email?:unknown; phone?:unknown; arrivalDate?:unknown; departureDate?:unknown; guestCount?:unknown; language?:unknown; source?:unknown; note?:unknown; force?:unknown; amount?:unknown } | null;
  if(data?.mode==="direct"){
    const languages=["it","en","fr","es","de"] as const;
    const sources=["phone","booking","airbnb","walk_in","other"] as const;
    const firstName=typeof data.firstName==="string"?data.firstName.trim().slice(0,100):"";
    const lastName=typeof data.lastName==="string"?data.lastName.trim().slice(0,100):"";
    const name=`${firstName} ${lastName}`.trim();
    const email=typeof data.email==="string"?data.email.trim().toLowerCase().slice(0,320):"";
    const phone=typeof data.phone==="string"?data.phone.trim():"";
    if(!validRequestPhone(data.phone))return Response.json({message:"Inserisci un numero di telefono valido oppure lascia il campo vuoto."},{status:400});
    const guestCount=Number(data.guestCount);
    const hasAmount=data.amount!==undefined&&data.amount!=="";
    const quoteAmountCents=hasAmount?parseStayPrice(data.amount):null;
    if(hasAmount&&quoteAmountCents==null)return Response.json({message:"Inserisci un prezzo totale valido, ad esempio 450,00."},{status:400});
    if(!firstName||!lastName||typeof data.arrivalDate!=="string"||typeof data.departureDate!=="string"||typeof data.language!=="string"||!languages.includes(data.language as typeof languages[number])||typeof data.source!=="string"||!sources.includes(data.source as typeof sources[number]))return Response.json({message:"Controlla i dati del soggiorno."},{status:400});
    if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return Response.json({message:"Inserisci un indirizzo email valido oppure lascia il campo vuoto."},{status:400});
    if(!isIsoDate(data.arrivalDate)||!isIsoDate(data.departureDate)||data.departureDate<=data.arrivalDate||!Number.isInteger(guestCount)||guestCount<1||guestCount>4)return Response.json({message:"Controlla le date e il numero degli ospiti."},{status:400});
    const rows=await listAvailabilityRequests();
    const conflicts=findConflicts(rows,data.arrivalDate,data.departureDate);
    if(conflicts.length&&data.force!==true)return Response.json({message:"Esiste già una prenotazione confermata nello stesso periodo.",conflicts},{status:409});
    const sourceLabels={phone:"Telefono",booking:"Booking.com",airbnb:"Airbnb",walk_in:"Contatto diretto",other:"Altro"} as const;
    const source=data.source as keyof typeof sourceLabels;
    const note=typeof data.note==="string"?data.note.trim().slice(0,2000):"";
    const now=new Date().toISOString();
    const id=crypto.randomUUID();
    const overlapNote=conflicts.length?`Sovrapposizione confermata manualmente con: ${conflicts.map(item=>`${item.name} (${item.arrivalDate}–${item.departureDate})`).join(", ")}.`:"";
    const message=[`Inserimento diretto · Provenienza: ${sourceLabels[source]}`,note,overlapNote].filter(Boolean).join("\n\n");
    await createAvailabilityRequest({id,status:"accepted",paymentStatus:"unpaid",sourceRequestId:null,relationReason:"new_stay",firstName,lastName,name,email,phone:phone||null,arrivalDate:data.arrivalDate,departureDate:data.departureDate,guestCount,message,language:data.language as typeof languages[number],quoteAmountCents,privacyAcceptedAt:now,createdAt:now,updatedAt:now});
    const event=await recordAvailabilityEvent({requestId:id,eventType:"request_created",toStatus:"accepted",actorEmail:user.email,note:[`Soggiorno diretto inserito dall’operatore · Provenienza: ${sourceLabels[source]} · ${data.arrivalDate}–${data.departureDate}`,note,overlapNote].filter(Boolean).join("\n\n"),amountCents:quoteAmountCents,createdAt:now});
    const created=(await listAvailabilityRequests()).find(item=>item.id===id);
    if(!created)return Response.json({message:"Creazione non completata."},{status:500});
    return Response.json({request:created,events:[event]},{status:201});
  }
  const reasons = ["new_stay", "stay_change"] as const;
  if (!data || typeof data.sourceId !== "string" || typeof data.relationReason !== "string" || !reasons.includes(data.relationReason as typeof reasons[number]) || typeof data.arrivalDate !== "string" || typeof data.departureDate !== "string") return Response.json({ message: "Controlla i dati della nuova pratica." }, { status: 400 });
  const guestCount = Number(data.guestCount);
  if (!isIsoDate(data.arrivalDate) || !isIsoDate(data.departureDate) || data.arrivalDate < todayAtProperty() || data.departureDate <= data.arrivalDate || !Number.isInteger(guestCount) || guestCount < 1 || guestCount > 4) return Response.json({ message: "Controlla le date e il numero degli ospiti." }, { status: 400 });
  const source = (await listAvailabilityRequests()).find(item => item.id === data.sourceId);
  if (!source) return Response.json({ message: "Pratica di origine non trovata." }, { status: 404 });
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const relationReason = data.relationReason as typeof reasons[number];
  const note = typeof data.note === "string" ? data.note.trim().slice(0, 2000) : "";
  await createAvailabilityRequest({ id, status:"quote_requested", paymentStatus:"unpaid", sourceRequestId:source.id, relationReason, firstName:source.firstName, lastName:source.lastName, name:source.name, email:source.email, phone:source.phone, arrivalDate:data.arrivalDate, departureDate:data.departureDate, guestCount, message:note, language:source.language, privacyAcceptedAt:source.privacyAcceptedAt, createdAt:now, updatedAt:now });
  const relationLabel = relationReason === "stay_change" ? "Variazione soggiorno" : "Nuovo soggiorno";
  const createdEvent = await recordAvailabilityEvent({ requestId:id, eventType:"request_created", toStatus:"quote_requested", actorEmail:user.email, note:relationLabel+" collegato alla pratica precedente · "+data.arrivalDate+"–"+data.departureDate+(note?"\n\n"+note:""), createdAt:now });
  const sourceEvent = await recordAvailabilityEvent({ requestId:source.id, eventType:"related_request_created", fromStatus:source.status, toStatus:source.status, actorEmail:user.email, note:relationLabel+" creato per il periodo "+data.arrivalDate+"–"+data.departureDate+". La pratica originale resta invariata.", createdAt:now });
  const created = (await listAvailabilityRequests()).find(item => item.id === id);
  if (!created) return Response.json({ message:"Creazione non completata." }, { status:500 });
  return Response.json({ request:created, events:[createdEvent,sourceEvent] }, { status:201 });
}

export async function PATCH(request: Request) {
  const user = await authorizedUser();
  if (!user) return Response.json({ message: "Accesso non autorizzato." }, { status: 401 });
  const data = await request.json().catch(() => null) as { id?: unknown; status?: unknown; archiveOutcome?: unknown; note?: unknown; force?:unknown; action?:unknown; amount?:unknown; previousAmountCents?:unknown; updatedAt?:unknown; values?:unknown } | null;
  if(data?.action==="details"){
    if(typeof data.id!=="string"||typeof data.updatedAt!=="string"||!Number.isFinite(Date.parse(data.updatedAt)))return Response.json({message:"Richiesta non valida."},{status:400});
    const normalized=normalizeRequestDetails(data.values);
    if(!normalized.values)return Response.json({message:normalized.error},{status:400});
    try{
      const result=await updateAvailabilityDetails({id:data.id,updatedAt:data.updatedAt,values:normalized.values,actorEmail:user.email,force:data.force===true});
      if(result.error){if(result.error==="missing")return Response.json({message:"Richiesta non trovata."},{status:404});return Response.json({message:requestDetailsErrors[result.error],conflicts:"conflicts" in result?result.conflicts:undefined},{status:409});}
      return Response.json(result);
    }catch(error){console.error("request_details_update_failed",error instanceof Error?error.message:"unknown");return Response.json({message:"Aggiornamento non riuscito. Riprova."},{status:500});}
  }
  if(data?.action==="amount"){
    const amountCents=parseStayPrice(data.amount);
    if(typeof data.id!=="string"||amountCents==null||(data.previousAmountCents!==null&&(!Number.isInteger(data.previousAmountCents)||Number(data.previousAmountCents)<0||Number(data.previousAmountCents)>2147483647)))return Response.json({message:"Inserisci un prezzo totale valido, ad esempio 450,00."},{status:400});
    try{
      const existing=(await listAvailabilityRequests()).find(item=>item.id===data.id);
      if(!existing)return Response.json({message:"Richiesta non trovata."},{status:404});
      const result=await updateStayPrice(data.id,amountCents,data.previousAmountCents as number|null,user.email);
      if(!result)return Response.json({message:"L’importo è stato aggiornato da un altro operatore. Ricarica la pagina prima di riprovare."},{status:409});
      return Response.json(result);
    }catch(error){console.error("stay_price_update_failed",error instanceof Error?error.message:"unknown");return Response.json({message:"Salvataggio dell’importo non riuscito. Riprova."},{status:500});}
  }
  if (!data || typeof data.id !== "string" || typeof data.status !== "string" || !statuses.includes(data.status as RequestStatus) || (data.status === "archived" && (typeof data.archiveOutcome !== "string" || !outcomes.includes(data.archiveOutcome as typeof outcomes[number])))) {
    return Response.json({ message: "Aggiornamento non valido." }, { status: 400 });
  }
  let note = typeof data.note === "string" ? data.note.trim().slice(0, 10000) : "";
  if(data.status==="accepted"){
    const rows=await listAvailabilityRequests();
    const target=rows.find(item=>item.id===data.id);
    if(!target)return Response.json({message:"Richiesta non trovata."},{status:404});
    const conflicts=findConflicts(rows,target.arrivalDate,target.departureDate,target.id);
    if(conflicts.length&&data.force!==true)return Response.json({message:"Esiste già una prenotazione confermata nello stesso periodo.",conflicts},{status:409});
    if(conflicts.length)note=[note,`Sovrapposizione confermata manualmente con: ${conflicts.map(item=>`${item.name} (${item.arrivalDate}–${item.departureDate})`).join(", ")}.`].filter(Boolean).join("\n\n").slice(0,10000);
  }
  const result = await updateAvailabilityStatus(data.id, data.status as AvailabilityStatus, data.status === "archived" ? data.archiveOutcome as "completed"|"cancelled"|"unavailable" : null, user.email, note);
  if (!result.length) return Response.json({ message: "Richiesta non trovata." }, { status: 404 });
  const event = (await listAvailabilityEvents()).filter(item=>item.requestId===data.id).at(-1);
  return Response.json({ request: result[0], event, updatedBy: user.email });
}
