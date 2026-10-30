export const requestStayLockedSql=`EXISTS (SELECT 1 FROM checkin_practices p WHERE p.request_id=r.id AND (p.state IN ('sending','sent') OR p.sent_at IS NOT NULL OR p.send_attempted_at IS NOT NULL))
  OR EXISTS (SELECT 1 FROM alloggiati_receipt_links l WHERE l.request_id=r.id)
  OR EXISTS (SELECT 1 FROM availability_events e WHERE e.request_id=r.id AND (e.event_type='alloggiati_sent' OR (e.event_type='alloggiati_send_resolved' AND e.to_status='police_registered')))`;
export const requestDetailsErrors={changed:"La richiesta è stata aggiornata nel frattempo. Ricarica la pagina e riprova.",registered:"Date e numero degli ospiti non sono modificabili dopo un invio Alloggiati Web eseguito o da verificare. Puoi comunque aggiornare i recapiti e le note.",conflicts:"Il nuovo periodo si sovrappone a un altro soggiorno confermato."};

export function validRequestPhone(value){
  if(value==null||value==="")return true;
  if(typeof value!=="string")return false;
  const phone=value.trim();if(!phone)return true;
  const digits=phone.replace(/\D/g,"").length;
  return phone.length<=40&&/^\+?[\d ()/.-]+$/.test(phone)&&digits>=5&&digits<=20;
}

export function normalizeRequestDetails(data){
  if(!data||typeof data!=="object")return {error:"Controlla i dati della richiesta."};
  const text=key=>typeof data[key]==="string"?data[key].trim():"";
  const values={firstName:text("firstName"),lastName:text("lastName"),email:text("email").toLowerCase(),phone:text("phone"),arrivalDate:text("arrivalDate"),departureDate:text("departureDate"),guestCount:Number(data.guestCount),language:text("language"),message:text("message")};
  if(!values.firstName||!values.lastName||values.firstName.length>100||values.lastName.length>100||/[\p{Cc}]/u.test(values.firstName+values.lastName))return {error:"Inserisci nome e cognome, fino a 100 caratteri ciascuno."};
  if(values.email&&(values.email.length>320||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)))return {error:"Inserisci un indirizzo email valido oppure lascia il campo vuoto."};
  if((data.phone!=null&&typeof data.phone!=="string")||!validRequestPhone(values.phone))return {error:"Inserisci un numero di telefono valido, anche con prefisso internazionale, oppure lascia il campo vuoto."};
  const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(`${value}T12:00:00Z`))&&new Date(`${value}T12:00:00Z`).toISOString().slice(0,10)===value;
  if(!validDate(values.arrivalDate)||!validDate(values.departureDate)||values.departureDate<=values.arrivalDate)return {error:"Controlla le date: la partenza deve essere successiva all’arrivo."};
  if(!Number.isInteger(values.guestCount)||values.guestCount<1||values.guestCount>4)return {error:"Il numero di ospiti deve essere compreso tra 1 e 4."};
  if(!["it","en","fr","es","de"].includes(values.language)||values.message.length>2000)return {error:"Controlla la lingua e il messaggio (massimo 2000 caratteri)."};
  return {values};
}

export function requestStayChanged(current,values){return current.arrivalDate!==values.arrivalDate||current.departureDate!==values.departureDate||current.guestCount!==values.guestCount;}
export function requestDetailsNote(current,values){
  const labels={firstName:"nome",lastName:"cognome",email:"email",phone:"telefono",arrivalDate:"arrivo",departureDate:"partenza",guestCount:"ospiti",language:"lingua",message:"messaggio / note"};
  const changed=Object.keys(labels).filter(key=>(current[key]??"")!==values[key]).map(key=>labels[key]);
  return `Dati della richiesta aggiornati: ${changed.join(", ")||"nessuna variazione"}.`;
}
