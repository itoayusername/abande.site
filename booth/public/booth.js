const LAYOUTS={duo:{n:2,cols:1},strip3:{n:3,cols:1},strip4:{n:4,cols:1},grid4:{n:4,cols:2},big6:{n:6,cols:2}};
const FILTERS={Normal:'none','B&W':'grayscale(1) contrast(1.1)',Sepia:'sepia(.8) contrast(1.05)',Warm:'saturate(1.3) hue-rotate(-10deg) brightness(1.05)',Cool:'saturate(1.1) hue-rotate(15deg)'};
const cfg={layout:'strip4',color:'#ffffff',filter:'Normal',caption:''};
let S={price:0,rentMode:false,editMode:false,manualMaint:false,qrPos:null,banner:{text:'',show:false},maintenance:false},stock={},bound=false;
let state='idle',shots=[],busy=false,resetT=null,payCancel=false,bindChecked=false,bindOpen=false;
const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms)),IDLE_RESET_MS=45000,WEEK=7*864e5;
const rand=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),b=>'abcdefghjkmnpqrstuvwxyz23456789'[b%31]).join('');
const LS=k=>+localStorage.getItem(k)||0;

// One permanent ID per device (no URL override), so a booth can't be cloned or mixed up.
const ROOM=localStorage.boothRoom||rand(10);localStorage.boothRoom=ROOM;
function mk(el,text){const q=qrcode(0,'M');q.addData(text);q.make();el.innerHTML=q.createSvgTag({cellSize:4,margin:0,scalable:true})}
$('qrlabel').textContent='Scan to control · #'+ROOM.slice(0,4).toUpperCase();
mk($('qr'),new URL('remote.html?room='+ROOM,location.href).href);

firebase.initializeApp(FIREBASE_CONFIG);
const auth=firebase.auth(),rtdb=firebase.database(),SV=firebase.database.ServerValue.TIMESTAMP;
let offset=0,B,UID;
rtdb.ref('.info/serverTimeOffset').on('value',s=>offset=s.val()||0);
const now=()=>Date.now()+offset;
rtdb.ref('.info/connected').on('value',s=>{$('chip').style.display=s.val()?'none':'block'});
let createPay,checkPay;
try{const f=firebase.app().functions(FN_REGION);createPay=f.httpsCallable('createPayment');checkPay=f.httpsCallable('checkPayment')}catch{}

function pushState(extra={}){
 if(!B)return;
 if(extra.img)B.child('img').set(extra.img);
 B.child('live').set({state,cfg,progress:extra.progress||null,total:extra.total||null,t:SV});
}
function setState(s){state=s;document.body.classList.toggle('idle',s==='idle');$('idle').style.display=s==='idle'?'flex':'none';$('result').style.display=s==='done'?'grid':'none';pushState()}

function applySettings(){
 S.maintenance=!!S.manualMaint||(!!stock.paperTracked&&(stock.paper||0)<=0);
 const bn=S.banner||{};
 $('banner').style.display=bn.show&&bn.text?'block':'none';$('bt').textContent=bn.text||'';
 $('maint').style.display=S.maintenance?'flex':'none';
 const q=$('qrbox');q.classList.toggle('edit',!!S.editMode);
 if(S.qrPos)Object.assign(q.style,{left:S.qrPos.x+'%',top:S.qrPos.y+'%',right:'auto',bottom:'auto',transform:'none'});
 else ['left','top','right','bottom','transform'].forEach(k=>q.style[k]='');
}
(()=>{const q=$('qrbox');let d=null;
 q.addEventListener('pointerdown',e=>{if(!S.editMode)return;d={dx:e.clientX-q.offsetLeft,dy:e.clientY-q.offsetTop};q.setPointerCapture(e.pointerId);e.preventDefault()});
 q.addEventListener('pointermove',e=>{if(!d)return;const x=Math.min(innerWidth-q.offsetWidth,Math.max(0,e.clientX-d.dx)),y=Math.min(innerHeight-q.offsetHeight,Math.max(0,e.clientY-d.dy));Object.assign(q.style,{left:x+'px',top:y+'px',right:'auto',bottom:'auto',transform:'none'})});
 q.addEventListener('pointerup',()=>{if(!d)return;d=null;B.child('qrPos').set({x:q.offsetLeft/innerWidth*100,y:q.offsetTop/innerHeight*100})})})();

