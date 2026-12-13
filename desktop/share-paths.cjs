'use strict';
const path = require('node:path');

function sharedPaths(argv, { packaged, projectRoot }) {
  const result = [];
  const options = new Set(['--state-dir','--port','--restore-window','--self-test','--user-data-dir']);
  const project = path.resolve(projectRoot).toLowerCase();
  for(let index=0;index<argv.length;index++) {
    const value=argv[index];
    if(options.has(value)){index++;continue;}
    const explicit=value==='--share';
    if(!explicit&&value.startsWith('--'))continue;
    const arg=explicit?argv[++index]:value;
    if(!arg||arg.startsWith('--'))continue;
    const candidate=path.resolve(arg);
    // During development Electron can put its application entry after its runtime flags.
    if(!packaged&&!explicit&&candidate.toLowerCase()===project)continue;
    if(!result.some(p=>p.toLowerCase()===candidate.toLowerCase()))result.push(candidate);
    if(result.length>=100)break;
  }
  return result;
}
module.exports={sharedPaths};
