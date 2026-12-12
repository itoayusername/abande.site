if(!document.querySelector('meta[name="app-ver"]')){document.body.innerHTML='<p style="font:16px sans-serif;padding:24px">Files are out of date. Re-upload every file from the latest zip, then hard refresh.</p>';throw new Error('admin.html is out of date')}
const $=id=>document.getElementById(id),php=n=>'₱'+(+n||0).toFixed(2),esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let tt;function toast(t){const e=$('toast');e.textContent=t;e.style.display='block';clearTimeout(tt);tt=setTimeout(()=>e.style.display='none',2400)}
firebase.initializeApp(FIREBASE_CONFIG);
const auth=firebase.auth(),rtdb=firebase.database(),SV=firebase.database.ServerValue.TIMESTAMP;
let UID,offset=0,sel=localStorage.adminSel||'all',filled=null;
const store={};
rtdb.ref('.info/serverTimeOffset').on('value',s=>offset=s.val()||0);
const serverNow=()=>Date.now()+offset;
const R=id=>rtdb.ref('booths/'+id);

// nav
document.querySelectorAll('#side a').forEach(a=>a.onclick=()=>{document.querySelectorAll('#side a').forEach(x=>x.classList.toggle('on',x===a));document.querySelectorAll('section').forEach(s=>s.classList.toggle('show',s.dataset.t===a.dataset.t));$('side').classList.remove('open')});
$('menu').onclick=()=>$('side').classList.toggle('open');

const KEYS=['name','hb','info','settings','stock','exp','tx','live'];
function watch(id){
 if(store[id])return;const o=store[id]={id};
 KEYS.forEach(k=>R(id).child(k).on('value',s=>{o[k]=s.val();render()},()=>{}));
}
function unwatch(id){KEYS.forEach(k=>R(id).child(k).off());delete store[id]}
const ids=()=>Object.keys(store).sort((a,b)=>(store[a].name||'').localeCompare(store[b].name||''));
const targets=()=>sel==='all'?ids():(store[sel]?[sel]:[]);

// ---- analytics ----
function calc(o){
 const s=o.settings||{},st=o.stock||{},e=o.exp||{},tx=Object.values(o.tx||{}),sess=tx.filter(t=>t.session);
 const gross=tx.filter(t=>t.status==='paid'||t.status==='rent').reduce((a,t)=>a+(+t.cost||0),0);
 const supplies=(st.paperUsed||0)*((+st.paperCost||0)+(+st.inkCost||0));
 const monthly=(+e.elec||0)+(+e.net||0)+(+e.other||0),days=e.start?Math.max(0,(serverNow()-new Date(e.start))/864e5):0;
 const expenses=monthly/30*days,last=sess.reduce((m,t)=>Math.max(m,t.t||0),0),hist=Array(24).fill(0);
 sess.forEach(t=>hist[new Date(t.t).getHours()]++);
 return{sessions:sess.length,paper:st.paper||0,paperUsed:st.paperUsed||0,gross,expenses,supplies,net:gross-supplies-expenses,last,hist,daily:monthly/30,weekly:monthly/30*7,monthly};
}
const hr=h=>{h=(h+24)%24;return(h%12||12)+':00 '+(h<12?'AM':'PM')};
function aggregate(list){
 const o={sessions:0,paper:0,paperUsed:0,gross:0,expenses:0,supplies:0,net:0,last:0,daily:0,weekly:0,monthly:0},hist=Array(24).fill(0);
 list.forEach(id=>{const c=calc(store[id]);for(const k of['sessions','paper','paperUsed','gross','expenses','supplies','net','daily','weekly','monthly'])o[k]+=c[k];o.last=Math.max(o.last,c.last);c.hist.forEach((v,i)=>hist[i]+=v)});
 o.idleMins=o.last?Math.floor((serverNow()-o.last)/60000):0;
 const mx=Math.max(...hist);o.peak=mx?hr(hist.indexOf(mx))+' – '+hr(hist.indexOf(mx)+1):'N/A';return o;
}

