"use client";

import { FormEvent, MouseEvent, useMemo, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import type {AlloggiatiLookupValue} from "../../db/alloggiati-lookups";

type Lang = "it" | "en" | "fr" | "es" | "de";
type CheckinDraft={state:string;language:string;guestCount:number;groupType:"single"|"family"|"group";version:number;values:Record<string,string>};
type Booking = { id:string; firstName:string|null; lastName:string|null; name:string; arrivalDate:string; departureDate:string; guestCount:number; language:string; draft?:CheckinDraft|null };
type ExistingDocument={id:string;name:string;size:number};

const languageNames: Record<Lang, string> = { it: "Italiano", en: "English", fr: "Français", es: "Español", de: "Deutsch" };
const text: Record<Lang, Record<string, string>> = {
  it: { demo:"Anteprima sicura", demoText:"Questa versione non salva né trasmette dati personali.", title:"Pre-check-in online", intro:"Inserisci in anticipo i dati degli ospiti. Angela verificherà i documenti originali al vostro arrivo.", stay:"Soggiorno", lead:"Ospite principale", guests:"Altri ospiti", review:"Riepilogo", arrival:"Arrivo", departure:"Partenza", count:"Numero di ospiti", reference:"Codice prenotazione", name:"Nome", surname:"Cognome", birth:"Data di nascita", sex:"Sesso", citizenship:"Cittadinanza", birthCountry:"Stato di nascita", birthPlace:"Comune o località di nascita", documentType:"Tipo di documento", documentNumber:"Numero del documento", issuePlace:"Luogo di rilascio", male:"Maschile", female:"Femminile", choose:"Seleziona", back:"Indietro", next:"Continua", send:"Invia ad Angela", privacy:"Ho letto l’informativa sul trattamento dei dati per gli obblighi di pubblica sicurezza.", legal:"I dati saranno utilizzati esclusivamente per la gestione del soggiorno e per gli adempimenti previsti dall’art. 109 T.U.L.P.S. Il caricamento della copia del documento è facoltativo.", complete:"Pre-check-in dimostrativo completato", completeText:"In questa anteprima nessun dato è stato salvato. Nella versione definitiva Angela riceverà una notifica e verificherà i documenti all’arrivo.", home:"Torna al sito" },
  en: { demo:"Secure preview", demoText:"This version does not save or transmit personal data.", title:"Online pre-check-in", intro:"Enter guest details in advance. Angela will check the original documents when you arrive.", stay:"Stay", lead:"Lead guest", guests:"Other guests", review:"Review", arrival:"Arrival", departure:"Departure", count:"Number of guests", reference:"Booking reference", name:"First name", surname:"Last name", birth:"Date of birth", sex:"Sex", citizenship:"Citizenship", birthCountry:"Country of birth", birthPlace:"Town or place of birth", documentType:"Document type", documentNumber:"Document number", issuePlace:"Place of issue", male:"Male", female:"Female", choose:"Select", back:"Back", next:"Continue", send:"Send to Angela", privacy:"I have read the privacy notice concerning processing required for public-security obligations.", legal:"Data will be used only to manage the stay and meet the obligations under Article 109 T.U.L.P.S. No document photographs are required.", complete:"Demo pre-check-in completed", completeText:"No data was saved in this preview. In the final version Angela will be notified and will check the documents on arrival.", home:"Back to website" },
  fr: { demo:"Aperçu sécurisé", demoText:"Cette version n’enregistre ni ne transmet de données personnelles.", title:"Pré-enregistrement en ligne", intro:"Saisissez à l’avance les informations des voyageurs. Angela vérifiera les documents originaux à votre arrivée.", stay:"Séjour", lead:"Voyageur principal", guests:"Autres voyageurs", review:"Récapitulatif", arrival:"Arrivée", departure:"Départ", count:"Nombre de voyageurs", reference:"Code de réservation", name:"Prénom", surname:"Nom", birth:"Date de naissance", sex:"Sexe", citizenship:"Nationalité", birthCountry:"Pays de naissance", birthPlace:"Commune ou lieu de naissance", documentType:"Type de document", documentNumber:"Numéro du document", issuePlace:"Lieu de délivrance", male:"Masculin", female:"Féminin", choose:"Sélectionner", back:"Retour", next:"Continuer", send:"Envoyer à Angela", privacy:"J’ai lu l’information sur le traitement des données requis par les obligations de sécurité publique.", legal:"Les données seront utilisées uniquement pour gérer le séjour et respecter l’article 109 T.U.L.P.S. Aucune photo de document n’est demandée.", complete:"Pré-enregistrement de démonstration terminé", completeText:"Aucune donnée n’a été enregistrée dans cet aperçu. Dans la version finale, Angela sera avertie et vérifiera les documents à l’arrivée.", home:"Retour au site" },
  es: { demo:"Vista previa segura", demoText:"Esta versión no guarda ni transmite datos personales.", title:"Pre check-in online", intro:"Introduce con antelación los datos de los huéspedes. Angela comprobará los documentos originales a la llegada.", stay:"Estancia", lead:"Huésped principal", guests:"Otros huéspedes", review:"Resumen", arrival:"Llegada", departure:"Salida", count:"Número de huéspedes", reference:"Código de reserva", name:"Nombre", surname:"Apellidos", birth:"Fecha de nacimiento", sex:"Sexo", citizenship:"Nacionalidad", birthCountry:"País de nacimiento", birthPlace:"Municipio o lugar de nacimiento", documentType:"Tipo de documento", documentNumber:"Número del documento", issuePlace:"Lugar de expedición", male:"Masculino", female:"Femenino", choose:"Seleccionar", back:"Atrás", next:"Continuar", send:"Enviar a Angela", privacy:"He leído la información sobre el tratamiento de datos necesario para las obligaciones de seguridad pública.", legal:"Los datos se utilizarán únicamente para gestionar la estancia y cumplir el artículo 109 T.U.L.P.S. No se solicitan fotografías de documentos.", complete:"Pre check-in de demostración completado", completeText:"En esta vista previa no se ha guardado ningún dato. En la versión final, Angela recibirá un aviso y comprobará los documentos a la llegada.", home:"Volver al sitio" },
  de: { demo:"Sichere Vorschau", demoText:"Diese Version speichert oder übermittelt keine personenbezogenen Daten.", title:"Online-Vorab-Check-in", intro:"Geben Sie die Gästedaten vorab ein. Angela prüft die Originaldokumente bei Ihrer Ankunft.", stay:"Aufenthalt", lead:"Hauptgast", guests:"Weitere Gäste", review:"Übersicht", arrival:"Anreise", departure:"Abreise", count:"Anzahl der Gäste", reference:"Buchungscode", name:"Vorname", surname:"Nachname", birth:"Geburtsdatum", sex:"Geschlecht", citizenship:"Staatsangehörigkeit", birthCountry:"Geburtsland", birthPlace:"Geburtsort", documentType:"Dokumentart", documentNumber:"Dokumentnummer", issuePlace:"Ausstellungsort", male:"Männlich", female:"Weiblich", choose:"Auswählen", back:"Zurück", next:"Weiter", send:"An Angela senden", privacy:"Ich habe die Datenschutzhinweise zur Verarbeitung für die Pflichten der öffentlichen Sicherheit gelesen.", legal:"Die Daten werden nur zur Verwaltung des Aufenthalts und zur Erfüllung von Artikel 109 T.U.L.P.S. verwendet. Dokumentfotos sind nicht erforderlich.", complete:"Demo-Vorab-Check-in abgeschlossen", completeText:"In dieser Vorschau wurden keine Daten gespeichert. In der endgültigen Version wird Angela benachrichtigt und prüft die Dokumente bei der Ankunft.", home:"Zurück zur Website" },
};

const steps = ["stay", "lead", "guests", "arrival", "review"] as const;
const groupText:Record<Lang,{label:string;family:string;group:string}>={
  it:{label:"Composizione degli ospiti",family:"Famiglia",group:"Gruppo"},
  en:{label:"Guest composition",family:"Family",group:"Group"},
  fr:{label:"Composition des voyageurs",family:"Famille",group:"Groupe"},
  es:{label:"Composición de huéspedes",family:"Familia",group:"Grupo"},
  de:{label:"Zusammensetzung der Gäste",family:"Familie",group:"Gruppe"},
};

const arrivalText: Record<Lang, { step:string; time:string; transport:string; notes:string; car:string; train:string; plane:string; other:string; help:string }> = {
  it: { step:"Arrivo", time:"Orario previsto", transport:"Come arriverete?", notes:"Note per Angela (facoltative)", car:"Auto", train:"Treno", plane:"Aereo", other:"Altro", help:"Queste informazioni ci aiutano ad accogliervi al momento giusto." },
  en: { step:"Arrival", time:"Expected time", transport:"How will you arrive?", notes:"Notes for Angela (optional)", car:"Car", train:"Train", plane:"Plane", other:"Other", help:"This information helps us welcome you at the right time." },
  fr: { step:"Arrivée", time:"Heure prévue", transport:"Comment arriverez-vous ?", notes:"Notes pour Angela (facultatif)", car:"Voiture", train:"Train", plane:"Avion", other:"Autre", help:"Ces informations nous aident à vous accueillir au bon moment." },
  es: { step:"Llegada", time:"Hora prevista", transport:"¿Cómo llegarán?", notes:"Notas para Angela (opcional)", car:"Coche", train:"Tren", plane:"Avión", other:"Otro", help:"Esta información nos ayuda a recibirles en el momento adecuado." },
  de: { step:"Anreise", time:"Voraussichtliche Uhrzeit", transport:"Wie reisen Sie an?", notes:"Hinweise für Angela (optional)", car:"Auto", train:"Zug", plane:"Flugzeug", other:"Andere", help:"Diese Angaben helfen uns, Sie zur richtigen Zeit zu empfangen." },
};

const rossText:Record<Lang,{residenceCountry:string;residencePlace:string;tourism:string}>={
  it:{residenceCountry:"Stato di residenza",residencePlace:"Comune o località di residenza",tourism:"Motivo del soggiorno"},
  en:{residenceCountry:"Country of residence",residencePlace:"Town or place of residence",tourism:"Purpose of stay"},
  fr:{residenceCountry:"Pays de résidence",residencePlace:"Commune ou lieu de résidence",tourism:"Motif du séjour"},
  es:{residenceCountry:"País de residencia",residencePlace:"Municipio o lugar de residencia",tourism:"Motivo de la estancia"},
  de:{residenceCountry:"Wohnsitzland",residencePlace:"Wohnort",tourism:"Reisezweck"},
};
const tourismTypes=["CULTURALE","BALNEARE","CONGRESSUALE/AFFARI","FIERISTICO","SPORTIVO/FITNESS","SCOLASTICO","RELIGIOSO","SOCIALE","PARCHI TEMATICI","TERMALE/TRATTAMENTI SALUTE","ENOGASTRONOMICO","CICLOTURISMO","ESCURSIONISTICO/NATURALISTICO","ALTRO MOTIVO","NON SPECIFICATO"];

const dateText: Record<Lang, { pastArrival:string; departureOrder:string; futureBirth:string; oldBirth:string; adultLead:string }> = {
  it: { pastArrival:"La data di arrivo non può essere precedente a oggi.", departureOrder:"La partenza deve essere successiva all’arrivo.", futureBirth:"La data di nascita non può essere futura.", oldBirth:"Controlla la data di nascita: non può risalire a più di 120 anni fa.", adultLead:"L’ospite principale deve avere almeno 18 anni." },
  en: { pastArrival:"The arrival date cannot be earlier than today.", departureOrder:"Departure must be after arrival.", futureBirth:"The date of birth cannot be in the future.", oldBirth:"Please check the date of birth: it cannot be more than 120 years ago.", adultLead:"The lead guest must be at least 18 years old." },
  fr: { pastArrival:"La date d’arrivée ne peut pas être antérieure à aujourd’hui.", departureOrder:"Le départ doit être postérieur à l’arrivée.", futureBirth:"La date de naissance ne peut pas être future.", oldBirth:"Vérifiez la date de naissance : elle ne peut pas remonter à plus de 120 ans.", adultLead:"Le voyageur principal doit avoir au moins 18 ans." },
  es: { pastArrival:"La fecha de llegada no puede ser anterior a hoy.", departureOrder:"La salida debe ser posterior a la llegada.", futureBirth:"La fecha de nacimiento no puede ser futura.", oldBirth:"Comprueba la fecha de nacimiento: no puede remontarse a más de 120 años.", adultLead:"El huésped principal debe tener al menos 18 años." },
  de: { pastArrival:"Das Anreisedatum darf nicht vor dem heutigen Datum liegen.", departureOrder:"Die Abreise muss nach der Anreise liegen.", futureBirth:"Das Geburtsdatum darf nicht in der Zukunft liegen.", oldBirth:"Bitte prüfen Sie das Geburtsdatum: Es darf nicht mehr als 120 Jahre zurückliegen.", adultLead:"Der Hauptgast muss mindestens 18 Jahre alt sein." },
};

const lookupText:Record<Lang,{lead:string;guest:string;notListed:string;companionDocuments:string}>={
  it:{lead:"Ospite principale",guest:"Ospite",notListed:"non è presente nelle tabelle Alloggiati Web. Seleziona una voce dall’elenco.",companionDocuments:"Puoi inserire anche tipo, numero e luogo di rilascio del documento degli altri ospiti. Questi campi sono facoltativi e vengono conservati nel check-in."},
  en:{lead:"Lead guest",guest:"Guest",notListed:"is not in the Alloggiati Web tables. Select an item from the list.",companionDocuments:"You can also enter the document type, number and place of issue for other guests. These optional details are saved with the check-in."},
  fr:{lead:"Voyageur principal",guest:"Voyageur",notListed:"ne figure pas dans les tables Alloggiati Web. Sélectionnez une valeur dans la liste.",companionDocuments:"Vous pouvez aussi saisir le type, le numéro et le lieu de délivrance du document des autres voyageurs. Ces champs facultatifs sont enregistrés avec le check-in."},
  es:{lead:"Huésped principal",guest:"Huésped",notListed:"no figura en las tablas de Alloggiati Web. Selecciona una opción de la lista.",companionDocuments:"También puedes indicar el tipo, número y lugar de expedición del documento de los demás huéspedes. Estos campos opcionales se guardan con el check-in."},
  de:{lead:"Hauptgast",guest:"Gast",notListed:"ist in den Alloggiati-Web-Tabellen nicht vorhanden. Wählen Sie einen Eintrag aus der Liste.",companionDocuments:"Sie können auch Dokumentart, Nummer und Ausstellungsort weiterer Gäste eintragen. Diese freiwilligen Angaben werden beim Check-in gespeichert."},
};

const liveText:Record<Lang,{badge:string;badgeText:string;complete:string;completeText:string;error:string}>={
  it:{badge:"Check-in protetto",badgeText:"I dati saranno associati esclusivamente alla tua prenotazione.",complete:"Check-in online completato",completeText:"Grazie. Abbiamo registrato i dati del soggiorno; Angela verificherà i documenti originali al vostro arrivo.",error:"Non è stato possibile inviare il check-in. Controlla i dati e riprova."},
  en:{badge:"Secure check-in",badgeText:"Your details will be associated only with your booking.",complete:"Online check-in completed",completeText:"Thank you. We have recorded your stay details; Angela will check the original documents on arrival.",error:"We could not submit the check-in. Please review your details and try again."},
  fr:{badge:"Check-in sécurisé",badgeText:"Vos données seront associées uniquement à votre réservation.",complete:"Check-in en ligne terminé",completeText:"Merci. Nous avons enregistré les informations du séjour ; Angela vérifiera les documents originaux à votre arrivée.",error:"Le check-in n’a pas pu être envoyé. Vérifiez les informations et réessayez."},
  es:{badge:"Check-in seguro",badgeText:"Los datos se asociarán únicamente a tu reserva.",complete:"Check-in online completado",completeText:"Gracias. Hemos registrado los datos de la estancia; Angela comprobará los documentos originales a la llegada.",error:"No se pudo enviar el check-in. Revisa los datos e inténtalo de nuevo."},
  de:{badge:"Sicherer Check-in",badgeText:"Ihre Angaben werden ausschließlich Ihrer Buchung zugeordnet.",complete:"Online-Check-in abgeschlossen",completeText:"Vielen Dank. Wir haben Ihre Aufenthaltsdaten gespeichert; Angela prüft die Originaldokumente bei der Anreise.",error:"Der Check-in konnte nicht übermittelt werden. Prüfen Sie Ihre Angaben und versuchen Sie es erneut."},
};

const documentText:Record<Lang,{title:string;help:string;privacy:string;selected:string;existing:string;replace:string;download:string;remove:string;tooMany:string;tooLarge:string;wrongType:string}>={
  it:{title:"Copia del documento (facoltativa)",help:"Puoi caricare fronte e retro del documento dell’ospite principale.",privacy:"PDF, JPG o PNG · massimo 2 file da 5 MB ciascuno. Le copie restano private e devono essere eliminate dopo la verifica o la trasmissione; l’originale sarà comunque verificato all’arrivo.",selected:"File selezionati",existing:"Documento già caricato",replace:"Se scegli nuovi file, quelli esistenti saranno sostituiti.",download:"Scarica",remove:"Elimina",tooMany:"Puoi selezionare al massimo due file.",tooLarge:"Ogni file può avere una dimensione massima di 5 MB.",wrongType:"Sono ammessi solo file PDF, JPG o PNG."},
  en:{title:"Document copy (optional)",help:"You may upload the front and back of the lead guest’s document.",privacy:"PDF, JPG or PNG · up to 2 files, 5 MB each. Copies remain private and must be deleted after verification or transmission; the original will still be checked on arrival.",selected:"Selected files",existing:"Document already uploaded",replace:"Choosing new files will replace the existing ones.",download:"Download",remove:"Delete",tooMany:"You can select up to two files.",tooLarge:"Each file can be up to 5 MB.",wrongType:"Only PDF, JPG or PNG files are allowed."},
  fr:{title:"Copie du document (facultative)",help:"Vous pouvez charger le recto et le verso du document du voyageur principal.",privacy:"PDF, JPG ou PNG · 2 fichiers maximum de 5 Mo chacun. Les copies restent privées et doivent être supprimées après vérification ou transmission ; l’original sera néanmoins vérifié à l’arrivée.",selected:"Fichiers sélectionnés",existing:"Document déjà chargé",replace:"De nouveaux fichiers remplaceront les fichiers existants.",download:"Télécharger",remove:"Supprimer",tooMany:"Vous pouvez sélectionner deux fichiers maximum.",tooLarge:"Chaque fichier est limité à 5 Mo.",wrongType:"Seuls les fichiers PDF, JPG ou PNG sont acceptés."},
  es:{title:"Copia del documento (opcional)",help:"Puedes cargar el anverso y el reverso del documento del huésped principal.",privacy:"PDF, JPG o PNG · máximo 2 archivos de 5 MB cada uno. Las copias son privadas y deben eliminarse tras la verificación o el envío; el original se comprobará igualmente a la llegada.",selected:"Archivos seleccionados",existing:"Documento ya cargado",replace:"Los archivos nuevos sustituirán a los existentes.",download:"Descargar",remove:"Eliminar",tooMany:"Puedes seleccionar como máximo dos archivos.",tooLarge:"Cada archivo puede ocupar un máximo de 5 MB.",wrongType:"Solo se permiten archivos PDF, JPG o PNG."},
  de:{title:"Dokumentkopie (optional)",help:"Sie können Vorder- und Rückseite des Dokuments des Hauptgastes hochladen.",privacy:"PDF, JPG oder PNG · höchstens 2 Dateien mit je 5 MB. Die Kopien bleiben privat und müssen nach Prüfung oder Übermittlung gelöscht werden; das Original wird bei der Ankunft dennoch geprüft.",selected:"Ausgewählte Dateien",existing:"Dokument bereits hochgeladen",replace:"Neue Dateien ersetzen die vorhandenen Dateien.",download:"Herunterladen",remove:"Löschen",tooMany:"Sie können höchstens zwei Dateien auswählen.",tooLarge:"Jede Datei darf höchstens 5 MB groß sein.",wrongType:"Nur PDF-, JPG- oder PNG-Dateien sind erlaubt."},
};

export function GuestCheckin({token,booking,submitUrl,operatorMode=false,lookups=[],existingDocuments=[]}:{token?:string;booking?:Booking;submitUrl?:string;operatorMode?:boolean;lookups?:AlloggiatiLookupValue[];existingDocuments?:ExistingDocument[]}={}) {
  const bookingNames=booking?bookingNameParts(booking):{firstName:"",lastName:""};
  const initialLang=(operatorMode?"it":booking?.language&&booking.language in languageNames?booking.language:"it") as Lang;
  const [lang, setLang] = useState<Lang>(initialLang);
  const [step, setStep] = useState(0);
  const [guestCount, setGuestCount] = useState(booking?.guestCount||2);
  const [groupType,setGroupType]=useState<""|"single"|"family"|"group">(booking?.guestCount===1?"single":booking?.draft?.groupType||"");
  const [complete, setComplete] = useState(false);
  const [submitting,setSubmitting]=useState(false);
  const [submitError,setSubmitError]=useState("");
  const [documentFiles,setDocumentFiles]=useState<File[]>([]);
  const [documents,setDocuments]=useState(existingDocuments);
  const [fileError,setFileError]=useState("");
  const [values, setValues] = useState<Record<string,string>>(booking?{reference:booking.id,"arrival-date":booking.arrivalDate,"departure-date":booking.departureDate,"lead-name":bookingNames.firstName,"lead-surname":bookingNames.lastName,...booking.draft?.values}:{ reference: "VALF-DEMO-01" });
  const [dateError, setDateError] = useState("");
  const [dateErrorFields, setDateErrorFields] = useState<string[]>([]);
  const t = text[lang];
  const a = arrivalText[lang];
  const d = dateText[lang];
  const documentCopy=documentText[lang];
  const today = isoDate(new Date());
  const minimumArrival = booking?.arrivalDate || today;
  const oldestBirthDate = shiftYears(today, -120);
  const adultBirthDate = shiftYears(today, -18);
  const companions = useMemo(() => Array.from({ length: Math.max(0, guestCount - 1) }), [guestCount]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(fileError){setDateError(fileError);return;}
    const error = validateCurrentDates(step, values, minimumArrival, today, oldestBirthDate, adultBirthDate, d)||validateCurrentLookups(step,values,guestCount,lookups,lang,t);
    if (error) {
      setDateError(error.message);
      setDateErrorFields(error.fields);
      requestAnimationFrame(() => event.currentTarget.querySelector<HTMLElement>(`[name="${error.fields[0]}"]`)?.focus());
      return;
    }
    setDateError("");
    setDateErrorFields([]);
    if (step < steps.length - 1) setStep(step + 1);
    else if(booking&&(token||submitUrl)){
      setSubmitting(true);setSubmitError("");
      try{
        const body=new FormData();body.set("payload",JSON.stringify({guestCount,groupType,language:lang,values,privacyAccepted:true}));documentFiles.forEach(file=>body.append("document",file));
        const response=await fetch(submitUrl||`/api/checkin/${token}`,{method:"POST",body});
        if(response.ok)setComplete(true);else if(response.status===401&&operatorMode)window.location.replace("/area-riservata?sessione=scaduta");else{const data=await response.json().catch(()=>({}));setSubmitError(data.message||liveText[lang].error);}
      }catch{setSubmitError(liveText[lang].error);}
      finally{setSubmitting(false);}
    }else setComplete(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  if (complete) return <main className="checkin-page"><CheckinHeader lang={lang} setLang={setLang} operatorMode={operatorMode}/><section className="checkin-complete"><span>✓</span><p className="eyebrow">VALF Suite</p><h1>{operatorMode?"Check-in registrato":booking?liveText[lang].complete:t.complete}</h1><p>{operatorMode?"I dati sono stati salvati. La scheda resta modificabile fino all’invio ad Alloggiati Web.":booking?"Grazie. I dati sono stati registrati e possono essere corretti fino all’invio ad Alloggiati Web.":t.completeText}</p><Link className="button" href={operatorMode?"/area-riservata":lang === "it" ? "/" : `/${lang}`} onClick={operatorMode?navigateOperatorArea:event => navigateHome(event, lang)}>{operatorMode?"Torna all’area riservata":t.home}</Link></section></main>;

  return <main className="checkin-page">
    <CheckinHeader lang={lang} setLang={setLang} operatorMode={operatorMode}/>
    <div className="checkin-demo"><strong>{operatorMode?"Compilazione operatore":booking?liveText[lang].badge:t.demo}</strong><span>{operatorMode?"Stai registrando il check-in per conto dell’ospite. L’operazione sarà attribuita al tuo account.":booking?liveText[lang].badgeText:t.demoText}</span></div>
    <section className="checkin-intro"><p className="eyebrow">VALF Suite · Arcola</p><h1>{t.title}</h1><p>{t.intro}</p></section>
    <section className="checkin-shell">
      <ol className="checkin-progress" aria-label="Progress">
        {steps.map((key, index) => <li key={key} className={index === step ? "active" : index < step ? "done" : ""} aria-current={index === step ? "step" : undefined}><span>{index < step ? "✓" : index + 1}</span><b>{key === "arrival" ? a.step : t[key]}</b></li>)}
      </ol>
      <form className="checkin-form" onSubmit={submit} onInvalid={event => { const target = event.target as HTMLInputElement; if (target.type !== "date") return; event.preventDefault(); const message = target.name === "arrival-date" ? d.pastArrival : target.name === "departure-date" ? d.departureOrder : target.name === "lead-birth" && target.validity.rangeOverflow ? d.adultLead : target.validity.rangeUnderflow ? d.oldBirth : d.futureBirth; setDateError(message); setDateErrorFields([target.name]); requestAnimationFrame(() => target.focus()); }} onChange={event => { const target = event.target as unknown as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; if (target.name) { setDateError(""); setDateErrorFields([]); setValues(current => ({ ...current, [target.name]: target.value })); } }}>
        <LookupDatalists lookups={lookups}/>
        {(dateError||submitError) && <p id="form-date-error" className="form-error" role="alert">{dateError||submitError}</p>}
        {step === 0 && <fieldset><legend>{t.stay}</legend><p className="form-help">VALF Suite · Via Aurelia Nord 97, Arcola (SP)</p><div className="checkin-grid"><Field label={t.arrival} name="arrival-date" type="date" min={minimumArrival} defaultValue={values["arrival-date"]} invalid={dateErrorFields.includes("arrival-date")}/><Field label={t.departure} name="departure-date" type="date" min={values["arrival-date"] ? nextDay(values["arrival-date"]) : nextDay(minimumArrival)} defaultValue={values["departure-date"]} invalid={dateErrorFields.includes("departure-date")}/><label>{t.count}<select value={guestCount} disabled={Boolean(booking)} onChange={e=>{const count=Number(e.target.value);setGuestCount(count);setGroupType(count===1?"single":"");}}>{[1,2,3,4].map(n=><option key={n} value={n}>{n}</option>)}</select></label>{guestCount>1&&<label>{groupText[lang].label}<select value={groupType} required onChange={event=>setGroupType(event.target.value as "family"|"group")}><option value="" disabled>{t.choose}</option><option value="family">{groupText[lang].family}</option><option value="group">{groupText[lang].group}</option></select></label>}<Field label={t.reference} name="reference" defaultValue={values.reference}/></div></fieldset>}
        {step === 1 && <fieldset><legend>{t.lead}</legend><p className="form-help">{t.legal}</p><PersonFields t={t} ross={rossText[lang]} values={values} prefix="lead" minBirth={oldestBirthDate} maxBirth={adultBirthDate} invalidFields={dateErrorFields} lookups={lookups} setReferenceValue={(name,value)=>setValues(current=>({...current,[name]:value}))} document/><section className="checkin-document"><h2>{documentCopy.title}</h2><p>{documentCopy.help}</p><label><span className="sr-only">{documentCopy.title}</span><input type="file" accept="application/pdf,image/jpeg,image/png" multiple onChange={event=>selectDocuments(event.currentTarget.files,documentCopy,setDocumentFiles,setFileError)}/></label><small>{documentCopy.privacy}</small>{fileError&&<p className="document-error">{fileError}</p>}{documentFiles.length>0&&<p><strong>{documentCopy.selected}:</strong> {documentFiles.map(file=>file.name).join(" · ")}</p>}{documents.length>0&&<div className="existing-documents"><strong>{documentCopy.existing}:</strong>{documents.map(document=><span key={document.id}>{operatorMode?<a href={`/api/gestione/documenti-identita/${document.id}`}>{document.name} · {documentCopy.download}</a>:document.name}{operatorMode&&<button type="button" onClick={()=>removeDocument(document.id,setDocuments,setSubmitError)}>{documentCopy.remove}</button>}</span>)}{documentFiles.length>0&&<small>{documentCopy.replace}</small>}</div>}</section></fieldset>}
        {step === 2 && <fieldset><legend>{t.guests}</legend><p className="form-help">{lookupText[lang].companionDocuments}</p>{companions.length === 0 ? <p className="empty-guests">—</p> : companions.map((_, index)=><section className="companion" key={index}><h2>{t.guests} {index + 1}</h2><PersonFields t={t} ross={rossText[lang]} values={values} prefix={`guest-${index + 1}`} minBirth={oldestBirthDate} maxBirth={today} invalidFields={dateErrorFields} lookups={lookups} setReferenceValue={(name,value)=>setValues(current=>({...current,[name]:value}))} document documentOptional/></section>)}</fieldset>}
        {step === 3 && <fieldset><legend>{a.step}</legend><p className="form-help">{a.help}</p><div className="checkin-grid"><Field label={a.time} name="arrival-time" type="time" defaultValue={values["arrival-time"]}/><label>{a.transport}<select name="transport" required defaultValue={normalizeTransport(values.transport)}><option value="" disabled>{t.choose}</option><option value="AUTO">{a.car}</option><option value="TRENO">{a.train}</option><option value="AEREO">{a.plane}</option><option value="ALTRO MEZZO">{a.other}</option></select></label><label>{rossText[lang].tourism}<select name="tourismType" required defaultValue={values.tourismType||""}><option value="" disabled>{t.choose}</option>{tourismTypes.map(type=><option value={type} key={type}>{type}</option>)}</select></label><label className="field-wide">{a.notes}<textarea name="arrival-notes" rows={5} defaultValue={values["arrival-notes"]}/></label></div></fieldset>}
        {step === 4 && <fieldset><legend>{t.review}</legend><div className="review-card"><div><small>{t.stay}</small><strong>{values["arrival-date"] || "—"} → {values["departure-date"] || "—"}</strong><span>{guestCount} {t.count.toLowerCase()}</span></div><div><small>{t.reference}</small><strong>{values.reference || "—"}</strong><span>{values["lead-name"]} {values["lead-surname"]}</span></div><div><small>{a.step}</small><strong>{values.transport || "—"} · {values["arrival-time"] || "—"}</strong><span>{values["arrival-notes"] || a.help}</span></div></div><p className="legal-note">{t.legal}</p><label className="checkin-consent"><input type="checkbox" required/><span>{t.privacy}</span></label></fieldset>}
        <div className="checkin-actions">{step > 0 && <button type="button" className="button-secondary" disabled={submitting} onClick={()=>setStep(step-1)}>{t.back}</button>}<button className="button" type="submit" disabled={submitting}>{submitting?"…":step === steps.length - 1 ? operatorMode?"Registra check-in":t.send : t.next}</button></div>
      </form>
    </section>
    <footer className="checkin-footer">© {new Date().getFullYear()} VALF Suite · <a href="mailto:valfsuite@gmail.com">valfsuite@gmail.com</a></footer>
  </main>;
}

function CheckinHeader({lang,setLang,operatorMode=false}:{lang:Lang;setLang:(lang:Lang)=>void;operatorMode?:boolean}) { const logo=<Image src="/logo-valf-suite.png" width={174} height={64} alt="VALF Suite" priority/>;return <header className="checkin-header"><Link href={operatorMode?"/area-riservata":lang === "it" ? "/" : `/${lang}`} onClick={operatorMode?navigateOperatorArea:event => navigateHome(event, lang)}>{logo}</Link><label><span className="sr-only">Language</span><select value={lang} onChange={e=>setLang(e.target.value as Lang)}>{(Object.keys(languageNames) as Lang[]).map(key=><option value={key} key={key}>{languageNames[key]}</option>)}</select></label></header>; }

function Field({label,name,type="text",defaultValue,min,max,maxLength,invalid=false,required=true}:{label:string;name:string;type?:string;defaultValue?:string;min?:string;max?:string;maxLength?:number;invalid?:boolean;required?:boolean}) { return <label className={invalid ? "field-error" : undefined}>{label}<input name={name} type={type} defaultValue={defaultValue} min={min} max={max} maxLength={maxLength} required={required} aria-invalid={invalid || undefined} aria-describedby={invalid ? "form-date-error" : undefined}/></label>; }

function PersonFields({t,ross,values,prefix,minBirth,maxBirth,invalidFields,lookups,setReferenceValue,document=false,documentOptional=false}:{t:Record<string,string>;ross:{residenceCountry:string;residencePlace:string};values:Record<string,string>;prefix:string;minBirth:string;maxBirth:string;invalidFields:string[];lookups:AlloggiatiLookupValue[];setReferenceValue:(name:string,value:string)=>void;document?:boolean;documentOptional?:boolean}) {
  const name=(key:string)=>`${prefix}-${key}`;const places=lookups.filter(row=>row.tableName==="Luoghi");const countries=places.filter(isForeignPlace);const documents=lookups.filter(row=>row.tableName==="Tipi_Documento");
  return <div className="checkin-grid"><Field label={t.name} name={name("name")} defaultValue={values[name("name")]}/><Field label={t.surname} name={name("surname")} defaultValue={values[name("surname")]}/><Field label={t.birth} name={name("birth")} type="date" min={minBirth} max={maxBirth} defaultValue={values[name("birth")]} invalid={invalidFields.includes(name("birth"))}/><label>{t.sex}<select name={name("sex")} required defaultValue={values[name("sex")] || ""}><option value="" disabled>{t.choose}</option><option value="1">{t.male}</option><option value="2">{t.female}</option></select></label><ReferenceField label={t.citizenship} name={name("citizenship")} value={values[name("citizenship")]} options={countries}/><ReferenceField label={t.birthCountry} name={name("birthCountry")} value={values[name("birthCountry")]} options={countries}/><ReferenceField label={t.birthPlace} name={name("birthPlace")} value={values[name("birthPlace")]} listId="alloggiati-places" placeOptions={places} onValueChange={setReferenceValue} required={false}/><ReferenceField label={ross.residenceCountry} name={name("residenceCountry")} value={values[name("residenceCountry")]} options={countries}/><ReferenceField label={ross.residencePlace} name={name("residencePlace")} value={values[name("residencePlace")]} listId="alloggiati-places" placeOptions={places} onValueChange={setReferenceValue}/>{document && <><ReferenceField label={t.documentType} name={name("documentType")} value={values[name("documentType")]} options={documents} required={!documentOptional}/><Field label={t.documentNumber} name={name("documentNumber")} defaultValue={values[name("documentNumber")]} required={!documentOptional} maxLength={20}/><ReferenceField label={t.issuePlace} name={name("issuePlace")} value={values[name("issuePlace")]} listId="alloggiati-places" placeOptions={places} onValueChange={setReferenceValue} required={!documentOptional}/></>}</div>;
}

function ReferenceField({label,name,value,listId="",available=false,options,placeOptions,onValueChange,required=true}:{label:string;name:string;value?:string;listId?:string;available?:boolean;options?:AlloggiatiLookupValue[];placeOptions?:AlloggiatiLookupValue[];onValueChange?:(name:string,value:string)=>void;required?:boolean}){
  if(options?.length)return <label>{label}<select name={name} required={required} defaultValue={value||""}><option value="">{required?"Seleziona":"Non indicato"}</option>{options.map(option=><option key={option.itemKey} value={option.itemKey}>{option.itemValue}</option>)}</select></label>;
  if(placeOptions?.length&&onValueChange)return <PlaceReferenceField label={label} name={name} value={value} listId={listId} options={placeOptions} required={required} onValueChange={onValueChange}/>;
  if(!available)return <Field label={label} name={name} defaultValue={value} required={required}/>;
  return <label>{label}<input name={name} list={listId} defaultValue={value} required={required} autoComplete="off"/></label>;
}

function PlaceReferenceField({label,name,value,listId,options,required,onValueChange}:{label:string;name:string;value?:string;listId:string;options:AlloggiatiLookupValue[];required:boolean;onValueChange:(name:string,value:string)=>void}){
  const initial=options.find(option=>option.itemKey===value)?.itemValue||"";const [display,setDisplay]=useState(initial);
  return <label>{label}<input name={name} list={listId} value={display} required={required} autoComplete="off" onChange={event=>{event.stopPropagation();const next=event.target.value;setDisplay(next);const normalized=next.trim().toLocaleLowerCase("it");const selected=options.find(option=>option.itemValue.trim().toLocaleLowerCase("it")===normalized);event.currentTarget.setCustomValidity(next.trim()&&!selected?"Seleziona una voce valida dall’elenco.":"");onValueChange(name,selected?.itemKey||"");}}/></label>;
}

function LookupDatalists({lookups}:{lookups:AlloggiatiLookupValue[]}){
  const places=lookups.filter(row=>row.tableName==="Luoghi");
  return <datalist id="alloggiati-places">{places.map(option=><option key={option.itemKey} value={option.itemValue}/>)}</datalist>;
}

function isForeignPlace(row:AlloggiatiLookupValue){return Object.values(row.metadata).some(value=>/^(EE|ES)$/i.test(value.trim()));}
function normalizeTransport(value?:string){const clean=(value||"").trim().toUpperCase();if(["AUTO","CAR","COCHE","VOITURE"].includes(clean))return "AUTO";if(["TRENO","TRAIN","TREN","ZUG"].includes(clean))return "TRENO";if(["AEREO","PLANE","AVION","FLUGZEUG"].includes(clean))return "AEREO";return clean?"ALTRO MEZZO":"";}
function selectDocuments(list:FileList|null,messages:typeof documentText.it,setFiles:(files:File[])=>void,setError:(message:string)=>void){const files=Array.from(list||[]);if(files.length>2){setFiles([]);setError(messages.tooMany);return;}if(files.some(file=>file.size>5*1024*1024)){setFiles([]);setError(messages.tooLarge);return;}if(files.some(file=>!["application/pdf","image/jpeg","image/png"].includes(file.type))){setFiles([]);setError(messages.wrongType);return;}setError("");setFiles(files);}
async function removeDocument(id:string,setDocuments:(updater:(documents:ExistingDocument[])=>ExistingDocument[])=>void,setError:(message:string)=>void){if(!window.confirm("Eliminare definitivamente questa copia del documento?"))return;try{const response=await fetch(`/api/gestione/documenti-identita/${id}`,{method:"DELETE"});if(!response.ok)throw new Error();setDocuments(documents=>documents.filter(document=>document.id!==id));}catch{setError("Non è stato possibile eliminare il documento.");}}
function bookingNameParts(booking:Booking){const firstName=booking.firstName?.trim()||"";const lastName=booking.lastName?.trim()||"";if(firstName||lastName)return{firstName,lastName};const parts=booking.name.trim().split(/\s+/).filter(Boolean);if(parts.length<2)return{firstName:parts[0]||"",lastName:""};return{firstName:parts.slice(0,-1).join(" "),lastName:parts.at(-1)||""};}

function validateCurrentLookups(step:number,values:Record<string,string>,guestCount:number,lookups:AlloggiatiLookupValue[],lang:Lang,t:Record<string,string>){
  if(step!==1&&step!==2)return "";
  const places=new Set(lookups.filter(row=>row.tableName==="Luoghi").map(row=>row.itemKey));
  if(!places.size)return "";
  const countries=new Set(lookups.filter(row=>row.tableName==="Luoghi"&&Object.values(row.metadata).some(value=>/^(EE|ES)$/i.test(value.trim()))).map(row=>row.itemKey));
  const documents=new Set(lookups.filter(row=>row.tableName==="Tipi_Documento").map(row=>row.itemKey));
  const ordinals=step===1?[0]:Array.from({length:Math.max(0,guestCount-1)},(_,index)=>index+1);
  const message=lookupText[lang];
  for(const ordinal of ordinals){
    const prefix=ordinal===0?"lead":`guest-${ordinal}`;const value=(field:string)=>(values[`${prefix}-${field}`]||"").trim();
    const fullName=[value("name"),value("surname")].filter(Boolean).join(" ");const who=ordinal===0?message.lead:`${message.guest} ${ordinal+1}${fullName?` (${fullName})`:""}`;
    const invalid=(field:string,label:string)=>({message:`${who}: ${label} ${message.notListed}`,fields:[`${prefix}-${field}`]});
    if(countries.size&&!countries.has(value("citizenship")))return invalid("citizenship",t.citizenship);
    if(countries.size&&!countries.has(value("birthCountry")))return invalid("birthCountry",t.birthCountry);
    if(value("birthCountry")==="100000100"&&!places.has(value("birthPlace")))return invalid("birthPlace",t.birthPlace);
    if(value("birthPlace")&&!places.has(value("birthPlace")))return invalid("birthPlace",t.birthPlace);
    if(countries.size&&!countries.has(value("residenceCountry")))return invalid("residenceCountry",rossText[lang].residenceCountry);
    if(value("residenceCountry")==="100000100"&&!places.has(value("residencePlace")))return invalid("residencePlace",rossText[lang].residencePlace);
    if((ordinal===0||value("documentType"))&&documents.size&&!documents.has(value("documentType")))return invalid("documentType",t.documentType);
    if((ordinal===0||value("issuePlace"))&&!places.has(value("issuePlace")))return invalid("issuePlace",t.issuePlace);
  }
  return "";
}

function validateCurrentDates(step:number, values:Record<string,string>, minimumArrival:string, today:string, oldest:string, adult:string, messages:typeof dateText.it) {
  if (step === 0) {
    if (values["arrival-date"] < minimumArrival) return { message:messages.pastArrival, fields:["arrival-date"] };
    if (values["departure-date"] <= values["arrival-date"]) return { message:messages.departureOrder, fields:["arrival-date","departure-date"] };
  }
  if (step === 1 || step === 2) {
    const births = Object.entries(values).filter(([key]) => key.endsWith("-birth") && (step === 1 ? key.startsWith("lead-") : key.startsWith("guest-")));
    const future = births.filter(([, value]) => value > today).map(([key]) => key);
    if (future.length) return { message:messages.futureBirth, fields:future };
    const tooOld = births.filter(([, value]) => value < oldest).map(([key]) => key);
    if (tooOld.length) return { message:messages.oldBirth, fields:tooOld };
    if (step === 1 && values["lead-birth"] > adult) return { message:messages.adultLead, fields:["lead-birth"] };
  }
  return "";
}

function isoDate(date:Date) { const year=date.getFullYear(); const month=String(date.getMonth()+1).padStart(2,"0"); const day=String(date.getDate()).padStart(2,"0"); return `${year}-${month}-${day}`; }
function shiftYears(value:string, years:number) { const date=new Date(`${value}T12:00:00`); date.setFullYear(date.getFullYear()+years); return isoDate(date); }
function nextDay(value:string) { const date=new Date(`${value}T12:00:00`); date.setDate(date.getDate()+1); return isoDate(date); }
function navigateHome(event:MouseEvent<HTMLAnchorElement>, lang:Lang) { event.preventDefault(); window.location.assign(lang === "it" ? "/" : `/${lang}`); }
function navigateOperatorArea(event:MouseEvent<HTMLAnchorElement>){event.preventDefault();window.location.assign("/area-riservata");}
