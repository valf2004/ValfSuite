import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import {stripTypeScriptTypes} from "node:module";
import {buildRoss1000Xml,validateRoss1000Xml} from "../app/lib/ross1000-xml.mjs";
import {parseStayPrice,paymentStatusForTotal,priceChangeNote} from "../app/lib/stay-price.mjs";
import {DatabaseSync} from "node:sqlite";
import {buildRevenueStatistics,prepareRevenueStays,revenueYears} from "../app/lib/revenue-statistics.mjs";
import {requestDeletionBlockSql,isRequestAttachment,removeRequestAttachments} from "../app/lib/request-deletion.mjs";
import {normalizeRequestDetails,validRequestPhone,requestStayChanged,requestDetailsNote,requestStayLockedSql} from "../app/lib/request-details.mjs";
import {canExportRoss1000,ross1000DownloadName} from "../app/lib/ross1000-export.mjs";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

const typedModule=async path=>import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(await source(path))).toString("base64")}`);
const guestFixture={guestCount:2,groupType:"family",language:"it",state:"ready",version:1,values:{"arrival-date":"2026-12-10","departure-date":"2026-12-12","arrival-time":"15:00",tourismType:"BALNEARE",transport:"AUTO","lead-name":"Mario","lead-surname":"Rossi","lead-sex":"1","lead-birth":"1980-04-03","lead-citizenship":"100000100","lead-birthCountry":"100000100","lead-birthPlace":"403015146","lead-residenceCountry":"100000100","lead-residencePlace":"403015146","lead-documentType":"IDENT","lead-documentNumber":"LEAD-00001","lead-issuePlace":"403015146","guest-1-name":"Anna","guest-1-surname":"Rossi","guest-1-sex":"2","guest-1-birth":"1982-05-06","guest-1-citizenship":"100000100","guest-1-birthCountry":"100000100","guest-1-birthPlace":"403015146","guest-1-residenceCountry":"100000100","guest-1-residencePlace":"403015146","guest-1-documentType":"IDENT","guest-1-documentNumber":"SECOND-00001","guest-1-issuePlace":"403015146"}};
const checkinLookups=[{tableName:"Luoghi",itemKey:"100000100",itemValue:"ITALIA",metadata:{province:"EE"}},{tableName:"Luoghi",itemKey:"403015146",itemValue:"MILANO",metadata:{province:"MI"}},{tableName:"Tipi_Documento",itemKey:"IDENT",itemValue:"Carta di identità",metadata:{}}];

test("keeps optional document details of secondary guests through submission and saved draft",async()=>{
  const {prepareCheckinSubmission,validateCheckinLookupCodes}=await typedModule("app/lib/checkin-submission.ts");
  const booking={guestCount:2,arrivalDate:"2026-12-10",departureDate:"2026-12-12"};
  const data={...guestFixture,privacyAccepted:true};
  const result=prepareCheckinSubmission(data,booking);
  assert.ok(result.saved);assert.equal(result.saved.guests[1].documentTypeCode,"IDENT");assert.equal(result.saved.guests[1].documentNumber,"SECOND-00001");assert.equal(result.saved.guests[1].issuePlaceCode,"403015146");
  assert.equal(validateCheckinLookupCodes(result.saved,checkinLookups),"");
  const invalidType={...result.saved,guests:result.saved.guests.map(guest=>guest.ordinal===1?{...guest,documentTypeCode:"BAD"}:guest)};
  assert.match(validateCheckinLookupCodes(invalidType,checkinLookups),/Ospite 2.*tipo di documento/);
  const invalidPlace={...result.saved,guests:result.saved.guests.map(guest=>guest.ordinal===1?{...guest,issuePlaceCode:"BAD"}:guest)};
  assert.match(validateCheckinLookupCodes(invalidPlace,checkinLookups),/Ospite 2.*luogo di rilascio/);
  const values={...guestFixture.values};delete values["guest-1-documentType"];delete values["guest-1-documentNumber"];delete values["guest-1-issuePlace"];
  const without=prepareCheckinSubmission({...data,values},booking);assert.ok(without.saved);assert.equal(without.saved.guests[1].documentNumber,null);assert.equal(validateCheckinLookupCodes(without.saved,checkinLookups),"");
  const numberOnly=prepareCheckinSubmission({...data,values:{...values,"guest-1-documentNumber":"SECOND-ONLY"}},booking);assert.equal(numberOnly.saved.guests[1].documentNumber,"SECOND-ONLY");assert.equal(validateCheckinLookupCodes(numberOnly.saved,checkinLookups),"");
  const repository=await source("db/availability.ts");const draftSource=repository.match(/function checkinDraft\([\s\S]*?\n}/)[0];
  const restore=new Function(stripTypeScriptTypes(draftSource)+";return checkinDraft;")();
  const draft=restore({...guestFixture,validatedApartmentId:"",sendAttemptedAt:null,sentAt:null,lastError:null},result.saved.guests);
  assert.equal(draft.values["guest-1-documentNumber"],"SECOND-00001");assert.equal(draft.values["guest-1-documentType"],"IDENT");assert.equal(draft.values["guest-1-issuePlace"],"403015146");
});

test("shows saved secondary documents without changing Alloggiati companion record fields",async()=>{
  const {buildAlloggiatiRecords}=await typedModule("app/lib/alloggiati-record.ts");
  const withDocuments=buildAlloggiatiRecords("2026-12-10","2026-12-12",guestFixture,checkinLookups);
  const values={...guestFixture.values};delete values["guest-1-documentType"];delete values["guest-1-documentNumber"];delete values["guest-1-issuePlace"];
  const without=buildAlloggiatiRecords("2026-12-10","2026-12-12",{...guestFixture,values},checkinLookups);
  assert.deepEqual(withDocuments.records,without.records);
  assert.equal(withDocuments.rows[1].record.length,168);assert.equal(withDocuments.rows[1].record.slice(134)," ".repeat(34));
  assert.match(withDocuments.rows[1].document,/SECOND-00001/);
  assert.equal(withDocuments.rows[1].details.find(item=>item.label==="Numero documento").value,"SECOND-00001");
  assert.equal(withDocuments.rows[1].details.find(item=>item.label==="Tipo documento").value,"Carta di identità");
});

test("downloads Ross1000 XML before and after Alloggiati send and for completed archives",async()=>{
  const route=await source("app/api/gestione/ross1000/xml/[id]/route.ts");
  const executable=stripTypeScriptTypes(route.replace(/^import .*;\r?\n/gm,"").replace("export async function GET","async function GET"));
  let item={id:"booking",name:"Mario Rossi",status:"checked_in",archiveOutcome:null,arrivalDate:"2026-12-10"};let draft=guestFixture;let signedIn=true;
  const get=new Function("headers","privateUserFromCookie","listAvailabilityRequests","getCheckinSubmission","buildRoss1000Xml","canExportRoss1000",executable+";return GET;")(async()=>new Headers({cookie:"test"}),async()=>signedIn?{email:"operator@example.test"}:null,async()=>[item],async()=>draft,buildRoss1000Xml,canExportRoss1000);
  const request=new Request("https://example.test/api/gestione/ross1000/xml/booking",{headers:{Accept:"application/xml"}});
  for(const [status,archiveOutcome] of [["checked_in",null],["police_registered",null],["archived","completed"]]){
    item={...item,status,archiveOutcome};draft={...guestFixture,state:status==="checked_in"?"ready":"sent"};
    const response=await get(request,{params:Promise.resolve({id:"booking"})});
    assert.equal(response.status,200,status);assert.match(response.headers.get("Content-Type"),/application\/xml/);assert.match(response.headers.get("Content-Disposition"),/attachment; filename=.*\.xml/);
    const xml=await response.text();assert.equal(validateRoss1000Xml(xml).valid,true);assert.match(xml,/<nome>Anna<\/nome>/);assert.doesNotMatch(xml,/SECOND-00001/);
  }
  for(const [status,archiveOutcome] of [["quote_requested",null],["accepted",null],["archived","cancelled"],["archived","unavailable"]]){item={...item,status,archiveOutcome};assert.equal((await get(request,{params:Promise.resolve({id:"booking"})})).status,404);}
  item={...item,status:"checked_in",archiveOutcome:null};draft={...guestFixture,state:"draft"};assert.equal((await get(request,{params:Promise.resolve({id:"booking"})})).status,400);
  signedIn=false;assert.equal((await get(request,{params:Promise.resolve({id:"booking"})})).status,401);
  assert.equal((await get(new Request(request.url),{params:Promise.resolve({id:"booking"})})).status,303);
  assert.equal(ross1000DownloadName('attachment; filename="ross1000-L12648-20261210.xml"',"booking"),"ross1000-L12648-20261210.xml");
  assert.equal(ross1000DownloadName(null,"booking"),"ross1000-booking.xml");
});

const detailsValues=(overrides={})=>({firstName:"Anna",lastName:"Rossi",email:"anna@example.test",phone:"+39 333 1234567",arrivalDate:"2026-11-10",departureDate:"2026-11-12",guestCount:1,language:"it",message:"Inserimento diretto · Provenienza: Booking.com\n\nNota",...overrides});
test("validates editable request details and optional international phones",()=>{
  for(const phone of [undefined,null,"","+39 333 1234567","0033 (0)1 23 45 67 89","0187/123456"])assert.equal(validRequestPhone(phone),true);
  for(const phone of [123456,"ciao","+39 abc 12345","++39123456","1","12345<script>","123456789012345678901"])assert.equal(validRequestPhone(phone),false);
  const result=normalizeRequestDetails(detailsValues({firstName:" Anna ",email:" ANNA@EXAMPLE.TEST ",arrivalDate:"2025-01-01",departureDate:"2025-01-02"}));
  assert.equal(result.values.firstName,"Anna");assert.equal(result.values.email,"anna@example.test");assert.equal(result.values.phone,"+39 333 1234567");
  assert.ok(normalizeRequestDetails(detailsValues({email:"",phone:""})).values);
  for(const change of [{lastName:""},{phone:12345},{email:"non-valida"},{arrivalDate:"2026-02-30"},{departureDate:"2026-11-09"},{guestCount:5},{language:"xx"},{message:"x".repeat(2001)}])assert.ok(normalizeRequestDetails(detailsValues(change)).error);
  assert.equal(requestStayChanged(detailsValues(),detailsValues({phone:"0187 123456"})),false);
  assert.equal(requestStayChanged(detailsValues(),detailsValues({guestCount:2})),true);
  assert.match(requestDetailsNote(detailsValues({phone:null}),detailsValues()),/telefono/);
});

test("updates request details atomically, preserves payments and invalidates changed stays",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    for(const file of (await readdir(new URL("drizzle/",root))).filter(name=>name.endsWith(".sql")).sort())db.exec(await source(`drizzle/${file}`));
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(`INSERT INTO availability_requests (id,status,name,email,arrival_date,departure_date,guest_count,privacy_accepted_at,updated_at,quote_amount_cents,payment_status,message) VALUES ('edit','checked_in','Anna Rossi','old@example.test','2026-11-10','2026-11-12',1,'2026-10-01','v1',45000,'partial','Inserimento diretto · Provenienza: Booking.com');
      INSERT INTO checkin_practices (request_id,state,guest_count,group_type,arrival_time,transport,privacy_accepted_at,source) VALUES ('edit','validated',1,'single','15:00','AUTO','2026-10-01','operator');
      INSERT INTO checkin_guests (id,request_id,ordinal,alloggiati_type,first_name,last_name,birth_date,sex_code,citizenship_code,birth_country_code) VALUES ('guest','edit',0,'16','Anna','Rossi','1990-01-01','1','100000100','100000100');
      INSERT INTO availability_events (id,request_id,event_type,amount_cents) VALUES ('paid','edit','payment_confirmed',10000);`);
    const repository=await source("db/availability.ts");
    const operation=repository.split("export async function updateAvailabilityDetails(")[1].split("export async function updateAvailabilityStatus")[0];
    const statements=[...operation.matchAll(/d1\.prepare\(`([^`]+)`\)/g)].map(match=>match[1].replaceAll("${requestStayLockedSql}",requestStayLockedSql)).filter(sql=>/^(INSERT|UPDATE)/.test(sql));
    assert.equal(statements.length,3);
    let sequence=0;
    const apply=(expected,values,{changed=false,invalidated=false,overlap=false,force=false,status="checked_in"}={})=>{
      const id=`edit-${++sequence}`,stamp=`v${sequence+1}`;
      db.exec("BEGIN");
      try{
        db.prepare(statements[0]).run(id,status,"operator@example.test","Test",stamp,"edit",expected,Number(changed),Number(overlap),Number(force),values.arrivalDate,values.departureDate);
        db.prepare(statements[1]).run(values.firstName,values.lastName,`${values.firstName} ${values.lastName}`,values.email,values.phone||null,values.arrivalDate,values.departureDate,values.guestCount,values.language,values.message,status,null,stamp,"edit",id);
        db.prepare(statements[2]).run(values.guestCount,stamp,"edit",Number(invalidated),id);
        db.exec("COMMIT");return {stamp,saved:Boolean(db.prepare("SELECT id FROM availability_events WHERE id=?").get(id))};
      }catch(error){db.exec("ROLLBACK");throw error;}
    };
    const contact=apply("v1",detailsValues());assert.equal(contact.saved,true);
    assert.equal(db.prepare("SELECT phone FROM availability_requests WHERE id='edit'").get().phone,"+39 333 1234567");
    assert.equal(db.prepare("SELECT state FROM checkin_practices").get().state,"validated");
    assert.equal(apply("v1",detailsValues({phone:"12345"})).saved,false);
    db.exec("UPDATE checkin_practices SET state='sent',sent_at='2026-10-01' WHERE request_id='edit'");
    assert.equal(apply(contact.stamp,detailsValues({guestCount:2}),{changed:true,invalidated:true,status:"accepted"}).saved,false);
    const sentContact=apply(contact.stamp,detailsValues({phone:"0187 123456"}));assert.equal(sentContact.saved,true);
    db.exec("UPDATE checkin_practices SET state='validated',sent_at=NULL WHERE request_id='edit'");
    db.exec("INSERT INTO availability_requests (id,status,name,email,arrival_date,departure_date,guest_count,privacy_accepted_at) VALUES ('other','accepted','Other','other@example.test','2026-11-11','2026-11-14',1,'2026-10-01')");
    const newStay=detailsValues({departureDate:"2026-11-13",guestCount:2});
    assert.equal(apply(sentContact.stamp,newStay,{changed:true,invalidated:true,overlap:true,status:"accepted"}).saved,false);
    const forced=apply(sentContact.stamp,newStay,{changed:true,invalidated:true,overlap:true,force:true,status:"accepted"});assert.equal(forced.saved,true);
    const practice=db.prepare("SELECT state,version,guest_count FROM checkin_practices").get();
    assert.equal(practice.state,"draft");assert.equal(practice.version,2);assert.equal(practice.guest_count,2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM checkin_guests").get().count,1);
    const request=db.prepare("SELECT status,quote_amount_cents,payment_status,message FROM availability_requests WHERE id='edit'").get();
    assert.equal(request.status,"accepted");assert.equal(request.quote_amount_cents,45000);assert.equal(request.payment_status,"partial");assert.match(request.message,/Booking\.com/);
    assert.equal(db.prepare("SELECT amount_cents FROM availability_events WHERE id='paid'").get().amount_cents,10000);
  }finally{db.close();}
});