// ---- render ----
function render(force){
 const all=ids();
 if(sel!=='all'&&!store[sel]&&all.length)sel='all';
 const sig=JSON.stringify(all.map(i=>[i,store[i].name])),s=$('sel');
 if(s.dataset.sig!==sig){s.dataset.sig=sig;s.innerHTML='<option value="all">🌐 All Booths (Overall Fleet Data)</option>'+all.map(i=>`<option value="${i}">${esc(store[i].name||i)}</option>`).join('');s.value=sel}
 $('bindmsg').textContent=all.length?'':'No booth yet. Scan the QR shown on a booth to bind it.';
 const t=aggregate(targets());
 $('s_sess').textContent=t.sessions;$('s_paper').textContent=t.paper;$('s_used').textContent=t.paperUsed;$('s_gross').textContent=php(t.gross);$('s_net').textContent=php(t.net);
 $('idle').textContent=t.idleMins+' mins';$('peak').textContent=t.peak;
 $('lastc').textContent='Last Customer Session: '+(t.last?new Date(t.last).toLocaleString():'Never');
 $('ecalc').textContent=`Daily: ${php(t.daily)} | Weekly: ${php(t.weekly)} | Monthly: ${php(t.monthly)}`;
 $('tele').innerHTML=targets().length?targets().map(id=>{const o=store[id],on=o.hb&&o.hb.t&&serverNow()-o.hb.t<45000,i=o.info||{},m=(o.settings||{}).manualMaint||((o.stock||{}).paperTracked&&((o.stock||{}).paper||0)<=0);
  return`<div style="padding:10px 0;border-bottom:1px solid var(--line)"><span class="badge ${on?'on':'off'}">${on?'ONLINE':'OFFLINE'}</span> <b>${esc(o.name||id)}</b>
  <div style="opacity:.7;margin-top:6px;font-size:.9rem">Last Active: ${o.hb&&o.hb.t?new Date(o.hb.t).toLocaleString():'Never'}<br>IP Address: ${esc(i.ip||'N/A')}<br>State: ${esc((o.hb||{}).state||'N/A')}<br>Paper: ${(o.stock||{}).paper||0}${m?' · <b>Maintenance</b>':''}</div></div>`}).join(''):'<span class="badge off">OFFLINE</span> No booths bound.';
 if(force===true||filled!==sel){filled=sel;fill()}
 toggles();alerts();
}
function cur(){return sel==='all'?{}:(store[sel]||{})}
function fill(){const o=cur(),s=o.settings||{},e=o.exp||{},st=o.stock||{};
  $('price').value=s.price??'';$('paytag').value=s.payTag||'';$('rentamt').value=s.rentAmount||'';$('pcost').value=st.paperCost??'';$('icost').value=st.inkCost??'';
 $('e_start').value=e.start||'';$('e_elec').value=e.elec||'';$('e_net').value=e.net||'';$('e_load').value=e.loadExp||'';$('e_other').value=e.other||'';
 $('btext').value=(s.banner||{}).text||'';
 $('gname').value=s.gname||'';payQr=s.payQr||'';$('qrprev').src=payQr;$('qrprev').style.display=payQr?'block':'none';
 $('wssid').value=s.wifiSsid||'';$('wpass').value=s.wifiPass||'';$('readysecs').value=s.readySecs||8;$('countsecs').value=s.countSecs||5;hookToken='';hook()}
function toggles(){const s=cur().settings||{};

 $('touchtog').textContent=(s.touch===false?'Enable':'Disable')+' Touch Controls';
 $('modebooth').classList.toggle('sel',!s.rentMode);$('moderent').classList.toggle('sel',!!s.rentMode);
 $('edittog').textContent=(s.editMode?'Disable':'Enable')+' Edit Mode';
 $('maintog').textContent=(s.manualMaint?'Disable':'Enable')+' Maintenance Mode'}
setInterval(()=>render(),10000);

