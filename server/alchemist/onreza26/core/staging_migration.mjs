import {createHash, timingSafeEqual} from 'node:crypto';
import {fail} from './security.mjs';

// One operator invocation runs the fixed additive migration bundle.
export function migrationOperation({repository, sha256, until, clock, driveVault=false, packageAdmission=false, packageMedia=false,capsulesV2=false,adminV1=false}) {
 return async function apply(capability) {
  const now = clock();
  if (!/^[a-f0-9]{64}$/.test(sha256 ?? '') ||
      !Number.isSafeInteger(until) || until <= now || until > now + 1200) {
   fail('MIGRATION_WINDOW_CLOSED',403);
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(capability ?? '') ||
      !timingSafeEqual(createHash('sha256').update(capability).digest(),Buffer.from(sha256,'hex'))) {
   fail('MIGRATION_AUTH_REQUIRED',401);
  }
  await repository.migrate({driveVault,packageAdmission,packageMedia,...(capsulesV2?{capsulesV2}:{} ),...(adminV1?{adminV1}:{} )});
  return {status:'SCHEMA_MIGRATED',schema:'p22_stage26',migrations:['001','003',...(driveVault?['004']:[]),...(packageAdmission||packageMedia||capsulesV2?['005']:[]),...(packageMedia||capsulesV2?['006']:[]),...(capsulesV2?['007']:[]),...(adminV1?['008']:[])]};
 };
}
