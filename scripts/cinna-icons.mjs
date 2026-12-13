// The product can build offline from a reviewed icon set. The private library is only
// needed when a designer imports a different edition into the source tree.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const product = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const app = product.build?.productName ?? product.productName;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const sizes = [16,20,24,32,40,48,64,96,128,256];
const metadata = path.join(root, 'scripts/icon-set.json');
const bindings = {
  FanController: {
    original: {'app.ico':'assets/app.ico','512.png':'docs/brand/cinna-app-icon.png'},
    views: {'src/assets/app-icon.png':'512.png','src/assets/tray.png':'32.png'}
  },
  DiskManager: {
    original: {'app.ico':'assets/icon.ico','1024.png':'assets/icon-master.png','512.png':'assets/icon.png'},
    views: {'assets/tray.png':'32.png','public/icon.png':'512.png','public/title.png':'32.png'}
  },
  NetworkToolbox: {
    original: {'app.ico':'assets/icon.ico','1024.png':'assets/icon-master.png','512.png':'assets/icon-readme.png'},
    views: {'assets/tray.png':'32.png','assets/icon.png':'256.png'}
  },
  LanDrop: {
    original: {'app.ico':'resources/app.ico','1024.png':'resources/icon-master.png','180.png':'src/assets/apple-touch-icon.png','512.png':'docs/assets/icon.png'},
    views: {'desktop/tray.png':'32.png','src/assets/cinna-icon.png':'256.png','src/assets/favicon-16.png':'16.png','src/assets/favicon-32.png':'32.png','src/assets/favicon-48.png':'48.png'}
  }
};
function decodeIco(buffer){
 if(buffer.readUInt32LE(0)!==65536||buffer.readUInt16LE(4)!==sizes.length) throw new Error('Incomplete ICO directory');
 let next=6+16*sizes.length;
 const frames=new Map();
 for (const [i,size] of sizes.entries()){
  const p=6+16*i,n=buffer.readUInt32LE(p+8),offset=buffer.readUInt32LE(p+12);
  if(offset!==next||n<33||offset+n>buffer.length|| (buffer[p]||256)!==size||(buffer[p+1]||256)!==size||buffer.readUInt16LE(p+6)!==32)
    throw new Error('Unexpected ICO frame');
  frames.set(size+'.png',buffer.subarray(offset,offset+n));
  next+=n;
 }
 if(next!==buffer.length)throw new Error('Unexpected ICO trailer');
 return frames;
}
const darkOutputs={
  FanController:{'src/assets/tray-dark.png':'32.png','src/assets/app-icon-dark.png':'256.png'},
  DiskManager:{'public/title-dark.png':'32.png','public/icon-dark.png':'256.png'},
  NetworkToolbox:{'assets/tray-dark.png':'32.png','assets/icon-dark.png':'256.png'},
  LanDrop:{'src/assets/cinna-icon-dark.png':'256.png','src/assets/favicon-dark-16.png':'16.png','src/assets/favicon-dark-32.png':'32.png','src/assets/favicon-dark-48.png':'48.png','desktop/tray-dark.png':'32.png'}
};
export function prepareIcons(importDirectory,darkDirectory) {
 const spec=bindings[app];
 if(!spec)throw new Error('Unknown Cinna product');
 const meta=JSON.parse(fs.readFileSync(importDirectory?path.join(importDirectory,'identity.json'):metadata,'utf8'));
 if (meta.app!==app||!/^\d+\.\d+\.\d+$/.test(meta.version)||!/^0[1-8]$/.test(meta.edition)) throw new Error('Wrong Cinna product or identity version');
 const inputs=new Map();
 for(const [name,dest] of Object.entries(spec.original)){
   inputs.set(name,fs.readFileSync(importDirectory?path.join(importDirectory,name):path.join(root,dest)));
 }
 for(const [key,data] of decodeIco(inputs.get('app.ico')))inputs.set(key,data);
 const hashes={};
 for(const [key,bytes] of inputs){
   if(bytes.length>12*1024*1024||digest(bytes)!==meta.files?.[key])throw new Error('Unexpected asset digest '+key);
   if(key.endsWith('.png')){
    const size=Number.parseInt(key,10);
    if(bytes.readUInt32BE(0)!==0x89504e47||bytes.readUInt32BE(16)!==size||bytes.readUInt32BE(20)!==size)throw new Error('Wrong PNG size '+key);
   }
   hashes[key]=digest(bytes);
 }
 const out={app,version:meta.version,edition:meta.edition,files:hashes};
 const darkness=importDirectory?JSON.parse(fs.readFileSync(path.join(darkDirectory,'identity.json'),'utf8')):meta.dark;
 if(meta.edition!=='05'||darkness?.edition!=='08'||darkness.app!==app||darkness.version!==meta.version)throw new Error('Expected the matching 05 and 08 icon pair');
 const nightPath='desktop/app-dark.ico';
 const night=fs.readFileSync(importDirectory?path.join(darkDirectory,'app.ico'):path.join(root,nightPath));
 const variations=new Map([['app.ico',night],...decodeIco(night)]);
 const darkHashes={};
 for (const [k,b] of variations){
  if(digest(b)!==darkness.files[k])throw Error('Dark appearance mismatch '+k);
  if(k.endsWith('.png')&&(b.readUInt32BE(0)!==0x89504e47||b.readUInt32BE(16)!==Number.parseInt(k,10)||b.readUInt32BE(20)!==Number.parseInt(k,10)))throw Error('Unexpected alternate PNG');
  inputs.set('dark-'+k,b);darkHashes[k]=digest(b);
 }
 out.dark={app,version:meta.version,edition:darkness.edition,files:darkHashes};
 const pending=importDirectory?Object.entries(spec.original).map(([key,dest])=>[dest,key]):[];
 pending.push(...Object.entries(spec.views));
 if(importDirectory)pending.push([nightPath,'dark-app.ico']);
 for(const [dest,key]of Object.entries(darkOutputs[app]))pending.push([dest,'dark-'+key]);
 // Validate all source bytes before writing any output. All destinations come from this script.
 for(const [dest,name] of pending) {
   const target=path.join(root,dest);
   const bytes=inputs.get(name);
   if(!bytes)throw new Error('Incomplete image collection');
   if(fs.existsSync(target)&&fs.readFileSync(target).equals(bytes))continue;
   fs.mkdirSync(path.dirname(target),{recursive:true});
   const part=target+'.'+process.pid+'.tmp';
   fs.writeFileSync(part,bytes,{flag:'wx'});fs.renameSync(part,target);
 }
 if(importDirectory)fs.writeFileSync(metadata,JSON.stringify(out,null,2)+'\n');
 return {info:out,bytes:inputs};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const flag=process.argv[2];
 if(flag!==undefined&&(flag!=='--from'||!process.argv[3]||!process.argv[4]))throw Error('Expected --from <light-dir> <dark-dir>');
 const {info}=flag?prepareIcons(path.resolve(process.argv[3]),path.resolve(process.argv[4])):prepareIcons();
 console.log('Verified',info.app,info.version,'edition',info.edition,info.dark.edition);
}
