"use client";

import { useMemo, useState } from "react";
import { authenticatedFetch } from "./authenticated-fetch";
import {StayPriceEditor} from "./StayPriceEditor";
import {RequestDeleteButton} from "./RequestDeleteButton";
import {RequestEditButton} from "./RequestEditButton";
import type {RequestDetails} from "../lib/request-details.mjs";
import type {AvailabilityEvent as StoredAvailabilityEvent} from "../../db/availability";

export type AvailabilityRequest = {
  id: string; status: Status; paymentStatus: PaymentStatus; archiveOutcome: ArchiveOutcome | null; sourceRequestId:string|null; relationReason:RelationReason|null; firstName:string|null; lastName:string|null; name: string; email: string; phone:string|null; arrivalDate: string;
  departureDate: string; guestCount: number; message: string; language: string;
  quoteAmountCents: number | null; quoteRequestedPaymentCents:number|null; quoteDepositPercent:number|null; quoteBalancePercent:number|null; quoteSubject: string | null; quoteBody: string | null; quoteSentAt: string | null;
  createdAt: string; updatedAt: string;
};
export type AvailabilityEvent = StoredAvailabilityEvent;
export type Status = "quote_requested" | "quote_sent" | "accepted" | "checked_in" | "police_registered" | "archived";
export type PaymentStatus = "unpaid" | "reported" | "partial" | "paid";
export type ArchiveOutcome = "completed" | "cancelled" | "unavailable";
type RelationReason="new_stay"|"stay_change";
type DirectSource="phone"|"booking"|"airbnb"|"walk_in"|"other";
type TabId=Status|"payment_reported";
type MoveResult={ok:boolean;conflicts?:{id:string;name:string;arrivalDate:string;departureDate:string}[]};
const emptyDirectDraft={firstName:"",lastName:"",email:"",phone:"",arrivalDate:"",departureDate:"",guestCount:"1",language:"it",source:"phone" as DirectSource,note:"",amount:""};
const tabs: { id: TabId; label: string; empty: string }[] = [
  { id: "quote_requested", label: "Richieste preventivo", empty: "Nessuna richiesta da valutare." },
  { id: "quote_sent", label: "Preventivi inviati", empty: "Nessun preventivo inviato." },
  { id: "payment_reported", label: "Pagamenti da verificare", empty: "Nessun pagamento da verificare." },
  { id: "accepted", label: "Prenotazioni accettate", empty: "Nessuna prenotazione accettata." },
  { id: "checked_in", label: "Check-in eseguiti", empty: "Nessun check-in eseguito." },
  { id: "police_registered", label: "Questura registrata", empty: "Nessuna registrazione Questura completata." },
  { id: "archived", label: "Archiviate", empty: "L’archivio è vuoto." },
];