test("physically deletes only the selected request and cascades its records using the actual schema",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    for(const file of (await readdir(new URL("drizzle/",root))).filter(name=>name.endsWith(".sql")).sort())db.exec(await source(`drizzle/${file}`));
    db.exec("PRAGMA foreign_keys=ON");
    const add=id=>db.prepare("INSERT INTO availability_requests (id,status,name,email,arrival_date,departure_date,guest_count,privacy_accepted_at,updated_at) VALUES (?,'accepted','Test','test@example.test','2026-10-13','2026-10-14',1,'2026-10-01','v1')").run(id);
    add("mistake");add("other");
    db.exec(`INSERT INTO checkin_practices (request_id,guest_count,group_type,arrival_time,transport,privacy_accepted_at,source) VALUES ('mistake',1,'single','15:00','AUTO','2026-10-01','operator');
      INSERT INTO checkin_guests (id,request_id,ordinal,alloggiati_type,first_name,last_name,birth_date,sex_code,citizenship_code,birth_country_code) VALUES ('guest','mistake',0,'16','Test','Guest','1990-01-01','1','100000100','100000100');
      INSERT INTO checkin_documents (id,request_id,storage_key,original_name,content_type,size,uploaded_by) VALUES ('document','mistake','identity-documents/mistake/document.pdf','document.pdf','application/pdf',10,'operator');
      INSERT INTO availability_quotes (id,request_id,amount_cents,subject,body,token_hash) VALUES ('quote','mistake',10000,'Test','Test','token-test');
      INSERT INTO payment_submissions (id,quote_id,request_id,method,paid_amount_cents,paid_at,receipt_key) VALUES ('payment','quote','mistake','bank_transfer',10000,'2026-10-01','mistake/payment.pdf');
      INSERT INTO availability_events (id,request_id,event_type) VALUES ('event','mistake','request_created');
      INSERT INTO alloggiati_receipts (receipt_date,storage_key,size) VALUES ('2026-10-01','alloggiati/2026-10-01.pdf',10);
      INSERT INTO alloggiati_receipt_links (request_id,receipt_date) VALUES ('other','2026-10-01');`);
    const repository=await source("db/availability.ts");
    const deletionSql=repository.match(/d1\.prepare\(`(DELETE FROM availability_requests AS r[^`]+)`\)/)[1].replaceAll("${requestDeletionBlockSql}",requestDeletionBlockSql);
    const remove=db.prepare(deletionSql);
    assert.equal(remove.all("mistake","stale").length,0);
    assert.equal(remove.all("mistake","v1").length,1);
    for(const table of ["checkin_practices","checkin_guests","checkin_documents","availability_quotes","payment_submissions","availability_events"])assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE request_id='mistake'`).get().count,0,table);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM availability_requests WHERE id='other'").get().count,1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM alloggiati_receipts").get().count,1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM alloggiati_receipt_links WHERE request_id='other'").get().count,1);
    assert.equal(remove.all("other","v1").length,0);
    assert.equal(remove.all("mistake","v1").length,0);
    add("parent");
    const createLinkedSql=repository.match(/getD1\(\)\.prepare\(`([^`]+)`\)/)[1];
    const linkedValues=id=>[id,"quote_requested","unpaid",null,"parent","new_stay",null,null,"Test","test@example.test",null,"2026-10-13","2026-10-14",1,"","it",null,"2026-10-01","2026-10-01","v1","parent"];
    assert.equal(db.prepare(createLinkedSql).run(...linkedValues("child")).changes,1);
    assert.equal(remove.all("parent","v1").length,0);
    assert.equal(remove.all("child","v1").length,1);
    assert.equal(remove.all("parent","v1").length,1);
    assert.equal(db.prepare(createLinkedSql).run(...linkedValues("orphan")).changes,0);
    add("sent");
    db.exec("INSERT INTO checkin_practices (request_id,state,guest_count,group_type,arrival_time,transport,privacy_accepted_at,source,send_attempted_at) VALUES ('sent','error',1,'single','15:00','AUTO','2026-10-01','operator','2026-10-01')");
    assert.equal(remove.all("sent","v1").length,0);
    db.exec("UPDATE checkin_practices SET state='sent',send_attempted_at=NULL WHERE request_id='sent'");
    assert.equal(remove.all("sent","v1").length,0);
    db.exec("UPDATE checkin_practices SET state='ready',sent_at='2026-10-01' WHERE request_id='sent'");
    assert.equal(remove.all("sent","v1").length,0);
    db.exec("DELETE FROM checkin_practices WHERE request_id='sent'; INSERT INTO availability_events (id,request_id,event_type) VALUES ('sent-event','sent','alloggiati_sent')");
    assert.equal(remove.all("sent","v1").length,0);
  }finally{db.close();}
});

test("removes only request-owned attachments and reports cleanup failures",async()=>{
  assert.equal(isRequestAttachment("identity-documents/mistake/id.pdf","mistake"),true);
  assert.equal(isRequestAttachment("mistake/payment.jpg","mistake"),true);
  for(const key of ["other/payment.pdf","identity-documents/other/id.pdf","mistake/../other.pdf","mistake/..\\other.pdf","alloggiati/2026-10-01.pdf"])assert.equal(isRequestAttachment(key,"mistake"),false);
  const removed=[];
  const failures=await removeRequestAttachments(["mistake/payment.pdf","mistake/payment.pdf","other/payment.pdf"],"mistake",async key=>{removed.push(key);});
  assert.deepEqual(removed,["mistake/payment.pdf"]);
  assert.deepEqual(failures,["other/payment.pdf"]);
  let attempts=0;
  assert.deepEqual(await removeRequestAttachments(["mistake/retry.pdf"],"mistake",async()=>{if(++attempts===1)throw new Error("temporary");}),[]);
  assert.equal(attempts,2);
  assert.deepEqual(await removeRequestAttachments(["mistake/fail.pdf"],"mistake",async()=>{throw new Error("unavailable");}),["mistake/fail.pdf"]);
});

test("contains the VALF Suite production metadata", async () => {
  const [layout, packageJson] = await Promise.all([
    source("app/layout.tsx"),
    source("package.json"),
  ]);

  assert.match(layout, /VALF Suite \| Appartamento indipendente ad Arcola/);
  assert.match(layout, /https:\/\/valfsuite\.valfservice\.it/);
  assert.doesNotMatch(layout, /Starter Project|codex-preview/);
  assert.equal(JSON.parse(packageJson).name, "valfsuite");
});

test("declares all public languages and pages", async () => {
  const routes = await source("app/[[...segments]]/page.tsx");

  for (const language of ["it", "en", "fr", "es", "de"]) {
    assert.match(routes, new RegExp(`"${language}"`));
  }
  for (const page of ["la-suite", "servizi", "galleria", "dintorni", "prenota", "contatti", "condizioni"]) {
    assert.match(routes, new RegExp(`"${page}"`));
  }
});

test("keeps the reserved area private and OAuth sessions compatible", async () => {
  const [reservedArea, privatePage, privateChrome, sitePage, callback, gitignore] = await Promise.all([
    source("app/area-riservata/page.tsx"),
    source("app/area-privata/page.tsx"),
    source("app/area-privata/PrivateChrome.tsx"),
    source("app/SitePage.tsx"),
    source("app/api/auth/google/callback/route.ts"),
    source(".gitignore"),
  ]);

  assert.match(reservedArea, /index:\s*false/);
  assert.match(sitePage, /https:\/\/valfsuite\.valfservice\.it\/area-riservata/);
  assert.match(privatePage, /host\.endsWith\("\.chatgpt\.site"\)/);
  assert.match(privatePage, /query\.errore/);
  assert.match(privateChrome, /Account non autorizzato/);
  assert.match(callback, /authCookies\.session, session, 8 \* 60 \* 60, "Lax"/);
  assert.match(callback, /google_auth_callback_failed/);
  assert.match(gitignore, /^\.env\*/m);
  assert.match(gitignore, /^!\.env\.example$/m);
});

test("provides a five-step check-in preview with arrival details", async () => {
  const checkin = await source("app/checkin/GuestCheckin.tsx");

  assert.match(checkin, /\["stay", "lead", "guests", "arrival", "review"\]/);
  assert.match(checkin, /arrival-time/);
  assert.match(checkin, /arrival-notes/);
  assert.match(checkin, /setValues/);
  assert.match(checkin, /departureOrder/);
  assert.match(checkin, /adultLead/);
  assert.match(checkin, /shiftYears/);
  assert.match(checkin, /nextDay/);
  assert.match(checkin, /window\.location\.assign/);
});

test("persists validated availability requests in D1", async () => {
  const [route, schema, hosting] = await Promise.all([
    source("app/api/disponibilita/route.ts"),
    source("db/schema.ts"),
    source(".openai/hosting.json"),
  ]);

  assert.match(route, /createAvailabilityRequest/);
  assert.match(route, /departureDate <= arrivalDate/);
  assert.match(route, /crypto\.randomUUID/);
  assert.match(schema, /availability_requests/);
  assert.equal(JSON.parse(hosting).d1, "DB");
});

test("uses PostgreSQL on the VM without publishing a database port", async () => {
  const [repository, compose, dockerfile] = await Promise.all([source("db/availability.postgres.ts"), source("docker-compose.yml"), source("Dockerfile")]);
  assert.match(repository, /process\.env(?:\.DATABASE_URL|\["DATABASE_URL"\])/);
  assert.match(repository, /CREATE TABLE IF NOT EXISTS availability_requests/);
  assert.match(compose, /image: postgres:17-alpine/);
  assert.match(compose, /postgres_data:\/var\/lib\/postgresql\/data/);
  assert.doesNotMatch(compose, /5432:5432/);
  assert.match(dockerfile, /availability\.postgres\.ts db\/availability\.ts/);
  assert.match(dockerfile, /delete j\.exports\.workerd/);
  assert.doesNotMatch(repository, /cloudflare:workers/);
});

test("models the complete booking workflow and archive outcomes", async () => {
  const [schema, dashboard, postgresRepository, migration] = await Promise.all([source("db/schema.ts"), source("app/area-privata/RequestsDashboard.tsx"), source("db/availability.postgres.ts"), source("drizzle/0001_booking_workflow.sql")]);
  for (const status of ["quote_requested","quote_sent","accepted","checked_in","police_registered","archived"]) assert.match(schema,new RegExp(status));
  for (const outcome of ["completed","cancelled","unavailable"]) assert.match(dashboard,new RegExp(outcome));
  assert.doesNotMatch(postgresRepository,/departure_date < CURRENT_DATE/);
  assert.match(dashboard,/archived:completed/);
  assert.match(migration,/archive_outcome/);
});

test("notifies the four administrators after persistence", async () => {
  const [route, mailer] = await Promise.all([
    source("app/api/disponibilita/route.ts"),
    source("app/lib/availability-email.ts"),
  ]);
  assert.ok(route.indexOf("insert(availabilityRequests)") < route.lastIndexOf("sendAvailabilityNotification"));
  for (const email of ["valfsuite@gmail.com", "viliorlandi@gmail.com", "angrimaldi@gmail.com", "valf2004@gmail.com"]) {
    assert.match(await source(".env.example"), new RegExp(email));
  }
  assert.match(mailer, /replyTo: data\.email/);
  assert.match(mailer, /SMTP_APP_PASSWORD/);
});

test("sends localized quotes and advances the workflow", async () => {
  const [dashboard, route, mailer] = await Promise.all([
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/api/gestione/preventivo/route.ts"),
    source("app/lib/availability-email.ts"),
  ]);
  for (const language of ["it", "en", "fr", "es", "de"]) assert.match(dashboard, new RegExp(`${language}:\\{subject:`));
  assert.match(dashboard, /\{PREZZO\}/);
  assert.match(dashboard, /status-control/);
  assert.match(route, /privateUserFromCookie/);
  assert.match(route, /recordSentQuote/);
  assert.match(route, /\{LINK_PAGAMENTO\}/);
  assert.match(dashboard, /StayPriceEditor value=\{item\.quoteAmountCents\}/);
  assert.match(dashboard, /Preventivo non registrato/);
  assert.match(mailer, /sendQuoteEmail/);
  assert.match(mailer, /return \{ sent: true as const, subject, body \}/);
  assert.match(mailer, /return \{ sent: true as const, subject: copy\.subject, body: copy\.body \}/);
  assert.match(route, /quote_send_failed/);
});

test("stores and displays the complete request timeline", async () => {
  const [schema,dashboard,statusRoute,requestRoute,migration] = await Promise.all([source("db/schema.ts"),source("app/area-privata/RequestsDashboard.tsx"),source("app/api/gestione/richieste/route.ts"),source("app/api/disponibilita/route.ts"),source("drizzle/0003_request_timeline.sql")]);
  assert.match(schema,/availability_events/);
  assert.match(dashboard,/request-expand/);
  assert.match(dashboard,/Apri cronologia/);
  assert.doesNotMatch(dashboard,/>Dettagli</);
  assert.match(dashboard,/request-timeline/);
  assert.match(dashboard,/sort\(active==="archived"\?compareArchivedRecent:compareStayPeriod\)/);
  assert.match(dashboard,/arrivalDate\.localeCompare\(b\.arrivalDate\)/);
  assert.match(dashboard,/useState<"all" \| ArchiveOutcome>\("completed"\)/);
  assert.match(dashboard,/b\.updatedAt\.localeCompare\(a\.updatedAt\)/);
  assert.match(dashboard,/status-modal/);
  assert.match(dashboard,/testo completo di un’email/);
  assert.doesNotMatch(dashboard,/className="request-message"/);
  assert.doesNotMatch(dashboard,/Attività in ordine di priorità/);
  assert.ok(dashboard.indexOf('className="request-actions"') < dashboard.indexOf('expanded && <div className="request-details"'));
  assert.match(statusRoute,/note/);
  assert.match(requestRoute,/recordAvailabilityEvent/);
  assert.match(migration,/idx_availability_events_request_created/);
});

test("parses agreed totals in cents and preserves payment verification", () => {
  for(const [text,cents] of [["450,00",45000],["450.5",45050],[" 12,34 ",1234],["0",0],["0,29",29],["21474836,47",2147483647]])assert.equal(parseStayPrice(text),cents);
  for(const value of ["",null,450,"-1","1,234","1.000,00","1e3","NaN","Infinity","21474836,48"])assert.equal(parseStayPrice(value),null);
  assert.equal(paymentStatusForTotal("paid",60000,45000),"partial");
  assert.equal(paymentStatusForTotal("partial",45000,45000),"paid");
  assert.equal(paymentStatusForTotal("unpaid",45000,0),"unpaid");
  assert.equal(paymentStatusForTotal("reported",45000,45000),"reported");
  assert.match(priceChangeNote(45000,60000),/450,00.*600,00/);
});

const revenueStay=(overrides={})=>({id:"stay",status:"accepted",archiveOutcome:null,arrivalDate:"2026-01-04",departureDate:"2026-01-06",amountCents:10001,source:"website",...overrides});
const revenueOptions=(overrides={})=>({granularity:"month",year:2026,source:"all",scope:"confirmed",today:"2026-10-01",...overrides});

test("splits revenue across Mondays, months and years without losing cents",()=>{
  const stay=revenueStay();
  const weeks=buildRevenueStatistics([stay],revenueOptions({granularity:"week"}));
  assert.equal(weeks.rows.find(row=>row.startDate==="2026-01-01").totalCents,5001);
  assert.equal(weeks.rows.find(row=>row.startDate==="2026-01-05").totalCents,5000);
  assert.equal(weeks.totalCents,10001);
  assert.equal(weeks.stayCount,1);
  const crossing=revenueStay({arrivalDate:"2025-12-30",departureDate:"2026-01-02"});
  const previous=buildRevenueStatistics([crossing],revenueOptions({year:2025}));
  const next=buildRevenueStatistics([crossing],revenueOptions());
  assert.equal(previous.totalCents,6668);
  assert.equal(next.totalCents,3333);
  const annual=buildRevenueStatistics([crossing],revenueOptions({granularity:"year"}));
  assert.equal(annual.totalCents,10001);
  assert.deepEqual(annual.rows.map(row=>row.totalCents),[6668,3333]);
  const leap=revenueStay({arrivalDate:"2024-02-28",departureDate:"2024-03-02",amountCents:10000});
  const months=buildRevenueStatistics([leap],revenueOptions({year:2024}));
  assert.equal(months.rows[1].totalCents,6667);
  assert.equal(months.rows[2].totalCents,3333);
  assert.equal(buildRevenueStatistics([leap],revenueOptions({year:2024,granularity:"week"})).totalCents,months.totalCents);
});

test("filters revenues by provenance and completion while reporting missing totals",()=>{
  const stays=[revenueStay(),revenueStay({id:"phone",source:"phone",amountCents:25000}),revenueStay({id:"missing",amountCents:null}),revenueStay({id:"free",amountCents:0}),revenueStay({id:"cancelled",status:"archived",archiveOutcome:"cancelled",amountCents:100000}),revenueStay({id:"quote",status:"quote_sent",amountCents:100000}),revenueStay({id:"completed",status:"archived",archiveOutcome:"completed",amountCents:20000}),revenueStay({id:"future",arrivalDate:"2026-11-01",departureDate:"2026-11-02",amountCents:30000})];
  const stats=buildRevenueStatistics(stays,revenueOptions());
  assert.equal(stats.totalCents,85001);
  assert.equal(stats.stayCount,5);
  assert.equal(stats.missingCount,1);
  assert.equal(stats.sourceTotals.phone,25000);
  assert.equal(stats.sourceTotals.website,60001);
  const phone=buildRevenueStatistics(stays,revenueOptions({source:"phone"}));
  assert.equal(phone.totalCents,25000);
  assert.equal(phone.stayCount,1);
  assert.equal(phone.missingCount,0);
  assert.equal(buildRevenueStatistics(stays,revenueOptions({scope:"completed"})).totalCents,55001);
  assert.equal(buildRevenueStatistics(stays,revenueOptions({today:"2026-01-05",scope:"completed"})).totalCents,0);
});

test("preserves provenance for linked stays and marks unresolved origins",()=>{
  const request=(id,overrides={})=>({id,status:"accepted",archiveOutcome:null,sourceRequestId:null,relationReason:null,message:"",arrivalDate:"2026-01-01",departureDate:"2026-01-02",quoteAmountCents:10000,...overrides});
  const requests=[request("site"),request("booking",{relationReason:"new_stay",message:"Inserimento diretto · Provenienza: Booking.com\n\nNota interna"}),request("airbnb",{relationReason:"new_stay",message:"Inserimento diretto · Provenienza: Airbnb"}),request("linked",{sourceRequestId:"booking",relationReason:"stay_change"}),request("nested",{sourceRequestId:"linked",relationReason:"new_stay"}),request("unknown",{relationReason:"new_stay"}),request("orphan",{sourceRequestId:"deleted"}),request("cycle1",{sourceRequestId:"cycle2"}),request("cycle2",{sourceRequestId:"cycle1"})];
  const stays=prepareRevenueStays(requests);
  assert.deepEqual(stays.map(stay=>stay.source),["website","booking","airbnb","booking","booking","unknown","unknown","unknown","unknown"]);
  assert.equal("message" in stays[0],false);
  assert.equal(buildRevenueStatistics(stays,revenueOptions({source:"booking"})).totalCents,30000);
});

test("excludes checkout nights and invalid dates and keeps empty periods visible",()=>{
  const stays=[revenueStay({departureDate:"2026-01-04"}),revenueStay({id:"invalid",arrivalDate:"2026-02-30"}),revenueStay({id:"checkout",arrivalDate:"2025-12-31",departureDate:"2026-01-01"})];
  const stats=buildRevenueStatistics(stays,revenueOptions());
  assert.equal(stats.totalCents,0);
  assert.equal(stats.stayCount,0);
  assert.equal(stats.rows.length,12);
  assert.deepEqual(revenueYears(stays,2026),[2026,2025]);
  const fullWeek=buildRevenueStatistics([revenueStay({arrivalDate:"2026-01-05",departureDate:"2026-01-12",amountCents:70000})],revenueOptions({granularity:"week"}));
  assert.equal(fullWeek.rows.find(row=>row.startDate==="2026-01-05").totalCents,70000);
  assert.equal(fullWeek.rows.find(row=>row.startDate==="2026-01-12").totalCents,0);
});

test("saves agreed totals and audit atomically without overwriting concurrent changes", async () => {
  const repository=await source("db/availability.ts");
  const operation=repository.split("export async function updateStayPrice(")[1].split("export async function recordSentQuote")[0];
  const statements=[...operation.matchAll(/d1\.prepare\(`([^`]+)`\)/g)].map(match=>match[1]);
  assert.equal(statements.length,2);
  const db=new DatabaseSync(":memory:");
  try{
    db.exec(`CREATE TABLE availability_requests (id TEXT PRIMARY KEY,status TEXT,payment_status TEXT,quote_amount_cents INTEGER,updated_at TEXT);
      CREATE TABLE availability_events (id TEXT PRIMARY KEY,request_id TEXT,event_type TEXT,from_status TEXT,to_status TEXT,actor_email TEXT,note TEXT,amount_cents INTEGER,created_at TEXT);
      INSERT INTO availability_requests VALUES ('stay','accepted','paid',45000,'original'),('direct','accepted','unpaid',NULL,'original');
      INSERT INTO availability_events (id,request_id,event_type,amount_cents) VALUES ('payment','stay','payment_confirmed',45000);`);
    let sequence=0;
    const save=(id,previous,total)=>{
      db.exec("BEGIN");
      try{
        db.prepare(statements[0]).run(`audit-${++sequence}`,"operator@example.test",priceChangeNote(previous,total),total,"updated",id,previous,total);
        const rows=db.prepare(statements[1]).all(total,"updated",id,total,id,id,previous);
        db.exec("COMMIT");return rows;
      }catch(error){db.exec("ROLLBACK");throw error;}
    };
    assert.equal(save("stay",45000,60000).length,1);
    assert.equal(db.prepare("SELECT payment_status FROM availability_requests WHERE id='stay'").get().payment_status,"partial");
    assert.equal(save("stay",45000,50000).length,0);
    assert.equal(db.prepare("SELECT quote_amount_cents FROM availability_requests WHERE id='stay'").get().quote_amount_cents,60000);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM availability_events WHERE event_type='amount_updated'").get().count,1);
    assert.equal(save("direct",null,30000).length,1);
    assert.equal(db.prepare("SELECT quote_amount_cents FROM availability_requests WHERE id='direct'").get().quote_amount_cents,30000);
    db.exec("UPDATE availability_requests SET payment_status='reported' WHERE id='stay'");
    assert.equal(save("stay",60000,45000).length,1);
    assert.equal(db.prepare("SELECT payment_status FROM availability_requests WHERE id='stay'").get().payment_status,"reported");
    assert.equal(db.prepare("SELECT amount_cents FROM availability_events WHERE id='payment'").get().amount_cents,45000);
    const before=db.prepare("SELECT COUNT(*) AS count FROM availability_events").get().count;
    save("stay",45000,45000);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM availability_events").get().count,before);
    assert.equal(save("missing",null,10000).length,0);
  }finally{db.close();}
});

