export function canExportRoss1000(item){
  return Boolean(item&&(["checked_in","police_registered"].includes(item.status)||(item.status==="archived"&&item.archiveOutcome==="completed")));
}

export function ross1000DownloadName(disposition,requestId){
  const name=typeof disposition==="string"?disposition.match(/filename="([^"]+)"/)?.[1]:"";
  return name&&/\.xml$/i.test(name)?name.replace(/[\\/:*?"<>|\x00-\x1f]/g,"_"):`ross1000-${String(requestId).replace(/[^a-zA-Z0-9-]/g,"")}.xml`;
}
