import {createHash,timingSafeEqual} from 'node:crypto';
import {fail} from './security.mjs';
import {technicalWindowOpen} from './technical_window.mjs';

export const e0Database = 'protocol22_staging';
export const e0PreflightPath = '/_staging/ops/e0-preflight';

const preflight='E0_PREFLIGHT';
const upgrade='UPGRADE_006_008';
const initialUpgrade='UPGRADE_005_008';

// This deployment assertion is populated only after a fresh control-plane readback.
// current_database() alone cannot attest which provider branch serves the connection.
const target=[
 '01a2123c-1952-7e3c-bfba-dc19aecd993a', // workspace
 '01a21334-6ca1-7504-b994-a3b2a35445d4', // project
 '01a21334-6ca0-760d-ad58-0ae8114257f7', // environment
 '01a21334-6ca1-752c-ad19-2ace271bde70', // service
 'a35bf1db-9a2a-4e9a-8a7d-9a298478cf51', // managed database
 'db-73668cde0052','br-05969923a336','ep-4f6418f5a208',
 '01a21410-eb7b-7a88-a980-d6c8894512be', // attachment
].join('/');

const sha256=/^[a-f0-9]{64}$/;
export function isE0Profile(env) {
 return [preflight,upgrade,initialUpgrade].includes(env.P22_E0_PROFILE);
}

export function e0RuntimeAllowed(env) {
 return isE0Profile(env) && env.P22_ENVIRONMENT==='staging' &&
  env.P22_SERVICE_MODE==='MAINTENANCE' && env.P22_STAGING_SYNTHETIC==='enabled' &&
  env.P22_STAGING_GOOGLE==='disabled' && env.P22_E0_TARGET_BINDING===target &&
  env.P22_MIGRATION_MODE==='off' && env.P22_BACKUP!=='enabled' &&
  env.P22_DRIVE_BOOTSTRAP!=='enabled' && !env.P22_DRIVE_ROTATION_PIN_CAP_SHA256 &&
  !['private-only','private-uri'].includes(env.P22_DRIVE_PROBE_MODE) &&
  env.P22_NATIVE_PROBE_MODE!=='diagnostic-window';
}

export function e0Operations({env,repository,clock=()=>Math.floor(Date.now()/1000)}) {
 function authorize(capability,sha,until) {
  const now=clock();
  if (!e0RuntimeAllowed(env) || !sha256.test(sha ?? '') ||
      !technicalWindowOpen(until,now)) {
   fail('E0_WINDOW_CLOSED',403);
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(capability ?? '') ||
      !timingSafeEqual(createHash('sha256').update(capability).digest(),Buffer.from(sha,'hex'))) {
   fail('E0_AUTH_REQUIRED',401);
  }
 }
 return {
  async inspect(capability) {
   authorize(capability,env.P22_E0_PREFLIGHT_SHA256,Number(env.P22_E0_PREFLIGHT_UNTIL));
   return repository.inspectE0();
  },
  async migrate(capability) {
   if (![upgrade,initialUpgrade].includes(env.P22_E0_PROFILE) || !sha256.test(env.P22_E0_APPROVED_COUNTS_SHA256 ?? '') ||
       env.P22_E0_PREFLIGHT_SHA256===env.P22_E0_UPGRADE_SHA256) fail('E0_WINDOW_CLOSED',403);
   authorize(capability,env.P22_E0_UPGRADE_SHA256,Number(env.P22_E0_UPGRADE_UNTIL));
   return repository.migrateE0(env.P22_E0_APPROVED_COUNTS_SHA256,{
    includeMissingAdmission:env.P22_E0_PROFILE===initialUpgrade,
   });
  },
 };
}
