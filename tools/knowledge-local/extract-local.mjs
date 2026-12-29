import {extract} from '../../public/js/knowledge/extract.mjs';
const chunks=[];
for await(const c of process.stdin)chunks.push(c);
const input=new File(chunks,['source',process.argv[2]].join('.'));
const {pages}=await extract(input);
process.stdout.write(JSON.stringify(pages));
