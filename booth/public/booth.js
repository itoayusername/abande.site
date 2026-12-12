if(!document.querySelector('meta[name="booth-ver"]')){document.body.innerHTML='<p style="font:16px sans-serif;padding:24px">Files are out of date. Re-upload every file from the latest zip (especially index.html), then hard refresh.</p>';throw new Error('index.html is out of date')}
const LAYOUTS={duo:{n:2,cols:1},strip3:{n:3,cols:1},strip4:{n:4,cols:1},grid4:{n:4,cols:2},big6:{n:6,cols:2}};
const FILTERS={Normal:'none','B&W':'grayscale(1) contrast(1.1)',Sepia:'sepia(.8) contrast(1.05)',Warm:'saturate(1.3) hue-rotate(-10deg) brightness(1.05)',Cool:'saturate(1.1) hue-rotate(15deg)'};
const cfg={layout:'strip4',color:'#ffffff',filter:'Normal',caption:''};
let S={price:0,rentMode:false,editMode:false,manualMaint:false,qrPos:null,payQr:'',gname:'',readySecs:8,countSecs:5,banner:{text:'',show:false},maintenance:false},stock={},bound=false;
let state='idle',shots=[],busy=false,resetT=null,bindChecked=false,bindOpen=false,settingsLoaded=false;
let wifiKey='',session=null,payTx=null,payTimer=null,paidUntil=0;
const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms)),IDLE_RESET_MS=45000,PAID_WINDOW=10*60000,WEEK=7*864e5;
const rand=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),b=>'abcdefghjkmnpqrstuvwxyz23456789'[b%31]).join('');
const LS=k=>+localStorage.getItem(k)||0,fmt=n=>(+n||0).toFixed(2).replace(/\.00$/,'');
const needPay=()=>S.price>0&&!S.rentMode;
const payAmt=()=>Math.round(((+S.price||0)+(+S.payTag||0))*100)/100;   // price + per-booth centavo tag

// One permanent ID per device (no URL override), so a booth can't be cloned or mixed up.
const ROOM=localStorage.boothRoom||rand(10);localStorage.boothRoom=ROOM;
function mk(el,text){const q=qrcode(0,'M');q.addData(text);q.make();el.innerHTML=q.createSvgTag({cellSize:4,margin:0,scalable:true})}
function mkControl(){mk($('qr'),new URL('remote.html?room='+ROOM+(needPay()&&session?'&s='+session:''),location.href).href);$('qrlabel').textContent='Scan to control · #'+ROOM.slice(0,4).toUpperCase()}

firebase.initializeApp(FIREBASE_CONFIG);
const auth=firebase.auth(),rtdb=firebase.database(),SV=firebase.database.ServerValue.TIMESTAMP;
let offset=0,B,UID;
rtdb.ref('.info/serverTimeOffset').on('value',s=>offset=s.val()||0);
const now=()=>Date.now()+offset;
rtdb.ref('.info/connected').on('value',s=>{$('chip').style.display=s.val()?'none':'block'});

function pushState(extra={}){
 if(!B)return;
 if(extra.img)B.child('img').set(extra.img);
 B.child('live').set({state,cfg,progress:extra.progress||null,total:extra.total||null,t:SV});
}
function go(s){state=s;view();pushState()}