export default function RequestsDashboard({ initialRequests, initialEvents, today }: { initialRequests: AvailabilityRequest[]; initialEvents:AvailabilityEvent[]; today:string }) {
  const [requests, setRequests] = useState(initialRequests);
  const [events, setEvents] = useState(initialEvents);
  const [active, setActive] = useState<TabId>("quote_requested");
  const [archiveFilter, setArchiveFilter] = useState<"all" | ArchiveOutcome>("completed");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [quoteFor, setQuoteFor] = useState<string | null>(null);
  const [quoteDraft, setQuoteDraft] = useState({ subject:"", body:"", price:"", requestedPayment:"", depositPercent:30, balancePercent:70 });
  const [confirmationFor,setConfirmationFor]=useState<string|null>(null);
  const [confirmationDraft,setConfirmationDraft]=useState({subject:"",body:"",amount:""});
  const [communicationFor,setCommunicationFor]=useState<{id:string;kind:"balance"|"checkin"}|null>(null);
  const [communicationDraft,setCommunicationDraft]=useState({subject:"",body:""});
  const [relatedFor,setRelatedFor]=useState<{item:AvailabilityRequest;reason:RelationReason}|null>(null);
  const [relatedDraft,setRelatedDraft]=useState({arrivalDate:"",departureDate:"",guestCount:"1",note:""});
  const [directOpen,setDirectOpen]=useState(false);
  const [directDraft,setDirectDraft]=useState(emptyDirectDraft);
  const [directConflicts,setDirectConflicts]=useState<MoveResult["conflicts"]>(undefined);
  const visible = useMemo(() => requests.filter(item => matchesTab(item,active) && !(active === "archived" && archiveFilter !== "all" && item.archiveOutcome !== archiveFilter)).sort(active==="archived"?compareArchivedRecent:compareStayPeriod), [requests, active, archiveFilter]);
  async function move(id: string, status: Status, archiveOutcome?: ArchiveOutcome, note?:string, force=false):Promise<MoveResult> {
    setBusy(id); setNotice("");
    try{
      const response = await authenticatedFetch("/api/gestione/richieste", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, status, archiveOutcome, note, force }) });
      const data = await response.json().catch(() => ({}));
      if(response.status===409&&Array.isArray(data.conflicts))return {ok:false,conflicts:data.conflicts};
      if (response.ok) { setRequests(current => current.map(item => item.id === id ? data.request : item)); if(data.event)setEvents(current=>[...current,data.event]); setNotice("Stato aggiornato."); return {ok:true}; }
      setNotice(data.message || "Aggiornamento non riuscito.");return {ok:false};
    }catch{setNotice("Aggiornamento non riuscito. Controlla la connessione e riprova.");return {ok:false};}
    finally{setBusy(null);}
  }
  async function saveAmount(item:AvailabilityRequest,amount:string,previousAmountCents:number|null){
    setBusy(item.id);setNotice("");
    try{
    const response=await authenticatedFetch("/api/gestione/richieste",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:item.id,action:"amount",amount,previousAmountCents})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.request)throw new Error(data.message||"Salvataggio dell’importo non riuscito. Riprova.");
    setRequests(current=>current.map(row=>row.id===item.id?data.request:row));
    if(data.event)setEvents(current=>[...current,data.event]);
    if(quoteFor===item.id)setQuoteDraft(current=>({...current,price:(data.request.quoteAmountCents/100).toFixed(2).replace(".",","),requestedPayment:paymentFromPercentage(String(data.request.quoteAmountCents/100),current.depositPercent)}));
    setNotice("Prezzo totale concordato aggiornato.");
    }finally{setBusy(null);}
  }
  async function removeRequest(item:AvailabilityRequest){
    setBusy(item.id);setNotice("");
    try{
      const response=await authenticatedFetch("/api/gestione/richieste",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:item.id,updatedAt:item.updatedAt,confirmation:"ELIMINA DEFINITIVAMENTE"})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok||data.deletedId!==item.id)throw new Error(data.message||"Eliminazione non riuscita. Riprova.");
      setRequests(current=>current.filter(row=>row.id!==item.id));
      setEvents(current=>current.filter(event=>event.requestId!==item.id));
      setQuoteFor(current=>current===item.id?null:current);
      setConfirmationFor(current=>current===item.id?null:current);
      setCommunicationFor(current=>current?.id===item.id?null:current);
      setRelatedFor(current=>current?.item.id===item.id?null:current);
      setNotice(data.message||"Richiesta eliminata definitivamente.");
    }finally{setBusy(null);}
  }
  async function saveDetails(item:AvailabilityRequest,values:RequestDetails,force:boolean){
    setBusy(item.id);setNotice("");
    try{
      const response=await authenticatedFetch("/api/gestione/richieste",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"details",id:item.id,updatedAt:item.updatedAt,values,force})});
      const data=await response.json().catch(()=>({}));
      if(response.status===409&&Array.isArray(data.conflicts))return {conflicts:data.conflicts};
      if(!response.ok||!data.request)throw new Error(data.message||"Aggiornamento non riuscito. Riprova.");
      setRequests(current=>current.map(row=>row.id===item.id?data.request:row));
      if(data.event)setEvents(current=>[...current,data.event]);
      setQuoteFor(null);setConfirmationFor(null);setCommunicationFor(null);
      if(data.request.status!==item.status)setActive(data.request.status);
      setNotice(data.checkinInvalidated?"Dati aggiornati. Ricontrolla e salva il check-in prima dell’invio ad Alloggiati Web.":"Dati della richiesta aggiornati.");
      return {};
    }finally{setBusy(null);}
  }
  function openQuote(item: AvailabilityRequest) {
    const template = quoteTemplate(item);
    const price=item.quoteAmountCents == null ? "" : (item.quoteAmountCents / 100).toFixed(2).replace(".", ",");
    const depositPercent=item.quoteDepositPercent??percentageFromPayment(item.quoteAmountCents,item.quoteRequestedPaymentCents,item.arrivalDate,today);
    const balancePercent=100-depositPercent;
    const requestedPayment=paymentFromPercentage(price,depositPercent);
    setQuoteDraft({ subject:template.subject, body:template.body, price, requestedPayment, depositPercent, balancePercent });
    setQuoteFor(item.id); setNotice("");
  }
  async function sendQuote(item: AvailabilityRequest) {
    setBusy(item.id); setNotice("");
    const response = await authenticatedFetch("/api/gestione/preventivo", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ id:item.id, ...quoteDraft }) });
    const data = await response.json().catch(() => ({}));
    if (response.ok) { setRequests(current => current.map(row => row.id === item.id ? data.request : row)); if(data.event)setEvents(current=>[...current,data.event]); setQuoteFor(null); setNotice(`Preventivo inviato a ${item.email}.`); }
    else setNotice(data.message || "Invio del preventivo non riuscito.");
    setBusy(null);
  }
  function openConfirmation(item:AvailabilityRequest){const itemEvents=events.filter(event=>event.requestId===item.id);const template=confirmationTemplate(item,itemEvents);setConfirmationDraft(template);setConfirmationFor(item.id);setQuoteFor(null);setNotice("");}
  async function sendConfirmation(item:AvailabilityRequest){
    setBusy(item.id);setNotice("");
    try{
      const response=await authenticatedFetch("/api/gestione/conferma",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:item.id,...confirmationDraft})});
      const data=await response.json().catch(()=>({}));
      if(response.ok){setRequests(current=>current.map(row=>row.id===item.id?data.request:row));if(data.event)setEvents(current=>[...current,data.event]);setConfirmationFor(null);setNotice(`Conferma inviata a ${item.email}.`);}
      else setNotice(data.message||"Invio della conferma non riuscito.");
    }catch{setNotice("Invio della conferma non riuscito. Controlla la connessione e riprova.");}
    finally{setBusy(null);}
  }
  function openCommunication(item:AvailabilityRequest,kind:"balance"|"checkin"){
    setCommunicationDraft(kind==="balance"?balanceRequestTemplate(item):checkinInviteTemplate(item));setCommunicationFor({id:item.id,kind});setQuoteFor(null);setConfirmationFor(null);setNotice("");
  }
  async function sendCommunication(item:AvailabilityRequest,kind:"balance"|"checkin"){
    setBusy(item.id);setNotice("");
    try{
      const endpoint=kind==="balance"?"/api/gestione/saldo":"/api/gestione/checkin-invito";
      const response=await authenticatedFetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:item.id,...communicationDraft})});
      const data=await response.json().catch(()=>({}));
      if(response.ok){setRequests(current=>current.map(row=>row.id===item.id?data.request:row));if(data.event)setEvents(current=>[...current,data.event]);setCommunicationFor(null);setNotice(kind==="balance"?`Richiesta di saldo inviata a ${item.email}.`:`Invito al check-in inviato a ${item.email}.`);}
      else setNotice(data.message||(kind==="balance"?"Invio della richiesta di saldo non riuscito.":"Invio dell’invito al check-in non riuscito."));
    }catch{setNotice("Invio non riuscito. Controlla la connessione e riprova.");}
    finally{setBusy(null);}
  }
  function openRelated(item:AvailabilityRequest,reason:RelationReason){
    setRelatedDraft({arrivalDate:"",departureDate:"",guestCount:String(item.guestCount),note:""});setRelatedFor({item,reason});setQuoteFor(null);setConfirmationFor(null);setCommunicationFor(null);setNotice("");
  }
  async function createRelated(){
    if(!relatedFor)return;const source=relatedFor.item;setBusy(source.id);setNotice("");
    try{const response=await authenticatedFetch("/api/gestione/richieste",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sourceId:source.id,relationReason:relatedFor.reason,...relatedDraft})});const data=await response.json().catch(()=>({}));
      if(response.ok&&data.request){setRequests(current=>[...current,data.request]);if(Array.isArray(data.events))setEvents(current=>[...current,...data.events]);setRelatedFor(null);setActive("quote_requested");openQuote(data.request);setNotice(relatedFor.reason==="stay_change"?"Variazione creata: prepara il nuovo preventivo.":"Nuova richiesta creata: prepara il preventivo.");}
      else setNotice(data.message||"Creazione della pratica non riuscita.");
    }catch{setNotice("Creazione della pratica non riuscita. Controlla la connessione e riprova.");}finally{setBusy(null);}
  }
  async function createDirect(force=false){
    setBusy("direct");setNotice("");
    try{
      const response=await authenticatedFetch("/api/gestione/richieste",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({mode:"direct",...directDraft,force})});
      const data=await response.json().catch(()=>({}));
      if(response.status===409&&Array.isArray(data.conflicts)){setDirectConflicts(data.conflicts);return;}
      if(response.ok&&data.request){
        setRequests(current=>[...current,data.request]);
        if(Array.isArray(data.events))setEvents(current=>[...current,...data.events]);
        setDirectOpen(false);setDirectDraft(emptyDirectDraft);setDirectConflicts(undefined);setActive("accepted");
        setNotice("Soggiorno diretto creato. Puoi compilare il check-in o inviare il link all’ospite.");
      }else setNotice(data.message||"Creazione del soggiorno non riuscita.");
    }catch{setNotice("Creazione del soggiorno non riuscita. Controlla la connessione e riprova.");}
    finally{setBusy(null);}
  }
  return <>
    <section className="requests-panel"><div className="requests-toolbar"><div><p className="eyebrow">Gestione soggiorni</p><strong>Inserisci anche ospiti senza prenotazione dal sito</strong></div><button className="button" type="button" onClick={()=>{setDirectOpen(true);setDirectConflicts(undefined);setNotice("");}}>+ Nuovo soggiorno diretto</button></div><div className="request-tabs" role="tablist" aria-label="Stato richiesta e prenotazione">{tabs.map(tab => <button key={tab.id} role="tab" aria-selected={active === tab.id} onClick={() => setActive(tab.id)}>{tab.label}<span>{requests.filter(item => matchesTab(item,tab.id)).length}</span></button>)}</div>
      {active === "archived" && <div className="archive-filters">{([['all','Tutte'],['completed','Completate'],['cancelled','Annullate'],['unavailable','Non disponibili']] as const).map(([id,label]) => <button key={id} className={archiveFilter===id?"active":""} onClick={()=>setArchiveFilter(id)}>{label}</button>)}</div>}
      <p className="dashboard-notice" role="status">{notice}</p><div className="request-list" role="tabpanel">
        {!visible.length && <p className="request-empty">{tabs.find(tab => tab.id === active)?.empty}</p>}
        {visible.map(item => <RequestCard key={item.id} item={item} events={events.filter(event=>event.requestId===item.id)} active={active} busy={busy} today={today} quoteOpen={quoteFor===item.id} quoteDraft={quoteDraft} setQuoteDraft={setQuoteDraft} openQuote={openQuote} closeQuote={()=>setQuoteFor(null)} sendQuote={sendQuote} confirmationOpen={confirmationFor===item.id} confirmationDraft={confirmationDraft} setConfirmationDraft={setConfirmationDraft} openConfirmation={openConfirmation} closeConfirmation={()=>setConfirmationFor(null)} sendConfirmation={sendConfirmation} communicationKind={communicationFor?.id===item.id?communicationFor.kind:null} communicationDraft={communicationDraft} setCommunicationDraft={setCommunicationDraft} openCommunication={openCommunication} closeCommunication={()=>setCommunicationFor(null)} sendCommunication={sendCommunication} openRelated={openRelated} saveAmount={saveAmount} removeRequest={removeRequest} saveDetails={saveDetails} move={move}/>) }
      </div></section>
    {directOpen&&<div className="status-modal-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget){setDirectOpen(false);setDirectConflicts(undefined);}}}><form className="status-modal direct-stay-modal" role="dialog" aria-modal="true" aria-labelledby="direct-stay-title" onSubmit={event=>{event.preventDefault();createDirect(Boolean(directConflicts));}}><p className="eyebrow">Inserimento senza prenotazione</p><h3 id="direct-stay-title">Nuovo soggiorno diretto</h3><p>La pratica sarà subito accettata: potrai compilare tu il check-in oppure, se indichi l’e-mail, inviare il collegamento all’ospite.</p>{directConflicts&&<div className="booking-conflict" role="alert"><strong>Attenzione: periodo già occupato</strong><p>Il soggiorno si sovrappone a:</p><ul>{directConflicts.map(conflict=><li key={conflict.id}>{conflict.name} · {formatDate(conflict.arrivalDate)} – {formatDate(conflict.departureDate)}</li>)}</ul><small>Controlla le date oppure conferma consapevolmente la sovrapposizione.</small></div>}<div className="quote-grid"><label>Nome dell’ospite principale<input autoFocus required maxLength={100} autoComplete="given-name" value={directDraft.firstName} onChange={event=>setDirectDraft({...directDraft,firstName:event.target.value})}/></label><label>Cognome dell’ospite principale<input required maxLength={100} autoComplete="family-name" value={directDraft.lastName} onChange={event=>setDirectDraft({...directDraft,lastName:event.target.value})}/></label><label>E-mail facoltativa<input type="email" maxLength={320} value={directDraft.email} onChange={event=>setDirectDraft({...directDraft,email:event.target.value})}/><small>Serve solo per inviare il link del check-in all’ospite.</small></label><label>Telefono facoltativo<input type="tel" maxLength={40} autoComplete="tel" value={directDraft.phone} onChange={event=>setDirectDraft({...directDraft,phone:event.target.value})}/></label><label>Provenienza<select value={directDraft.source} onChange={event=>setDirectDraft({...directDraft,source:event.target.value as DirectSource})}><option value="phone">Telefono</option><option value="booking">Booking.com</option><option value="airbnb">Airbnb</option><option value="walk_in">Contatto diretto</option><option value="other">Altro</option></select></label><label>Arrivo<input required type="date" value={directDraft.arrivalDate} onChange={event=>{const arrivalDate=event.target.value;setDirectDraft(current=>({...current,arrivalDate,departureDate:current.departureDate&&current.departureDate>arrivalDate?current.departureDate:arrivalDate?shiftDate(arrivalDate,1):""}));setDirectConflicts(undefined);}}/></label><label>Partenza<input required type="date" min={directDraft.arrivalDate?shiftDate(directDraft.arrivalDate,1):undefined} value={directDraft.departureDate} onChange={event=>{setDirectDraft({...directDraft,departureDate:event.target.value});setDirectConflicts(undefined);}}/></label><label>Ospiti<select value={directDraft.guestCount} onChange={event=>setDirectDraft({...directDraft,guestCount:event.target.value})}>{[1,2,3,4].map(value=><option key={value} value={value}>{value}</option>)}</select></label><label>Lingua dell’ospite<select value={directDraft.language} onChange={event=>setDirectDraft({...directDraft,language:event.target.value})}><option value="it">Italiano</option><option value="en">Inglese</option><option value="fr">Francese</option><option value="es">Spagnolo</option><option value="de">Tedesco</option></select></label><label>Prezzo totale concordato (€)<input inputMode="decimal" maxLength={20} placeholder="es. 450,00" value={directDraft.amount} onChange={event=>setDirectDraft({...directDraft,amount:event.target.value})}/><small>Facoltativo: puoi inserirlo anche dalla scheda del soggiorno.</small></label><label className="field-wide">Nota interna facoltativa<textarea rows={4} maxLength={2000} value={directDraft.note} onChange={event=>setDirectDraft({...directDraft,note:event.target.value})} placeholder="Canale, accordi o informazioni utili…"/></label></div><div className="status-modal-actions"><button type="button" onClick={()=>{setDirectOpen(false);setDirectConflicts(undefined);}}>Annulla</button><button className={`button${directConflicts?" danger":""}`} disabled={busy==="direct"}>{busy==="direct"?"Creazione…":directConflicts?"Crea comunque":"Crea soggiorno"}</button></div></form></div>}
    {relatedFor&&<div className="status-modal-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setRelatedFor(null);}}><form className="status-modal related-request-modal" role="dialog" aria-modal="true" aria-labelledby="related-request-title" onSubmit={event=>{event.preventDefault();createRelated();}}><p className="eyebrow">{relatedFor.reason==="stay_change"?"Variazione soggiorno":"Nuovo soggiorno"}</p><h3 id="related-request-title">Nuova pratica per {relatedFor.item.name}</h3><p>Contatti e lingua vengono copiati. La pratica originale e i suoi pagamenti restano invariati.</p><div className="quote-grid"><label>Arrivo<input autoFocus required type="date" min={today} value={relatedDraft.arrivalDate} onChange={event=>{const arrivalDate=event.target.value;setRelatedDraft(current=>({...current,arrivalDate,departureDate:current.departureDate&&current.departureDate>arrivalDate?current.departureDate:arrivalDate?shiftDate(arrivalDate,1):""}));}}/></label><label>Partenza<input required type="date" min={relatedDraft.arrivalDate?shiftDate(relatedDraft.arrivalDate,1):today} value={relatedDraft.departureDate} onChange={event=>setRelatedDraft({...relatedDraft,departureDate:event.target.value})}/></label><label>Ospiti<select value={relatedDraft.guestCount} onChange={event=>setRelatedDraft({...relatedDraft,guestCount:event.target.value})}>{[1,2,3,4].map(value=><option key={value} value={value}>{value}</option>)}</select></label><label className="field-wide">Nota interna facoltativa<textarea rows={5} maxLength={2000} value={relatedDraft.note} onChange={event=>setRelatedDraft({...relatedDraft,note:event.target.value})} placeholder="Motivo della nuova data o altre informazioni utili…"/></label></div><div className="status-modal-actions"><button type="button" onClick={()=>setRelatedFor(null)}>Annulla</button><button className="button" disabled={busy===relatedFor.item.id}>{busy===relatedFor.item.id?"Creazione…":"Crea e prepara preventivo"}</button></div></form></div>}
  </>;
}

function RequestCard({item,events,active,busy,today,quoteOpen,quoteDraft,setQuoteDraft,openQuote,closeQuote,sendQuote,confirmationOpen,confirmationDraft,setConfirmationDraft,openConfirmation,closeConfirmation,sendConfirmation,communicationKind,communicationDraft,setCommunicationDraft,openCommunication,closeCommunication,sendCommunication,openRelated,saveAmount,removeRequest,saveDetails,move}:{
  item:AvailabilityRequest; events:AvailabilityEvent[]; active:TabId; busy:string|null; today:string; quoteOpen:boolean; quoteDraft:{subject:string;body:string;price:string;requestedPayment:string;depositPercent:number;balancePercent:number};
  setQuoteDraft:(value:{subject:string;body:string;price:string;requestedPayment:string;depositPercent:number;balancePercent:number})=>void; openQuote:(item:AvailabilityRequest)=>void; closeQuote:()=>void;
  confirmationOpen:boolean;confirmationDraft:{subject:string;body:string;amount:string};setConfirmationDraft:(value:{subject:string;body:string;amount:string})=>void;openConfirmation:(item:AvailabilityRequest)=>void;closeConfirmation:()=>void;sendConfirmation:(item:AvailabilityRequest)=>void;
  communicationKind:"balance"|"checkin"|null;communicationDraft:{subject:string;body:string};setCommunicationDraft:(value:{subject:string;body:string})=>void;openCommunication:(item:AvailabilityRequest,kind:"balance"|"checkin")=>void;closeCommunication:()=>void;sendCommunication:(item:AvailabilityRequest,kind:"balance"|"checkin")=>void;openRelated:(item:AvailabilityRequest,reason:RelationReason)=>void;
  saveAmount:(item:AvailabilityRequest,amount:string,previousAmountCents:number|null)=>Promise<void>;
  removeRequest:(item:AvailabilityRequest)=>Promise<void>;
  saveDetails:(item:AvailabilityRequest,values:RequestDetails,force:boolean)=>Promise<{conflicts?:{id:string;name:string;arrivalDate:string;departureDate:string}[]}>;
  sendQuote:(item:AvailabilityRequest)=>void; move:(id:string,status:Status,outcome?:ArchiveOutcome,note?:string,force?:boolean)=>Promise<MoveResult>;
}) {
  const [expanded,setExpanded]=useState(false);
  const [operatorNote,setOperatorNote]=useState("");
  const [pendingStatus,setPendingStatus]=useState<string|null>(null);
  const [conflicts,setConflicts]=useState<MoveResult["conflicts"]>(undefined);
  const priority=getPriority(item);
  const statusValue=item.status === "archived" ? `archived:${item.archiveOutcome || "completed"}` : item.status;
  const confirmedCents=confirmedPaymentTotal(events);
  const recordedOrExpectedDeposit=item.quoteAmountCents==null?0:confirmedCents>0?confirmedCents:(item.quoteRequestedPaymentCents??Math.round(item.quoteAmountCents*.3));
  const balanceCents=item.quoteAmountCents==null||isDirectStay(item)?null:Math.max(0,item.quoteAmountCents-recordedOrExpectedDeposit);
  const balanceDueDate=shiftDate(item.arrivalDate,-7);
  const canReviseQuote=(item.status==="quote_requested"||item.status==="quote_sent")&&item.paymentStatus==="unpaid";
  const canCreateRelated=["accepted","checked_in","police_registered","archived"].includes(item.status);
  const directStay=isDirectStay(item);
  async function changeStatus(force=false) { if(!pendingStatus)return; const [status,outcome]=pendingStatus.split(":") as [Status,ArchiveOutcome?]; const result=await move(item.id,status,outcome,operatorNote,force);if(result.conflicts){setConflicts(result.conflicts);return;}if(result.ok){setOperatorNote("");setPendingStatus(null);setConflicts(undefined);} }
  return <article className={`request-card priority-${priority.level}`}>
    <div className="request-card-top"><button className="request-expand" type="button" aria-expanded={expanded} aria-label={expanded?"Chiudi cronologia":"Apri cronologia"} onClick={()=>setExpanded(value=>!value)}><span aria-hidden="true">›</span></button><div className="request-card-main"><p className="eyebrow">{statusLabel(item.status)} · {directStay?"Gestione esterna":paymentLabel(item.paymentStatus)}{item.archiveOutcome ? ` · ${outcomeLabel(item.archiveOutcome)}` : ""}{directStay?" · Inserimento diretto":item.relationReason ? ` · ${item.relationReason==="stay_change"?"Variazione collegata":"Nuovo soggiorno collegato"}` : ""}</p><h2>{item.name}</h2><p>{formatDate(item.arrivalDate)} – {formatDate(item.departureDate)} · {item.guestCount} {item.guestCount === 1 ? "ospite" : "ospiti"} · <strong>{directStay?"Gestione commerciale esterna":item.quoteSentAt?"Gestione commerciale":"Preventivo non registrato"}</strong> · <StayPriceEditor value={item.quoteAmountCents} disabled={busy===item.id} onSave={(amount,previousAmountCents)=>saveAmount(item,amount,previousAmountCents)}/></p><div className="request-contact-summary">{item.email&&<a href={`mailto:${item.email}`}>{item.email}</a>}{item.phone?<a href={`tel:${item.phone.replace(/[^+\d]/g,"")}`}>{item.phone}</a>:<span>Telefono non indicato</span>}</div></div>{active !== "archived" && <div className={`priority-badge ${priority.level}`}><small>{priority.action}</small><strong>{priority.label}</strong></div>}</div>
    {["accepted","checked_in","police_registered"].includes(item.status)&&balanceCents!=null&&<div className={`balance-alert ${balanceCents===0?"paid":today>=balanceDueDate?"overdue":"pending"}`}>{balanceCents===0?<><strong>Pagamento completo</strong><span>Il soggiorno risulta interamente saldato.</span></>:<><strong>Saldo da versare: {formatCurrency(balanceCents)}</strong><span>{today>=balanceDueDate?"Da richiedere ora":`Entro il ${formatDate(balanceDueDate)}`}</span></>}</div>}
    <div className="request-actions"><RequestEditButton item={item} disabled={busy===item.id} onSave={(values,force)=>saveDetails(item,values,force)}/>{item.paymentStatus==="reported"&&<button className="primary-action confirmation-action" disabled={busy===item.id} onClick={()=>openConfirmation(item)}>Conferma pagamento</button>}{item.status==="accepted"&&item.paymentStatus!=="reported"&&balanceCents!=null&&balanceCents>0&&<button className="primary-action balance-action" disabled={busy===item.id} onClick={()=>openCommunication(item,"balance")}>Richiedi saldo</button>}{item.status==="accepted"&&Boolean(item.email)&&<button className="checkin-invite-action" disabled={busy===item.id} onClick={()=>openCommunication(item,"checkin")}>Invita al check-in</button>}{["accepted","checked_in"].includes(item.status)&&<a className="operator-checkin-action" href={`/area-riservata/checkin/${item.id}`}>{item.status==="checked_in"?"Modifica check-in":"Compila check-in"}</a>}{item.status==="checked_in"&&<a className="alloggiati-test-action" href={`/area-riservata/alloggiati/${item.id}`}>Prepara Alloggiati</a>}{(item.status==="police_registered"||(item.status==="archived"&&item.archiveOutcome==="completed"))&&<a className="alloggiati-test-action" href={`/area-riservata/alloggiati/${item.id}`}>Ricevuta Alloggiati</a>}{item.status==="checked_in"&&<a className="ross1000-export-action" href={`/area-riservata/ross1000/${item.id}`}>Esporta Ross1000</a>}{canReviseQuote&&<button className={item.status==="quote_requested"?"primary-action":""} disabled={busy===item.id} onClick={()=>openQuote(item)}>{item.status==="quote_requested"?"Prepara preventivo":"Invia nuovo preventivo"}</button>}{canCreateRelated&&<button className="related-request-action" disabled={busy===item.id} onClick={()=>openRelated(item,"new_stay")}>Crea nuova richiesta</button>}{canCreateRelated&&item.status!=="archived"&&<button className="stay-change-action" disabled={busy===item.id} onClick={()=>openRelated(item,"stay_change")}>Variazione soggiorno</button>}{Boolean(item.email)&&<a href={`mailto:${item.email}`}>Email libera</a>}<label className="status-control"><span>Stato prenotazione</span><select value={statusValue} disabled={busy===item.id} onChange={event=>{if(event.target.value!==statusValue){setConflicts(undefined);setPendingStatus(event.target.value);}}}><option value="quote_requested">Richiesta preventivo</option><option value="quote_sent">Preventivo inviato</option><option value="accepted">Accettata</option><option value="checked_in">Check-in eseguito</option><option value="police_registered">Questura registrata</option><option value="archived:completed">Archiviata · completata</option><option value="archived:cancelled">Archiviata · annullata</option><option value="archived:unavailable">Archiviata · non disponibile</option></select></label><RequestDeleteButton name={item.name} arrival={formatDate(item.arrivalDate)} departure={formatDate(item.departureDate)} disabled={busy===item.id} onDelete={()=>removeRequest(item)}/></div>
    {expanded && <div className="request-details"><section className="request-timeline"><h3>Cronologia</h3>{!events.length?<p className="timeline-empty">Cronologia disponibile dai prossimi aggiornamenti.</p>:<ol>{[...events].reverse().map(event=><li key={event.id}><span className={`timeline-dot ${event.eventType}`}/><div><p><strong>{eventTitle(event)}</strong><time>{formatDateTime(event.createdAt)}</time></p>{event.actorEmail&&<small>Operatore: {event.actorEmail}</small>}{event.note&&<p className="timeline-note">{event.note}</p>}{event.subject&&<details className="email-history"><summary>{event.subject}</summary><pre>{event.body}</pre></details>}{event.eventType==="payment_reported"&&event.body&&<p className="timeline-note">Messaggio: {event.body}</p>}{event.amountCents!=null&&<b>{formatCurrency(event.amountCents)}</b>}{event.attachmentId&&<a className="receipt-download" href={`/api/gestione/ricevute/${event.attachmentId}`}>Scarica ricevuta · {event.attachmentName||"allegato"}</a>}</div></li>)}</ol>}</section></div>}
    {quoteOpen && <form className="quote-form" onSubmit={event=>{event.preventDefault();sendQuote(item);}}><div className="quote-form-heading"><div><p className="eyebrow">Preventivo in {languageLabel(item.language)}</p><h3>Invia a {item.name}</h3></div><button type="button" className="quote-close" onClick={closeQuote} aria-label="Chiudi">×</button></div><div className="quote-grid"><label>Importo totale (€)<input type="text" inputMode="decimal" placeholder="es. 480,00" required value={quoteDraft.price} onChange={e=>{const price=e.target.value;setQuoteDraft({...quoteDraft,price,requestedPayment:paymentFromPercentage(price,quoteDraft.depositPercent)});}}/></label><label>Importo richiesto ora (€)<input type="text" inputMode="decimal" value={quoteDraft.requestedPayment} readOnly/><small>Calcolato automaticamente in base alla percentuale di acconto.</small></label><label>Acconto (%)<input type="number" min="0" max="100" step="1" required value={quoteDraft.depositPercent} onChange={e=>{const depositPercent=clampPercent(e.target.value);setQuoteDraft({...quoteDraft,depositPercent,balancePercent:100-depositPercent,requestedPayment:paymentFromPercentage(quoteDraft.price,depositPercent)});}}/><small>{isShortNotice(item.arrivalDate,today)?"Per soggiorni entro 7 giorni il valore iniziale è 100%.":"Valore iniziale consigliato: 30%."}</small></label><label>Saldo (%)<input type="number" min="0" max="100" step="1" required value={quoteDraft.balancePercent} onChange={e=>{const balancePercent=clampPercent(e.target.value);const depositPercent=100-balancePercent;setQuoteDraft({...quoteDraft,balancePercent,depositPercent,requestedPayment:paymentFromPercentage(quoteDraft.price,depositPercent)});}}/><small>Acconto e saldo sono sincronizzati e totalizzano sempre il 100%.</small></label><label className="field-wide">Destinatario<input type="email" value={item.email} readOnly/></label><label className="field-wide">Oggetto<input required maxLength={180} value={quoteDraft.subject} onChange={e=>setQuoteDraft({...quoteDraft,subject:e.target.value})}/></label><label className="field-wide">Testo<textarea required rows={14} maxLength={6000} value={quoteDraft.body} onChange={e=>setQuoteDraft({...quoteDraft,body:e.target.value})}/><small><code>{`{PREZZO}`}</code>, <code>{`{IMPORTO_RICHIESTO}`}</code>, <code>{`{PERCENTUALE_ACCONTO}`}</code>, <code>{`{PERCENTUALE_SALDO}`}</code>, <code>{`{SALDO}`}</code>, <code>{`{DATA_SALDO}`}</code> e <code>{`{CONDIZIONI_PAGAMENTO}`}</code> saranno calcolati automaticamente.</small></label></div><div className="quote-actions"><button type="button" onClick={closeQuote}>Annulla</button><button className="button" disabled={busy===item.id}>{busy===item.id ? "Invio…" : "Invia preventivo"}</button></div></form>}
    {confirmationOpen&&<form className="quote-form payment-confirmation-form" onSubmit={event=>{event.preventDefault();sendConfirmation(item);}}><div className="quote-form-heading"><div><p className="eyebrow">Conferma pagamento in {languageLabel(item.language)}</p><h3>Conferma a {item.name}</h3></div><button type="button" className="quote-close" onClick={closeConfirmation} aria-label="Chiudi">×</button></div><div className="quote-grid"><label>Importo ricevuto (€)<input type="text" inputMode="decimal" placeholder="es. 144,00" required value={confirmationDraft.amount} onChange={event=>setConfirmationDraft({...confirmationDraft,amount:event.target.value})}/></label><label>Destinatario<input type="email" value={item.email} readOnly/></label><label className="field-wide">Oggetto<input required maxLength={180} value={confirmationDraft.subject} onChange={event=>setConfirmationDraft({...confirmationDraft,subject:event.target.value})}/></label><label className="field-wide">Testo<textarea required rows={12} maxLength={6000} value={confirmationDraft.body} onChange={event=>setConfirmationDraft({...confirmationDraft,body:event.target.value})}/><small><code>{`{IMPORTO_RICEVUTO}`}</code>, <code>{`{SALDO}`}</code>, <code>{`{DATA_SALDO}`}</code>, <code>{`{ISTRUZIONI_SALDO}`}</code> e <code>{`{ISTRUZIONI_PROSSIMO_PASSO}`}</code> saranno calcolati automaticamente.</small></label></div><div className="quote-actions"><button type="button" onClick={closeConfirmation}>Annulla</button><button className="button" disabled={busy===item.id}>{busy===item.id?"Invio…":"Invia conferma e accetta"}</button></div></form>}
    {communicationKind&&<form className="quote-form guest-communication-form" onSubmit={event=>{event.preventDefault();sendCommunication(item,communicationKind);}}><div className="quote-form-heading"><div><p className="eyebrow">{communicationKind==="balance"?"Richiesta saldo":"Invito al check-in"} in {languageLabel(item.language)}</p><h3>Invia a {item.name}</h3></div><button type="button" className="quote-close" onClick={closeCommunication} aria-label="Chiudi">×</button></div><div className="quote-grid"><label>Destinatario<input type="email" value={item.email} readOnly/></label><label className="field-wide">Oggetto<input required maxLength={180} value={communicationDraft.subject} onChange={event=>setCommunicationDraft({...communicationDraft,subject:event.target.value})}/></label><label className="field-wide">Testo<textarea required rows={12} maxLength={6000} value={communicationDraft.body} onChange={event=>setCommunicationDraft({...communicationDraft,body:event.target.value})}/><small>{communicationKind==="balance"?<><code>{`{SALDO}`}</code>, <code>{`{DATA_SALDO}`}</code> e <code>{`{LINK_SALDO}`}</code> saranno inseriti automaticamente.</>:<><code>{`{LINK_CHECKIN}`}</code> sarà inserito automaticamente.</>}</small></label></div><div className="quote-actions"><button type="button" onClick={closeCommunication}>Annulla</button><button className="button" disabled={busy===item.id}>{busy===item.id?"Invio…":communicationKind==="balance"?"Invia richiesta saldo":"Invia invito al check-in"}</button></div></form>}
    {pendingStatus&&<div className="status-modal-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget){setPendingStatus(null);setConflicts(undefined);}}}><section className="status-modal" role="dialog" aria-modal="true" aria-labelledby={`status-title-${item.id}`}><p className="eyebrow">Cambio di stato</p><h3 id={`status-title-${item.id}`}>{statusLabel(item.status)} → {statusLabel(pendingStatus.split(":")[0])}</h3><p>Inserisci una nota, oppure incolla il testo completo di un’email inviata esternamente al sistema.</p>{conflicts&&<div className="booking-conflict" role="alert"><strong>Attenzione: periodo già occupato</strong><p>Questa prenotazione si sovrappone a:</p><ul>{conflicts.map(conflict=><li key={conflict.id}>{conflict.name} · {formatDate(conflict.arrivalDate)} – {formatDate(conflict.departureDate)}</li>)}</ul><small>Puoi annullare oppure confermare consapevolmente la sovrapposizione.</small></div>}<label>Nota o comunicazione<textarea autoFocus rows={11} maxLength={10000} value={operatorNote} onChange={event=>setOperatorNote(event.target.value)} placeholder="Facoltativo: annotazione, risposta del cliente o contenuto dell’email…"/></label><div className="status-modal-actions"><button type="button" onClick={()=>{setPendingStatus(null);setOperatorNote("");setConflicts(undefined);}}>Annulla</button><button type="button" className={`button${conflicts?" danger":""}`} disabled={busy===item.id} onClick={()=>changeStatus(Boolean(conflicts))}>{busy===item.id?"Registrazione…":conflicts?"Accetta comunque":"Conferma cambio stato"}</button></div></section></div>}
  </article>;
}

function quoteTemplate(item:AvailabilityRequest) {
  const locale=({it:"it-IT",en:"en-GB",fr:"fr-FR",es:"es-ES",de:"de-DE"} as Record<string,string>)[item.language] || "it-IT";
  const date=(value:string)=>new Intl.DateTimeFormat(locale,{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(`${value}T12:00:00Z`));
  const data={name:item.name,arrival:date(item.arrivalDate),departure:date(item.departureDate),guests:item.guestCount,nights:nights(item.arrivalDate,item.departureDate)};
  const templates:Record<string,{subject:string;body:string}>={
    it:{subject:"La tua proposta di soggiorno a VALF Suite",body:`Gentile ${data.name},\n\nsiamo lieti di confermare la disponibilità di VALF Suite dal ${data.arrival} al ${data.departure}, per ${data.guests} ospiti (${data.nights} notti).\n\nIl prezzo complessivo del soggiorno è di {PREZZO}.\n\n{CONDIZIONI_PAGAMENTO}\n\nPuoi effettuare il pagamento tramite:\n- bonifico bancario, IBAN: IT39E0301503200000003543654\n- PayPal: vorlandi@libero.it\n\nLa prenotazione si considera confermata dopo la ricezione del pagamento richiesto e della nostra conferma scritta. La proposta resta soggetta a disponibilità fino a quel momento. In caso di cancellazione è previsto il rimborso completo fino a 7 giorni prima dell'arrivo; oltre tale termine, gli importi versati non sono rimborsabili.\n\nPer accettare la proposta, rispondi a questa email indicando il metodo di pagamento scelto.\n\nRestiamo a disposizione per qualsiasi informazione.\n\nUn cordiale saluto,\nAngela · VALF Suite`},
    en:{subject:"Your stay proposal at VALF Suite",body:`Dear ${data.name},\n\nwe are pleased to confirm availability at VALF Suite from ${data.arrival} to ${data.departure}, for ${data.guests} guests (${data.nights} nights).\n\nThe total price for the stay is {PREZZO}.\n\n{CONDIZIONI_PAGAMENTO}\n\nYou can pay by:\n- bank transfer, IBAN: IT39E0301503200000003543654\n- PayPal: vorlandi@libero.it\n\nThe booking is considered confirmed once we have received the requested payment and sent our written confirmation. Until then, this proposal remains subject to availability. Cancellations receive a full refund up to 7 days before arrival; after that date, amounts paid are non-refundable.\n\nTo accept this proposal, reply to this email and indicate your preferred payment method.\n\nPlease feel free to contact us for any further information.\n\nKind regards,\nAngela · VALF Suite`},
    fr:{subject:"Votre proposition de séjour à VALF Suite",body:`Bonjour ${data.name},\n\nnous avons le plaisir de confirmer la disponibilité de VALF Suite du ${data.arrival} au ${data.departure}, pour ${data.guests} personnes (${data.nights} nuits).\n\nLe prix total du séjour est de {PREZZO}.\n\n{CONDIZIONI_PAGAMENTO}\n\nVous pouvez payer par :\n- virement bancaire, IBAN : IT39E0301503200000003543654\n- PayPal : vorlandi@libero.it\n\nLa réservation sera considérée comme confirmée après réception du paiement demandé et envoi de notre confirmation écrite. Jusque-là, cette proposition reste soumise à disponibilité. En cas d'annulation, un remboursement intégral est prévu jusqu'à 7 jours avant l'arrivée ; au-delà, les sommes versées ne sont pas remboursables.\n\nPour accepter cette proposition, répondez à cet e-mail en indiquant le mode de paiement choisi.\n\nNous restons à votre disposition.\n\nCordialement,\nAngela · VALF Suite`},
    es:{subject:"Tu propuesta de estancia en VALF Suite",body:`Hola ${data.name},\n\nnos complace confirmar la disponibilidad de VALF Suite del ${data.arrival} al ${data.departure}, para ${data.guests} huéspedes (${data.nights} noches).\n\nEl precio total de la estancia es de {PREZZO}.\n\n{CONDIZIONI_PAGAMENTO}\n\nPuedes pagar mediante:\n- transferencia bancaria, IBAN: IT39E0301503200000003543654\n- PayPal: vorlandi@libero.it\n\nLa reserva se considerará confirmada cuando recibamos el pago solicitado y enviemos nuestra confirmación por escrito. Hasta entonces, la propuesta estará sujeta a disponibilidad. En caso de cancelación, se efectuará un reembolso completo hasta 7 días antes de la llegada; después de esa fecha, los importes abonados no serán reembolsables.\n\nPara aceptar la propuesta, responde a este correo indicando el método de pago elegido.\n\nQuedamos a tu disposición.\n\nUn cordial saludo,\nAngela · VALF Suite`},
    de:{subject:"Ihr Aufenthaltsangebot für VALF Suite",body:`Guten Tag ${data.name},\n\ngerne bestätigen wir die Verfügbarkeit der VALF Suite vom ${data.arrival} bis zum ${data.departure}, für ${data.guests} Gäste (${data.nights} Nächte).\n\nDer Gesamtpreis für den Aufenthalt beträgt {PREZZO}.\n\n{CONDIZIONI_PAGAMENTO}\n\nDie Zahlung ist möglich per:\n- Banküberweisung, IBAN: IT39E0301503200000003543654\n- PayPal: vorlandi@libero.it\n\nDie Buchung gilt nach Eingang der angeforderten Zahlung und unserer schriftlichen Bestätigung als bestätigt. Bis dahin bleibt dieses Angebot vorbehaltlich der Verfügbarkeit. Bei einer Stornierung bis 7 Tage vor der Anreise erfolgt eine vollständige Erstattung; danach sind bereits gezahlte Beträge nicht erstattungsfähig.\n\nZur Annahme dieses Angebots antworten Sie bitte auf diese E-Mail und nennen Sie die gewünschte Zahlungsart.\n\nFür Rückfragen stehen wir gerne zur Verfügung.\n\nMit freundlichen Grüßen,\nAngela · VALF Suite`},
  };
  const template=templates[item.language]||templates.it;
  const paymentInstructions:Record<string,[string,string]>={
    it:["Per accettare la proposta, rispondi a questa email indicando il metodo di pagamento scelto.","Dopo aver effettuato il pagamento richiesto, apri il seguente modulo per comunicarci il pagamento e, se vuoi, allegare la ricevuta:\n{LINK_PAGAMENTO}\n\nLa prenotazione sarà confermata dopo la verifica dell'accredito e l'invio della nostra conferma scritta. Se non riesci a utilizzare il modulo, puoi rispondere direttamente a questa email allegando la ricevuta."],
    en:["To accept this proposal, reply to this email and indicate your preferred payment method.","After making the requested payment, open the following form to notify us and, if you wish, attach the receipt:\n{LINK_PAGAMENTO}\n\nThe booking will be confirmed after we verify the payment and send our written confirmation. If you cannot use the form, you may reply directly to this email and attach the receipt."],
    fr:["Pour accepter cette proposition, répondez à cet e-mail en indiquant le mode de paiement choisi.","Après avoir effectué le paiement demandé, ouvrez le formulaire suivant pour nous signaler le paiement et, si vous le souhaitez, joindre le reçu :\n{LINK_PAGAMENTO}\n\nLa réservation sera confirmée après vérification du paiement et envoi de notre confirmation écrite. Si vous ne pouvez pas utiliser le formulaire, vous pouvez répondre directement à cet e-mail en joignant le reçu."],
    es:["Para aceptar la propuesta, responde a este correo indicando el método de pago elegido.","Después de realizar el pago solicitado, abre el siguiente formulario para comunicarnos el pago y, si lo deseas, adjuntar el recibo:\n{LINK_PAGAMENTO}\n\nLa reserva se confirmará después de verificar el pago y enviar nuestra confirmación por escrito. Si no puedes utilizar el formulario, puedes responder directamente a este correo adjuntando el recibo."],
    de:["Zur Annahme dieses Angebots antworten Sie bitte auf diese E-Mail und nennen Sie die gewünschte Zahlungsart.","Öffnen Sie nach der angeforderten Zahlung das folgende Formular, um uns die Zahlung mitzuteilen und auf Wunsch den Beleg hochzuladen:\n{LINK_PAGAMENTO}\n\nDie Buchung wird nach Prüfung des Zahlungseingangs und unserer schriftlichen Bestätigung verbindlich. Falls Sie das Formular nicht verwenden können, können Sie direkt auf diese E-Mail antworten und den Beleg anhängen."],
  };
  const [oldInstruction,newInstruction]=paymentInstructions[item.language]||paymentInstructions.it;
  return {...template,body:template.body.replace(oldInstruction,newInstruction)};
}
function confirmationTemplate(item:AvailabilityRequest,events:AvailabilityEvent[]){
  const locale=({it:"it-IT",en:"en-GB",fr:"fr-FR",es:"es-ES",de:"de-DE"} as Record<string,string>)[item.language]||"it-IT";
  const date=(value:string)=>new Intl.DateTimeFormat(locale,{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(`${value}T12:00:00Z`));
  const latestReported=[...events].reverse().find(event=>event.eventType==="payment_reported"&&event.amountCents!=null)?.amountCents||0;
  const remaining=Math.max(0,(item.quoteAmountCents||0)-confirmedPaymentTotal(events));
  const amount=Math.min(latestReported||remaining,remaining);
  const data={name:item.name,arrival:date(item.arrivalDate),departure:date(item.departureDate)};
  const templates:Record<string,{subject:string;body:string}>={
    it:{subject:"Conferma della prenotazione · VALF Suite",body:`Gentile ${data.name},\n\nti confermiamo di aver ricevuto il pagamento di {IMPORTO_RICEVUTO} relativo al soggiorno presso VALF Suite dal ${data.arrival} al ${data.departure}.\n\nLa prenotazione è confermata.\n\n{ISTRUZIONI_SALDO}\n\n{ISTRUZIONI_PROSSIMO_PASSO}\n\nRestiamo a disposizione per qualsiasi informazione.\n\nUn cordiale saluto,\nAngela · VALF Suite`},
    en:{subject:"Booking confirmation · VALF Suite",body:`Dear ${data.name},\n\nwe confirm receipt of your payment of {IMPORTO_RICEVUTO} for your stay at VALF Suite from ${data.arrival} to ${data.departure}.\n\nYour booking is confirmed.\n\n{ISTRUZIONI_SALDO}\n\n{ISTRUZIONI_PROSSIMO_PASSO}\n\nPlease feel free to contact us for any further information.\n\nKind regards,\nAngela · VALF Suite`},
    fr:{subject:"Confirmation de réservation · VALF Suite",body:`Bonjour ${data.name},\n\nnous vous confirmons la réception de votre paiement de {IMPORTO_RICEVUTO} pour votre séjour à VALF Suite du ${data.arrival} au ${data.departure}.\n\nVotre réservation est confirmée.\n\n{ISTRUZIONI_SALDO}\n\n{ISTRUZIONI_PROSSIMO_PASSO}\n\nNous restons à votre disposition pour toute information complémentaire.\n\nCordialement,\nAngela · VALF Suite`},
    es:{subject:"Confirmación de la reserva · VALF Suite",body:`Hola ${data.name},\n\nconfirmamos que hemos recibido tu pago de {IMPORTO_RICEVUTO} correspondiente a la estancia en VALF Suite del ${data.arrival} al ${data.departure}.\n\nLa reserva está confirmada.\n\n{ISTRUZIONI_SALDO}\n\n{ISTRUZIONI_PROSSIMO_PASSO}\n\nQuedamos a tu disposición para cualquier información.\n\nUn cordial saludo,\nAngela · VALF Suite`},
    de:{subject:"Buchungsbestätigung · VALF Suite",body:`Guten Tag ${data.name},\n\nwir bestätigen den Eingang Ihrer Zahlung über {IMPORTO_RICEVUTO} für Ihren Aufenthalt in der VALF Suite vom ${data.arrival} bis zum ${data.departure}.\n\nIhre Buchung ist bestätigt.\n\n{ISTRUZIONI_SALDO}\n\n{ISTRUZIONI_PROSSIMO_PASSO}\n\nFür Rückfragen stehen wir gerne zur Verfügung.\n\nMit freundlichen Grüßen,\nAngela · VALF Suite`},
  };
  const template=templates[item.language]||templates.it;return {...template,amount:(amount/100).toFixed(2).replace(".",",")};
}
function balanceRequestTemplate(item:AvailabilityRequest){
  const name=item.name;const templates:Record<string,{subject:string;body:string}>={
    it:{subject:"Promemoria saldo del soggiorno · VALF Suite",body:`Gentile ${name},\n\nti ricordiamo che resta da versare il saldo di {SALDO} per il tuo soggiorno presso VALF Suite. La scadenza prevista è il {DATA_SALDO}.\n\nPuoi effettuare il pagamento tramite bonifico bancario (IBAN IT39E0301503200000003543654) oppure PayPal (vorlandi@libero.it).\n\nDopo il pagamento, comunicacelo e allega se vuoi la ricevuta tramite questo modulo:\n{LINK_SALDO}\n\nUn cordiale saluto,\nAngela · VALF Suite`},
    en:{subject:"Stay balance reminder · VALF Suite",body:`Dear ${name},\n\nthis is a reminder that a balance of {SALDO} remains due for your stay at VALF Suite. The due date is {DATA_SALDO}.\n\nYou can pay by bank transfer (IBAN IT39E0301503200000003543654) or PayPal (vorlandi@libero.it).\n\nAfter payment, report it and optionally attach the receipt using this form:\n{LINK_SALDO}\n\nKind regards,\nAngela · VALF Suite`},
    fr:{subject:"Rappel du solde du séjour · VALF Suite",body:`Bonjour ${name},\n\nnous vous rappelons qu’un solde de {SALDO} reste à régler pour votre séjour à VALF Suite. L’échéance est fixée au {DATA_SALDO}.\n\nVous pouvez payer par virement bancaire (IBAN IT39E0301503200000003543654) ou PayPal (vorlandi@libero.it).\n\nAprès le paiement, signalez-le et joignez éventuellement le reçu via ce formulaire :\n{LINK_SALDO}\n\nCordialement,\nAngela · VALF Suite`},
    es:{subject:"Recordatorio del saldo de la estancia · VALF Suite",body:`Hola ${name},\n\nte recordamos que queda pendiente un saldo de {SALDO} para tu estancia en VALF Suite. La fecha límite es el {DATA_SALDO}.\n\nPuedes pagar mediante transferencia bancaria (IBAN IT39E0301503200000003543654) o PayPal (vorlandi@libero.it).\n\nDespués del pago, comunícalo y adjunta si quieres el recibo mediante este formulario:\n{LINK_SALDO}\n\nUn cordial saludo,\nAngela · VALF Suite`},
    de:{subject:"Erinnerung an die Restzahlung · VALF Suite",body:`Guten Tag ${name},\n\nfür Ihren Aufenthalt in der VALF Suite ist noch ein Restbetrag von {SALDO} offen. Die Zahlung ist bis zum {DATA_SALDO} fällig.\n\nSie können per Banküberweisung (IBAN IT39E0301503200000003543654) oder PayPal (vorlandi@libero.it) zahlen.\n\nTeilen Sie uns die Zahlung anschließend über dieses Formular mit und laden Sie auf Wunsch den Beleg hoch:\n{LINK_SALDO}\n\nMit freundlichen Grüßen,\nAngela · VALF Suite`},
  };return templates[item.language]||templates.it;
}
function checkinInviteTemplate(item:AvailabilityRequest){
  const locale=({it:"it-IT",en:"en-GB",fr:"fr-FR",es:"es-ES",de:"de-DE"} as Record<string,string>)[item.language]||"it-IT";
  const arrival=new Intl.DateTimeFormat(locale,{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(`${item.arrivalDate}T12:00:00Z`));
  const templates:Record<string,{subject:string;body:string}>={
    it:{subject:"Completa il check-in online · VALF Suite",body:`Gentile ${item.name},\n\nin vista del tuo arrivo del ${arrival}, ti invitiamo a completare il check-in online per tutti gli ospiti della prenotazione.\n\nPuoi inserire i dati tramite questo collegamento personale e protetto:\n{LINK_CHECKIN}\n\nAll’arrivo Angela verificherà i documenti originali.\n\nUn cordiale saluto,\nAngela · VALF Suite`},
    en:{subject:"Complete your online check-in · VALF Suite",body:`Dear ${item.name},\n\nahead of your arrival on ${arrival}, please complete the online check-in for every guest in the booking.\n\nEnter the details using this personal secure link:\n{LINK_CHECKIN}\n\nAngela will check the original documents on arrival.\n\nKind regards,\nAngela · VALF Suite`},
    fr:{subject:"Effectuez votre check-in en ligne · VALF Suite",body:`Bonjour ${item.name},\n\nen vue de votre arrivée le ${arrival}, merci d’effectuer le check-in en ligne pour tous les voyageurs de la réservation.\n\nSaisissez les informations via ce lien personnel et sécurisé :\n{LINK_CHECKIN}\n\nAngela vérifiera les documents originaux à votre arrivée.\n\nCordialement,\nAngela · VALF Suite`},
    es:{subject:"Completa el check-in online · VALF Suite",body:`Hola ${item.name},\n\nantes de tu llegada el ${arrival}, completa el check-in online de todos los huéspedes de la reserva.\n\nIntroduce los datos mediante este enlace personal y seguro:\n{LINK_CHECKIN}\n\nAngela comprobará los documentos originales a la llegada.\n\nUn cordial saludo,\nAngela · VALF Suite`},
    de:{subject:"Online-Check-in ausfüllen · VALF Suite",body:`Guten Tag ${item.name},\n\nbitte füllen Sie vor Ihrer Anreise am ${arrival} den Online-Check-in für alle Gäste der Buchung aus.\n\nNutzen Sie dazu diesen persönlichen und geschützten Link:\n{LINK_CHECKIN}\n\nAngela prüft die Originaldokumente bei der Anreise.\n\nMit freundlichen Grüßen,\nAngela · VALF Suite`},
  };return templates[item.language]||templates.it;
}
function confirmedPaymentTotal(events:AvailabilityEvent[]){return events.filter(event=>event.eventType==="payment_confirmed").reduce((total,event)=>total+(event.amountCents||0),0);}
function isShortNotice(arrival:string,today:string){return Date.parse(`${arrival}T12:00:00Z`)-Date.parse(`${today}T12:00:00Z`)<7*86_400_000;}
function defaultDepositPercent(arrival:string,today:string){return isShortNotice(arrival,today)?100:30;}
function percentageFromPayment(totalCents:number|null,requestedCents:number|null,arrival:string,today:string){return totalCents&&requestedCents!=null?Math.max(0,Math.min(100,Math.round(requestedCents/totalCents*100))):defaultDepositPercent(arrival,today);}
function paymentFromPercentage(price:string,percent:number){const normalized=price.trim().replace(",",".");if(!/^\d+(\.\d{1,2})?$/.test(normalized)||Number(normalized)<=0)return "";return (Math.round(Math.round(Number(normalized)*100)*percent/100)/100).toFixed(2).replace(".",",");}
function clampPercent(value:string){const parsed=Number(value);return Number.isFinite(parsed)?Math.max(0,Math.min(100,Math.round(parsed))):0;}
function shiftDate(value:string,days:number){const date=new Date(`${value}T12:00:00Z`);date.setUTCDate(date.getUTCDate()+days);return date.toISOString().slice(0,10);}
function languageLabel(value:string){return ({it:"italiano",en:"inglese",fr:"francese",es:"spagnolo",de:"tedesco"} as Record<string,string>)[value] || value.toUpperCase();}
function formatDate(value:string){return new Intl.DateTimeFormat("it-IT",{day:"2-digit",month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(`${value}T12:00:00Z`));}
function formatDateTime(value:string){return new Intl.DateTimeFormat("it-IT",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}).format(new Date(value));}
function formatCurrency(value:number){return new Intl.NumberFormat("it-IT",{style:"currency",currency:"EUR"}).format(value/100);}
function nights(arrival:string,departure:string){return Math.round((Date.parse(`${departure}T12:00:00Z`)-Date.parse(`${arrival}T12:00:00Z`))/86_400_000);}
function outcomeLabel(value:ArchiveOutcome){return {completed:"Completata",cancelled:"Annullata",unavailable:"Mancanza disponibilità"}[value];}
function matchesTab(item:AvailabilityRequest,tab:TabId){return tab==="payment_reported"?item.paymentStatus==="reported"&&item.status!=="archived":item.status===tab;}
function isDirectStay(item:AvailabilityRequest){return item.sourceRequestId===null&&item.relationReason==="new_stay";}
function compareStayPeriod(a:AvailabilityRequest,b:AvailabilityRequest){return a.arrivalDate.localeCompare(b.arrivalDate)||a.departureDate.localeCompare(b.departureDate)||a.name.localeCompare(b.name,"it");}
function compareArchivedRecent(a:AvailabilityRequest,b:AvailabilityRequest){return b.updatedAt.localeCompare(a.updatedAt)||b.departureDate.localeCompare(a.departureDate)||a.name.localeCompare(b.name,"it");}
function statusLabel(value:string){return ({quote_requested:"Richiesta preventivo",quote_sent:"Preventivo inviato",payment_reported:"Pagamento comunicato",accepted:"Accettata",checked_in:"Check-in eseguito",police_registered:"Questura registrata",archived:"Archiviata"} as Record<string,string>)[value]||value;}
function paymentLabel(value:PaymentStatus){return ({unpaid:"Pagamento da ricevere",reported:"Pagamento da verificare",partial:"Acconto ricevuto",paid:"Saldato"} as Record<PaymentStatus,string>)[value];}
function eventTitle(event:AvailabilityEvent){if(event.eventType==="request_updated")return "Dati della richiesta aggiornati";if(event.eventType==="amount_updated")return "Prezzo totale concordato aggiornato";if(event.eventType==="request_created")return "Richiesta ricevuta";if(event.eventType==="related_request_created")return "Pratica collegata creata";if(event.eventType==="email_sent")return event.amountCents!=null?"Preventivo inviato":"Email inviata";if(event.eventType==="payment_reported")return "Pagamento comunicato dall’ospite";if(event.eventType==="payment_confirmed")return "Pagamento verificato · Conferma inviata";if(event.eventType==="balance_requested")return "Richiesta saldo inviata";if(event.eventType==="checkin_invited")return "Invito al check-in inviato";if(event.eventType==="checkin_submitted")return "Check-in online completato";if(event.eventType==="checkin_updated")return "Dati del check-in aggiornati";if(event.eventType==="alloggiati_tested")return "Test Alloggiati Web";return `${event.fromStatus?statusLabel(event.fromStatus)+" → ":""}${statusLabel(event.toStatus||"")}`;}
function priorityDate(item: AvailabilityRequest) {
  if (item.status === "quote_requested") return new Date(item.createdAt);
  if (item.status === "police_registered") return new Date(`${item.departureDate}T12:00:00`);
  if (item.status === "archived") return new Date(item.updatedAt);
  return new Date(`${item.arrivalDate}T12:00:00`);
}
function getPriority(item: AvailabilityRequest) {
  if(item.paymentStatus==="reported")return {level:"today",label:"Da verificare",action:"Verificare l’accredito"};
  const action = ({ quote_requested:"Preparare il preventivo", quote_sent:"Attendere il pagamento", accepted:"Completare il check-in", checked_in:"Registrare in Questura", police_registered:"Chiudere il soggiorno", archived:"Archiviata" } as const)[item.status];
  if (item.status === "quote_requested") {
    const hours = Math.max(0, Math.floor((Date.now() - new Date(item.createdAt).getTime()) / 3_600_000));
    if (hours >= 24) return { level:"overdue", label:`In attesa da ${Math.floor(hours/24)} g`, action };
    if (hours >= 4) return { level:"today", label:`In attesa da ${hours} h`, action };
    return { level:"soon", label:"Nuova richiesta", action };
  }
  const target = priorityDate(item); const today = new Date(); today.setHours(0,0,0,0); target.setHours(0,0,0,0);
  const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) return { level:"overdue", label:`Scaduta da ${Math.abs(days)} g`, action };
  if (days === 0) return { level:"today", label:"Da fare oggi", action };
  if (days <= 3) return { level:"soon", label:`Tra ${days} g`, action };
  return { level:"planned", label:formatDate(item.status === "police_registered" ? item.departureDate : item.arrivalDate), action };
}
