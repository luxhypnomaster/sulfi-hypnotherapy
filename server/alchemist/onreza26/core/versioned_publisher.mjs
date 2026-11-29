import {fail} from './security.mjs';

// Called once in an active workload. No polling, and a failed write leaves durable intent.
export async function projectLatestPublicHead({repository, projection}) {
 const candidate = await repository.pendingPublicHead();
 if (!candidate) return {deliveredRevision: null};
 if (candidate.version !== candidate.head?.catalogRevision ||
     candidate.head.scope !== 'client:public') {
  fail('HEAD_INTEGRITY_FAILURE');
 }
 // The projection verifies the exact immutable bytes before returning.
 await projection.write(candidate.head);
 await repository.acknowledgePublicHead(candidate.version);
 return {deliveredRevision: candidate.version};
}
