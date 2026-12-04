import {generateVectors} from './vector_generator.mjs';
import {writeFileSync} from 'node:fs';
const v=generateVectors();
writeFileSync(process.argv[2],JSON.stringify(v,null,2)+'\n');
for(const [k,x] of Object.entries(v))console.log('S2_PUBLIC_VECTOR='+JSON.stringify({k,x}));
