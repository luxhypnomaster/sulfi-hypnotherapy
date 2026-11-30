import backup from '../../experimental/backup22.cjs';
import {digest,validateSnapshot} from '../core/contracts.mjs';
import {packageScope} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';

const archiveKind='p22-catalog-only-v1';

function assertCatalog(head,snapshot) {
 if (head?.scope!==packageScope || snapshot?.scope!==packageScope ||
     head.catalogRevision!==snapshot.catalogRevision ||
     head.snapshotHash!==digest(snapshot) || head.snapshotId!=='sha256-'+head.snapshotHash) {
  fail('CATALOG_ARCHIVE_INTEGRITY',422);
 }
 validateSnapshot(snapshot);
}

// Deliberately independent of Drive OAuth. This capture contains the public
// catalog metadata only; restoration of IAM, private files and jobs is separate.
export async function captureCatalogArchive(repository, claims, key, destination) {
 const actor=await repository.session(claims.sid);
 checkSession(actor,claims,repository.clock());
 if (!['OWNER','ADMIN'].includes(actor.role)) fail('CATALOG_ARCHIVE_DENIED',403);
 const head=await repository.readPublicCatalog(claims,{scope:packageScope});
 const snapshot=await repository.readPublicCatalog(claims,{scope:packageScope,snapshotId:head.snapshotId});
 assertCatalog(head,snapshot);
 const groups=Object.fromEntries(backup.groups.map(name=>[name,null]));
 groups.catalog={kind:archiveKind,head,snapshot};
 return backup.verifiedPrivateBackup(backup.pack(groups,[]),key,destination);
}

export function inspectCatalogArchive(bytes,key) {
 const archive=backup.decrypt(bytes,key);
 if (archive.files.length!==0 || archive.groups.catalog?.kind!==archiveKind ||
     backup.groups.some(name=>name!=='catalog' && archive.groups[name]!==null)) {
  fail('CATALOG_ARCHIVE_SCOPE',422);
 }
 const {head,snapshot}=archive.groups.catalog;
 assertCatalog(head,snapshot);
 return {head,snapshot,manifestHash:archive.manifestHash,scope:archiveKind};
}
