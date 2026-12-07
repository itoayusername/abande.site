// Zero-dependency relay + static server for the photobooth.  Run: node server.js
const http=require('http'),fs=require('fs'),path=require('path');
const PORT=process.env.PORT||3000, PUB=path.join(__dirname,'public');
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp'};
const rooms=new Map(); // room -> {clients:Set<res>, state:string|null}
const okRoom=r=>/^[a-z0-9]{4,32}$/.test(r||'');
function room(r){if(!rooms.has(r))rooms.set(r,{clients:new Set(),state:null});return rooms.get(r)}

http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x'),r=u.searchParams.get('room');
  if(u.pathname==='/events'&&okRoom(r)){
    const R=room(r);
    if(R.clients.size>=10){res.writeHead(429);return res.end()}
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});
    res.write('retry: 2000\n\n'); if(R.state)res.write(`data: ${R.state}\n\n`);
    R.clients.add(res);
    const hb=setInterval(()=>res.write(': hb\n\n'),20000);
    req.on('close',()=>{clearInterval(hb);R.clients.delete(res);if(!R.clients.size&&!R.state)rooms.delete(r)});
    return;
  }
  if(u.pathname==='/msg'&&req.method==='POST'&&okRoom(r)){
    let body='';
    req.on('data',c=>{body+=c;if(body.length>3e6){res.writeHead(413).end();req.destroy()}});
    req.on('end',()=>{
      let m;try{m=JSON.parse(body)}catch{return res.writeHead(400).end()}
      const s=JSON.stringify(m),R=room(r);
      if(m.type==='state')R.state=s;
      for(const c of R.clients)c.write(`data: ${s}\n\n`);
      res.writeHead(204).end();
    });
    return;
  }
  // static
  let p=u.pathname==='/'?'/index.html':u.pathname;
  const f=path.normalize(path.join(PUB,p));
  if(!f.startsWith(PUB)){res.writeHead(403);return res.end()}
  fs.readFile(f,(e,d)=>{if(e){res.writeHead(404);return res.end('Not found')}
    res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream'});res.end(d)});
}).listen(PORT,()=>console.log('Photobooth on http://localhost:'+PORT));
