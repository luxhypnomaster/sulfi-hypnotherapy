import {crc32,deflateRawSync} from 'node:zlib';
import yauzl from 'yauzl';

export async function unpack(input) {
 const zip=await yauzl.fromBufferPromise(input);
 const entries=[];
 try {
  for await (const entry of zip.eachEntry()) {
   if (entry.fileName==='blobs/') continue;
   const chunks=[];
   for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
   entries.push({name:entry.fileName,data:Buffer.concat(chunks)});
  }
  return entries;
 } finally { zip.close(); }
}

export function syntheticZip(entries) {
 const local=[],central=[];
 let offset=0,centralSize=0;
 for (const {name,data,method=0,expanded=data.length,mode=0,crc=crc32(data)} of entries) {
  const file=Buffer.from(name),contents=method===8?deflateRawSync(data):data;
  const header=Buffer.alloc(30),directory=Buffer.alloc(46);
  header.writeUInt32LE(0x04034b50,0);
  header.writeUInt16LE(20,4);
  header.writeUInt16LE(0x800,6);
  header.writeUInt16LE(method,8);
  header.writeUInt32LE(crc,14);
  header.writeUInt32LE(contents.length,18);
  header.writeUInt32LE(expanded,22);
  header.writeUInt16LE(file.length,26);
  directory.writeUInt32LE(0x02014b50,0);
  directory.writeUInt16LE(0x314,4);
  header.copy(directory,6,4,28);
  directory.writeUInt32LE((mode*65536)>>>0,38);
  directory.writeUInt32LE(offset,42);
  local.push(header,file,contents);
  central.push(directory,file);
  offset+=header.length+file.length+contents.length;
  centralSize+=directory.length+file.length;
 }
 const end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(entries.length,8);
 end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(centralSize,12);
 end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,...central,end]);
}