// ---- actions ----
const each=fn=>Promise.all(targets().map(fn));
const done=(m)=>{toast(m);render(true)};
const upd=(path,v,msg)=>each(id=>R(id).child(path).update(v)).then(()=>done(msg||'Saved')).catch(()=>toast('Failed'));
$('sel').onchange=e=>{sel=e.target.value;localStorage.adminSel=sel;render(true)};
$('ren').onclick=async()=>{if(sel==='all')return toast('Pick a booth');const n=prompt('Booth name',store[sel].name||'');if(n)R(sel).child('name').set(n.slice(0,40))};
$('rem').onclick=async()=>{if(sel==='all')return toast('Pick a booth');if(!confirm('Remove this booth from your dashboard?'))return;const id=sel;sel='all';await R(id).child('admins/'+UID).remove();await rtdb.ref('admins/'+UID+'/booths/'+id).remove();unwatch(id);render(true)};
$('pricesave').onclick=()=>upd('settings',{price:Math.max(0,+$('price').value||0),payTag:Math.min(0.99,Math.max(0,+$('paytag').value||0))},'Price updated');
$('rentsave').onclick=()=>{const a=Math.max(0,+$('rentamt').value||0);each(async id=>{await R(id).child('settings').update({rentAmount:a});if(a>0)await R(id).child('tx').push({t:SV,cost:a,status:'rent',session:false,kind:'rent'})}).then(()=>done('Rent saved'))};
$('modebooth').onclick=()=>upd('settings',{rentMode:false},'Booth Mode on');
$('moderent').onclick=()=>upd('settings',{rentMode:true},'Rent Mode on');
$('edittog').onclick=()=>{const v=!(cur().settings||{}).editMode;upd('settings',{editMode:v},v?'Edit mode on':'Edit mode off')};
$('pstock').onclick=()=>{const d=+$('pdelta').value;if(!d)return;each(id=>R(id).child('stock/paper').transaction(v=>(v||0)+d).then(()=>R(id).child('stock/paperTracked').set(true))).then(()=>{$('pdelta').value='';done('Stock updated')})};
$('csave').onclick=()=>upd('stock',{paperCost:Math.max(0,+$('pcost').value||0),inkCost:Math.max(0,+$('icost').value||0)},'Unit costs saved');
$('esave').onclick=()=>upd('exp',{start:$('e_start').value,elec:+$('e_elec').value||0,net:+$('e_net').value||0,loadExp:$('e_load').value,other:+$('e_other').value||0},'Expenses saved');
$('bshow').onclick=()=>upd('settings',{banner:{text:$('btext').value.slice(0,200),show:true}},'Banner shown');
$('bhide').onclick=()=>upd('settings',{banner:{text:$('btext').value.slice(0,200),show:false}},'Banner hidden');
$('reload').onclick=()=>upd('settings',{reloadAt:SV},'Reload sent');
$('maintog').onclick=()=>{const v=!(cur().settings||{}).manualMaint;upd('settings',{manualMaint:v},v?'Maintenance on':'Maintenance off')};

$('touchtog').onclick=()=>{const off=(cur().settings||{}).touch===false;upd('settings',{touch:off},off?'Touch controls on':'Touch controls off')};
$('wsave').onclick=()=>upd('settings',{wifiSsid:$('wssid').value.trim(),wifiPass:$('wpass').value},'Wi-Fi saved');
$('wclear').onclick=()=>{$('wssid').value='';$('wpass').value='';upd('settings',{wifiSsid:'',wifiPass:''},'Wi-Fi QR removed')};
// ---- GCash setup ----
let payQr='',hookToken='';
$('qrfile').onchange=e=>{const f=e.target.files[0];if(!f)return;const img=new Image();img.onload=()=>{
 const sc=Math.min(1,520/Math.max(img.width,img.height)),c=document.createElement('canvas');c.width=Math.round(img.width*sc);c.height=Math.round(img.height*sc);
 const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(img,0,0,c.width,c.height);
 payQr=c.toDataURL('image/png');$('qrprev').src=payQr;$('qrprev').style.display='block'};img.src=URL.createObjectURL(f)};
