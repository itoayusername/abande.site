(()=>{const K='jia-demo-db',O='owner@demo.test',CU='customer@demo.test',isStore=!!window.DEMO_STORE,now=Date.now(),day=864e5;
function seed(){const d={},put=(c,id,v)=>(d[c]=d[c]||{})[id]=v,biz='Demo Shop',base={adminEmail:O,business:biz,branch:'Main Branch'};
 put('admins',O,{firstName:'Demo',lastName:'Owner',email:O,approved:true,plan:'Premium',premiumUntil:now+3650*day,storeEnabled:true,storeBusiness:biz});
 put('businesses','b1',{name:biz,adminEmail:O,branches:['Main Branch']});
 [['Maria Santos','Manager',90],['Juan Cruz','Cashier',70],['Ana Reyes','Staff',65]].forEach(([name,role,rate],i)=>{const email=name.split(' ')[0].toLowerCase()+'@demo.test';put('staff',email,{...base,email,name,role,status:'Active',rate,hourlyRate:rate});put('payRates',email,{adminEmail:O,email,rate,ot:rate*1.25})});
 [['Iced Coffee','Beverages',95,40,120],['Milk Tea','Beverages',110,45,80],['Chicken Meal','Food',149,80,50],['Cupcake Box','Food',220,120,4],['Logo T-Shirt','Apparel',350,180,60],['Tote Bag','Apparel',180,90,35],['Indoor Plant','Plants',250,110,18],['Phone Charger','Electronics',399,200,25],['Haircut','Services',200,0,0,45],['Phone Repair','Services',500,0,0,60]]
 .forEach(([name,category,price,cost,stock,mins],i)=>put('products','p'+i,{...base,name,category,price,cost,stock,featured:i%3===0,description:name+' from our demo shop.',createdAt:{__ts:now-i*day},...(mins?{itemType:'service',queueOn:true,duration:mins}:{})}));
 put('stores','DEMO',{ownerEmail:O,enabled:true,name:'Demo Store',business:biz,slug:'demo'});put('storeDir','DEMO',{slug:'demo',name:'Demo Store',enabled:true});
 put('storeSettings','DEMO',{heroTitle:'Welcome to Demo Store',promoText:'This is a demo. Try anything.'});
 put('customers',CU,{name:'Carla Customer',email:CU,phone:'09170000000',barcode:'2900000000001',address:'Sample address'});put('storeMembers',CU,{stores:{DEMO:true}});
 put('loyaltyCfg',O,{on:true,spendPerPoint:100,pointValue:1});put('loyalty',O+'__'+CU,{adminEmail:O,customerEmail:CU,name:'Carla Customer',phone:'09170000000',barcode:'2900000000001',points:25,spent:2500,visits:6});
 put('tasks','t1',{...base,kind:'order',title:'Online Order',customerEmail:CU,customerName:'Carla Customer',storeKey:'DEMO',status:'Completed',items:[{id:'p0',name:'Iced Coffee',price:95,qty:2}],amount:190,createdAt:{__ts:now-day},createdMs:now-day});
 const ord=(id,o)=>put('tasks',id,{...base,customerEmail:CU,customerName:'Carla Customer',storeKey:'DEMO',status:'Pending',assignee:'juan@demo.test',assigneeName:'Juan Cruz',createdAt:{__ts:now},createdMs:now,...o});
 ord('t2',{kind:'order',title:'Online Order',items:[{id:'p2',name:'Chicken Meal',price:149,qty:2}],amount:298,fulfillmentMode:'pickup'});
 ord('t3',{kind:'task',title:'Restock cups',description:'Check the beverage supplies',items:[]});
 ord('t4',{kind:'reservation',title:'Reservation: Haircut',items:[{id:'p8',name:'Haircut',price:200,qty:1}],amount:200,date:new Date(now+day).toISOString().slice(0,10),time:'14:00',scheduledAt:now+day});
 const cid='DEMO__'+CU;put('custChats',cid,{adminEmail:O,storeKey:'DEMO',storeName:'Demo Store',customerEmail:CU,customerName:'Carla Customer',assignee:'juan@demo.test',assigneeName:'Juan Cruz',status:'open',startedAt:now-6e4,createdAt:now-6e4,lastAt:now,lastText:'Do you have shirts?',unreadStaff:true});
 put('custMsgs','m1',{cid,adminEmail:O,customerEmail:CU,sender:'customer',senderName:'Carla Customer',senderEmail:CU,text:'Hi! Do you have shirts in stock?',timestamp:now-5e4});return d}
let DB;const load=()=>{try{DB=JSON.parse(localStorage.getItem(K))}catch(e){}if(!DB){DB=seed();save()}},save=()=>{try{localStorage.setItem(K,JSON.stringify(DB))}catch(e){console.warn('demo storage full')}};
const subs=new Set();let tm;const ping=()=>{clearTimeout(tm);tm=setTimeout(()=>subs.forEach(f=>f()),30)};load();
addEventListener('storage',e=>{if(e.key===K){e.newValue?(DB=JSON.parse(e.newValue),ping()):location.reload()}});
class FV{constructor(t,a){this.t=t;this.a=a}}class FP{constructor(...p){this.p=p}}
const out=v=>Array.isArray(v)?v.map(out):v&&typeof v==='object'?('__ts'in v?{seconds:v.__ts/1000|0,toMillis:()=>v.__ts,toDate:()=>new Date(v.__ts)}:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,out(x)]))):v;
const inn=(v,old)=>{if(v instanceof FV){if(v.t==='ts')return{__ts:Date.now()};if(v.t==='inc')return(old||0)+v.a;if(v.t==='union')return[...(old||[]),...v.a.map(x=>inn(x))];if(v.t==='remove')return(old||[]).filter(x=>!v.a.includes(x));return}
 if(v&&v.toMillis)return{__ts:v.toMillis()};if(v instanceof Date)return{__ts:+v};if(Array.isArray(v))return v.map(x=>inn(x));if(v&&typeof v==='object'){const o={};for(const k in v){const x=inn(v[k],old&&old[k]);if(x!==undefined)o[k]=x}return o}return v};