// ---- screen ----
function view(){
 const pay=needPay(),st=state;
 $('panel').style.display=['idle','awaitpay','paid'].includes(st)?'flex':'none';
 $('result').style.display=st==='done'?'grid':'none';
 let T='Photobooth',sub='',foot='';
 if(st==='idle')sub='Scan the code with your phone to start';
 if(st==='awaitpay'){T='Pay ₱'+fmt(payAmt())+' to start';sub=S.payQr?'Step 1: scan with GCash and pay exactly ₱'+fmt(payAmt()):'Payment is not set up yet. Please ask the owner.';foot=(S.gname?S.gname+' · ':'')+'After paying, a new QR appears to control the booth.'}
 if(st==='paid'){T='Payment received ✓';sub='Step 2: scan this code with your phone to start';foot=timeLeft()}
 $('ptitle').textContent=T;$('psub').textContent=sub;$('pfoot').textContent=foot;
 const showPay=st==='awaitpay'&&!!S.payQr;$('payimg').style.display=showPay?'block':'none';
 if(showPay&&$('payimgel').getAttribute('src')!==S.payQr)$('payimgel').src=S.payQr;
 const canTouch=((st==='idle'&&!pay)||st==='paid')&&S.touch!==false;
 $('touch').style.display=canTouch?'flex':'none';
 document.querySelectorAll('#tlay button').forEach(b=>b.classList.toggle('on',b.dataset.l===cfg.layout));
 const wk=S.wifiSsid?S.wifiSsid+'|'+(S.wifiPass||''):'';
 if(wk!==wifiKey){wifiKey=wk;if(wk){const e=x=>String(x).replace(/([\\;,:"])/g,'\\$1');mk($('wq'),'WIFI:T:'+(S.wifiPass?'WPA':'nopass')+';S:'+e(S.wifiSsid)+';'+(S.wifiPass?'P:'+e(S.wifiPass)+';':'')+';')}}
 $('wifi').style.display=wk&&['idle','awaitpay','paid'].includes(st)?'block':'none';
 const center=(st==='idle'&&!pay)||st==='paid',corner=['ready','shooting','done'].includes(st)&&!pay,q=$('qrbox');
 q.style.display=center||corner?'block':'none';q.classList.toggle('center',center);
}
function timeLeft(){const s=Math.max(0,Math.round((paidUntil-Date.now())/1000));return 'Valid for '+Math.floor(s/60)+':'+String(s%60).padStart(2,'0')}
function applySettings(){
 S.maintenance=!!S.manualMaint||(!!stock.paperTracked&&(stock.paper||0)<=0);
 const bn=S.banner||{};
 $('banner').style.display=bn.show&&bn.text?'block':'none';$('bt').textContent=bn.text||'';
 $('maint').style.display=S.maintenance?'flex':'none';
 const q=$('qrbox');q.classList.toggle('edit',!!S.editMode);
 if(S.qrPos)Object.assign(q.style,{left:S.qrPos.x+'%',top:S.qrPos.y+'%',right:'auto',bottom:'auto',transform:'none'});
 else ['left','top','right','bottom','transform'].forEach(k=>q.style[k]='');
 view();
}
(()=>{const q=$('qrbox');let d=null;
 q.addEventListener('pointerdown',e=>{if(!S.editMode)return;d={dx:e.clientX-q.offsetLeft,dy:e.clientY-q.offsetTop};q.setPointerCapture(e.pointerId);e.preventDefault()});
 q.addEventListener('pointermove',e=>{if(!d)return;const x=Math.min(innerWidth-q.offsetWidth,Math.max(0,e.clientX-d.dx)),y=Math.min(innerHeight-q.offsetHeight,Math.max(0,e.clientY-d.dy));Object.assign(q.style,{left:x+'px',top:y+'px',right:'auto',bottom:'auto',transform:'none'})});
 q.addEventListener('pointerup',()=>{if(!d)return;d=null;B.child('qrPos').set({x:q.offsetLeft/innerWidth*100,y:q.offsetTop/innerHeight*100})})})();

// ---- on-screen touch controls (work with no phone / no data) ----
const LNAMES={duo:'Duo · 2',strip3:'Strip · 3',strip4:'Strip · 4',grid4:'Grid · 2×2',big6:'Big · 6'};
Object.keys(LNAMES).forEach(k=>{const b=document.createElement('button');b.textContent=LNAMES[k];b.dataset.l=k;b.onclick=()=>{cfg.layout=k;view();pushState()};$('tlay').appendChild(b)});
$('tgo').onclick=()=>run();

// ---- flow control ----
function home(){
 clearInterval(payTimer);clearTimeout(resetT);session=null;payTx=null;shots=[];
 $('thumbs').innerHTML='';$('prog').textContent='';$('count').textContent='';$('pv').style.display='none';
 mkControl();go(needPay()?'awaitpay':'idle');
 if(needPay()){const q=JSON.parse(localStorage.paidQueue||'[]');if(q.length){const k=q.shift();localStorage.paidQueue=JSON.stringify(q);accept('queued',k)}}
}
function accept(method,key){
 if(state!=='awaitpay'||busy)return;
 session=rand(12);payTx=key||B.child('tx').push({t:SV,cost:payAmt(),status:'paid',method,session:false}).key;
 paidUntil=Date.now()+PAID_WINDOW;mkControl();go('paid');
 clearInterval(payTimer);payTimer=setInterval(()=>{if(state!=='paid'){clearInterval(payTimer);return}if(Date.now()>=paidUntil){home();return}$('pfoot').textContent=timeLeft()},1000);
}
let lastG={a:0,t:0};
function handleGcash(text){
 if(!/received|natanggap/i.test(text))return;
 const m=/(?:PHP|PhP|₱)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text);if(!m)return;
 const a=parseFloat(m[1].replace(/,/g,'')),pa=payAmt(),tagged=(+S.payTag||0)>0;
 if(!(tagged?Math.abs(a-pa)<0.005:a>=pa-0.001))return;           // not this booth's amount
 if(a===lastG.a&&Date.now()-lastG.t<60000)return;                  // SMS + notification duplicate
 lastG={a,t:Date.now()};
 if(state==='awaitpay')accept('gcash');
 else if(needPay()){                                                 // paid while booth busy: keep the credit
  const k=B.child('tx').push({t:SV,cost:pa,status:'paid',method:'gcash',session:false}).key;
  const q=JSON.parse(localStorage.paidQueue||'[]');q.push(k);localStorage.paidQueue=JSON.stringify(q);
 }
}

// ---- admin bind QR (weekly; skippable while no admin) ----
function shouldBind(){const t=Date.now();return bound?t>=LS('nextBind'):t>=LS('skipUntil')}
let bindTimer=null;
async function newBindCode(){const code=rand(8);await B.child('bind/'+code).set(now()+30*60000);mk($('bq'),new URL('admin.html?bind='+ROOM+'.'+code,location.href).href)}
async function showBind(){
 try{await newBindCode()}catch(e){$('err').textContent='Admin QR failed: '+(e.code||e.message);return}
 $('bindtxt').textContent=bound?'Add another admin: scan with the admin app.':'No admin yet. Scan with the admin app to bind this booth.';
 $('bindskip').style.display=bound?'none':'';
 $('bindov').style.display='flex';bindOpen=true;localStorage.nextBind=Date.now()+WEEK;
 clearInterval(bindTimer);bindTimer=setInterval(()=>{if(bindOpen)newBindCode().catch(()=>{})},10*60000);
}
function closeBind(){$('bindov').style.display='none';bindOpen=false;clearInterval(bindTimer)}
$('bindclose').onclick=closeBind;
$('bindskip').onclick=()=>{localStorage.skipUntil=Date.now()+WEEK;closeBind()};

// Tap the title 5 times to show the Admin setup QR on demand
let tapN=0,tapT=0;$('ptitle').addEventListener('click',()=>{const t=Date.now();tapN=t-tapT<2500?tapN+1:1;tapT=t;if(tapN>=5){tapN=0;if(B&&!bindOpen)showBind()}});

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
  const v=s.val()||{};S={...S,...v};
  const pa=v.paidAt?String(v.paidAt):'';
  if(!settingsLoaded){settingsLoaded=true;localStorage.setItem('lastPaid',pa);applySettings();home()}
  else{
   applySettings();
   if(pa&&pa!==localStorage.getItem('lastPaid')){localStorage.setItem('lastPaid',pa);accept('manual')}
   const want=needPay()?'awaitpay':'idle';
   if((state==='idle'||state==='awaitpay')&&state!==want)home();
   else if(state==='paid'&&!needPay())home();
  }
  if(v.reloadAt){const l=localStorage.getItem('lastReload');localStorage.setItem('lastReload',v.reloadAt);if(l!==null&&String(v.reloadAt)!==l)location.reload()}
 });
 B.child('stock').on('value',s=>{stock=s.val()||{};applySettings()});
 B.child('qrPos').on('value',s=>{S.qrPos=s.val();applySettings()});
 B.child('admins').on('value',s=>{bound=s.exists();if(bound&&bindOpen)closeBind();if(!bindChecked){bindChecked=true;if(shouldBind())showBind()}});
 B.child('inbox').on('child_added',snap=>{
  const m=snap.val();snap.ref.remove();
  if(!m||Math.abs(now()-m.t)>30000)return;
  if(needPay()&&!(session&&m.s===session))return;   // paid mode: only this payment's QR can control
  if(m.type==='config'&&m.cfg&&(state==='idle'||state==='paid')){Object.assign(cfg,m.cfg);applyFilter();pushState()}
  if(m.type==='start')run();
  if(m.type==='reset'&&!needPay()&&!busy&&(state==='done'||state==='idle'))home();
 });
 let gReady=false;
 B.child('gcashin').on('child_added',snap=>{const m=snap.val()||{};snap.ref.remove().catch(()=>{});if(gReady)handleGcash(String(m.text||''))});
 B.child('gcashin').once('value').then(()=>{gReady=true});
 const beat=()=>B.child('hb').set({t:SV,state});beat();setInterval(beat,15000);
 fetch('https://api.ipify.org?format=json').then(r=>r.json()).then(j=>B.child('info').set({ip:j.ip,ua:navigator.userAgent.slice(0,120)})).catch(()=>B.child('info').set({ip:'N/A',ua:navigator.userAgent.slice(0,120)}));
})();
function applyFilter(){$('v').style.filter=FILTERS[cfg.filter]||'none'}

