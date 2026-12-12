if(!document.querySelector('meta[name="app-ver"]')){document.body.innerHTML='<p style="font:16px sans-serif;padding:24px">Files are out of date. Re-upload every file from the latest zip, then hard refresh.</p>';throw new Error('remote.html is out of date')}
const QP=new URLSearchParams(location.search),ROOM=QP.get('room'),SESS=QP.get('s')||'';
const LAYOUTS=[['duo','Duo · 2'],['strip3','Strip · 3'],['strip4','Strip · 4'],['grid4','Grid · 2×2'],['big6','Big · 6']];
const COLORS=['#ffffff','#111111','#f7c6d0','#c9e4de','#cdb4db','#ffd6a5','#bde0fe','#e63946','#2a6f4e','#f4e285'];
const FILTERS=['Normal','B&W','Sepia','Warm','Cool'];
let cfg={layout:'strip4',color:'#ffffff',filter:'Normal',caption:''},state='offline',live={},hbT=0,offset=0,B;
let imgData='';
const $=id=>document.getElementById(id);
function showImg(){if(imgData&&live.state==='done'){$('img').src=imgData;$('save').href=imgData;$('res').classList.remove('hide')}if(imgData&&live.state==='shooting'){$('pvimg').src=imgData;$('pvcard').classList.remove('hide')}else if(live.state!=='shooting')$('pvcard').classList.add('hide')}
firebase.initializeApp(FIREBASE_CONFIG);
const auth=firebase.auth(),rtdb=firebase.database(),SV=firebase.database.ServerValue.TIMESTAMP;
rtdb.ref('.info/serverTimeOffset').on('value',s=>offset=s.val()||0);

const send=(type,withCfg)=>{const m={type,t:SV};if(SESS)m.s=SESS;if(withCfg)m.cfg={layout:cfg.layout,color:cfg.color,filter:cfg.filter,caption:String(cfg.caption||'').slice(0,28)};return B.child('inbox').push(m).catch(()=>{})};
function ui(){
 const mk=(el,items,on,pick,txt)=>{el.innerHTML='';items.forEach(it=>{const b=document.createElement('button');txt(b,it);if(on(it))b.classList.add('on');b.onclick=()=>{pick(it);send('config',true);ui()};el.appendChild(b)})};
 mk($('layouts'),LAYOUTS,l=>l[0]===cfg.layout,l=>cfg.layout=l[0],(b,l)=>b.textContent=l[1]);
 mk($('filters'),FILTERS,f=>f===cfg.filter,f=>cfg.filter=f,(b,f)=>b.textContent=f);
 $('colors').innerHTML='';COLORS.forEach(c=>{const b=document.createElement('button');b.className='sw'+(c===cfg.color?' on':'');b.style.background=c;b.setAttribute('aria-label',c);b.onclick=()=>{cfg.color=c;send('config',true);ui()};$('colors').appendChild(b)});
}
$('cap').oninput=e=>{cfg.caption=e.target.value;clearTimeout(window.t);window.t=setTimeout(()=>send('config',true),300)};
$('go').onclick=()=>{$('res').classList.add('hide');send('start')};
$('cancel').onclick=()=>send('reset');
$('reset').onclick=()=>{$('res').classList.add('hide');send('reset')};
const label={idle:'Ready',awaitpay:'Please pay at the booth first',paid:'Payment received ✓ Ready',ready:'Get ready — pose!',shooting:'Taking photos…',done:'Done!',offline:'Booth offline'};
function status(){
 const on=hbT&&Date.now()+offset-hbT<45000,st=on?(live.state||'idle'):'offline';
 const was=state;state=st;
 $('st').textContent=st==='shooting'&&live.progress?`Photo ${live.progress} of ${live.total}`:label[st]||st;
 $('go').disabled=st!=='idle'&&st!=='paid';$('cancel').classList.toggle('hide',true);$('pvcard').classList.toggle('hide',st!=='shooting'||!imgData);
}
(async()=>{
 if(!/^[a-z0-9]{4,32}$/.test(ROOM||'')){$('st').textContent='Invalid booth QR';$('go').disabled=true;return}
 try{await auth.signInAnonymously()}catch(e){$('st').textContent='Sign-in failed';return}
 B=rtdb.ref('booths/'+ROOM);
 B.child('name').on('value',s=>{if(s.val()){document.querySelector('h1').textContent=s.val();document.title=s.val()+' remote'}});
 B.child('hb').on('value',s=>{hbT=(s.val()||{}).t||0;status()});
 B.child('live').on('value',s=>{
  live=s.val()||{};
  if(live.cfg&&!window.cfgSynced){window.cfgSynced=true;cfg={...cfg,...live.cfg};$('cap').value=cfg.caption||'';ui()}
  status();showImg();
 });
 B.child('img').on('value',s=>{imgData=s.val()||'';showImg()});
 setInterval(status,5000);
 send('hello');
})();
ui();status();