const assign=(o,path,v)=>{const k=path.pop();for(const p of path)o=o[p]=o[p]||{};const x=inn(v,o[k]);x===undefined?delete o[k]:o[k]=x};
const meta={fromCache:false,hasPendingWrites:false};
function doc(c,id){const r={id,path:c+'/'+id,collection:s=>col(c+'/'+id+'/'+s),
 snap(){const v=(DB[c]||{})[id];return{id,ref:r,exists:v!==undefined,metadata:meta,data:()=>v===undefined?undefined:out(v),get:f=>v&&out(v[f])}},
 get:async()=>r.snap(),
 write(v,o){const t=DB[c]=DB[c]||{};t[id]=o&&o.merge?{...t[id],...inn(v,t[id])}:inn(v);save();ping()},set:async(v,o)=>r.write(v,o),
 upd(a){const t=DB[c]=DB[c]||{},d=t[id]=t[id]||{};if(a[0]instanceof FP||typeof a[0]==='string')for(let i=0;i<a.length;i+=2)assign(d,a[i]instanceof FP?[...a[i].p]:a[i].split('.'),a[i+1]);else for(const k in a[0])assign(d,k.split('.'),a[0][k]);save();ping()},
 update:async(...a)=>r.upd(a),del(){delete(DB[c]||{})[id];save();ping()},delete:async()=>r.del(),
 onSnapshot(...a){return watch(()=>r.snap(),s=>JSON.stringify((DB[c]||{})[id]||null),a)}};return r}
function watch(get,sig,a){const next=a.find(x=>typeof x==='function');let last;const f=()=>{try{const s=get(),k=sig(s);if(k!==last){last=k;next(s)}}catch(e){console.warn(e)}};subs.add(f);setTimeout(f,20);return()=>subs.delete(f)}
const num=v=>v&&v.toMillis?v.toMillis():v&&v.__ts?v.__ts:v;
const test=(x,op,v)=>{x=num(x);v=num(v);return op==='=='?x===v:op==='!='?x!==v:op==='>'?x>v:op==='>='?x>=v:op==='<'?x<v:op==='<='?x<=v:op==='in'?v.includes(x):op==='array-contains'?(x||[]).includes(v):(x||[]).some(y=>v.includes(y))};
function col(c,w=[],ord,lim){let seen=new Map();const q={where:(f,op,v)=>col(c,[...w,[f instanceof FP?f.p.join('.'):f,op,v]],ord,lim),orderBy:(f,d)=>col(c,w,[f,d],lim),limit:n=>col(c,w,ord,n),limitToLast:n=>col(c,w,ord,n),startAfter:()=>q,
 doc:id=>doc(c,id||Math.random().toString(36).slice(2,12)),add:async v=>{const r=q.doc();r.write(v);return r},
 run(){let L=Object.entries(DB[c]||{}).filter(([,d])=>w.every(([f,op,v])=>test(f.split('.').reduce((o,k)=>o&&o[k],d),op,v)));if(ord){const[f,dir]=ord,s=dir==='desc'?-1:1;L.sort((a,b)=>(num(a[1][f])>num(b[1][f])?1:-1)*s)}if(lim)L=L.slice(0,lim);
  const docs=L.map(([id])=>doc(c,id).snap()),cur=new Map(L.map(([id,d])=>[id,JSON.stringify(d)])),ch=docs.filter(d=>seen.get(d.id)!==cur.get(d.id)).map(d=>({type:seen.has(d.id)?'modified':'added',doc:d}));seen.forEach((_,id)=>{if(!cur.has(id))ch.push({type:'removed',doc:doc(c,id).snap()})});seen=cur;
  return{docs,size:docs.length,empty:!docs.length,forEach:f=>docs.forEach(f),docChanges:()=>ch,metadata:meta,sig:JSON.stringify([...cur])}},
 get:async()=>q.run(),onSnapshot:(...a)=>watch(()=>q.run(),s=>s.sig,a)};return q}