test("persists the sent quote value and message history", async () => {
  const [schema, repository, postgresRepository, migration] = await Promise.all([
    source("db/schema.ts"), source("db/availability.ts"), source("db/availability.postgres.ts"), source("drizzle/0002_quote_history.sql"),
  ]);
  for (const field of ["quoteAmountCents", "quoteSubject", "quoteBody", "quoteSentAt"]) assert.match(schema, new RegExp(field));
  assert.match(repository, /recordSentQuote/);
  assert.match(postgresRepository, /quote_amount_cents/);
  assert.match(migration, /quote_sent_at/);
});

test("collects payment notifications before booking acceptance", async () => {
  const [schema,dashboard,quoteRoute,paymentRoute,paymentPage,storage,compose,migration,hosting,propertyDate] = await Promise.all([
    source("db/schema.ts"),source("app/area-privata/RequestsDashboard.tsx"),source("app/api/gestione/preventivo/route.ts"),source("app/api/pagamento/[token]/route.ts"),source("app/pagamento/[token]/PaymentForm.tsx"),source("app/lib/receipt-storage.ts"),source("docker-compose.yml"),source("drizzle/0004_payment_flow.sql"),source(".openai/hosting.json"),source("app/lib/property-date.ts"),
  ]);
  for (const content of [schema,dashboard]) assert.match(content,/payment_reported/);
  assert.match(dashboard,/Pagamenti da verificare/);
  assert.match(dashboard,/Scarica ricevuta/);
  assert.match(quoteRoute,/createPaymentToken/);
  assert.match(quoteRoute,/hashPaymentToken/);
  assert.match(paymentRoute,/createPaymentSubmission/);
  assert.match(paymentRoute,/5\*1024\*1024/);
  assert.match(paymentPage,/Receipt \(optional\)/);
  assert.match(paymentPage,/defaultValue=\{today\}/);
  assert.match(paymentPage,/max=\{today\}/);
  assert.match(paymentRoute,/todayAtProperty\(\)/);
  assert.match(propertyDate,/Europe\/Rome/);
  assert.match(storage,/RECEIPTS_DIR/);
  assert.match(storage,/RECEIPTS/);
  assert.match(compose,/receipts_data:\/app\/private-receipts/);
  assert.match(migration,/payment_submissions/);
  assert.equal(JSON.parse(hosting).r2,"RECEIPTS");
});