// ---- camera ----
(async()=>{
 const v=$('v');
 v.addEventListener('playing',()=>{if(/^Camera/.test($('err').textContent))$('err').textContent=''});
 try{
  const s=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:1280},height:{ideal:960}},audio:false});
  v.srcObject=s;v.play().catch(()=>{});
 }catch(e){$('err').textContent='Camera error ('+((e&&e.name)||'unknown')+'). Allow the camera, then reload. HTTPS is required.'}
 try{if(navigator.wakeLock)await navigator.wakeLock.request('screen')}catch{}
})();
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&navigator.wakeLock)navigator.wakeLock.request('screen').catch(()=>{})});

// ---- session ----
async function countdown(n){for(let s=n;s>0;s--){$('count').textContent=s;await wait(1000)}$('count').textContent=''}
async function run(){
 if(busy||S.maintenance)return;
 if(!(state==='idle'||state==='paid'))return;
 if(needPay()&&state!=='paid')return;
 busy=true;clearInterval(payTimer);clearTimeout(resetT);
 const tx=payTx,L=LAYOUTS[cfg.layout]||LAYOUTS.strip4;
 const READY=Math.max(3,+S.readySecs||8),COUNT=Math.max(3,+S.countSecs||5);
 shots=[];$('thumbs').innerHTML='';
 go('ready');$('prog').textContent='Get ready — strike a pose!';await countdown(READY);
 for(let i=0;i<L.n;i++){
  state='shooting';pushState({progress:i+1,total:L.n});$('prog').textContent='Photo '+(i+1)+' of '+L.n+' — smile!';
  await countdown(COUNT);
  snap();$('flash').style.opacity=1;await wait(120);$('flash').style.opacity=0;
  const last=shots[shots.length-1],url=last.toDataURL('image/jpeg',.7);
  $('pvimg').src=url;$('pv').style.display='grid';
  const th=document.createElement('img');th.src=url;$('thumbs').appendChild(th);
  B.child('img').set(thumbOf(last)).catch(()=>{});
  await wait(1600);$('pv').style.display='none';
 }
 $('prog').textContent='';busy=false;
 render($('out'));state='done';view();
 pushState({img:$('out').toDataURL('image/jpeg',.8)});
 try{recordSession(tx)}catch{}
 resetT=setTimeout(home,IDLE_RESET_MS);
}
function thumbOf(c){const t=document.createElement('canvas');t.width=360;t.height=270;t.getContext('2d').drawImage(c,0,0,360,270);return t.toDataURL('image/jpeg',.6)}
function recordSession(tx){
 if(tx)B.child('tx/'+tx+'/session').set(true);
 else B.child('tx').push({t:SV,cost:0,status:'free',session:true});
 B.child('stock/paperUsed').transaction(v=>(v||0)+1);
 if(stock.paperTracked)B.child('stock/paper').transaction(v=>(v||0)-1);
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
applyFilter();view();
