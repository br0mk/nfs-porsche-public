import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
class Element{
 constructor(){this.children=[];this.events={};this.style={};this.attrs={};this.classes=new Set();this.classList={add:(v)=>this.classes.add(v),remove:(v)=>this.classes.delete(v),contains:(v)=>this.classes.has(v),toggle:(v,on)=>{if(on??!this.classes.has(v))this.classes.add(v);else this.classes.delete(v);}};}
 append(...children){this.children.push(...children)} insertBefore(child){this.children.push(child)} setAttribute(k,v){this.attrs[k]=v}setPointerCapture(){}addEventListener(k,f){(this.events[k]??=[]).push(f)}querySelector(){return null}querySelectorAll(){return []}getBoundingClientRect(){return {left:0,top:0,width:140,height:140}}fire(type,id,x=70){const e={pointerId:id,clientX:x,clientY:70,preventDefault(){}};this['on'+type]?.(e);for(const f of this.events[type]||[])f(e);}
}
const app=new Element(),side=new Element(),created=[],events=[],listeners={};app.querySelector=()=>side;
const document={documentElement:{lang:'en'},hidden:false,hasFocus:()=>true,querySelector:()=>app,createElement(){const e=new Element();created.push(e);return e;},addEventListener(k,f){(listeners[k]??=[]).push(f)}};
const window={nfspuInput:(code,down)=>events.push([code,down]),nfspuTranslate:s=>s,DeviceOrientationEvent:{requestPermission:async()=> 'granted'},removeEventListener(k,f){listeners[k]=(listeners[k]||[]).filter(x=>x!==f);},addEventListener(k,f){(listeners[k]??=[]).push(f)}};
let clock=1000;const html=fs.readFileSync('deployment/mobile-controls.html','utf8');vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],{document,window,Date:{now:()=>clock+=16},setInterval:()=>0,matchMedia:()=>({matches:false}),localStorage:{getItem:()=>null,setItem(){}}});
const stick=created.find(e=>e.className==='steering-pad'),gas=created.find(e=>e.textContent==='▲ Gas'),brake=created.find(e=>e.textContent==='▼ Brake');
stick.fire('pointerdown',1,0);gas.fire('pointerdown',2);assert.deepEqual(events.slice(-2),[['ArrowLeft',true],['ArrowUp',true]]);
stick.fire('pointermove',1,140);assert.deepEqual(events.slice(-2),[['ArrowLeft',false],['ArrowRight',true]]);
gas.fire('pointerup',2);assert.deepEqual(events.at(-1),['ArrowUp',false]);
stick.fire('lostpointercapture',1);assert.deepEqual(events.at(-1),['ArrowRight',false]);
brake.fire('pointerdown',3);listeners.blur.forEach(f=>f());assert.deepEqual(events.at(-1),['ArrowDown',false]);
gas.fire('pointerdown',4);gas.fire('pointerdown',5);gas.fire('pointerup',4);assert.deepEqual(events.at(-1),['ArrowUp',true]);gas.fire('pointercancel',5);assert.deepEqual(events.at(-1),['ArrowUp',false]);
console.log('PASS: steering + gas, direction changes, multitouch, cancellation and blur release');

const mode=created.find(e=>e.textContent==='Steering: touch circle');
await mode.onclick();assert.equal(mode.textContent,'Steering: tilt');
for(const f of listeners.deviceorientation)f({beta:0,gamma:0});
for(let i=0;i<100;i++)for(const f of listeners.deviceorientation)f({beta:0,gamma:30});
assert.deepEqual(events.at(-1),['ArrowRight',true]);
// Recalibration and turning the sensor mode off always release keys.
created.find(e=>e.textContent==='Calibrate').onclick();
await mode.onclick();assert.equal(mode.textContent,'Steering: touch circle');assert.equal(listeners.deviceorientation.length,0);
window.DeviceOrientationEvent.requestPermission=async()=> 'denied';await mode.onclick();assert.equal(mode.textContent,'Steering: touch circle');
console.log('PASS: tilt permission, calibration, switch back and permission denial');