test("confirms each availability request to the guest in their language", async () => {
  const [route, mailer] = await Promise.all([source("app/api/disponibilita/route.ts"), source("app/lib/availability-email.ts")]);
  assert.match(route, /sendAvailabilityConfirmation/);
  assert.match(route, /Promise\.allSettled/);
  assert.ok(route.indexOf("createAvailabilityRequest") < route.lastIndexOf("sendAvailabilityConfirmation"));
  assert.match(mailer, /to: data\.email/);
  for (const language of ["it", "en", "fr", "es", "de"]) assert.match(mailer, new RegExp(`${language}:\\{subject:`));
  assert.match(mailer, /non costituisce ancora una prenotazione/);
});

test("shows overlapping requests in a protected booking calendar", async () => {
  const [calendarPage,calendar,chrome,styles,statusRoute] = await Promise.all([
    source("app/area-riservata/calendario/page.tsx"),
    source("app/area-privata/BookingCalendar.tsx"),
    source("app/area-privata/PrivateChrome.tsx"),
    source("app/checkin.css"),
    source("app/api/gestione/richieste/route.ts"),
  ]);
  assert.match(calendarPage,/privateUserFromCookie/);
  assert.match(calendarPage,/robots:\{index:false,follow:false\}/);
  assert.match(chrome,/area-riservata\/calendario/);
  assert.match(calendar,/Calendario prenotazioni/);
  assert.match(calendar,/items\.slice\(0,3\)/);
  assert.match(calendar,/\+ altre/);
  assert.match(calendar,/item\.departureDate>key/);
  assert.match(calendar,/confirmedStatuses/);
  for(const status of ["quote_requested","quote_sent","accepted","checked_in","police_registered","archived"])assert.match(calendar,new RegExp(status));
  assert.match(styles,/booking-calendar/);
  assert.match(styles,/calendar-event\.tentative/);
  assert.match(statusRoute,/arrivalDate<item\.departureDate&&departureDate>item\.arrivalDate/);
  assert.match(statusRoute,/findConflicts\(rows,target\.arrivalDate,target\.departureDate,target\.id\)/);
  assert.match(statusRoute,/data\.force!==true/);
  assert.match(statusRoute,/Sovrapposizione confermata manualmente/);
});

