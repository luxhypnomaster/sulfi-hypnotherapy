import {createHash,timingSafeEqual} from 'node:crypto';
import {fail} from './security.mjs';

export const driveRotationPinPath='/_staging/ops/drive-rotation-pin';

export function driveRotationPinWindow(env,now=Date.now()) {
 const until=Number(env.P22_DRIVE_ROTATION_PIN_UNTIL_MS);
 const fingerprint=env.P22_DRIVE_ROTATION_PIN_CAP_SHA256;
 if (env.P22_ENVIRONMENT!=='staging' || !/^[a-f0-9]{64}$/.test(fingerprint ?? '') ||
     !Number.isSafeInteger(until) || until<=now || until>now+90*60_000) return null;
 return {until,fingerprint};
}

export function driveRotationPin(window, readFingerprint, clock=Date.now) {
 let used=false;
 return async (req,reply)=>{
  if (clock()>=window.until) fail('DRIVE_ROTATION_PIN_CLOSED',410);
  const capability=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!capability ||
      !timingSafeEqual(createHash('sha256').update(capability).digest(),Buffer.from(window.fingerprint,'hex'))) {
   fail('DRIVE_ROTATION_PIN_DENIED',401);
  }
  if (req.method!=='GET') fail('METHOD_NOT_ALLOWED',405);
  if (used) fail('DRIVE_ROTATION_PIN_USED',409);
  used=true;
  let fingerprint;
  try {
   fingerprint=await readFingerprint();
   if (!/^[a-f0-9]{64}$/.test(fingerprint ?? '')) fail('DRIVE_VAULT_ROW_NOT_FOUND',409);
  } catch (error) {
   used=false;
   throw error;
  }
  return reply(200,{fingerprint});
 };
}
