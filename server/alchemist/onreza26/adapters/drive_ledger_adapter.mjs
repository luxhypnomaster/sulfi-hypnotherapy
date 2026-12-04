import {randomUUID} from 'node:crypto';
import {createLedgerKernel} from './drive_ledger_kernel.mjs';
import {createLedgerCodec} from './drive_ledger_codec.mjs';

// Candidate only: no runtime binding. Every mutation gets a distinct writer
// invocation; BackupService keeps the durable logical command/requestId itself.
// No proof provider is exposed through application/user commands.
export function createDriveLedgerAdapter({key,scope,genesis,objects,checkpoint,verifyRecovery,maxSnapshotBytes,maxStageBytes}) {
 if(!Buffer.isBuffer(key)||key.length!==32)throw Object.assign(new Error('LEDGER_KEY_REQUIRED'),{code:'LEDGER_KEY_REQUIRED'});
 const retainedKey=Buffer.from(key);
 const core=createLedgerKernel({scope,genesis,objects,checkpoint,verifyRecovery,codec:createLedgerCodec(retainedKey),maxSnapshotBytes,maxStageBytes});
 return {key:retainedKey,run:action=>core.run(action,{operationId:randomUUID()}),readOnly:action=>core.readOnly(action)};
}
// Recovery operator entry is deliberately not exposed by the BackupService
// adapter. Use a separate authenticated recovery runner with verified ports.