const batch=()=>{const L=[],b={set:(r,v,o)=>(L.push(()=>r.write(v,o)),b),update:(r,...a)=>(L.push(()=>r.upd(a)),b),delete:r=>(L.push(()=>r.del()),b),commit:async()=>L.forEach(f=>f())};return b};
const db={collection:col,batch,runTransaction:async f=>{const b=batch(),r=await f({get:x=>x.get(),set:b.set,update:b.update,delete:b.delete});await b.commit();return r},enablePersistence:async()=>{},settings(){},waitForPendingWrites:async()=>{}};
const emp=!!window.DEMO_EMP,email=isStore?CU:emp?'juan@demo.test':O,user={email,uid:isStore?'demo-customer':emp?'demo-employee':'demo-owner',displayName:isStore?'Carla Customer':emp?'Juan Cruz':'Demo Owner',emailVerified:true,providerData:[],getIdToken:async()=>'demo',reload:async()=>{},updateProfile:async()=>{}};
const auth={currentUser:user,onAuthStateChanged:f=>(setTimeout(()=>f(user),50),()=>{}),onIdTokenChanged:()=>()=>{},signOut:async()=>alert('Sign out is turned off in the demo.'),setPersistence:async()=>{},signInWithEmailAndPassword:async()=>({user}),createUserWithEmailAndPassword:async()=>({user}),sendPasswordResetEmail:async()=>{}};
const app=n=>({name:n,auth:()=>auth,firestore:()=>db,functions:()=>fns,delete:async()=>{}}),fns={httpsCallable:()=>async()=>({data:{}})};
const F=()=>db;Object.assign(F,{FieldValue:{serverTimestamp:()=>new FV('ts'),increment:n=>new FV('inc',n),arrayUnion:(...a)=>new FV('union',a),arrayRemove:(...a)=>new FV('remove',a),delete:()=>new FV('del')},FieldPath:FP,Timestamp:{now:()=>out({__ts:Date.now()}),fromDate:x=>out({__ts:+x}),fromMillis:m=>out({__ts:m})}});
const A=()=>auth;A.Auth={Persistence:{}};A.EmailAuthProvider={credential:()=>({})};
window.firebase={apps:[],initializeApp:(c,n='[DEFAULT]')=>{const a=app(n);firebase.apps.push(a);return a},app:n=>app(n),auth:A,firestore:F,functions:()=>fns};
if(navigator.serviceWorker)navigator.serviceWorker.register=()=>new Promise(()=>{});
if(isStore&&!/[?&]store=/.test(location.search))history.replaceState(null,'','?store=DEMO');
addEventListener('DOMContentLoaded',()=>{const b=document.createElement('div');b.style.cssText='position:fixed;left:50%;transform:translateX(-50%);top:4px;z-index:100000;display:flex;gap:10px;align-items:center;background:#111;color:#fff;padding:4px 12px;border-radius:99px;font:600 12px system-ui;white-space:nowrap';
 const here=isStore?'store':window.DEMO_EMP?'emp':'pos';
 b.innerHTML='Demo '+[['pos','Owner POS','demo-pos.html'],['emp','Employee POS','demo-employee.html'],['store','Store','demo-store.html?store=DEMO']].filter(x=>x[0]!==here).map(x=>`<a style="color:#9cc2ff" target="_blank" href="${x[2]}">${x[1]}</a>`).join('')+'<button style="all:unset;cursor:pointer;color:#ffb4a8">Reset</button>';
 b.querySelector('button').onclick=()=>{if(confirm('Restore the original demo data?')){Object.keys(localStorage).filter(k=>k.startsWith('jia')).forEach(k=>localStorage.removeItem(k));location.reload()}};document.body.appendChild(b)})})();
