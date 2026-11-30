 // Tilt steering uses the current game's digital left/right input.
 const tiltWords={ru:['Руль: тач-круг','Руль: наклон','Калибровать','Чувствительность','Держите телефон удобно — это положение будет центром. Сила поворота зависит от наклона.','Датчики недоступны или доступ запрещён. Используйте тач-круг.','Ожидание датчиков…'],en:['Steering: touch circle','Steering: tilt','Calibrate','Sensitivity','Hold the phone comfortably to set the centre. Steering strength follows the tilt.','Sensors unavailable or permission denied. Use the touch circle.','Waiting for sensors…']}[lang]||['Steering: touch circle','Steering: tilt','Calibrate','Sensitivity','Hold the phone comfortably to set the centre. Steering strength follows the tilt.','Sensors unavailable or permission denied. Use the touch circle.','Waiting for sensors…'];
 const tiltBox=document.createElement('div');tiltBox.className='group tilt-settings';
 const mode=document.createElement('button');mode.textContent=tiltWords[0];mode.setAttribute('aria-pressed','false');
 const calibrate=document.createElement('button');calibrate.textContent=tiltWords[2];calibrate.hidden=true;
 const sensitivityLabel=document.createElement('label');sensitivityLabel.textContent=tiltWords[3];
 const sensitivity=document.createElement('input');sensitivity.type='range';sensitivity.min='0.5';sensitivity.max='2';sensitivity.step='0.1';sensitivity.value='1';sensitivity.setAttribute('aria-label',tiltWords[3]);sensitivityLabel.append(sensitivity);sensitivityLabel.hidden=true;
 const tiltNote=document.createElement('span');tiltNote.className='hint';tiltNote.setAttribute('role','status');tiltNote.textContent=tiltWords[4];
 tiltBox.append(mode,calibrate,sensitivityLabel,tiltNote);side.insertBefore(tiltBox,toggle);
 let tiltOn=false,tiltPending=false,tiltZero=null,tiltSmooth=0,tiltLast=0,tiltDirection=0,tiltStarted=0;
 try{const value=Number(localStorage.getItem('nfspu-tilt-sensitivity'));if(value>=.5&&value<=2)sensitivity.value=String(value);}catch{}
 sensitivity.oninput=()=>{try{localStorage.setItem('nfspu-tilt-sensitivity',sensitivity.value);}catch{}};
 function neutralTilt(){analogSteer(0,false);tiltDirection=0;tiltSmooth=0;knob.style.transform='';}
 function stopTilt(message=''){tiltOn=false;neutralTilt();window.removeEventListener('deviceorientation',onTilt);mode.textContent=tiltWords[0];mode.setAttribute('aria-pressed','false');calibrate.hidden=true;sensitivityLabel.hidden=true;stick.style.opacity='';tiltNote.textContent=message||tiltWords[4];}
 function resetTilt(){neutralTilt();tiltZero=null;tiltLast=0;tiltStarted=Date.now();}
 function onTilt(event){
  if(!tiltOn||document.hidden||!document.hasFocus()||!app.classList.contains('touch-driving'))return;
  if(!Number.isFinite(event.beta)||!Number.isFinite(event.gamma))return;
  const rad=Math.PI/180,beta=event.beta*rad,gamma=event.gamma*rad;
  const angle=(window.screen?.orientation?.angle??window.orientation??0)*rad;
  const gx=Math.cos(beta)*Math.sin(gamma),gy=Math.sin(beta),gz=Math.cos(beta)*Math.cos(gamma);
  const horizontal=gx*Math.cos(angle)+gy*Math.sin(angle),vertical=-gx*Math.sin(angle)+gy*Math.cos(angle);
  const value=Math.atan2(horizontal,Math.hypot(vertical,gz))/rad;
  const now=Date.now(),dt=tiltLast?Math.min(200,now-tiltLast):16;tiltLast=now;
  if(tiltZero===null){tiltZero=value;tiltNote.textContent=tiltWords[4];return;}
  tiltSmooth+=(value-tiltZero-tiltSmooth)*(1-Math.exp(-dt/100));
  const x=Math.max(-1,Math.min(1,tiltSmooth*Number(sensitivity.value)/25));
  analogSteer(Math.abs(x)<.10?0:Math.sign(x)*(Math.abs(x)-.10)/.90);
  knob.style.transform=`translateX(${x*36}px)`;
 }
 mode.onclick=async()=>{
  if(tiltOn){stopTilt();return;}if(tiltPending)return;
  tiltPending=true;mode.disabled=true;
  try{
   if(!window.DeviceOrientationEvent)throw Error('no sensor');
   if(typeof window.DeviceOrientationEvent.requestPermission==='function'&&await window.DeviceOrientationEvent.requestPermission()!=='granted')throw Error('denied');
   enable(true);tiltOn=true;resetTilt();mode.textContent=tiltWords[1];mode.setAttribute('aria-pressed','true');calibrate.hidden=false;sensitivityLabel.hidden=false;tiltNote.textContent=tiltWords[6];stick.style.opacity='.5';
   window.addEventListener('deviceorientation',onTilt);
  }catch{stopTilt(tiltWords[5]);}finally{tiltPending=false;mode.disabled=false;}
 };
 calibrate.onclick=resetTilt;
 // Touching the circle is also an immediate switch back to touch steering.
 stick.addEventListener('pointerdown',()=>{if(tiltOn)stopTilt();});
 window.addEventListener('blur',resetTilt);window.addEventListener('focus',resetTilt);
 window.addEventListener('orientationchange',resetTilt);window.screen?.orientation?.addEventListener('change',resetTilt);
 document.addEventListener('visibilitychange',resetTilt);
 const originalToggle=toggle.onclick;toggle.onclick=()=>{stopTilt();originalToggle();};
 setInterval(()=>{if(!tiltOn||document.hidden)return;const silence=Date.now()-(tiltLast||tiltStarted);if(silence>600)neutralTilt();if(silence>5000)stopTilt(tiltWords[5]);},250);
