export type RequestDetails={firstName:string;lastName:string;email:string;phone:string;arrivalDate:string;departureDate:string;guestCount:number;language:string;message:string};
export type RequestDetailsInput={id:string;updatedAt:string;values:RequestDetails;actorEmail:string;force:boolean};
export const requestStayLockedSql:string;
export const requestDetailsErrors:Record<"changed"|"registered"|"conflicts",string>;
export function validRequestPhone(value:unknown):boolean;
export function normalizeRequestDetails(data:unknown):{error:string;values?:never}|{values:RequestDetails;error?:never};
export function requestStayChanged(current:Pick<RequestDetails,"arrivalDate"|"departureDate"|"guestCount">,values:RequestDetails):boolean;
export function requestDetailsNote(current:Partial<Record<keyof RequestDetails,string|number|null>>,values:RequestDetails):string;