test("confirms verified payments and tracks the remaining balance", async () => {
  const [route,dashboard,schema,repository,postgresRepository,mailer,paymentPage,paymentRoute,paymentForm] = await Promise.all([
    source("app/api/gestione/conferma/route.ts"),
    source("app/area-privata/RequestsDashboard.tsx"),
    source("db/schema.ts"),
    source("db/availability.ts"),
    source("db/availability.postgres.ts"),
    source("app/lib/availability-email.ts"),
    source("app/pagamento/[token]/page.tsx"),
    source("app/api/pagamento/[token]/route.ts"),
    source("app/pagamento/[token]/PaymentForm.tsx"),
  ]);
  assert.match(route,/privateUserFromCookie/);
  assert.match(route,/sendPaymentConfirmationEmail/);
  assert.match(route,/recordPaymentConfirmation/);
  assert.match(route,/confirmedCents/);
  assert.match(route,/remainingAfter/);
  assert.match(route,/todayAtProperty\(\)>=dueDate/);
  assert.match(route,/7 giorni prima dell’arrivo/);
  assert.match(route,/meno di 7 giorni all’arrivo/);
  assert.match(dashboard,/Conferma pagamento/);
  assert.match(dashboard,/Saldo da versare:/);
  assert.match(dashboard,/payment-confirmation-form/);
  assert.match(dashboard,/\{ISTRUZIONI_SALDO\}/);
  assert.match(schema,/payment_confirmed/);
  assert.match(repository,/recordPaymentConfirmation/);
  assert.match(postgresRepository,/recordPaymentConfirmation/);
  assert.match(repository,/fullyPaid/);
  assert.match(mailer,/sendPaymentConfirmationEmail/);
  assert.match(paymentPage,/"accepted"/);
  assert.match(paymentPage,/confirmedCents=\{quote\.confirmedAmountCents\}/);
  assert.match(paymentRoute,/"accepted"/);
  assert.match(paymentForm,/remainingCents=Math\.max\(0,totalCents-confirmedCents\)/);
  assert.match(paymentForm,/balanceRequested\?balanceCents/);
  assert.match(paymentForm,/totalCents-\(confirmedCents>0\?confirmedCents:initialRequestedCents\)/);
  assert.match(paymentForm,/Saldo residuo/);
});

