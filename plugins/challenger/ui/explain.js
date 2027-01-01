const fixed=(v,digits=2)=>Number(v.toFixed(digits))
const gcd=(a,b)=>b?gcd(b,a%b):a
export function explain(f,v,x){
 const seconds=n=>fixed(n/60,3)+' 秒'
 switch(f.id){
  case 'SpiderCooldown':return x.SpiderShot?'按住上键时生效':'上键技能已关闭'
  case 'GelChance':return !x.GelDrops?'命中掉落已关闭':!x.VolatileGelatin.length?'物品列表为空，暂不掉落':!v?'概率为 0，暂停掉落':!x.GelCooldown&&v===100?'每次有效命中都掉落，未设冷却':'每次符合条件的命中独立判定'
  case 'ArmorHealRange':return '约 '+fixed(v/16)+' 格，幽灵兜帽可治疗自己'
  case 'ArmorHealCooldownMs':return fixed(v/1000,3)+' 秒，三种治疗共享冷却'
  case 'TikiHealAmount':case 'SpectreHealAmount':
   return '考虑治疗上限后，单次最多 '+Math.min(x.ArmorHealCap,v)+' 点'
  case 'BeetleArmorEffect_3':
   return '受到 100 点伤害时，最多治疗队友 '+Math.min(x.ArmorHealCap,Math.max(0,Math.floor(100*v)-x.OtherPlayerHealAmount))+' 点'
  case 'FossilArmorEffect_Range':return '实际半径约 '+fixed(Math.sqrt(100*v),1)+' px（'+fixed(Math.sqrt(100*v)/16,1)+' 格）'
  case 'HivePack_Time1':return v>0?'每 4 帧检查一次，实际每 '+4*v/gcd(4,v)+' 帧判定投掷':''
  case 'RoyalGel_Timer':return !x.RoyalGel?"物品雨已关闭":!x.RoyalGel_rand?'掉落概率为 0':!x.RoyalGelList.length?'掉落列表为空':'平均每 '+seconds(v*100/x.RoyalGel_rand)+' 触发一次'
  case 'BeeArmorEffect_1':return v>x.BeeArmorEffectTime?'增益会中断约 '+seconds(v-x.BeeArmorEffectTime):'增益时长覆盖刷新间隔'
  case 'JungleArmorEffect_4':return v===x.JungleArmorEffect_3?'固定发射 ID '+v:v>x.JungleArmorEffect_3?'从 '+x.JungleArmorEffect_3+' 到 '+(v-1)+'，共 '+(v-x.JungleArmorEffect_3)+' 种':''
  case 'TwinStun':return !x.BossHitEffects?'命中附加减益已关闭':!v?'不附加眩晕，保留其他减益':''
  case 'RefillArrow':return '仅补充可消耗的弹药，弹药槽优先'
  case 'HallowedArmorEffect':case 'TikiArmorEffect_3':case 'SpookyArmorEffect_4':case 'ShroomiteArmorEffect_2':return '相当于原伤害的 '+fixed(100*v)+'%'
 }
 if(f.chance)return v<=1?'每次满足条件都触发':'每次检查 1/'+v+'，约 '+fixed(100/v,3)+'%'
 return ''
}