// ---- admin bind QR (weekly; skippable while no admin) ----
function shouldBind(){const t=Date.now();return bound?t>=LS('nextBind'):t>=LS('skipUntil')}
async function showBind(){
 const code=rand(8);await B.child('bind/'+code).set(now()+15*60000);
 mk($('bq'),new URL('admin.html?bind='+ROOM+'.'+code,location.href).href);
 $('bindtxt').textContent=bound?'Add another admin: scan with the admin app.':'No admin yet. Scan with the admin app to bind this booth.';
 $('bindskip').style.display=bound?'none':'';
 $('bindov').style.display='flex';bindOpen=true;localStorage.nextBind=Date.now()+WEEK;
}
function closeBind(){$('bindov').style.display='none';bindOpen=false}
$('bindclose').onclick=closeBind;
$('bindskip').onclick=()=>{localStorage.skipUntil=Date.now()+WEEK;closeBind()};

// ---- startup ----
(async function main(){
 try{await auth.signInAnonymously()}catch(e){$('err').textContent='Firebase sign-in failed: '+e.message;return}
 UID=auth.currentUser.uid;B=rtdb.ref('booths/'+ROOM);
 try{
  const o=await B.child('owner').get();
  if(!o.exists())await B.child('owner').set(UID);
  else if(o.val()!==UID){$('err').textContent='This booth ID belongs to another device.';return}
  if(!(await B.child('name').get()).exists())B.child('name').set('Booth '+ROOM.slice(0,4));
 }catch(e){$('err').textContent='Database error: '+e.message;return}
 await B.child('inbox').remove().catch(()=>{});
 B.child('settings').on('value',s=>{
  const v=s.val()||{};S={...S,...v};applySettings();
  if(v.reloadAt){const l=localStorage.getItem('lastReload');localStorage.setItem('lastReload',v.reloadAt);if(l!==null&&String(v.reloadAt)!==l)location.reload()}
 });
 B.child('stock').on('value',s=>{stock=s.val()||{};applySettings()});
 B.child('qrPos').on('value',s=>{S.qrPos=s.val();applySettings()});
 B.child('admins').on('value',s=>{bound=s.exists();if(bound&&bindOpen)closeBind();if(!bindChecked){bindChecked=true;if(shouldBind())showBind()}});
 B.child('inbox').on('child_added',snap=>{
  const m=snap.val();snap.ref.remove();
  if(!m||Math.abs(now()-m.t)>30000)return;
  if(m.type==='config'&&m.cfg){Object.assign(cfg,m.cfg);applyFilter();pushState()}
  if(m.type==='start')run();
  if(m.type==='reset'){payCancel=true;reset()}
 });
 const beat=()=>B.child('hb').set({t:SV,state});beat();setInterval(beat,15000);
 fetch('https://api.ipify.org?format=json').then(r=>r.json()).then(j=>B.child('info').set({ip:j.ip,ua:navigator.userAgent.slice(0,120)})).catch(()=>B.child('info').set({ip:'N/A',ua:navigator.userAgent.slice(0,120)}));
 pushState();
})();
function applyFilter(){$('v').style.filter=FILTERS[cfg.filter]||'none'}

// ---- camera ----
(async()=>{
 try{const s=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:1280},height:{ideal:960}},audio:false});
  $('v').srcObject=s;await $('v').play();setState('idle')}
 catch{$('err').textContent='Camera blocked. Allow camera access and reload (HTTPS required).'}
 try{if(navigator.wakeLock)await navigator.wakeLock.request('screen')}catch{}
})();
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&navigator.wakeLock)navigator.wakeLock.request('screen').catch(()=>{})});
addEventListener('keydown',e=>{if(e.code==='Space')run()});
function reset(){clearTimeout(resetT);if(busy)return;shots=[];$('prog').textContent='';setState('idle')}

