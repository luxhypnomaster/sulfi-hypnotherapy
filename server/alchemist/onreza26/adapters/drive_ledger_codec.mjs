import {createHash} from 'node:crypto';
import archive from '../../experimental/backup22.cjs';
export function createLedgerCodec(key) {
 if(!Buffer.isBuffer(key)||key.length!==32)throw Object.assign(new Error('LEDGER_KEY_REQUIRED'),{code:'LEDGER_KEY_REQUIRED'});
 return {
  hash:bytes=>createHash('sha256').update(bytes).digest('hex'),
  seal:node=>archive.encrypt(archive.pack({...Object.fromEntries(archive.groups.map(k=>[k,null])),config:node},[]),key),
  open:bytes=>archive.decrypt(Buffer.from(bytes),key).groups.config,
 };
}
