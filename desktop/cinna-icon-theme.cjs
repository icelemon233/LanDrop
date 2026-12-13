'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Preserve the artwork drawn for tray sizes. Use the larger frames only in the window.
function loadVariants(nativeImage, filename) {
 const bytes = fs.readFileSync(filename);
 const tray = nativeImage.createEmpty();
 const count = bytes.readUInt16LE(4);
 let large;
 if(count!==10 || bytes.readUInt32LE(0)!==65536) throw new Error('Invalid application icon set');
 for(let i=0;i<count;i++){
   const entry=6+16*i;
   const size=bytes[entry]||256, offset=bytes.readUInt32LE(entry+12), end=offset+bytes.readUInt32LE(entry+8);
   if(offset<6+count*16||end>bytes.length||end<=offset)throw new Error('Invalid app image');
   const buffer=bytes.subarray(offset,end);
   if(size<=48)tray.addRepresentation({scaleFactor:size/16,buffer});
   if(size===256)large=nativeImage.createFromBuffer(buffer);
 }
 if(!large||large.isEmpty()||tray.isEmpty())throw Error('Missing application image');
 return {tray,large};
}
function bindAppearance(win,getTray,theme,nativeImage,filename) {
 const light=loadVariants(nativeImage,filename);
 const dark=loadVariants(nativeImage,path.join(__dirname,'app-dark.ico'));
 const apply=()=>{
   if(win.isDestroyed())return;
   const current=theme.shouldUseDarkColors?dark:light;
   const tray=getTray();
   win.setIcon(current.large);
   if(tray&&!tray.isDestroyed())tray.setImage(current.tray);
 };
 apply();
 theme.on('updated',apply);
 win.once('closed',()=>theme.removeListener('updated',apply));
}
module.exports={loadVariants,bindAppearance};
