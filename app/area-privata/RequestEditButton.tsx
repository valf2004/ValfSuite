"use client";

import {useRef,useState} from "react";
import {normalizeRequestDetails,type RequestDetails} from "../lib/request-details.mjs";
import type {AvailabilityRequest} from "./RequestsDashboard";

type Conflict={id:string;name:string;arrivalDate:string;departureDate:string};
type Props={item:AvailabilityRequest;disabled:boolean;onSave:(values:RequestDetails,force:boolean)=>Promise<{conflicts?:Conflict[]}>};
const initial:RequestDetails={firstName:"",lastName:"",email:"",phone:"",arrivalDate:"",departureDate:"",guestCount:1,language:"it",message:""};

export function RequestEditButton({item,disabled,onSave}:Props){
  const dialog=useRef<HTMLDialogElement>(null);const first=useRef<HTMLInputElement>(null);
  const [draft,setDraft]=useState(initial);const [version,setVersion]=useState("");
  const [saving,setSaving]=useState(false);const [error,setError]=useState("");const [conflicts,setConflicts]=useState<Conflict[]>([]);
  const prefix=item.message.match(/^Inserimento diretto · Provenienza:[^\r\n]+/)?.[0]||"";
  const update=<K extends keyof RequestDetails>(key:K,value:RequestDetails[K])=>{setDraft(current=>({...current,[key]:value}));setConflicts([]);setError("");};
  function open(){
    const parts=item.name.trim().split(/\s+/);
    setDraft({firstName:item.firstName??parts.slice(0,-1).join(" "),lastName:item.lastName??parts.at(-1)??"",email:item.email,phone:item.phone||"",arrivalDate:item.arrivalDate,departureDate:item.departureDate,guestCount:item.guestCount,language:item.language,message:prefix?item.message.slice(prefix.length).trimStart():item.message});
    setVersion(item.updatedAt);setError("");setConflicts([]);dialog.current?.showModal();first.current?.focus();
  }
  async function save(){
    if(saving||disabled)return;
    if(version!==item.updatedAt){setError("La scheda è cambiata nel frattempo. Chiudi e riapri Modifica dati.");return;}
    const normalized=normalizeRequestDetails({...draft,message:prefix?[prefix,draft.message.trim()].filter(Boolean).join("\n\n"):draft.message});
    if(!normalized.values){setError(normalized.error);return;}
    setSaving(true);setError("");
    try{const result=await onSave(normalized.values,conflicts.length>0);if(result.conflicts?.length){setConflicts(result.conflicts);return;}dialog.current?.close();}
    catch(error){setError(error instanceof Error?error.message:"Aggiornamento non riuscito. Riprova.");}
    finally{setSaving(false);}
  }
  return <>
    <button type="button" disabled={disabled} onClick={open}>Modifica dati</button>
    <dialog ref={dialog} className="status-modal request-edit-dialog" aria-label={`Modifica i dati della richiesta di ${item.name}`} onCancel={event=>{if(saving)event.preventDefault();}}>
      <form onSubmit={event=>{event.preventDefault();void save();}}>
        <p className="eyebrow">Dati della richiesta</p><h3>Modifica dati · {item.name}</h3>
        <div className="quote-grid">
          <label>Nome<input ref={first} required autoComplete="given-name" maxLength={100} value={draft.firstName} disabled={saving} onChange={event=>update("firstName",event.target.value)}/></label>
          <label>Cognome<input required autoComplete="family-name" maxLength={100} value={draft.lastName} disabled={saving} onChange={event=>update("lastName",event.target.value)}/></label>
          <label>Email facoltativa<input type="email" autoComplete="email" maxLength={320} value={draft.email} disabled={saving} onChange={event=>update("email",event.target.value)}/></label>
          <label>Telefono facoltativo<input type="tel" autoComplete="tel" maxLength={40} value={draft.phone} disabled={saving} onChange={event=>update("phone",event.target.value)}/></label>
          <label>Arrivo<input type="date" required value={draft.arrivalDate} disabled={saving} onChange={event=>update("arrivalDate",event.target.value)}/></label>
          <label>Partenza<input type="date" required min={draft.arrivalDate||undefined} value={draft.departureDate} disabled={saving} onChange={event=>update("departureDate",event.target.value)}/></label>
          <label>Ospiti<select value={draft.guestCount} disabled={saving} onChange={event=>update("guestCount",Number(event.target.value))}>{[1,2,3,4].map(count=><option key={count} value={count}>{count}</option>)}</select></label>
          <label>Lingua<select value={draft.language} disabled={saving} onChange={event=>update("language",event.target.value)}><option value="it">Italiano</option><option value="en">Inglese</option><option value="fr">Francese</option><option value="es">Spagnolo</option><option value="de">Tedesco</option></select></label>
          <label className="field-wide">Messaggio / note<textarea rows={4} maxLength={2000-prefix.length-(prefix?2:0)} value={draft.message} disabled={saving} onChange={event=>update("message",event.target.value)}/></label>
        </div>
        <p className="request-edit-help">Se modifichi date o ospiti dopo aver compilato il check-in, dovrai ricontrollarlo prima dell’invio ad Alloggiati Web. I dati del check-in restano disponibili nel relativo modulo. Il salvataggio non invia email.</p>
        {conflicts.length>0&&<div className="booking-conflict" role="alert"><strong>Il periodo si sovrappone a un soggiorno confermato</strong><ul>{conflicts.map(row=><li key={row.id}>{row.name} · {row.arrivalDate} – {row.departureDate}</li>)}</ul><p>Puoi correggere le date oppure confermare consapevolmente la sovrapposizione.</p></div>}
        {error&&<p className="request-edit-error" role="alert">{error}</p>}
        <div className="status-modal-actions"><button type="button" disabled={saving} onClick={()=>dialog.current?.close()}>Annulla</button><button type="submit" className={`button${conflicts.length?" danger":""}`} disabled={saving||disabled}>{saving?"Salvataggio…":conflicts.length?"Salva comunque":"Salva modifiche"}</button></div>
      </form>
    </dialog>
  </>;
}
