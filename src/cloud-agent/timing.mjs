export const BROKER_TIMEOUT_MS = 22000;
export const CLIENT_TIMEOUT_MS = 30000;
export async function bounded(work, ms = BROKER_TIMEOUT_MS) {
  let timer;
  try { return await Promise.race([Promise.resolve().then(work), new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),ms);})]); }
  finally { clearTimeout(timer); }
}
