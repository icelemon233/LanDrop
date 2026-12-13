import test from 'node:test';
import assert from 'node:assert/strict';
import {filterFiles,renderFiles} from '../../landrop/web/assets/features/files.js';

const files=['应用.APK','测试.aab','文档.txt'].map((name,i)=>({
  name,id:String(i),extension:name.slice(name.lastIndexOf('.')),source:'测试',size:8,modified:123
}));
test('installer and text filters count exactly the visible files',()=>{
  const target={};
  assert.deepEqual(filterFiles(files,'','apk'),files.slice(0,2));
  assert.equal(renderFiles(target,files,{admin:false,received:false,query:'  应用  ',filter:'apk'}),1);
  assert.match(target.innerHTML,/应用.APK/);
  assert.doesNotMatch(target.innerHTML,/测试.aab/);
  assert.equal(renderFiles(target,files,{admin:true,received:false,query:'nothing',filter:'all'}),0);
  assert.match(target.innerHTML,/clear-filter/);
});
test('empty views do not add a redundant folder dialog trigger',()=>{
  const target={};
  renderFiles(target,[],{admin:true,received:false,query:'',filter:'all'});
  assert.doesNotMatch(target.innerHTML,/add-folder/);
  assert.match(target.innerHTML,/还没有添加文件/);
});
