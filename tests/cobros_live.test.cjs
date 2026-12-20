// Run with: node tests/cobros_live.test.cjs
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const script = fs.readFileSync(path.join(__dirname, '../static/js/cobros_live.js'), 'utf8');

async function scenario(options = {}) {
    let now = 10000, revision = 'initial', reloads = 0, fetches = 0;
    let poll, pendingSubmit, scrolls = [];
    let sessionExpired = false, unavailable = false, modal = false;
    let docEvents = {}, events = {}, click;
    const storage = new Map(options.storage || []);
    const field = {type: options.type || 'text', value:'', checked:false, matches(selector){return selector.startsWith('input:not') || (this.type==='file' && selector.includes('input[type=\"file\"]'));}};
    const status = {dataset:{url:'/actualizacion/revision/',revision:'initial',manual:String(!!options.manual)}};
    const button = {hidden:true,disabled:false,textContent:'Actualizar',addEventListener(e,fn){click=fn;}};
    const label = {textContent:''}, lastCheck = {hidden:true,textContent:''};
    status.querySelector = s => s==='button'?button:s.includes('role')?label:lastCheck;
    const panel = {id:'live-month-scroll-diciembre-2026',scrollLeft:12,scrollTop:234,
        getBoundingClientRect(){return {top:100,bottom:400};},
        querySelectorAll(){return [];},matches(){return true;},contains(){return false;}};
    const doc = {
        readyState:'complete',hidden:false,activeElement:options.focus?field:null,
        getElementById(id){return id==='cobros-live-status'?status:id===panel.id?panel:null;},
        querySelectorAll(s){return s.startsWith('input')?[field]:s.startsWith('.hp-month-scroll')?[panel]:[];},
        querySelector(){return modal?{}:null;},
        addEventListener(name,listener){(docEvents[name] ||= []).push(listener);},
    };
    const context = {
        document:doc, navigator:{onLine:true}, location:{pathname:'/pagos/historial/',search:'?cfe=emitidos',reload(){reloads++;}},
        Date:class extends Date{static now(){return now;}}, Intl, AbortController,
        fetch:async()=>{
            fetches++;
            if(unavailable) throw Error('Network unavailable');
            return {ok:!sessionExpired,redirected:false,type:sessionExpired?'opaqueredirect':'basic',status:sessionExpired?0:200,json:async()=>({revision})};
        },
        setTimeout(fn,ms){if(ms===3000)poll=fn;if(ms===0)pendingSubmit=fn;return 1;},
        clearTimeout(){},
        addEventListener(name,fn){events[name]=fn;},
        sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
        scrollX:4,scrollY:725,innerHeight:900,scrollTo:(x,y)=>scrolls.push([x,y]),requestAnimationFrame:fn=>fn(),
    };
    context.window=context;
    vm.runInNewContext(script, context);
    const flush=()=>new Promise(setImmediate);
    const fire=(name,event)=>{for(const fn of docEvents[name]||[])fn(event);};
    const tick=async()=>{now+=3000;assert.equal(typeof poll,'function');poll();await flush();};
    await flush();
    assert.equal(reloads,0,'unchanged baseline must not reload');
    assert.match(label.textContent,/activa|activos/);
    return {context,doc,field,panel,events,button,label,storage,scrolls,tick,fire,flush,
        changed(){revision='changed';},get reloads(){return reloads;},get fetches(){return fetches;},
        expire(){sessionExpired=true;},network(v){unavailable=v;},modal(v){modal=v;},click:()=>click(),completeSubmit:()=>pendingSubmit()};
}
(async()=>{
    let t=await scenario(); t.changed(); await t.tick(); assert.equal(t.reloads,1,'idle screen refreshes');
    const saved=JSON.parse(t.storage.get('sonrisarCobrosLivePosition'));
    assert.equal(saved.url,'/pagos/historial/?cfe=emitidos'); assert.equal(saved.y,725);
    assert.equal(saved.panels[0].y,234);
    t=await scenario({focus:true}); t.changed(); await t.tick(); assert.equal(t.reloads,1,'unchanged focused field does not block');
    t=await scenario(); t.field.value='1500'; t.changed(); await t.tick(); assert.equal(t.reloads,0,'do not discard pending amount');
    t.field.value=''; await t.tick(); assert.equal(t.reloads,1,'resume after edit cleared');
    t=await scenario({type:'checkbox'}); t.field.checked=true; t.changed(); await t.tick(); assert.equal(t.reloads,0,'protect selected hours or payments');
    t.field.checked=false; await t.tick(); assert.equal(t.reloads,1,'deselect permits refresh');
    t=await scenario({manual:true}); t.changed(); await t.tick(); assert.equal(t.reloads,0,'do not bypass PIN'); t.click(); assert.equal(t.reloads,1,'manual PIN refresh');
    t=await scenario(); t.modal(true); t.changed(); await t.tick(); assert.equal(t.reloads,0,'protect dialogs'); t.modal(false); await t.tick(); assert.equal(t.reloads,1);
    t=await scenario(); t.changed(); t.fire('submit',{target:{method:'post',target:''},defaultPrevented:false}); t.completeSubmit(); await t.tick(); assert.equal(t.reloads,0,'protect DGI and native financial submissions');
    t=await scenario(); t.changed(); t.fire('submit',{target:{method:'post',target:''},defaultPrevented:true}); t.completeSubmit(); await t.tick(); assert.equal(t.reloads,1,'canceled submission does not block');
    t=await scenario();t.changed();t.fire('submit',{target:{method:'get',target:''},submitter:{name:'salida',value:'excel',getAttribute(){return null;}},defaultPrevented:false}); t.completeSubmit();await t.tick();assert.equal(t.reloads,1,'Excel download does not block');
    t=await scenario();t.doc.hidden=true;const count=t.fetches;await t.tick();assert.equal(t.fetches,count,'hidden page does not poll');t.doc.hidden=false;t.changed();t.fire('visibilitychange',{});await t.flush();assert.equal(t.reloads,1,'visible again picks up changes immediately');
    t=await scenario();t.network(true);t.changed();await t.tick();assert.equal(t.reloads,0,'network error never reloads');t.network(false);t.events.online();await t.flush();assert.equal(t.reloads,1);
    t=await scenario();t.expire();await t.tick();assert.equal(t.reloads,0,'expired session does not auto-reload');assert.equal(t.button.textContent,'Volver a ingresar');
    t=await scenario({storage:[['sonrisarCobrosLivePosition',JSON.stringify({...saved,savedAt:9000,panels:[{...saved.panels[0],x:78,y:456}]})]]});assert.deepEqual(t.scrolls,[[4,725]]); assert.equal(t.panel.scrollLeft,78);assert.equal(t.panel.scrollTop,456);
    console.log('13 escenarios de sincronizacion y restauracion OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
