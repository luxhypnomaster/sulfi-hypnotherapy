import {createHash, timingSafeEqual} from 'node:crypto';
import {schemaProfile} from './schema_profile.mjs';
import {fail} from './security.mjs';
import {technicalWindowOpen} from './technical_window.mjs';

// One operator invocation runs the fixed additive migration bundle.
export function migrationOperation({repository, sha256, until, clock, driveVault=false, packageAdmission=false, packageMedia=false,capsulesV2=false,adminV1=false}) {
 return async function apply(capability) {
  const now = clock();
  if (!/^[a-f0-9]{64}$/.test(sha256 ?? '') ||
      !technicalWindowOpen(until,now)) {
   fail('MIGRATION_WINDOW_CLOSED',403);
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(capability ?? '') ||
      !timingSafeEqual(createHash('sha256').update(capability).digest(),Buffer.from(sha256,'hex'))) {
   fail('MIGRATION_AUTH_REQUIRED',401);
  }
  await repository.migrate({driveVault,packageAdmission,packageMedia,...(capsulesV2?{capsulesV2}:{} ),...(adminV1?{adminV1}:{} )});
  const migrations=schemaProfile({driveVault,packageAdmission,packageMedia,capsulesV2,adminV1}).map(({id})=>id);
  return {status:'SCHEMA_MIGRATED',schema:'p22_stage26',migrations};
 };
}
