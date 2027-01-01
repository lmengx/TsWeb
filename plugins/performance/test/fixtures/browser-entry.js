import { createApp, reactive } from 'vue';
import Performance from '../../ui/Performance.vue';
import '../../../../client/theme.css';
const state=reactive({serverId:'a',write:true});
const calls=[];
const host={state,canFeature:()=>state.write,api:async(url,options={})=>{
  calls.push(url);
  const response=await fetch(url,{method:options.method||'GET',headers:{'content-type':'application/json','x-server-id':state.serverId},...(options.json?{body:JSON.stringify(options.json)}:{}),signal:options.signal});
  const data=await response.json();if(!response.ok)throw new Error(data.error);return data;
}};
const app=createApp(Performance);app.provide(Symbol.for('tsweb.vue.host'),host);app.mount('#app');
window.qa={state,calls,unmount:()=>app.unmount()};
