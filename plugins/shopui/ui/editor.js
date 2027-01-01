import { randomId } from '../../../client/core/ids.js';
export function mountEditor(app, D, initial, saveConfig, storageKey) {
  const abort = new AbortController();
  const on = (target,type,fn) => target.addEventListener(type,fn,{signal:abort.signal});
  let saving = false;
  'use strict';
  const clone = value => JSON.parse(JSON.stringify(value));
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const svgPaths = { grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z", box: "M3 7l9-4 9 4v11l-9 4-9-4V7zm0 0 9 4 9-4M12 11v11", undo: "M4 10h10a6 6 0 1 1 0 12M4 10l5-5M4 10l5 5", search: "M21 21l-4.5-4.5M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0", close: "M6 6l12 12M18 6 6 18", plus: "M12 5v14M5 12h14", trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7", copy: "M9 9h12v12H9zM5 15H3V3h12v2" };
  Object.assign(svgPaths, {
    expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
    shrink: "M10 4v6H4m10-6v6h6m-6 10v-6h6M4 14h6v6",
    multi: "M9 5H5v14h14v-5m-10-3 4 4L21 5",
    shop: "M4 11v9a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-9M4 3h16l2 5a3.33 3.33 0 0 1-6.66 0 3.34 3.34 0 0 1-6.68 0A3.33 3.33 0 0 1 2 8zM10 21v-6h4v6",
    sliders: "M4 7h5m4 0h7M4 17h9m4 0h3M9 5v4h4V5zM13 15v4h4v-4z",
    layers: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
    save: "M5 3h11l5 5v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2ZM8 3v6h7V3M7 21v-7h10v7",
    settings: "m15 5 4 4m-15 11 5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
    time: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
    swap: "M3 8h17l-4-4m5 12H4l4 4"
  });
  const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${svgPaths[name] || svgPaths.box}"/></svg>`;
  const image = (id, name = '') => `<img src="/plugins/data-items/client/img/img/Item_${Number(id)}.png" alt="${escape(name)}" class="item-icon" draggable="false">`;
  const id = () => randomId();
  const types = [['always','始终上架'],['hardmode','肉山后上架'],['boss','击败指定 Boss'],['kill','击杀指定 NPC'],['never','暂不上架']];
  const shopTypes = [['always','始终显示'],['prehardmode','肉山前'],['hardmode','肉山后'],['beforeBoss','击败指定 Boss 前'],['boss','击败指定 Boss 后'],['kill','击杀指定 NPC 后'],['never','始终隐藏']];
  const state = { largeGrid:false, multi:false, pane:'shops', mode:'none', selected:null, checked:new Set(), copy:null, modal:null, history:[], time:'', baseline:'', toast:'', lastShop:initial.config.shops[0]?.key };
  const storeKey = () => storageKey;
  function load() {
    try { const draft = JSON.parse(sessionStorage.getItem(`${storeKey()}-draft`));
      if (draft?.revision === initial.revision && draft?.config?.shops?.length) { state.baseline=JSON.stringify(initial.config); return draft.config; }
    } catch {}
    return clone(initial.config);
  }
  let config=load();
  for (const shop of config.shops) shop.visibilityCondition ??= {type:'always'};
  state.baseline ||= JSON.stringify(config);
  const dirty = () => JSON.stringify(config)!==state.baseline;
  function persistDraft() {
    try {
      if(dirty())sessionStorage.setItem(`${storeKey()}-draft`,JSON.stringify({config,baseline:state.baseline,time:state.time,revision:initial.revision}));
      else sessionStorage.removeItem(`${storeKey()}-draft`);
    } catch { /* Storage failure must not block navigation or real server saves. */ }
  }
  const shopOf = key => config.shops.find(shop=>shop.key===key);
  const all = () => config.shops.flatMap(shop=>shop.items);
  const selected = () => all().find(item=>item.key===state.selected);
  const controlAt = slot => config.controls.find(c=>c.slot===slot);
  const labelOf = itemId => D.catalog.find(i=>i.itemId===Number(itemId))?.name || `物品 ${itemId}`;
  const maxPrice = 2147483647;
  const coins = [
    {unit:'铂',factor:1000000,style:'platinum'},
    {unit:'金',factor:10000,style:'gold'},
    {unit:'银',factor:100,style:'silver'},
    {unit:'铜',factor:1,style:'copper'},
  ];
  const coinAmount = (price, factor) => {
    const count=Math.floor(price/factor);
    return factor===coins[0].factor ? count : count%100;
  };
  const money = price => coins.map(({unit,factor})=>{
    const amount=coinAmount(price,factor);
    return amount ? `${amount}${unit}` : '';
  }).filter(Boolean).join(' ') || '免费';
  const conditionLabel = c => c.type==='always'?'始终上架':c.type==='never'?'暂不上架':c.type==='hardmode'?'肉山后上架':c.type==='boss'?`击败 ${D.bosses.find(b=>b[0]===c.flag)?.[1]||'指定 Boss'}`:`击杀 NPC ${(c.npcIds||[]).join('、')}`;
  const firstItem=config.shops[0]?.items.slice().sort((a,b)=>a.slot-b.slot)[0];
  if(firstItem){state.mode='single';state.selected=firstItem.key;}
  const checkpoint = () => {state.history.push(clone(config));if(state.history.length>30)state.history.shift();};
  function mark() {persistDraft();app.querySelectorAll('[data-save-state]').forEach(e=>{e.textContent=dirty()?'未保存':state.time?`已保存 ${state.time}`:'已同步';e.classList.toggle('unsaved',dirty());});const undo=app.querySelector('[data-action="undo"]');if(undo)undo.disabled=!state.history.length;}
  function mutate(fn) {checkpoint();fn();render();}
  function notify(text) {
    app.querySelector('.toast')?.remove();
    const el=document.createElement('div');el.className='toast';el.setAttribute('role','status');el.textContent=text;app.append(el);
    clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>el.remove(),3000);
  }
  const optionList = (list, value) => list.map(([v,n])=>`<option value="${escape(v)}" ${v===value?'selected':''}>${escape(n)}</option>`).join('');
  const summonTypes = [['always','随时召唤'],['hardmode','肉山后'],['boss','击败 Boss 后'],['kill','击杀 NPC 后'],['never','禁止召唤']];
  function conditionFor(element, scope) {
    if(scope==='shop') return shopOf(element.closest('[data-card-shop]').dataset.cardShop).visibilityCondition;
    return scope==='summon' ? config.unlockCondition : selected().condition;
  }
  function conditionInputs(condition, scope, placeholder=false) {
    return `<select aria-label="${scope==='shop'?'商店显示时期':scope==='summon'?'召唤限制':'商品解锁条件'}" data-condition-scope="${scope}">${placeholder?'<option value="">不修改</option>':''}${optionList(scope==='shop'?shopTypes:scope==='summon'?summonTypes:types,condition.type)}</select>${['boss','beforeBoss'].includes(condition.type)?`<select aria-label="指定 Boss" data-boss-scope="${scope}">${optionList(D.bosses,condition.flag)}</select>`:condition.type==='kill'?`<input aria-label="NPC ID" data-npcs-scope="${scope}" value="${escape((condition.npcIds||[]).join(','))}" placeholder="NPC ID，如 13,14,15">`:''}`;
  }
  function shell() {
    return `<div class="page" data-pane="${state.pane}">
      <section class="overview panel">
        <div class="title-line"><span class="brand-mark">${icon("shop")}</span><h1>虚拟商店</h1></div>
        <div class="overview-settings">
          <div class="setting-group"><span>召唤物</span>
            <button class="summon-item" data-action="choose-summon" title="更换召唤物">${image(config.summonItemId)}${escape(labelOf(config.summonItemId))}${icon("swap")}</button>
          </div>
          <div class="setting-group"><span>召唤限制</span>${conditionInputs(config.unlockCondition, "summon")}</div>
        </div>
        <div class="overview-actions">
          <label class="toggle"><input type="checkbox" role="switch" aria-label="启用虚拟商店" data-enabled ${config.enabled ? "checked" : ""}><span>${config.enabled ? "已启用" : "已停用"}</span></label>
          <span class="save-state" data-save-state aria-live="polite"></span>
          <button class="icon-button" data-action="undo" title="撤销上一步" aria-label="撤销上一步">${icon("undo")}</button>
          <button class="primary" data-action="save" ${saving ? "disabled" : ""}>${icon("save")}${saving ? "保存中…" : "保存配置"}</button>
        </div>
      </section>
      <nav class="pane-tabs" aria-label="商店编辑区">${[["controls", "分类"], ["shops", "商店"], ["details", state.mode === "batch" ? "批量编辑" : "商品详情"]].map(([pane, label]) => `<button type="button" data-pane-link="${pane}" aria-pressed="${state.pane === pane}">${label}</button>`).join("")}</nav>
      <div class="shop-workspace persistent-panels">
        ${controlsPanel()}
        <section class="shops-panel panel">
          <header class="section-head">
            <div class="row">${icon("layers")}<h2>商店内容</h2><span class="count">${config.shops.length}</span></div>
            <div class="row">
              ${state.copy ? `<button class="quiet" data-pane-link="details">复制到 ${state.copy.targets.size} 件</button>` : `<button class="text-button multi" data-action="toggle-multi" aria-pressed="${state.multi || !!state.checked.size}">${icon("multi")}${state.checked.size ? "取消 · " + state.checked.size : state.multi ? "取消" : "多选"}</button>`}
              <button class="quiet" data-action="add-shop">${icon("plus")}添加商店</button>
            </div>
          </header>
          <div class="shop-stack ${state.copy || state.multi || state.checked.size ? "checking" : ""}">${config.shops.map(shopCard).join("")}</div>
        </section>
        ${inspector()}
      </div>
    </div><div data-modal-root></div>`;
  }
  function controlMappings() {
    return config.controls.slice().sort((a, b) => a.slot - b.slot).map((control) => {
      const shop = shopOf(control.target), label = control.name || shop?.name || labelOf(control.itemId);
      return `<div class="mapping-row">
        <button class="mapping" data-goto-shop="${control.target}" title="定位到${escape(shop?.name)}">
          <span class="mapping-icon">${image(control.itemId)}</span>
          <span class="grow"><strong>${escape(label)}</strong><small>${shop?.name && label !== shop.name ? escape(shop.name) + " · " : ""}${(shop?.items.length) || 0} 件商品</small></span>
          <span class="tag" title="分类格位">${String(control.slot + 1).padStart(2, "0")}</span>
        </button>
        <button class="icon-button mapping-edit" data-edit-control="${control.key}" aria-label="编辑${escape(label)}分类控件" title="编辑分类">${icon("settings")}</button>
      </div>`;
    });
  }
  function controlsPanel() {
    const mappings = controlMappings();
    return `<div role="complementary" class="controls-panel panel">
      <header class="section-head"><div class="row">${icon("grid")}<h2>分类控件</h2><span class="count">${mappings.length}</span></div></header>
      <div class="controls-body">
        <div class="control-mappings">${mappings.join("")}</div>
        <div class="layout-label"><h3>分类格位</h3><button class="text-button" data-action="zoom-grid" aria-pressed="${state.largeGrid}">${icon(state.largeGrid ? "shrink" : "expand")}${state.largeGrid ? "缩小" : "放大"}</button></div>
        <div class="slot-grid controls-grid ${state.largeGrid ? "large" : ""}" aria-label="分类控件 40 格布局">${Array.from({ length: 40 }, (_, slot) => slotCell(null, slot)).join("")}</div>
      </div>
    </div>`;
  }
  function slotCell(shop, slot) {
    const c=controlAt(slot),item=shop?.items.find(i=>i.slot===slot);
    const isChecked=item&&(state.copy?state.copy.targets.has(item.key):state.checked.has(item.key));
    const isCurrent=item?.key===state.selected;
    const label=c?`${labelOf(c.itemId)}，跳转到${shopOf(c.target)?.name}，第 ${slot+1} 格`:item?`${item.name}，${money(item.price)}，第 ${slot+1} 格`:`第 ${slot+1} 格，添加${shop?'商品':'控件'}`;
    return `<div class="slot-wrap ${c?'is-control':''} ${item?'has-item':''} ${isCurrent?'current':''} ${isChecked?'marked':''}" data-drop-slot="${slot}" data-shop="${shop?.key||'controls'}"><button class="slot" data-slot="${slot}" data-shop="${shop?.key||'controls'}" draggable="${Boolean(c||item)}" title="${escape(item?label+'，'+conditionLabel(item.condition):label)}" aria-label="${escape(label)}"><span class="slot-number">${String(slot+1).padStart(2,'0')}</span>${c?image(c.itemId):item?image(item.itemId):'<span class="slot-plus" aria-hidden="true">+</span>'}</button>${item?`<label class="slot-check"><input type="checkbox" aria-label="${state.copy?'复制到':'选择'}${escape(item.name)}" data-check="${item.key}" ${isChecked?'checked':''}></label>`:''}</div>`;
  }
  function shopCard(shop) {
    return `<article class="shop-card" data-card-shop="${shop.key}">
      <header class="shop-head">
        <span class="shop-seq">${String(config.shops.indexOf(shop) + 1).padStart(2, "0")}</span>
        <input class="shop-name" aria-label="${escape(shop.name)}名称" data-shop-name="${shop.key}" value="${escape(shop.name)}" maxlength="40" title="编辑商店名称">
        <span class="capacity">${shop.items.length} / ${40 - config.controls.length}</span>
        <button class="icon-button" data-add-to="${shop.key}" aria-label="向${escape(shop.name)}添加商品" title="添加商品">${icon("plus")}</button>
        <button class="icon-button delete-button" data-delete-shop="${shop.key}" aria-label="删除${escape(shop.name)}" title="删除商店">${icon("trash")}</button>
      </header>
      <div class="shop-visibility" role="group" aria-label="${escape(shop.name)}显示时期">
        ${icon("time")}<span>显示时期</span>${conditionInputs(shop.visibilityCondition, "shop")}
      </div>
      <div class="slot-grid" aria-label="${escape(shop.name)} 40 格布局">${Array.from({ length: 40 }, (_, slot) => slotCell(shop, slot)).join("")}</div>
    </article>`;
  }
  function priceFields(price='',scope='item') {
    const fields=coins.map(({unit,factor,style},index)=>{
      const max=index===0 ? Math.floor(maxPrice/factor) : 99;
      const amount=price==='' ? '' : coinAmount(price,factor);
      return `<label><input type="number" aria-label="${scope==='batch'?'批量':''}价格${unit}币" data-price-scope="${scope}" data-factor="${factor}" min="0" max="${max}" value="${amount}" placeholder="—"><span class="coin-${style}">${unit}</span></label>`;
    });
    return `<div class="price-fields">${fields.join('')}</div>`;
  }
  function inspector() {
    const opened=state.mode!=='none';
    let content='',heading='商品详情';
    if(!opened)content=`<div class="editor-empty">${icon('box')}<h3>选择商品</h3><p>${state.multi?'勾选商品后批量编辑':'点击编辑，勾选可批量修改'}</p></div>`;
    if(state.mode==='single') {
      const item=selected();if(!item){state.mode='none';return inspector();}
      const shop=config.shops.find(s=>s.items.includes(item));
      content = `<div class="selected-product"><span class="selected-icon">${image(item.itemId)}</span><div class="grow"><h3>${escape(item.name)}</h3><p>物品 ID · ${item.itemId}</p></div><button class="quiet" data-action="replace-item">更换</button></div><div class="editor-body"><div class="field"><div class="row between"><label>价格</label><span data-price-summary>${money(item.price)}</span></div>${priceFields(item.price)}</div><label class="field"><span>数量</span><input type="number" data-stack required min="1" max="9999" value="${item.stack}"></label><div class="field"><label>解锁条件</label><div class="condition-fields">${conditionInputs(item.condition, "item")}</div></div><div class="field"><label>商店与格位</label><div class="placement"><select aria-label="移动到商店" data-move-shop>${config.shops.map((entry) => `<option value="${entry.key}" ${entry.key === shop.key ? "selected" : ""}>${escape(entry.name)}</option>`).join("")}</select><select aria-label="移动到格子" data-move-slot>${Array.from({ length: 40 }, (entry, value) => value).filter((entry) => !controlAt(entry)).map((entry) => `<option value="${entry}" ${item.slot === entry ? "selected" : ""}>${entry + 1}</option>`).join("")}</select></div></div><section class="copy-section"><div class="row between"><h3>复制参数</h3>${state.copy ? '<button class="text-button" data-action="cancel-copy">取消</button>' : `<button class="quiet" data-action="start-copy">${icon("copy")}选择目标</button>`}</div>${state.copy ? `<div class="copy-fields">${[["price", "价格"], ["stack", "数量"], ["condition", "解锁条件"]].map(([entry, value]) => `<label><input type="checkbox" data-copy-field="${entry}" ${state.copy.fields.has(entry) ? "checked" : ""}>${value}</label>`).join("")}</div><p class="field-note">在商品格勾选目标，已选 ${state.copy.targets.size} 件。</p><button class="primary full-width" data-action="apply-copy" ${state.copy.targets.size ? "" : "disabled"}>应用到目标（${state.copy.targets.size}）</button>` : ""}</section><div class="editor-actions"><button class="danger quiet" data-action="remove-item">移除商品</button><button class="primary" data-action="finish">完成</button></div></div>`;
    }
    if(state.mode==='batch') {
      heading='批量编辑';
      content=`<div class="batch-intro"><b>已选 ${state.checked.size} 件商品</b><p>留空的字段保持原值。</p></div><form id="batch-form" class="editor-body"><div class="field"><label>价格</label>${priceFields('','batch')}</div><label class="field"><span>数量</span><input name="stack" type="number" min="1" max="9999" placeholder="不修改"></label><label class="field"><span>解锁条件</span><select name="condition"><option value="">不修改</option>${optionList(types,'')}</select></label><label class="field" data-batch-boss hidden><span>指定 Boss</span><select name="boss">${optionList(D.bosses,'downedSlimeKing')}</select></label><label class="field" data-batch-npcs hidden><span>NPC ID</span><input name="npcs" placeholder="例如 13,14,15"></label><button class="primary full-width" type="submit">应用到选中（${state.checked.size}）</button><div class="batch-items">${all().filter(i=>state.checked.has(i.key)).map(i=>`<div class="batch-row">${image(i.itemId)}<span class="grow">${escape(i.name)}</span><button type="button" class="icon-button" data-uncheck="${i.key}" aria-label="取消选择${escape(i.name)}">${icon('close')}</button></div>`).join('')}</div><button type="button" class="quiet full-width" data-action="clear-selection">取消选择</button></form>`;
    }
    return `<div role="complementary" class="editor panel ${opened?'is-open':''}"><header class="section-head"><div class="row">${icon('sliders')}<h2>${heading}</h2></div>${opened?`<button class="icon-button" aria-label="关闭详情" title="关闭详情" data-action="finish">${icon('close')}</button>`:''}</header>${content}</div>`;
  }
  function goToShop(key) {
    const card = [...app.querySelectorAll('[data-card-shop]')].find(el => el.dataset.cardShop === key);
    const scroller = app.querySelector('.shop-stack');
    if (!card || !scroller) return;
    state.lastShop = key;
    showPane('shops');
    scroller.scrollTo({ top: scroller.scrollTop + card.getBoundingClientRect().top - scroller.getBoundingClientRect().top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    syncShopHighlight();
  }
  function syncShopHighlight() {
    app.querySelectorAll('[data-goto-shop]').forEach(el => {
      const active=el.dataset.gotoShop===state.lastShop;
      el.classList.toggle('is-current',active);
      if(active)el.setAttribute('aria-current','true');else el.removeAttribute('aria-current');
    });
    app.querySelectorAll('[data-card-shop]').forEach(el => el.classList.toggle('is-target',el.dataset.cardShop===state.lastShop));
  }
  function showPane(pane) {
    state.pane=pane;
    app.querySelector('.page').dataset.pane=pane;
    app.querySelectorAll('.pane-tabs [data-pane-link]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.paneLink===pane)));
  }
  function render() {
    const previousSelection=app.querySelector('.editor')?.dataset.selection;
    const positions = ['.controls-body', '.shop-stack', '.editor'].map(selector => [selector, app.querySelector(selector)?.scrollTop || 0]);
    app.innerHTML=shell();mark();if(state.modal)renderModal();
    const selection=state.mode==='single'?state.selected:state.mode;
    const editor=app.querySelector('.editor');if(editor)editor.dataset.selection=selection;
    positions.forEach(([selector, top]) => { const el=app.querySelector(selector);if(el)el.scrollTop=selector==='.editor'&&previousSelection!==selection?0:top; });
    syncShopHighlight();
  }
  function open(kind,extra={}) {state.modal={kind,...extra};renderModal();}
  function close() {state.modal=null;app.querySelector('[data-modal-root]').innerHTML='';}
  function renderModal() {
    const m=state.modal;if(!m)return;
    let title='',content='';
    if(m.kind==='picker') {
      title=m.target==='summon'?'选择召唤物':m.target==='replace'?'更换商品':'添加商品';
      const q=(m.query||'').toLowerCase();
      const matches=D.catalog.filter(i=>`${i.name} ${i.itemId}`.toLowerCase().includes(q));
      content=`<label class="picker-search">${icon('search')}<input type="search" data-picker-query placeholder="搜索物品名称或 ID" aria-label="搜索物品" value="${escape(m.query||'')}"></label><div class="picker-grid">${matches.slice(0,180).map(i=>`<button class="picker-item" data-pick="${i.itemId}">${image(i.itemId)}<strong>${escape(i.name)}</strong><small>#${i.itemId}</small></button>`).join('')}</div>${!matches.length?'<p class="modal-empty">没有匹配的物品</p>':''}<p class="field-note">${m.target==='summon'?'挥动召唤旅商':m.target==='replace'?'保留价格、数量和解锁条件':`${escape(shopOf(m.shop)?.name||'商店')} · 可连续添加`}</p>`;
    }
    if(m.kind==='control') {
      const c=config.controls.find(c=>c.key===m.key);
      title=`分类控件 · 第 ${(c?.slot??m.slot)+1} 格`;
      content=`<form id="control-form" class="modal-form"><label class="field"><span>控件物品</span><select name="item">${D.catalog.map(i=>`<option value="${i.itemId}" ${i.itemId===(c?.itemId||463)?'selected':''}>${escape(i.name)} · #${i.itemId}</option>`).join('')}</select></label><label class="field"><span>跳转到商店</span><select name="target">${config.shops.map(s=>`<option value="${s.key}" ${s.key===(c?.target||config.shops[0].key)?'selected':''}>${escape(s.name)}</option>`).join('')}</select></label><label class="field"><span>名称（可选）</span><input name="name" maxlength="40" value="${escape(c?.name||'')}" placeholder="例如：宝藏袋"></label><div class="modal-actions">${c?'<button type="button" class="danger quiet" data-action="remove-control">移除控件</button>':''}<span class="grow"></span><button type="button" data-action="close">取消</button><button class="primary" type="submit">完成</button></div></form>`;
    }
    if(m.kind==='confirm') {title=m.title;content=`<p class="confirm-message">${escape(m.message)}</p><div class="modal-actions"><button data-action="close">取消</button><button class="primary" data-action="confirm">${escape(m.label||'确认')}</button></div>`;}
    const root=app.querySelector('[data-modal-root]');
    root.innerHTML=`<div class="overlay"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-head"><h2 id="modal-title">${title}</h2><button class="icon-button" data-action="close" aria-label="关闭弹窗">${icon('close')}</button></header>${content}</section></div>`;
    (root.querySelector('[data-picker-query]')||root.querySelector('input,select,button'))?.focus({preventScroll:true});
  }
  function finish() {state.multi=false;state.checked.clear();state.pane='shops';state.mode='none';state.selected=null;state.copy=null;render();}
  function selectItem(item) {state.pane='details';state.selected=item.key;state.checked.clear();state.copy=null;state.multi=false;state.mode='single';render();}
  function syncChecks() {state.selected=null;state.mode=state.checked.size?'batch':'none';state.copy=null;render();}
  function validForm() {
    const bad=app.querySelector('input:invalid');
    if(!bad)return true;
    if(bad.closest('.editor'))showPane('details');
    if(bad.closest('.shop-stack'))showPane('shops');
    bad.reportValidity();
    return false;
  }
  function updateItemPosition(targetShop,targetSlot) {
    const item=selected(),sourceShop=config.shops.find(s=>s.items.includes(item));
    const dest=shopOf(targetShop);if(!item||!dest||controlAt(targetSlot))return;
    mutate(()=>{const other=dest.items.find(i=>i.slot===targetSlot);const sourceSlot=item.slot;
      if(sourceShop!==dest){sourceShop.items=sourceShop.items.filter(i=>i!==item);dest.items=dest.items.filter(i=>i!==other);dest.items.push(item);if(other)sourceShop.items.push(other);}
      item.slot=targetSlot;if(other&&other!==item)other.slot=sourceSlot;
    });
  }
  on(app,'focusin',e=>{if(e.target.matches('[data-price-scope="item"],[data-stack],[data-shop-name],[data-npcs-scope]'))checkpoint();});
  on(app,'input',e=>{
    const t=e.target;
    if(t.matches('[data-shop-name]')) {shopOf(t.dataset.shopName).name=t.value;mark();}
    if(t.matches('[data-price-scope="item"]')) {
      const fields=[...app.querySelectorAll('[data-price-scope="item"]')];fields.forEach(e=>e.setCustomValidity(''));if(fields.some(e=>!e.validity.valid))return;
      const value=fields.reduce((n,el)=>n+Number(el.dataset.factor)*Number(el.value),0);if(value>maxPrice){t.setCustomValidity('价格超出范围');return;}t.setCustomValidity('');selected().price=value;mark();app.querySelector('[data-price-summary]').textContent=money(value);
    }
    if(t.matches('[data-stack]')&&t.validity.valid){selected().stack=Number(t.value);mark();}
    if(t.matches('[data-npcs-scope]')) {
      const ids=t.value.split(',').map(v=>Number(v.trim()));const valid=ids.length&&ids.every(n=>Number.isInteger(n)&&n>0&&n<=1000);
      t.setCustomValidity(valid?'':'请填写有效的 NPC ID，多个 ID 用英文逗号分隔。');
      if(valid){const c=conditionFor(t,t.dataset.npcsScope);c.npcIds=ids;mark();}
    }
    if(t.matches('[data-picker-query]')){const pos=t.selectionStart;state.modal.query=t.value;renderModal();const input=app.querySelector('[data-picker-query]');input.focus();input.setSelectionRange(pos,pos);}
  });
  on(app,'change',e=>{
    const t=e.target;
    if(t.matches('#batch-form [name=condition]')){app.querySelector('[data-batch-boss]').hidden=t.value!=='boss';app.querySelector('[data-batch-npcs]').hidden=t.value!=='kill';}
    if(t.matches('[data-shop-name]')){
      const list=app.querySelector('.control-mappings');
      if(list){list.innerHTML=controlMappings().join('');syncShopHighlight();}
      for(const option of app.querySelectorAll('[data-move-shop] option')){
        if(option.value===t.dataset.shopName)option.textContent=t.value;
      }
    }
    if(t.matches('[data-enabled]'))mutate(()=>config.enabled=t.checked);
    if(t.matches('[data-condition-scope]'))mutate(()=>{const c=conditionFor(t,t.dataset.conditionScope);c.type=t.value;if(['boss','beforeBoss'].includes(c.type)&&!c.flag)c.flag='downedSlimeKing';if(c.type==='kill'&&!c.npcIds?.length)c.npcIds=[13,14,15];});
    if(t.matches('[data-boss-scope]'))mutate(()=>{const c=conditionFor(t,t.dataset.bossScope);c.flag=t.value;});
    if(t.matches('[data-move-shop]')){const dest=shopOf(t.value),slot=Array.from({length:40},(_,n)=>n).find(n=>!controlAt(n)&&!dest.items.some(i=>i.slot===n));if(slot===undefined){notify('目标商店已满');render();}else updateItemPosition(dest.key,slot);}
    if(t.matches('[data-move-slot]')){const shop=config.shops.find(s=>s.items.includes(selected()));updateItemPosition(shop.key,Number(t.value));}
    if(t.matches('[data-check]')){if(state.copy){if(t.dataset.check===state.copy.source){notify('源商品不需要加入复制目标');render();return;}t.checked?state.copy.targets.add(t.dataset.check):state.copy.targets.delete(t.dataset.check);render();}else{t.checked?state.checked.add(t.dataset.check):state.checked.delete(t.dataset.check);state.multi=state.checked.size>0;syncChecks();}}
    if(t.matches('[data-copy-field]')){t.checked?state.copy.fields.add(t.dataset.copyField):state.copy.fields.delete(t.dataset.copyField);}
  });
  on(app,'click',async e=>{
    const t=e.target.closest('button,a');if(!t)return;
    if(t.tagName==='A'){persistDraft();return;}
    if(t.dataset.paneLink){showPane(t.dataset.paneLink);return;}
    if(t.dataset.slot!==undefined) {
      const slot=Number(t.dataset.slot),control=controlAt(slot);
      if(control){if(t.dataset.shop==='controls')goToShop(control.target);else open('control',{key:control.key});return;}
      if(t.dataset.shop==='controls'){
        if(config.shops.some(s=>s.items.some(i=>i.slot===slot))){notify('此位置已有商品，请先将所有商店中该格的商品移开。');return;}
        open('control',{slot});return;
      }
      const shop=shopOf(t.dataset.shop),item=shop.items.find(i=>i.slot===slot);state.lastShop=shop.key;
      if(item && state.multi && !state.copy) {
        if(state.checked.has(item.key))state.checked.delete(item.key);else state.checked.add(item.key);
        syncChecks();return;
      }
      if(item){if(state.copy){if(item.key!==state.copy.source){state.copy.targets.has(item.key)?state.copy.targets.delete(item.key):state.copy.targets.add(item.key);render();}}else selectItem(item);}else open('picker',{target:'add',shop:shop.key,slot});return;
    }
    if(t.dataset.gotoShop){goToShop(t.dataset.gotoShop);return;}
    if(t.dataset.editControl){open('control',{key:t.dataset.editControl});return;}
    if(t.dataset.addTo){state.lastShop=t.dataset.addTo;open('picker',{target:'add',shop:t.dataset.addTo});return;}
    if(t.dataset.deleteShop){const shop=shopOf(t.dataset.deleteShop);if(config.shops.length===1){notify('至少保留一家商店');return;}open('confirm',{title:'删除商店？',message:`「${shop.name}」及对应分类控件将被移除，其他商店的控件保持不变。`,label:'删除商店',run:()=>{close();mutate(()=>{config.shops=config.shops.filter(s=>s!==shop);config.controls=config.controls.filter(c=>c.target!==shop.key);state.multi=false;state.checked.clear();state.selected=null;state.mode='none';state.copy=null;});}});return;}
    if(t.dataset.uncheck){state.checked.delete(t.dataset.uncheck);syncChecks();return;}
    if(t.dataset.pick){
      const source=D.catalog.find(i=>i.itemId===Number(t.dataset.pick)),m=state.modal;
      if(m.target==='summon'){close();mutate(()=>config.summonItemId=source.itemId);return;}
      if(m.target==='replace'){
        if(config.controls.some(c=>c.itemId===source.itemId)){notify('该物品用作分类控件，不能同时作为商品');return;}
        close();mutate(()=>{selected().itemId=source.itemId;selected().name=source.name;});return;
      }
      const shop=shopOf(m.shop);let slot=m.slot??Array.from({length:40},(_,n)=>n).find(n=>!controlAt(n)&&!shop.items.some(i=>i.slot===n));
      if(slot===undefined){notify('该商店没有可用空格');return;}
      if(config.controls.some(c=>c.itemId===source.itemId)){notify('该物品用作分类控件，不能同时作为商品');return;}
      mutate(()=>{shop.items.push({...clone(source),key:id(),slot});});
      state.modal.slot=undefined;renderModal();notify('商品已添加，可继续选择');return;
    }
    switch(t.dataset.action) {
      case 'toggle-multi':
        if(state.multi || state.checked.size) finish();
        else {state.multi=true;state.mode='none';state.selected=null;state.pane='shops';render();}
        break;
      case 'zoom-grid':state.largeGrid=!state.largeGrid;render();break;
      case 'choose-summon':open('picker',{target:'summon'});break;
      case 'replace-item':open('picker',{target:'replace'});break;
      case 'undo':if(state.history.length){config=state.history.pop();if(!selected()){state.mode='none';state.selected=null;}state.checked=new Set([...state.checked].filter(key=>all().some(i=>i.key===key)));render();notify('已撤销上一步');}break;
      case 'save':{
        if(!validForm())return;
        const unnamed=config.shops.find(s=>!s.name.trim());
        if(unnamed){goToShop(unnamed.key);notify('商店名称不能为空');return;}
        if(saving)return;
        const submitted=clone(config), baseline=JSON.stringify(submitted);
        saving=true;render();
        try {
          const result=await saveConfig(submitted,initial.revision);
          if(abort.signal.aborted)return;
          initial.revision=result.revision;
          state.time=new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
          state.baseline=baseline;
          notify('配置已保存');
        } catch(err) { if(!abort.signal.aborted)notify('保存失败：'+err.message); }
        finally { saving=false;if(!abort.signal.aborted){mark();const button=app.querySelector('[data-action="save"]');if(button){button.disabled=false;button.innerHTML=icon('save')+'保存配置';}} }

        break;
      }
      case 'add-shop':{
        const key=id();
        mutate(()=>config.shops.push({key,name:`商店 ${config.shops.length+1}`,icon:463,visibilityCondition:{type:'always'},items:[]}));
        goToShop(key);
        const name=app.querySelector(`[data-shop-name="${key}"]`);
        name.focus({preventScroll:true});name.select();break;
      }
      case 'finish':if(validForm())finish();break;
      case 'clear-selection':state.checked.clear();finish();break;
      case 'start-copy':state.pane='shops';state.copy={source:state.selected,targets:new Set(),fields:new Set(['price','stack','condition'])};render();break;
      case 'cancel-copy':state.copy=null;render();break;
      case 'apply-copy':{const source=selected();if(!state.copy.fields.size){notify('至少勾选一个参数');return;}const count=state.copy.targets.size;mutate(()=>all().forEach(i=>{if(state.copy.targets.has(i.key))state.copy.fields.forEach(field=>i[field]=clone(source[field]));}));state.copy=null;render();notify(`已复制参数到 ${count} 件商品`);break;}
      case 'remove-item':{const item=selected();open('confirm',{title:'移除商品？',message:`「${item.name}」将从商店移除，可撤销。`,label:'移除商品',run:()=>{close();mutate(()=>{config.shops.forEach(s=>s.items=s.items.filter(i=>i!==item));state.selected=null;state.mode='none';state.pane='shops';state.copy=null;});}});break;}
      case 'remove-control':{const key=state.modal.key;close();mutate(()=>config.controls=config.controls.filter(c=>c.key!==key));break;}
      case 'close':close();break;
      case 'confirm':{const fn=state.modal?.run;close();fn?.();break;}
    }
  });
  on(app,'submit',e=>{
    e.preventDefault();if(!e.target.reportValidity())return;
    const form=e.target,data=new FormData(form);
    if(form.id==='control-form') {
      const modal=state.modal,itemId=Number(data.get('item'));
      if(config.controls.some(c=>c.key!==modal.key&&c.itemId===itemId)){notify('该物品已用于其他分类控件，请选择不同物品。');return;}
      if(all().some(i=>i.itemId===itemId)){notify('该物品已作为商品出售，不能同时用于分类控件。');return;}
      const values={itemId,target:data.get('target'),name:String(data.get('name')).trim()};
      close();mutate(()=>{const c=config.controls.find(c=>c.key===modal.key);if(c)Object.assign(c,values);else config.controls.push({...values,key:id(),slot:modal.slot});});
    }
    if(form.id==='batch-form') {
      const inputs=[...form.querySelectorAll('[data-price-scope="batch"]')];const hasPrice=inputs.some(e=>e.value!=='');
      const price=inputs.reduce((n,e)=>n+Number(e.value||0)*Number(e.dataset.factor),0);
      if(price>maxPrice){notify('价格超出范围');return;}
      const type=data.get('condition');const npcIds=String(data.get('npcs')||'').split(',').map(v=>Number(v.trim()));if(type==='kill'&&!npcIds.every(n=>Number.isInteger(n)&&n>0&&n<=1000)){notify('请填写有效的 NPC ID，多个 ID 用英文逗号分隔。');return;}
      const stack=data.get('stack');if(!hasPrice&&!stack&&!type){notify('请至少填写一个需要修改的参数');return;}
      mutate(()=>all().filter(i=>state.checked.has(i.key)).forEach(i=>{if(hasPrice)i.price=price;if(stack)i.stack=Number(stack);if(type)i.condition=type==='boss'?{type,flag:data.get('boss')}:type==='kill'?{type,npcIds}:{type};}));
      notify(`已更新 ${state.checked.size} 件商品`);
    }
  });
  let dragging=null;
  on(app,'dragstart',e=>{const t=e.target.closest('[data-slot]');if(!t)return;dragging={slot:Number(t.dataset.slot),shop:t.dataset.shop};e.dataTransfer.setData('text/plain',JSON.stringify(dragging));e.dataTransfer.effectAllowed='move';});
  on(app,'dragover',e=>{const target=e.target.closest('[data-drop-slot]');if(target&&dragging){e.preventDefault();target.classList.add('drag-over');}});
  on(app,'dragleave',e=>e.target.closest('[data-drop-slot]')?.classList.remove('drag-over'));
  on(app,'dragend',()=>{dragging=null;app.querySelectorAll('.drag-over').forEach(e=>e.classList.remove('drag-over'));});
  on(app,'drop',e=>{
    const t=e.target.closest('[data-drop-slot]');if(!dragging||!t)return;e.preventDefault();const source=dragging;dragging=null;
    const to=Number(t.dataset.dropSlot),sourceControl=controlAt(source.slot),targetControl=controlAt(to);
    if(sourceControl){if(source.slot===to)return;if(config.shops.some(s=>s.items.some(i=>i.slot===to))){notify('目标格有商品，请先移开所有商店中该格的商品');render();return;}mutate(()=>{sourceControl.slot=to;if(targetControl)targetControl.slot=source.slot;});return;}
    if(t.dataset.shop==='controls'||targetControl){notify('商品不能放入分类控件格');render();return;}
    const sourceShop=shopOf(source.shop),dest=shopOf(t.dataset.shop);const item=sourceShop?.items.find(i=>i.slot===source.slot);if(!item)return;
    const previous=state.selected;state.selected=item.key;updateItemPosition(dest.key,to);state.selected=previous;render();
  });
  on(document,'keydown',e=>{
    // Let the native picker handle Escape and Tab before the editor does.
    if(e.target?.tagName==='OPTION' || (window.CSS?.supports?.('selector(select:open)') && app.querySelector('select:open')))return;
    if(e.key==='Escape'){if(state.modal)close();else if(state.multi||state.mode!=='none')finish();}if(e.key==='Tab'&&state.modal){const els=[...app.querySelectorAll('.modal button,.modal input,.modal select')].filter(e=>!e.disabled);if(e.shiftKey&&document.activeElement===els[0]){e.preventDefault();els.at(-1).focus();}else if(!e.shiftKey&&document.activeElement===els.at(-1)){e.preventDefault();els[0].focus();}}});
  on(window,'pagehide',persistDraft);
  render();
  return () => { persistDraft();abort.abort();clearTimeout(state.toastTimer);app.replaceChildren(); };
}