test("sends balance and check-in links through the accepted booking workflow", async () => {
  const [dashboard,confirmation,balanceRoute,inviteRoute,checkinRoute,checkinPage,checkinForm,tokenHelper,repository,postgresRepository,schema,mailer,paymentRoute] = await Promise.all([
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/api/gestione/conferma/route.ts"),
    source("app/api/gestione/saldo/route.ts"),
    source("app/api/gestione/checkin-invito/route.ts"),
    source("app/api/checkin/[token]/route.ts"),
    source("app/checkin/[token]/page.tsx"),
    source("app/checkin/GuestCheckin.tsx"),
    source("app/lib/checkin-token.ts"),
    source("db/availability.ts"),
    source("db/availability.postgres.ts"),
    source("db/schema.ts"),
    source("app/lib/availability-email.ts"),
    source("app/api/pagamento/[token]/route.ts"),
  ]);
  assert.match(dashboard,/Richiedi saldo/);
  assert.match(dashboard,/Invita al check-in/);
  assert.match(dashboard,/balanceRequestTemplate/);
  assert.match(dashboard,/checkinInviteTemplate/);
  assert.match(dashboard,/{ISTRUZIONI_PROSSIMO_PASSO}/);
  assert.match(confirmation,/nextPaymentTokenHash/);
  assert.match(confirmation,/createCheckinToken/);
  assert.match(confirmation,/nextStepInstruction/);
  assert.match(balanceRoute,/recordGuestCommunication/);
  assert.match(balanceRoute,/recordedOrExpectedDeposit/);
  assert.match(balanceRoute,/Math\.round\(item\.quoteAmountCents\*\.3\)/);
  assert.match(balanceRoute,/{LINK_SALDO}/);
  assert.match(balanceRoute,/\?saldo=1/);
  assert.match(inviteRoute,/createCheckinToken/);
  assert.match(inviteRoute,/{LINK_CHECKIN}/);
  assert.match(checkinRoute,/verifyCheckinToken/);
  assert.match(checkinRoute,/recordCheckinSubmission/);
  assert.match(checkinPage,/booking=\{\{/);
  assert.match(checkinForm,/\/api\/checkin\/\$\{token\}/);
  assert.match(checkinForm,/Check-in protetto/);
  assert.match(tokenHelper,/new SignJWT/);
  assert.match(tokenHelper,/jwtVerify/);
  assert.match(repository,/recordGuestCommunication/);
  assert.match(repository,/recordCheckinSubmission/);
  assert.match(postgresRepository,/recordGuestCommunication/);
  assert.match(postgresRepository,/recordCheckinSubmission/);
  for(const eventType of ["balance_requested","checkin_invited","checkin_submitted"])assert.match(schema,new RegExp(eventType));
  assert.match(mailer,/actionUrl\?:string/);
  assert.match(paymentRoute,/"checked_in","police_registered"/);
});

test("keeps payment progress separate from booking status", async () => {
  const [schema,repository,postgresRepository,dashboard,confirmation,paymentRoute,statusRoute,migration] = await Promise.all([
    source("db/schema.ts"),
    source("db/availability.ts"),
    source("db/availability.postgres.ts"),
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/api/gestione/conferma/route.ts"),
    source("app/api/pagamento/[token]/route.ts"),
    source("app/api/gestione/richieste/route.ts"),
    source("drizzle/0005_fantastic_zodiak.sql"),
  ]);
  assert.match(schema,/paymentStatus: text\("payment_status"/);
  for(const value of ["unpaid","reported","partial","paid"])assert.match(schema,new RegExp(`"${value}"`));
  assert.match(repository,/set\(\{paymentStatus:"reported"/);
  assert.doesNotMatch(repository,/set\(\{status:"payment_reported"/);
  assert.match(postgresRepository,/SET payment_status='reported'/);
  assert.doesNotMatch(postgresRepository,/SET status='payment_reported'/);
  assert.match(confirmation,/item\.paymentStatus!=="reported"/);
  assert.match(dashboard,/matchesTab\(item,active\)/);
  assert.match(dashboard,/item\.paymentStatus==="reported"/);
  assert.match(dashboard,/item\.paymentStatus==="reported"&&item\.status!=="archived"/);
  assert.match(dashboard,/Stato prenotazione/);
  assert.doesNotMatch(statusRoute,/const statuses = \[[^\]]*payment_reported/);
  assert.match(paymentRoute,/paymentStatus:"reported"/);
  assert.match(migration,/ADD `payment_status`/);
  assert.match(migration,/SET `payment_status` = 'reported'/);
  assert.match(migration,/SET `status` = COALESCE/);
});

test("returns expired private sessions to the login page", async () => {
  const [dashboard,authenticatedFetch,privatePage,privateChrome,receiptRoute,styles] = await Promise.all([
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/area-privata/authenticated-fetch.ts"),
    source("app/area-privata/page.tsx"),
    source("app/area-privata/PrivateChrome.tsx"),
    source("app/api/gestione/ricevute/[id]/route.ts"),
    source("app/checkin.css"),
  ]);
  assert.equal((dashboard.match(/authenticatedFetch\(/g)||[]).length,9);
  assert.match(authenticatedFetch,/response\.status !== 401/);
  assert.match(authenticatedFetch,/window\.location\.replace/);
  assert.match(authenticatedFetch,/sessione", "scaduta"/);
  assert.match(privatePage,/query\.sessione==="scaduta"/);
  assert.match(privateChrome,/La sessione è scaduta\./);
  assert.match(privateChrome,/role="alert"/);
  assert.match(receiptRoute,/Location:"\/area-riservata\?sessione=scaduta"/);
  assert.match(styles,/\.private-session-expired/);
});


test("creates linked practices without changing accepted bookings", async () => {
  const [schema,route,dashboard,postgres,migration] = await Promise.all([
    source("db/schema.ts"),
    source("app/api/gestione/richieste/route.ts"),
    source("app/area-privata/RequestsDashboard.tsx"),
    source("db/availability.postgres.ts"),
    source("drizzle/0006_ambiguous_white_queen.sql"),
  ]);
  assert.match(schema,/sourceRequestId: text\("source_request_id"\)/);
  assert.match(schema,/relationReason: text\("relation_reason"/);
  assert.match(schema,/related_request_created/);
  assert.match(route,/export async function POST/);
  assert.match(route,/todayAtProperty\(\)/);
  assert.match(route,/sourceRequestId:source.id/);
  assert.match(route,/paymentStatus:"unpaid"/);
  assert.match(route,/La pratica originale resta invariata/);
  assert.match(dashboard,/canReviseQuote=.*paymentStatus==="unpaid"/);
  assert.match(dashboard,/Crea nuova richiesta/);
  assert.match(dashboard,/Variazione soggiorno/);
  assert.match(dashboard,/method:"POST"/);
  assert.match(dashboard,/Crea e prepara preventivo/);
  assert.match(postgres,/source_request_id,relation_reason/);
  assert.match(migration,/source_request_id/);
  assert.match(migration,/relation_reason/);
});

test("creates direct stays without a booking workflow", async () => {
  const [route,dashboard,styles] = await Promise.all([
    source("app/api/gestione/richieste/route.ts"),
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/checkin.css"),
  ]);
  assert.match(route,/data\?\.mode==="direct"/);
  assert.match(route,/status:"accepted"/);
  assert.match(route,/sourceRequestId:null,relationReason:"new_stay"/);
  assert.match(route,/findConflicts\(rows,data\.arrivalDate,data\.departureDate\)/);
  assert.match(route,/data\.force!==true/);
  assert.match(route,/Soggiorno diretto inserito dall’operatore/);
  assert.doesNotMatch(route,/data\.arrivalDate<todayAtProperty\(\)/);
  assert.match(dashboard,/\+ Nuovo soggiorno diretto/);
  assert.match(dashboard,/mode:"direct"/);
  assert.match(dashboard,/E-mail facoltativa/);
  assert.match(dashboard,/type="date" value=\{directDraft\.arrivalDate\}/);
  assert.match(dashboard,/min=\{directDraft\.arrivalDate\?shiftDate\(directDraft\.arrivalDate,1\):undefined\}/);
  assert.match(dashboard,/Crea comunque/);
  assert.match(dashboard,/setActive\("accepted"\)/);
  assert.match(dashboard,/Boolean\(item\.email\).*Invita al check-in/);
  assert.match(dashboard,/isDirectStay\(item\)/);
  assert.match(styles,/\.requests-toolbar/);
  assert.match(styles,/\.direct-stay-modal/);
});

test("keeps guest first and last names separate from booking through check-in", async () => {
  const [site,publicRoute,managementRoute,dashboard,schema,postgres,checkin,publicCheckin,operatorCheckin,migration] = await Promise.all([
    source("app/SitePage.tsx"),
    source("app/api/disponibilita/route.ts"),
    source("app/api/gestione/richieste/route.ts"),
    source("app/area-privata/RequestsDashboard.tsx"),
    source("db/schema.ts"),
    source("db/availability.postgres.ts"),
    source("app/checkin/GuestCheckin.tsx"),
    source("app/checkin/[token]/page.tsx"),
    source("app/area-riservata/checkin/[id]/page.tsx"),
    source("drizzle/0013_chemical_frightful_four.sql"),
  ]);
  assert.match(site,/name="nome".*name="cognome"/s);
  assert.match(publicRoute,/firstName = clean\(data\.nome/);
  assert.match(publicRoute,/lastName = clean\(data\.cognome/);
  assert.match(publicRoute,/firstName, lastName, name/);
  assert.match(managementRoute,/firstName,lastName,name,email/);
  assert.match(managementRoute,/firstName:source\.firstName, lastName:source\.lastName/);
  assert.match(dashboard,/directDraft\.firstName/);
  assert.match(dashboard,/directDraft\.lastName/);
  assert.match(schema,/firstName: text\("first_name"\)/);
  assert.match(schema,/lastName: text\("last_name"\)/);
  assert.match(postgres,/ADD COLUMN IF NOT EXISTS first_name text/);
  assert.match(postgres,/ADD COLUMN IF NOT EXISTS last_name text/);
  assert.match(migration,/ADD `first_name` text/);
  assert.match(migration,/ADD `last_name` text/);
  assert.match(checkin,/"lead-name":bookingNames\.firstName,"lead-surname":bookingNames\.lastName,\.\.\.booking\.draft\?\.values/);
  assert.match(checkin,/function bookingNameParts/);
  assert.match(publicCheckin,/firstName:item\.firstName,lastName:item\.lastName/);
  assert.match(operatorCheckin,/firstName:item\.firstName,lastName:item\.lastName/);
});


test("configures deposit and balance percentages and persists the calculated payment", async () => {
  const [dashboard,route,schema,repository,postgresRepository,paymentPage,paymentForm,balanceRoute,migration] = await Promise.all([
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/api/gestione/preventivo/route.ts"),
    source("db/schema.ts"),
    source("db/availability.ts"),
    source("db/availability.postgres.ts"),
    source("app/pagamento/[token]/page.tsx"),
    source("app/pagamento/[token]/PaymentForm.tsx"),
    source("app/api/gestione/saldo/route.ts"),
    source("drizzle/0008_previous_lester.sql"),
  ]);
  assert.match(dashboard,/Importo richiesto ora/);
  assert.match(dashboard,/isShortNotice\(item\.arrivalDate,today\)/);
  assert.match(dashboard,/entro 7 giorni/);
  assert.match(dashboard,/depositPercent/);
  assert.match(dashboard,/balancePercent/);
  assert.match(dashboard,/paymentFromPercentage/);
  assert.match(dashboard,/CONDIZIONI_PAGAMENTO/);
  assert.match(route,/data\.depositPercent \+ data\.balancePercent !== 100/);
  assert.match(route,/requestedPaymentCents===quoteAmountCents/);
  assert.match(route,/quoteAmountCents \* depositPercent \/ 100/);
  assert.match(route,/pagamento dell’intero importo/);
  assert.match(route,/requestedPaymentCents,depositPercent,balancePercent,subject/);
  assert.match(schema,/quoteRequestedPaymentCents: integer\("quote_requested_payment_cents"\)/);
  assert.match(schema,/requestedPaymentCents: integer\("requested_payment_cents"\)/);
  assert.match(schema,/quoteDepositPercent: integer\("quote_deposit_percent"\)/);
  assert.match(schema,/depositPercent: integer\("deposit_percent"\)/);
  assert.match(repository,/requestedPaymentCents:quote\.requestedPaymentCents/);
  assert.match(postgresRepository,/requested_payment_cents/);
  assert.match(paymentPage,/requestedPaymentCents=\{quote\.requestedPaymentCents\}/);
  assert.match(paymentForm,/initialRequestedCents/);
  assert.match(paymentForm,/Importo richiesto/);
  assert.match(balanceRoute,/quoteRequestedPaymentCents/);
  assert.match(migration,/deposit_percent/);
  assert.match(migration,/balance_percent/);
  assert.match(migration,/quote_deposit_percent/);
  assert.match(migration,/quote_balance_percent/);
});


test("manages the complete VM environment from one protected page", async () => {
  const [chrome,page,form,route,settings,schema,compose,example] = await Promise.all([
    source("app/area-privata/PrivateChrome.tsx"),source("app/area-riservata/impostazioni/page.tsx"),source("app/area-privata/EnvironmentSettingsForm.tsx"),source("app/api/gestione/impostazioni/route.ts"),source("app/lib/environment-settings.ts"),source("db/schema.ts"),source("docker-compose.yml"),source(".env.example"),
  ]);
  assert.ok(chrome.indexOf("settings-link") < chrome.indexOf('href="/api/auth/logout"'));
  assert.match(page,/privateUserFromCookie/);
  assert.match(page,/EnvironmentSettingsForm/);
  assert.match(form,/Salva nel \.env/);
  assert.match(form,/input\[type="password"\]/);
  assert.match(form,/setting\.editable/);
  assert.match(route,/privateUserFromCookie/);
  assert.match(settings,/ENV_FILE_PATH/);
  assert.match(settings,/writeFile\(envPath/);
  assert.match(settings,/updateEnvFile/);
  assert.match(settings,/if\(replaced\.has\(match\[1\]\)\)return \[\]/);
  assert.match(settings,/POSTGRES_PASSWORD[^}]*editable:false/);
  assert.match(settings,/RECEIPTS_DIR[^}]*editable:false/);
  for(const key of ["SMTP_APP_PASSWORD","GOOGLE_OAUTH_CLIENT_SECRET","AUTH_SESSION_SECRET","ALLOGGIATI_WSKEY","AUTHORIZED_ADMIN_EMAILS"]){assert.match(settings,new RegExp(key));assert.match(example,new RegExp(key));}
  assert.match(schema,/compatibilità con la migrazione 0009/);
  assert.match(compose,/ENV_FILE_PATH: \/app\/\.env\.runtime/);
  assert.match(compose,/\.\/\.env:\/app\/\.env\.runtime/);
});

test("explains environment settings through an in-page help dialog", async () => {
  const [form,settings,styles]=await Promise.all([source("app/area-privata/EnvironmentSettingsForm.tsx"),source("app/lib/environment-settings.ts"),source("app/checkin.css")]);
  assert.match(form,/settings-help-button/);
  assert.match(form,/role="dialog"/);
  assert.match(form,/Attualmente VALF Suite non usa questo collegamento/);
  assert.match(form,/event\.key==="Escape"/);
  assert.match(settings,/Opzionale e attualmente non utilizzato/);
  assert.match(styles,/settings-help-overlay/);
});

test("creates a generic Alloggiati lookup table", async () => {
  const [schema,postgres,migration]=await Promise.all([source("db/schema.ts"),source("db/availability.postgres.ts"),source("drizzle/0010_youthful_preak.sql")]);
  assert.match(schema,/alloggiati_lookup_values/);
  for(const field of ["id","tableName","itemKey","itemValue"])assert.match(schema,new RegExp(field));
  assert.match(schema,/idx_alloggiati_lookup_table_key/);
  assert.match(postgres,/CREATE TABLE IF NOT EXISTS alloggiati_lookup_values/);
  assert.match(migration,/alloggiati_lookup_values/);
  assert.match(migration,/table_name/);
  assert.match(migration,/item_key/);
  assert.match(migration,/item_value/);
});

test("offers a protected read-only database console with bounded results", async () => {
  const [page,component,route,repository,postgres,chrome,styles]=await Promise.all([source("app/area-riservata/database/page.tsx"),source("app/area-privata/DatabaseConsole.tsx"),source("app/api/gestione/database/route.ts"),source("db/database-console.ts"),source("db/database-console.postgres.ts"),source("app/area-privata/PrivateChrome.tsx"),source("app/checkin.css")]);
  assert.match(page,/privateUserFromCookie/);
  assert.match(page,/robots:{index:false,follow:false}/);
  assert.match(route,/privateUserFromCookie/);
  assert.match(chrome,/area-riservata\/database/);
  assert.match(component,/SELECT \* FROM/);
  assert.match(component,/Esegui SELECT/);
  assert.match(repository,/sqlite_schema/);
  assert.match(repository,/LIMIT 501/);
  assert.match(repository,/Sono consentite query su una sola tabella/);
  assert.match(repository,/Funzioni, sottoquery e commenti SQL non sono consentiti/);
  assert.match(repository,/tables\.includes\(table\)/);
  assert.match(postgres,/begin\("read only"/);
  assert.match(postgres,/statement_timeout/);
  assert.match(styles,/database-results-scroll \{ max-height:calc\(100vh - 330px\); min-height:180px; overflow:auto/);
  assert.match(styles,/position:sticky/);
});

test("operators can complete check-in from the private dashboard", async () => {
  const [dashboard,operatorRoute,operatorPage,guestForm,repository]=await Promise.all([
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/api/gestione/checkin/[id]/route.ts"),
    source("app/area-riservata/checkin/[id]/page.tsx"),
    source("app/checkin/GuestCheckin.tsx"),
    source("db/availability.ts"),
  ]);
  assert.match(dashboard,/Compila check-in/);
  assert.match(operatorRoute,/privateUserFromCookie/);
  assert.match(operatorRoute,/prepareCheckinSubmission/);
  assert.match(operatorPage,/operatorMode/);
  assert.match(guestForm,/Registra check-in/);
  assert.match(repository,/Check-in compilato dall’operatore/);
});

test("keeps guest and operator check-ins editable until Alloggiati submission", async () => {
  const [dashboard,operatorRoute,guestRoute,operatorPage,guestPage,form,repository,postgres,schema,migration]=await Promise.all([
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/api/gestione/checkin/[id]/route.ts"),
    source("app/api/checkin/[token]/route.ts"),
    source("app/area-riservata/checkin/[id]/page.tsx"),
    source("app/checkin/[token]/page.tsx"),
    source("app/checkin/GuestCheckin.tsx"),
    source("db/availability.ts"),
    source("db/availability.postgres.ts"),
    source("db/schema.ts"),
    source("drizzle/0011_thin_mach_iv.sql"),
  ]);
  assert.match(dashboard,/Modifica check-in/);
  assert.match(operatorRoute,/["accepted","checked_in"]/);
  assert.match(guestRoute,/["accepted","checked_in"]/);
  assert.match(operatorRoute,/police_registered/);
  assert.match(guestRoute,/police_registered/);
  assert.match(operatorPage,/getCheckinSubmission/);
  assert.match(guestPage,/getCheckinSubmission/);
  assert.doesNotMatch(form,/alreadyCompleted/);
  assert.match(form,/booking\.draft\?\.values/);
  assert.match(form,/La scheda resta modificabile fino all’invio ad Alloggiati Web/);
  assert.match(form,/navigateOperatorArea/);
  assert.match(form,/window\.location\.assign\("\/area-riservata"\)/);
  assert.match(repository,/checkin_updated/);
  assert.match(postgres,/version=checkin_practices\.version\+1/);
  assert.match(schema,/checkinPractices/);
  assert.match(schema,/checkinGuests/);
  assert.match(migration,/CREATE TABLE `checkin_practices`/);
  assert.match(migration,/CREATE TABLE `checkin_guests`/);
});

test("imports and applies the official Alloggiati reference tables", async () => {
  const [client,route,settings,form,submission,lookups,postgres,schema,migration]=await Promise.all([
    source("app/lib/alloggiati-client.ts"),
    source("app/api/gestione/alloggiati/tabelle/route.ts"),
    source("app/area-privata/EnvironmentSettingsForm.tsx"),
    source("app/checkin/GuestCheckin.tsx"),
    source("app/lib/checkin-submission.ts"),
    source("db/alloggiati-lookups.ts"),
    source("db/alloggiati-lookups.postgres.ts"),
    source("db/schema.ts"),
    source("drizzle/0011_thin_mach_iv.sql"),
  ]);
  for(const name of ["Luoghi","Tipi_Documento","Tipi_Alloggiato","TipoErrore","ListaAppartamenti"])assert.match(client,new RegExp(name));
  assert.match(client,/SOAPAction/);
  assert.match(client,/parseLookupCsv/);
  assert.match(client,/non contiene righe importabili/);
  assert.match(route,/privateUserFromCookie/);
  assert.match(settings,/Aggiorna tabelle Alloggiati/);
  assert.match(form,/alloggiati-places/);
  assert.match(form,/PlaceReferenceField/);
  assert.match(form,/value=\{option\.itemValue\}/);
  assert.match(form,/selected\?\.itemKey/);
  assert.match(form,/<option value="1">/);
  assert.match(form,/<option value="2">/);
  assert.match(form,/validateCurrentLookups/);
  assert.match(form,/companionDocuments/);
  assert.match(form,/document documentOptional/);
  assert.match(form,/type="file"/);
  assert.match(form,/accept="application\/pdf,image\/jpeg,image\/png"/);
  assert.match(form,/new FormData\(\)/);
  assert.match(submission,/validateCheckinLookupCodes/);
  assert.match(submission,/function guestLabel/);
  assert.match(submission,/Comune di nascita non è presente/);
  assert.match(submission,/luogo di rilascio del documento non è presente/);
  for(const code of ["16","17","18","19","20"])assert.match(submission,new RegExp(`"${code}"`));
  assert.match(lookups,/active:false/);
  assert.match(postgres,/ON CONFLICT \(table_name,item_key\)/);
  assert.match(schema,/metadataJson/);
  assert.match(schema,/syncedAt/);
  assert.match(migration,/metadata_json/);
  assert.match(migration,/synced_at/);
});

test("tests, sends, archives and displays Alloggiati Web receipts with guarded reconciliation", async () => {
  const [dashboard,page,form,route,sendRoute,resolveRoute,receiptRoute,records,client,repository,postgres,schema,upload,storage,migration,apartmentMigration,receiptMigration,receiptLinkMigration]=await Promise.all([
    source("app/area-privata/RequestsDashboard.tsx"),
    source("app/area-riservata/alloggiati/[id]/page.tsx"),
    source("app/area-privata/AlloggiatiTestForm.tsx"),
    source("app/api/gestione/alloggiati/test/[id]/route.ts"),
    source("app/api/gestione/alloggiati/send/[id]/route.ts"),
    source("app/api/gestione/alloggiati/send/[id]/resolve/route.ts"),
    source("app/api/gestione/alloggiati/ricevuta/[id]/route.ts"),
    source("app/lib/alloggiati-record.ts"),
    source("app/lib/alloggiati-client.ts"),
    source("db/availability.ts"),
    source("db/availability.postgres.ts"),
    source("db/schema.ts"),
    source("app/lib/checkin-document-upload.ts"),
    source("app/lib/receipt-storage.ts"),
    source("drizzle/0015_eminent_pyro.sql"),
    source("drizzle/0016_tidy_umar.sql"),
    source("drizzle/0017_chubby_nitro.sql"),
    source("drizzle/0018_yielding_shadowcat.sql"),
  ]);
  assert.match(dashboard,/Prepara Alloggiati/);
  assert.match(dashboard,/Ricevuta Alloggiati/);
  assert.match(dashboard,/archiveOutcome==="completed"/);
  assert.match(page,/buildAlloggiatiRecords/);
  assert.match(form,/Invia test/);
  assert.match(form,/Invia definitivamente/);
  assert.match(form,/INVIO DEFINITIVO/);
  assert.match(form,/Nessuna schedina acquisita/);
  assert.match(form,/alloggiati-guest-card/);
  assert.match(form,/<small>Check-in<\/small>/);
  assert.match(form,/<small>Check-out<\/small>/);
  assert.match(form,/giorni di soggiorno/);
  assert.doesNotMatch(form,/<th>Tracciato<\/th>/);
  assert.match(form,/<summary>Dettagli tecnici<\/summary>/);
  assert.match(form,/window\.location\.assign/);
  assert.match(form,/Archivia ricevuta/);
  assert.match(form,/Visualizza ricevuta/);
  assert.match(form,/\?download=1/);
  assert.match(form,/alloggiati-receipt-viewer/);
  assert.doesNotMatch(form,/Scarica ricevuta archiviata/);
  assert.match(form,/Invio riuscito: schedine acquisite/);
  assert.match(form,/Invio acquisito da Alloggiati Web/);
  assert.match(form,/scrollIntoView/);
  assert.match(form,/<Ross1000DownloadButton requestId=\{requestId\}/);
  assert.match(form,/<Link href="\/area-riservata">Torna alle richieste<\/Link>/);
  assert.match(route,/privateUserFromCookie/);
  assert.match(route,/item\.status!=="checked_in"/);
  assert.match(records,/record\.length!==168/);
  assert.match(records,/Massimo 30|da 1 a 30 giorni/);
  assert.match(records,/Comune di residenza/);
  assert.match(client,/GestioneAppartamenti_Test/);
  assert.match(client,/GestioneAppartamenti_Send/);
  assert.match(client,/sendAlloggiatiRecords/);
  assert.match(client,/downloadAlloggiatiReceipt/);
  assert.match(client,/AlloggiatiService\/\$\{action\}/);
  assert.match(sendRoute,/beginAlloggiatiSend/);
  assert.match(sendRoute,/requiresReconciliation/);
  assert.match(sendRoute,/recordAlloggiatiSendResult/);
  assert.match(sendRoute,/if\(!recorded\)/);
  assert.match(resolveRoute,/resolveAlloggiatiSendAttempt/);
  assert.match(resolveRoute,/SCHEDINE ACQUISITE/);
  assert.match(receiptRoute,/application\/pdf/);
  assert.match(receiptRoute,/age<1/);
  assert.match(receiptRoute,/age>30/);
  assert.match(receiptRoute,/privateUserFromCookie/);
  assert.match(receiptRoute,/getAlloggiatiReceiptForRequest/);
  assert.match(receiptRoute,/linkAlloggiatiReceiptToRequest/);
  assert.match(receiptRoute,/export async function POST/);
  assert.match(receiptRoute,/Content-Disposition/);
  assert.match(receiptRoute,/getAlloggiatiReceipt/);
  assert.match(receiptRoute,/saveAlloggiatiReceipt/);
  assert.match(receiptRoute,/readReceipt/);
  assert.match(receiptRoute,/storeReceiptBytes/);
  assert.match(repository,/recordAlloggiatiTestResult/);
  assert.match(repository,/beginAlloggiatiSend/);
  assert.match(repository,/getAlloggiatiReceipt/);
  assert.match(repository,/saveAlloggiatiReceipt/);
  assert.match(repository,/getAlloggiatiReceiptForRequest/);
  assert.match(repository,/linkAlloggiatiReceiptToRequest/);
  assert.match(postgres,/recordAlloggiatiTestResult/);
  assert.match(postgres,/send_attempted_at IS NULL/);
  assert.match(postgres,/validated_apartment_id/);
  assert.match(postgres,/CREATE TABLE IF NOT EXISTS alloggiati_receipts/);
  assert.match(postgres,/CREATE TABLE IF NOT EXISTS alloggiati_receipt_links/);
  assert.match(schema,/alloggiati_tested/);
  assert.match(schema,/alloggiati_sent/);
  assert.match(schema,/alloggiatiReceipts/);
  assert.match(schema,/alloggiatiReceiptLinks/);
  assert.match(upload,/removeAllCheckinDocuments/);
  assert.match(storage,/storeReceiptBytes/);
  assert.match(migration,/send_attempted_at/);
  assert.match(apartmentMigration,/validated_apartment_id/);
  assert.match(receiptMigration,/CREATE TABLE `alloggiati_receipts`/);
  assert.match(receiptLinkMigration,/CREATE TABLE `alloggiati_receipt_links`/);
});

test("produces a locally validated Ross1000 arrival XML without enabling automatic sends", async () => {
  const draft={guestCount:2,groupType:"family",values:{tourismType:"BALNEARE",transport:"AUTO","lead-name":"Mario","lead-surname":"Rossi","lead-sex":"1","lead-birth":"1980-04-03","lead-citizenship":"100000100","lead-birthCountry":"100000100","lead-birthPlace":"403015146","lead-residenceCountry":"100000100","lead-residencePlace":"403015146","guest-1-name":"Anna","guest-1-surname":"Rossi","guest-1-sex":"2","guest-1-birth":"1982-05-06","guest-1-citizenship":"100000100","guest-1-birthCountry":"100000100","guest-1-birthPlace":"403015146","guest-1-residenceCountry":"100000100","guest-1-residencePlace":"403015146"}};
  const result=buildRoss1000Xml({requestId:"4e40eabb-8e62-49ff-a121-123456789abc",arrivalDate:"2026-09-30",draft});
  assert.equal(result.validation.valid,true);
  assert.equal(result.arrivals.length,2);
  assert.match(result.xml,/<codice>L12648<\/codice>/);
  assert.match(result.xml,/<data>20260930<\/data>/);
  assert.match(result.xml,/<cameredisponibili>1<\/cameredisponibili>/);
  assert.match(result.xml,/<lettidisponibili>4<\/lettidisponibili>/);
  assert.match(result.xml,/<tipoalloggiato>17<\/tipoalloggiato>/);
  assert.match(result.xml,/<tipoalloggiato>19<\/tipoalloggiato>/);
  assert.match(result.xml,/<tipoturismo>BALNEARE<\/tipoturismo>/);
  assert.equal(validateRoss1000Xml(result.xml).valid,true);
  const [page,route,form,schema,migration]=await Promise.all([source("app/area-riservata/ross1000/[id]/page.tsx"),source("app/api/gestione/ross1000/xml/[id]/route.ts"),source("app/checkin/GuestCheckin.tsx"),source("db/schema.ts"),source("drizzle/0012_noisy_mattie_franklin.sql")]);
  assert.match(page,/Importa file gestionale/);
  assert.match(page,/Invio automatico · non attivo/);
  assert.match(page,/canExportRoss1000\(item\)/);
  assert.match(route,/application\/xml/);
  assert.match(route,/privateUserFromCookie/);
  assert.match(form,/residenceCountry/);
  assert.match(form,/tourismType/);
  assert.match(schema,/residenceCountryCode/);
  assert.match(migration,/tourism_type/);
});

test("publishes the supplied VALF Suite photographs in the hero and gallery", async () => {
  const [site,styles]=await Promise.all([source("app/SitePage.tsx"),source("app/globals.css")]);
  for(const image of ["_DSC4773.jpg","_DSC4776.jpg","_DSC4779.jpg","_DSC4782.jpg","_DSC4786.jpg","_DSC4789.jpg","_DSC4791.jpg","_DSC4803.jpg","_DSC4816.jpg","_DSC5885.jpg","_DSC5888.jpg"])assert.match(site,new RegExp(image.replace(".","\\.")));
  assert.match(site,/GallerySlider/);
  assert.match(site,/GalleryPage/);
  assert.match(site,/gallery-page/);
  assert.match(site,/gallery-arrow previous/);
  assert.match(site,/gallery-thumbnails/);
  assert.match(site,/ArrowLeft/);
  assert.match(site,/ArrowRight/);
  assert.doesNotMatch(site,/Scopri gli ambienti interni/);
  assert.doesNotMatch(site,/<span>0\{i\+1\}<\/span>/);
  assert.match(styles,/\.hero-art img/);
  assert.match(styles,/white-space:nowrap/);
  assert.match(styles,/height:clamp\(430px,calc\(100vh - 255px\),700px\)/);
  assert.match(styles,/\.gallery-stage img/);
  assert.match(styles,/\.gallery-thumbnails button\.active/);
});

test("presents the apartment clearly and publishes its registration codes", async () => {
  const [site,layout]=await Promise.all([source("app/SitePage.tsx"),source("app/layout.tsx")]);
  assert.match(site,/homeHeroPhoto="\/images\/valf-suite\/_DSC4803\.jpg"/);
  assert.match(site,/Scrivici su WhatsApp/);
  assert.match(site,/Ingresso indipendente/);
  assert.match(site,/Parcheggio privato/);
  assert.match(site,/Un appartamento indipendente fino a 4 ospiti/);
  assert.match(site,/cucina completa e completamente attrezzata/);
  assert.match(site,/CIN IT011002C2FW233HQM/);
  assert.match(site,/CITRA 011002-LT-0278/);
  assert.doesNotMatch(site,/Casa vacanze|casa vacanze|holiday home|maison de vacances|casa de vacaciones|Ferienhaus|monolocale|studio indipendente/i);
  assert.doesNotMatch(layout,/Casa vacanze/i);
});

test("keeps guest guides behind the operator login", async () => {
  const [site,privateChrome,documents,downloadRoute,compose]=await Promise.all([
    source("app/SitePage.tsx"),
    source("app/area-privata/PrivateChrome.tsx"),
    source("app/area-riservata/documenti/page.tsx"),
    source("app/api/gestione/guide-ospiti/[lang]/route.ts"),
    source("docker-compose.yml"),
  ]);
  assert.doesNotMatch(site,/Guida ospiti|Guest guide|VALF_Suite_Guida_Ospiti/);
  assert.match(privateChrome,/\/area-riservata\/documenti/);
  for (const language of ["it","en","fr","es","de"]) assert.match(documents,new RegExp(`code:"${language}"`));
  for (const language of ["IT","EN","FR","ES","DE"]) assert.match(downloadRoute,new RegExp(`VALF_Suite_Guida_Ospiti_${language}\\.pdf`));
  assert.match(downloadRoute,/privateUserFromCookie/);
  assert.match(downloadRoute,/status:303/);
  assert.match(downloadRoute,/Cache-Control":"private, no-store/);
  assert.match(downloadRoute,/GUEST_GUIDES_DIR/);
  assert.match(compose,/GUEST_GUIDES_DIR: \/app\/private-guides/);
});
