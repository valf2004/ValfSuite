"use client";

import {useState} from "react";
import {authenticatedFetch} from "./authenticated-fetch";
import {ross1000DownloadName} from "../lib/ross1000-export.mjs";

export function Ross1000DownloadButton({requestId,label="Esporta XML Ross1000"}:{requestId:string;label?:string}){
  const [loading,setLoading]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
  async function download(){
    if(loading)return;setLoading(true);setError("");setMessage("");
    try{
      const response=await authenticatedFetch(`/api/gestione/ross1000/xml/${requestId}`,{headers:{Accept:"application/xml"},cache:"no-store"});
      if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.message||"Esportazione Ross1000 non riuscita. Riprova.");}
      if(!response.headers.get("Content-Type")?.includes("xml"))throw new Error("Il file XML non è disponibile. Ricarica la pagina e verifica l’accesso all’area riservata.");
      const file=await response.blob();const url=URL.createObjectURL(file);const link=document.createElement("a");
      link.href=url;link.download=ross1000DownloadName(response.headers.get("Content-Disposition"),requestId);document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      setMessage("Download XML Ross1000 avviato.");
    }catch(cause){setError(cause instanceof Error?cause.message:"Esportazione non riuscita. Controlla la connessione e riprova.");}
    finally{setLoading(false);}
  }
  return <div className="ross-download"><button type="button" className="button" disabled={loading} onClick={download}>{loading?"Preparazione XML…":label}</button>{error?<p className="ross-download-error" role="alert">{error}</p>:message&&<p role="status">{message}</p>}</div>;
}
