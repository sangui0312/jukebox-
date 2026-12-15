'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {recoverWindow}=require('../window-recovery.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(options={}){
  const window=new EventEmitter(),contents=new EventEmitter(),events=[];
  let loads=0,failures=0,active=true;
  Object.assign(window,{webContents:contents,isDestroyed:()=>false});contents.isDestroyed=()=>false;
  const recovery=recoverWindow(window,{load:()=>{loads++;},active:()=>active,report:(event,details)=>events.push({event,...details}),failed:()=>failures++,retryDelayMs:10,loadTimeoutMs:100,stableMs:200,...options});
  return {window,contents,events,recovery,loads:()=>loads,failures:()=>failures,deactivate:()=>{active=false;}};
}

test('renderer exit reloads the local page and logs only controlled crash metadata', t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=fixture();t.after(()=>f.recovery.stop());
  f.contents.emit('did-finish-load');f.contents.emit('render-process-gone',{}, {reason:'crashed',exitCode:139,url:'private-page',cookie:'excluded'});
  t.mock.timers.tick(10);assert.equal(f.loads(),2);f.contents.emit('did-finish-load');
  assert.deepEqual(f.events.find(e=>e.event==='ui-render-process-gone'),{event:'ui-render-process-gone',reason:'crashed',exitCode:139});
  t.mock.timers.tick(100);assert.equal(f.loads(),2);
});

test('load failure and rejected load promise share one bounded recovery budget', async t=>{
  t.mock.timers.enable({apis:['setTimeout']});let loads=0;
  const f=fixture({load:()=>{loads++;return Promise.reject(Error('test'));}});t.after(()=>f.recovery.stop());
  f.contents.emit('did-fail-load',{},-6,'FILE_NOT_FOUND','private-url',true);await tick();
  t.mock.timers.tick(10);await tick();t.mock.timers.tick(10);await tick();
  assert.equal(loads,3);assert.equal(f.failures(),1);
  t.mock.timers.tick(10000);await tick();assert.equal(loads,3);assert.equal(f.failures(),1);
});

test('a stalled initial load recovers instead of leaving the window blank indefinitely', t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=fixture({load:()=>new Promise(()=>{})});t.after(()=>f.recovery.stop());
  t.mock.timers.tick(100);t.mock.timers.tick(10);
  assert.ok(f.events.some(e=>e.event==='ui-load-timeout'));
  assert.ok(f.events.some(e=>e.event==='ui-retry'));
});

test('intentional aborts, subframe failures and clean exits do not reload', t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=fixture();t.after(()=>f.recovery.stop());f.contents.emit('did-finish-load');
  f.contents.emit('did-fail-load',{},-3,'ABORTED','',true);
  f.contents.emit('did-fail-load',{},-6,'FILE_NOT_FOUND','',false);
  f.contents.emit('render-process-gone',{}, {reason:'clean-exit',exitCode:0});
  t.mock.timers.tick(50);assert.equal(f.loads(),1);assert.equal(f.failures(),0);
});

test('closed or exiting windows cancel queued retries', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const close of [f=>f.window.emit('closed'),f=>f.deactivate()]){
    const f=fixture();f.contents.emit('render-process-gone',{}, {reason:'killed',exitCode:1});close(f);
    t.mock.timers.tick(1000);assert.equal(f.loads(),1);assert.equal(f.failures(),0);f.recovery.stop();
  }
});

test('a stable healthy page gets a new recovery budget for a later failure', t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=fixture();t.after(()=>f.recovery.stop());
  for(let i=0;i<2;i++){f.contents.emit('render-process-gone',{}, {reason:'crashed',exitCode:1});t.mock.timers.tick(10);f.contents.emit('did-finish-load');}
  t.mock.timers.tick(200);f.contents.emit('render-process-gone',{}, {reason:'crashed',exitCode:1});t.mock.timers.tick(10);
  assert.equal(f.loads(),4);assert.equal(f.failures(),0);
});

test('an explicit retry can recover after the automatic budget is exhausted', async t=>{
  t.mock.timers.enable({apis:['setTimeout']});let succeeds=false;
  const f=fixture({load:()=>succeeds?undefined:Promise.reject(Error('test'))});t.after(()=>f.recovery.stop());
  await tick();t.mock.timers.tick(10);await tick();t.mock.timers.tick(10);await tick();
  assert.equal(f.failures(),1);succeeds=true;f.recovery.restart();f.contents.emit('did-finish-load');
  t.mock.timers.tick(100);assert.equal(f.failures(),1);assert.equal(f.events.at(-1).event,'ui-ready');
});