$('gsave').onclick=()=>upd('settings',{payQr:payQr,gname:$('gname').value.slice(0,60)},'GCash saved');
function hook(){
 const id=sel==='all'?'':sel,url=id?FIREBASE_CONFIG.databaseURL.replace(/\/$/,'')+'/booths/'+id+'/gcashin.json':'';
 $('hurl').value=url||'Select one booth first';
 $('hbody').value=id?(hookToken?JSON.stringify({token:hookToken,text:'MESSAGE_TEXT'}):'Press “Generate new token”'):'';
}
$('hgen').onclick=async()=>{if(sel==='all')return toast('Pick a booth');
 hookToken=Array.from(crypto.getRandomValues(new Uint8Array(20)),b=>'abcdefghjkmnpqrstuvwxyz23456789'[b%31]).join('');
 await R(sel).child('secrets/hook').set(hookToken);hook();toast('Token created. Copy it now.')};
$('hcopy').onclick=()=>navigator.clipboard.writeText($('hurl').value).then(()=>toast('URL copied'));
$('hcopyb').onclick=()=>navigator.clipboard.writeText($('hbody').value).then(()=>toast('Body copied'));
$('timesave').onclick=()=>upd('settings',{readySecs:Math.min(60,Math.max(3,+$('readysecs').value||8)),countSecs:Math.min(30,Math.max(3,+$('countsecs').value||5))},'Timing saved');
function alerts(){
 $('payalerts').innerHTML=targets().filter(id=>(store[id].live||{}).state==='awaitpay'&&(store[id].settings||{}).price>0).map(id=>`<div class="alert"><span>⏳ <b>${esc(store[id].name||id)}</b> is waiting for ₱${((+store[id].settings.price)+(+store[id].settings.payTag||0)).toFixed(2)}</span><button data-pay="${id}">Confirm payment</button></div>`).join('');
}
$('payalerts').onclick=async e=>{const b=e.target.closest('button[data-pay]');if(!b)return;await R(b.dataset.pay).child('settings').update({paidAt:SV});toast('Payment confirmed')};

// transactions
function loadTx(){
 const rows=[];targets().forEach(id=>Object.entries(store[id].tx||{}).forEach(([k,t])=>rows.push({id:k,booth:id,name:store[id].name||id,...t})));
 rows.sort((a,b)=>b.t-a.t);
 $('txbody').innerHTML=rows.length?rows.slice(0,300).map(r=>`<tr><td>${new Date(r.t).toLocaleString()}</td><td>${esc(r.name)}</td><td>${php(r.cost)}</td><td>${esc(r.status)}</td><td><button class="d" data-b="${r.booth}" data-t="${r.id}">Delete</button></td></tr>`).join(''):'<tr><td colspan="5">No transactions</td></tr>';
}
$('txopen').onclick=()=>{$('modal').style.display='grid';loadTx()};$('txclose').onclick=()=>$('modal').style.display='none';
$('txbody').onclick=async e=>{const b=e.target.closest('button');if(!b)return;const id=b.dataset.b,k=b.dataset.t,t=(store[id].tx||{})[k];
 if(t&&t.session){await R(id).child('stock/paperUsed').transaction(v=>Math.max(0,(v||0)-1));if((store[id].stock||{}).paperTracked)await R(id).child('stock/paper').transaction(v=>(v||0)+1)}
 await R(id).child('tx/'+k).remove();setTimeout(loadTx,300)};

// ---- start ----
(async()=>{
 try{await auth.signInAnonymously()}catch(e){toast('Sign-in failed: '+e.message);return}
 UID=auth.currentUser.uid;
 const token=new URLSearchParams(location.search).get('bind');
 if(token){
  const[id,code]=token.split('.');
  try{await R(id).child('admins/'+UID).set(code);await rtdb.ref('admins/'+UID+'/booths/'+id).set(true);history.replaceState(null,'',location.pathname);sel=id;localStorage.adminSel=id;toast('Booth bound ✓')}
  catch(e){const m='Bind failed: '+(e.code||e.message)+'. Reload the booth QR and scan again.';$('bindmsg').textContent=m;toast(m)}
 }
 rtdb.ref('admins/'+UID+'/booths').on('value',s=>{
  const list=Object.keys(s.val()||{});list.forEach(watch);Object.keys(store).forEach(id=>{if(!list.includes(id))unwatch(id)});render(true);
 });
 render(true);
})();
