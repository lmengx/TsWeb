export function sample(sequence = 1, time = Date.now()) {
  return { sequence,time,windowSeconds:1,state:'running',tps:60,
    update:{count:60,p50:2,p95:7,p99:12,max:18,overBudget:1,excessMs:1.3},interval:{p95:16.7},
    cpuOneCorePercent:28,cpuMachinePercent:3.5,workingSet:512*1048576,managedBytes:128*1048576,allocationBytesPerSecond:1048576,
    gcCollections:[1,0,0],gcPauseMs:1,threadPoolQueue:0,mainThreadAgeMs:2,worldSnapshotAgeMs:200,collectorMs:.2,
    world:{online:2,npcs:140,projectiles:35,items:55,world:'world'},
    network:{inBytes:4096,outBytes:16384,inPackets:40,outPackets:100},
    players:[{id:1,name:'测试玩家',inBytes:4096,outBytes:16384,inPackets:40,outPackets:100}],
    packets:[{id:13,name:'PlayerUpdate',inBytes:4096,outBytes:8192,inPackets:40,outPackets:50}],
    connections:[{id:1,name:'测试玩家',source:'windows-tcp-info-v0',rttMs:38,rttVariationMs:null,retransmittedBytes:0}],stages:[],
  };
}
export function status() {
  return { schema:1,session:'fixture',latest:sample(),sampleAgeMs:0,updateTimingAvailable:true,
    options:{beforeSeconds:30,afterSeconds:30,autoCooldownSeconds:60},totalInBytes:4096,totalOutBytes:16384,capabilities:['Main.Update','WorldFile.InternalSaveWorld'],
    profile:{active:false,until:0,rows:[],exceptions:0},transport:{backendRoundTripMs:8,source:'cordis-game-rest'} };
}
export function incident() {
  return {id:'a'.repeat(32),label:'更新耗时异常',startedAt:Date.now()-30000,endAt:Date.now(),complete:true,trigger:'automatic',
    samples:[sample(1,Date.now()-2000),sample(2,Date.now()-1000)],markers:[{time:Date.now()-1000,text:'开始备份'}],findings:['窗口内发生长更新，尚未确认原因。']};
}
export function report() {
  return {format:'tsweb-performance-report',schema:2,exportedAt:Date.now(),session:'fixture',
    range:{requestedSeconds:300,frameCount:1,sampleCount:1,framesTruncated:false},
    environment:{pluginVersion:'1.1.0',logicalProcessors:8},
    samples:[sample()],rawFrames:[{sequence:1,startedAt:Date.now()-4,finishedAt:Date.now(),updateMs:4,intervalMs:null,outsidePreviousUpdateMs:null}],
    profiles:[],markers:[],warnings:['请求时间范围内没有短时分析'],definitions:{}};
}
