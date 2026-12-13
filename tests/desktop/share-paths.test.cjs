const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {sharedPaths}=require('../../desktop/share-paths.cjs');
const projectRoot=path.resolve('test-project');
const context={packaged:false,projectRoot};
test('development entry and QA arguments never become implicit shares',()=>{
 assert.deepEqual(sharedPaths(['--remote-debugging-port=0',projectRoot,'--qa-hidden','--port','0','--state-dir','fake','--user-data-dir','profile'],context),[]);
 assert.deepEqual(sharedPaths(['--share',projectRoot],context),[projectRoot]);
});
test('drag launch and explicit paths use the same identity and limit',()=>{
 const file=path.join(projectRoot,'demo test.txt');
 assert.deepEqual(sharedPaths(['--share',file,file,'--test-data'],context),[file]);
 assert.deepEqual(sharedPaths([projectRoot],{...context,packaged:true}),[projectRoot]);
 assert.equal(sharedPaths(Array.from({length:117},(_,n)=>n+'.txt'),context).length,100);
});
