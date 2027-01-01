// Launched with inherited console handles. Do not read stdin while TShock owns it.
import fs from 'node:fs';
import {spawn} from 'node:child_process';
const file=process.argv[2], plan=JSON.parse(fs.readFileSync(file,'utf8'));
const pidFile=file+'.helper.pid';fs.writeFileSync(pidFile,String(process.pid),{mode:0o600});
process.on('exit',()=>{try{fs.unlinkSync(pidFile);}catch{}});
const alive=()=>{try{process.kill(plan.pid,0);return true;}catch{return false;}};
const started=Date.now();
const timer=setInterval(()=>{
  if(alive()) {if(Date.now()-started>180000) {clearInterval(timer);console.error('[TSWebInstaller] Restart cancelled: old game process did not exit.');}return;}
  clearInterval(timer);
  if (plan.commitFile && !fs.existsSync(plan.commitFile)) {
    console.error('[TSWebInstaller] Update cancelled before the world was saved.');
    return;
  }
  const child=spawn(plan.executable,plan.arguments,{cwd:plan.directory,stdio:'inherit',windowsHide:false,env:process.env});
  child.on('error',e=>{console.error('[TSWebInstaller] Restart failed: '+e.message);process.exitCode=1;});
  child.on('exit',code=>process.exit(code??1));
},250);