// ---- payment (Cloud Function; needed only when price > 0) ----
async function collect(){
 if(!(S.price>0)||S.rentMode)return '';
 state='paying';pushState();$('payov').style.display='flex';$('payqr').innerHTML='';$('paym').textContent='Preparing payment…';
 const end=()=>{$('payov').style.display='none'};
 let r=null,err='';
 try{r=(await createPay({boothId:ROOM})).data}catch(e){err=e.message||''}
 if(!r||!r.qr){$('paym').textContent=err==='no_keys'?'Payments not set up':'Payment unavailable';await wait(3000);end();return null}
 $('payqr').innerHTML='<img src="'+r.qr+'" alt="Payment QR">';
 $('paym').textContent='Pay ₱'+Number(S.price).toFixed(2)+' with any bank or e-wallet';
 payCancel=false;const until=Date.now()+180000;
 while(Date.now()<until&&!payCancel){
  await wait(2500);
  try{const s=(await checkPay({boothId:ROOM,tx:r.tx})).data.status;if(s==='paid'){end();return r.tx}if(s==='expired')break}catch{}
 }
 try{await checkPay({boothId:ROOM,tx:r.tx,cancel:true})}catch{}
 end();return null;
}
$('paycancel').onclick=()=>{payCancel=true};

function recordSession(tx){
 if(tx)B.child('tx/'+tx+'/session').set(true);
 else B.child('tx').push({t:SV,cost:0,status:'free',session:true});
 B.child('stock/paperUsed').transaction(v=>(v||0)+1);
 if(stock.paperTracked)B.child('stock/paper').transaction(v=>(v||0)-1);
}

// ---- session ----
async function run(){
 if(busy||S.maintenance)return;busy=true;clearTimeout(resetT);
 const tx=await collect();
 if(tx===null){busy=false;setState('idle');return}
 shots=[];$('result').style.display='none';$('idle').style.display='none';document.body.classList.remove('idle');
 const L=LAYOUTS[cfg.layout]||LAYOUTS.strip4;
 for(let i=0;i<L.n;i++){
  state='shooting';pushState({progress:i+1,total:L.n});$('prog').textContent='Photo '+(i+1)+' of '+L.n;
  for(let s=3;s>0;s--){$('count').textContent=s;await wait(1000)}
  $('count').textContent='';snap();$('flash').style.opacity=1;await wait(120);$('flash').style.opacity=0;await wait(800);
 }
 $('prog').textContent='';busy=false;
 render($('out'));$('result').style.display='grid';state='done';
 pushState({img:$('out').toDataURL('image/jpeg',.8)});
 try{recordSession(tx)}catch{}
 resetT=setTimeout(reset,IDLE_RESET_MS);
}
function snap(){
 const v=$('v'),w=v.videoWidth,h=v.videoHeight,tw=Math.min(w,h*4/3),th=tw*3/4;
 const c=document.createElement('canvas');c.width=1200;c.height=900;const x=c.getContext('2d');
 x.filter=FILTERS[cfg.filter]||'none';x.translate(1200,0);x.scale(-1,1);
 x.drawImage(v,(w-tw)/2,(h-th)/2,tw,th,0,0,1200,900);shots.push(c);
}
function lum(h){const n=parseInt(h.slice(1),16);return(.299*(n>>16)+.587*((n>>8)&255)+.114*(n&255))/255}
function render(cv){
 const L=LAYOUTS[cfg.layout]||LAYOUTS.strip4,x=cv.getContext('2d');
 const P=30,G=22,pw=L.cols===1?540:330,ph=pw*3/4,rows=Math.ceil(L.n/L.cols);
 const W=P*2+L.cols*pw+(L.cols-1)*G,H=P+rows*(ph+G)+70;cv.width=W;cv.height=H;
 x.fillStyle=cfg.color;x.fillRect(0,0,W,H);
 shots.forEach((s,i)=>x.drawImage(s,P+(i%L.cols)*(pw+G),P+Math.floor(i/L.cols)*(ph+G),pw,ph));
 x.fillStyle=lum(cfg.color)<.5?'#fff':'#222';x.textAlign='center';
 x.font='italic 26px Georgia,serif';x.fillText(cfg.caption||'booth',W/2,H-34);
 x.font='14px Trebuchet MS,sans-serif';x.globalAlpha=.7;
 x.fillText(new Date().toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}),W/2,H-12);
}
applyFilter();
