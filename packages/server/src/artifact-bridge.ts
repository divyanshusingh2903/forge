const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const ARTIFACT_DATA_CHANNEL = "forge.artifact.data"

/**
 * Builds the inline script injected into served HTML artifacts so sandboxed pages can read, write, and subscribe to
 * their per-artifact data store through `window.forge.data`.
 */
export function renderArtifactBridgeScript(artifactID: string) {
  const id = JSON.stringify(artifactID)
  const channel = JSON.stringify(ARTIFACT_DATA_CHANNEL)

  return `<script data-forge-artifact-bridge>(()=>{const ID=${id},CH=${channel},pending=new Map(),subs=new Set();let seq=0;const nextId=()=>"req_"+(++seq)+"_"+Math.random().toString(36).slice(2,8);const genDocId=()=>"doc_"+Date.now().toString(36)+"_"+Math.random().toString(36).slice(2,8);window.addEventListener("message",(ev)=>{if(ev.source!==window.parent)return;const msg=ev.data;if(!msg||typeof msg!=="object"||msg.channel!==CH)return;if(msg.kind==="response"){const item=pending.get(msg.requestID);if(!item)return;pending.delete(msg.requestID);clearTimeout(item.timer);if(msg.ok)item.resolve(msg.data);else item.reject(new Error(typeof msg.error==="string"?msg.error:"Artifact data request failed"));return;}if(msg.kind==="event"&&msg.event&&typeof msg.event==="object"){for(const sub of subs){if(sub.collection&&sub.collection!==msg.event.collection)continue;try{sub.fn(msg.event);}catch{}}}});const call=(op,collection,docID,value)=>new Promise((resolve,reject)=>{if(!window.parent||window.parent===window){reject(new Error("forge.data is only available inside Forge"));return;}const requestID=nextId();const timer=setTimeout(()=>{pending.delete(requestID);reject(new Error("Artifact data request timed out"));},15000);pending.set(requestID,{resolve,reject,timer});window.parent.postMessage({channel:CH,kind:"request",requestID,artifactID:ID,op,collection,docID,value},"*");});const api=Object.freeze({list:(collection)=>call("list",collection),get:(collection,docID)=>call("get",collection,docID),set:(collection,docIDOrValue,maybeValue)=>typeof docIDOrValue==="string"?call("set",collection,docIDOrValue,maybeValue):call("set",collection,genDocId(),docIDOrValue),update:(collection,docID,patch)=>call("update",collection,docID,patch),delete:(collection,docID)=>call("delete",collection,docID),subscribe:(collectionOrFn,maybeFn)=>{const sub=typeof collectionOrFn==="function"?{collection:undefined,fn:collectionOrFn}:{collection:collectionOrFn,fn:maybeFn};if(typeof sub.fn!=="function")return()=>{};subs.add(sub);return()=>subs.delete(sub);}});window.forge=Object.assign(window.forge||{},{data:api});})();</script>`
}

/**
 * Injects the Forge artifact bridge script into an HTML response so `window.forge.data` is ready before page scripts
 * run. Stored files on disk stay untouched.
 */
export function injectArtifactBridge(bytes: Uint8Array, artifactID: string) {
  const html = decoder.decode(bytes)
  const script = renderArtifactBridgeScript(artifactID)
  const headOpen = /<head(?:\s[^>]*)?>/iu.exec(html)
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length
    return encoder.encode(html.slice(0, at) + script + html.slice(at))
  }
  const doctype = /<!doctype\s+html[^>]*>/iu.exec(html)
  if (doctype) {
    const at = doctype.index + doctype[0].length
    return encoder.encode(html.slice(0, at) + script + html.slice(at))
  }
  return encoder.encode(script + html)
}
