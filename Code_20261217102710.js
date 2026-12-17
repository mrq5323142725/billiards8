/*
 * 中式八球 · 单文件版（服务端 + 前端全在一个文件里）
 * 部署：npm install ws && node server.js
 * 环境变量 PORT 可自定义端口，默认 3000
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const CERT_DIR = path.join(__dirname, 'certs');

/* ============ 规则引擎 ============ */
const BALL = { CUE: 0, EIGHT: 8 };
const groupOf = (n) => (n === 0 ? 'cue' : n <= 7 ? 'solid' : n === 8 ? 'eight' : 'stripe');

function makeRack() {
  const onTable = new Set();
  for (let i = 1; i <= 15; i++) onTable.add(i);
  return { onTable, group: null, winner: null, foul: false, freeBall: false };
}

function applyShot(state, pocketed, cueFoul) {
  const res = { turnContinues: false, groupAssigned: null, winner: null, foul: false, freeBall: false, reason: '' };
  const pots = new Set(pocketed.filter((n) => n >= 0 && n <= 15));
  const eightPotted = pots.has(8);
  const cuePotted = cueFoul || pots.has(0);

  if (cuePotted) { res.foul = true; res.freeBall = true; res.reason = '母球落袋/出界，犯规'; }

  if (eightPotted) {
    if (state.group === null) { res.winner = 'other'; res.reason = '开球阶段打进黑八，判负'; return res; }
    const cleared = [...state.onTable].every((n) => n === 8 || groupOf(n) === state.group);
    if (cleared && !cuePotted) { res.winner = 'current'; res.reason = '合法打进黑八，获胜'; }
    else { res.winner = 'other'; res.reason = cuePotted ? '打黑八时母球入袋，判负' : '本组未清完就打进黑八，判负'; }
    return res;
  }

  if (state.group === null && pots.size > 0) {
    let s = 0, t = 0;
    pots.forEach((n) => { if (n >= 1 && n <= 7) s++; if (n >= 9 && n <= 15) t++; });
    if (s > 0 && t === 0) state.group = 'solid';
    else if (t > 0 && s === 0) state.group = 'stripe';
    if (state.group) { res.groupAssigned = state.group; res.reason = `球台已定：${state.group === 'solid' ? '全色(1-7)' : '半色(9-15)'}`; }
  }

  const myGroup = state.group;
  const myBalls = [];
  pots.forEach((n) => { if (myGroup && groupOf(n) === myGroup) myBalls.push(n); });
  const otherBalls = [];
  pots.forEach((n) => { if (myGroup && groupOf(n) !== myGroup && n !== 0 && n !== 8) otherBalls.push(n); });

  if (res.foul) { res.turnContinues = false; return res; }
  if (myBalls.length > 0) { res.turnContinues = true; res.reason = res.reason || `打进${myBalls.join(',')}号，继续击球`; }
  else if (otherBalls.length > 0) { res.turnContinues = false; res.reason = `打进对手球${otherBalls.join(',')}号，换手`; }
  else { res.turnContinues = false; res.reason = res.reason || '未进球，换手'; }
  return res;
}

/* ============ 房间管理 ============ */
const rooms = new Map();
const genCode = () => String(Math.floor(100000 + Math.random() * 900000));

function createRoom(hostId, hostName) {
  let code = genCode(); while (rooms.has(code)) code = genCode();
  const room = {
    code, host: hostId, guest: null, players: {},
    state: makeRack(), turn: hostId, ready: new Set(),
    status: 'waiting', log: [], breakeDone: false,
  };
  room.players[hostId] = { id: hostId, name: hostName || '房主', seat: 'host', ready: false };
  rooms.set(code, room);
  return room;
}
function joinRoom(code, id, name) {
  const r = rooms.get(code);
  if (!r) return { err: '房间不存在' };
  if (r.guest && r.guest !== id) return { err: '房间已满' };
  if (!r.guest) { r.guest = id; r.players[id] = { id, name: name || '好友', seat: 'guest', ready: false }; }
  return { room: r };
}
function broadcast(r, msg) { const s = JSON.stringify(msg); Object.values(r.players).forEach((p) => { const c = clients.get(p.id); if (c && c.readyState === 1) c.send(s); }); }
function snapshot(r) {
  return { t: 'state', code: r.code, status: r.status, players: Object.values(r.players), turn: r.turn,
    group: r.state.group, onTable: [...r.state.onTable], winner: r.state.winner, ready: [...r.ready], log: r.log.slice(-8) };
}

const clients = new Map();
let nextId = 1;

const wss = new WebSocketServer({ noServer: true });

wss.on('connection', (ws) => {
  const id = 'p' + nextId++;
  clients.set(id, ws);
  let roomCode = null;
  ws.send(JSON.stringify({ t: 'hello', id }));

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const name = (m.name || '').toString().slice(0, 12);

    if (m.t === 'create') {
      const r = createRoom(id, name); roomCode = r.code; r.ready.clear();
      ws.send(JSON.stringify({ t: 'created', code: r.code })); broadcast(r, snapshot(r));
    }
    if (m.t === 'join') {
      const res = joinRoom((m.code || '').toString().toUpperCase(), id, name);
      if (res.err) { ws.send(JSON.stringify({ t: 'error', msg: res.err })); return; }
      roomCode = res.room.code; broadcast(res.room, snapshot(res.room));
    }
    if (m.t === 'ready') {
      const r = rooms.get(roomCode); if (!r) return;
      r.ready.add(id); r.players[id].ready = true;
      if (r.guest && r.ready.has(r.host) && r.ready.has(r.guest)) {
        r.state = makeRack(); r.status = 'playing'; r.turn = r.host; r.log = ['开球！']; r.ready.clear();
        Object.values(r.players).forEach((p) => (p.ready = false));
      }
      broadcast(r, snapshot(r));
    }
    if (m.t === 'shot') {
      const r = rooms.get(roomCode); if (!r || r.status !== 'playing' || r.turn !== id) return;
      const pots = Array.isArray(m.pocketed) ? m.pocketed : [];
      const cueFoul = !!m.cueFoul;
      const before = r.state.group;
      const res = applyShot(r.state, pots, cueFoul);
      pots.forEach((n) => { if (n >= 0 && n <= 15) r.state.onTable.delete(n); });
      r.log.push(res.reason || '');
      if (res.winner) { r.status = 'over'; r.state.winner = res.winner === 'current' ? r.players[id].name : (r.players[r.host].id === id ? r.players[r.guest]?.name : r.players[r.host].name); r.log.push(`${r.state.winner} 获胜！`); }
      else if (res.groupAssigned && before === null) { /* 定组后继续 */ }
      r.turn = res.turnContinues ? id : (r.turn === r.host ? (r.guest || r.host) : r.host);
      broadcast(r, snapshot(r));
    }
    if (m.t === 'restart') {
      const r = rooms.get(roomCode); if (!r) return;
      r.state = makeRack(); r.status = 'waiting'; r.turn = r.host; r.log = ['重新开始']; r.ready.clear();
      Object.values(r.players).forEach((p) => (p.ready = false));
      broadcast(r, snapshot(r));
    }
    if (m.t === 'leave') {
      const r = rooms.get(roomCode);
      if (r) { if (r.host === id) { rooms.delete(r.code); } else if (r.guest === id) { r.guest = null; delete r.players[id]; broadcast(r, { t: 'peerLeft' }); } }
      roomCode = null;
    }
  });

  ws.on('close', () => {
    clients.delete(id);
    if (roomCode) { const r = rooms.get(roomCode); if (r) { if (r.host === id) rooms.delete(r.code); else if (r.guest === id) { r.guest = null; delete r.players[id]; broadcast(r, { t: 'peerLeft' }); } } }
  });
});

/* ============ 前端页面（内嵌） ============ */
const HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>中式八球 · 双人联机</title>
<style>
*{margin:0;padding:0;box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{height:100%;overflow:hidden;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#0f5c3f;color:#1e293b;touch-action:none}
#app{position:relative;width:100vw;height:100vh;display:flex;align-items:center;justify-content:center}
.screen{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;padding:16px;background:linear-gradient(160deg,#12b376,#0d8a58)}
.screen.on{display:flex}
.card{background:#fff;border-radius:18px;padding:20px;width:min(420px,92vw);box-shadow:0 10px 30px rgba(0,0,0,.25)}
h1{font-size:24px;text-align:center;color:#0f5c3f;margin-bottom:4px}
.sub{text-align:center;font-size:12px;color:#64748b;margin-bottom:14px}
.btn{display:block;width:100%;padding:13px;border:0;border-radius:12px;background:#16a34a;color:#fff;font-size:16px;font-weight:600;margin-top:10px}
.btn.sec{background:#e2e8f0;color:#334155}.btn.sm{padding:9px;font-size:14px;margin-top:6px}
input{width:100%;padding:12px;border:2px solid #e2e8f0;border-radius:12px;font-size:18px;text-align:center;letter-spacing:2px;margin-top:8px;outline:none}
input:focus{border-color:#16a34a}
.code{font-size:34px;font-weight:800;letter-spacing:6px;color:#0f5c3f;text-align:center;padding:10px;background:#dcfce7;border-radius:12px;margin:10px 0}
.row{display:flex;gap:8px}.row>*{flex:1}
.msg{font-size:12px;color:#ef4444;text-align:center;margin-top:8px;min-height:16px}
/* 游戏界面 横屏 */
#game{background:#0b3d2e;flex-direction:row;padding:8px;gap:8px}
#game.on{display:flex}
.side{width:132px;display:flex;flex-direction:column;gap:6px;flex-shrink:0}
.pbox{background:rgba(255,255,255,.92);border-radius:10px;padding:7px 8px;font-size:11px}
.pbox.me{border:2px solid #16a34a}.pbox.turn{border:2px solid #f59e0b;background:#fffbeb}
.pbox b{font-size:13px}.tag{display:inline-block;padding:1px 6px;border-radius:6px;background:#e2e8f0;font-size:10px;margin-left:4px}
#mid{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;min-width:0}
#cwrap{position:relative;width:100%;flex:1;display:flex;align-items:center;justify-content:center}
canvas{background:#0d7a4f;border-radius:10px;max-width:100%;max-height:100%;touch-action:none}
#log{background:rgba(0,0,0,.35);color:#e2f5ea;font-size:10px;border-radius:8px;padding:4px 8px;width:100%;max-height:52px;overflow:hidden;line-height:1.5}
#ctrl{background:rgba(255,255,255,.92);border-radius:10px;padding:6px 8px;width:100%}
.pots{display:flex;flex-wrap:wrap;gap:3px;margin:4px 0}
.pb{width:22px;height:22px;border-radius:50%;font-size:9px;color:#fff;display:flex;align-items:center;justify-content:center;border:2px solid transparent;cursor:pointer;font-weight:700}
.pb.sel{border-color:#ef4444;transform:scale(1.15)}
.pb.k{background:#fde047;color:#333}.pb.s{background:#3b82f6}.pb.t{background:#ef4444}.pb.e{background:#111}.pb.c{background:#fff;color:#999}
.lbl{font-size:10px;color:#475569;margin:2px 0 1px}
input[type=range]{width:100%}
.rotate{position:fixed;inset:0;background:#0f5c3f;color:#fff;display:none;align-items:center;justify-content:center;flex-direction:column;text-align:center;padding:24px;font-size:15px;z-index:99}
@media (orientation:portrait) and (max-width:900px){.rotate{display:flex}}
#musicBtn{position:fixed;top:8px;right:8px;z-index:50;background:rgba(255,255,255,.85);border:0;border-radius:50%;width:34px;height:34px;font-size:16px}
#over .card{text-align:center}
.win{font-size:26px;font-weight:800;color:#16a34a;margin:8px 0}
</style></head>
<body>
<button id="musicBtn">🔊</button>
<div id="app">
 <!-- 开始界面 -->
 <div class="screen on" id="start">
  <div class="card">
   <h1>🎱 中式八球</h1><div class="sub">双人联机 · 横屏游玩 · 微信可玩</div>
   <input id="myName" placeholder="输入你的昵称" maxlength="12" style="font-size:15px">
   <button class="btn" id="btnCreate">创建房间</button>
   <div class="row" style="margin-top:10px">
    <input id="inCode" placeholder="房间号" maxlength="6" style="text-transform:uppercase">
    <button class="btn sm" id="btnJoin" style="flex:0 0 90px;margin-top:8px">加入</button>
   </div>
   <div class="msg" id="startMsg"></div>
  </div>
 </div>
 <!-- 房间等待 -->
 <div class="screen" id="room">
  <div class="card" style="text-align:center">
   <h1>房间号</h1><div class="code" id="roomCode">------</div>
   <div class="sub">把房间号发给好友，让他输入加入</div>
   <div id="plist" style="font-size:13px;margin:10px 0"></div>
   <button class="btn" id="btnReady">准备</button>
   <button class="btn sec sm" id="btnQuit">返回</button>
   <div class="msg" id="roomMsg"></div>
  </div>
 </div>
 <!-- 游戏界面 -->
 <div class="screen" id="game">
  <div class="side">
   <div class="pbox" id="p1"><b>玩家1</b> <span class="tag">等待</span></div>
   <div class="pbox" id="p2"><b>玩家2</b> <span class="tag">等待</span></div>
   <button class="btn sm sec" id="btnFoul">白球犯规</button>
   <button class="btn sm" id="btnShoot">确认击球</button>
   <button class="btn sm sec" id="btnClear">清空选择</button>
  </div>
  <div id="mid">
   <div id="cwrap"><canvas id="cv"></canvas></div>
   <div id="log"></div>
   <div id="ctrl">
    <div class="lbl">此杆进袋球（点选球号）：</div>
    <div class="pots" id="pots"></div>
    <div class="lbl">力度</div>
    <input type="range" id="power" min="20" max="100" value="60">
   </div>
  </div>
 </div>
 <!-- 结算 -->
 <div class="screen" id="over">
  <div class="card">
   <div class="win" id="winTxt">获胜</div>
   <div class="sub" id="winReason"></div>
   <button class="btn" id="btnAgain">再来一局</button>
   <button class="btn sec sm" id="btnBack">回到首页</button>
  </div>
 </div>
</div>
<div class="rotate">📱 请横屏游玩<br><span style="font-size:12px;opacity:.8">把手机横过来体验更好</span></div>
<script>
/* ====== 音乐：Web Audio 现场合成 ====== */
const Audio2={ctx:null,on:true,timer:null,step:0,
 init(){if(this.ctx)return;try{this.ctx=new (window.AudioContext||webkitAudioContext)()}catch(e){}},
 notes:[440,0,523,659,587,0,494,440,392,0,440,523,494,0,392,330],
 bass:[110,110,131,131,98,98,110,110,110,110,131,131,147,131,110,98],
 play(){if(!this.on||!this.ctx)return;const t=this.ctx.currentTime,i=this.step%16;
  const n=this.notes[i];if(n){const o=this.ctx.createOscillator(),g=this.ctx.createGain();
   o.type='triangle';o.frequency.value=n;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.12,t+.02);
   g.gain.exponentialRampToValueAtTime(.001,t+.28);o.connect(g);g.connect(this.ctx.destination);o.start(t);o.stop(t+.3)}
  const b=this.bass[i%this.bass.length];if(b){const o=this.ctx.createOscillator(),g=this.ctx.createGain();
   o.type='sine';o.frequency.value=b;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.16,t+.02);
   g.gain.exponentialRampToValueAtTime(.001,t+.22);o.connect(g);g.connect(this.ctx.destination);o.start(t);o.stop(t+.25)}
  if(i%4===0){const g=this.ctx.createGain();g.gain.setValueAtTime(.05,t);g.gain.exponentialRampToValueAtTime(.001,t+.05);
   const o=this.ctx.createOscillator();o.type='square';o.frequency.value=8000;o.connect(g);g.connect(this.ctx.destination);o.start(t);o.stop(t+.06)}
  this.step++},
 start(){this.init();if(!this.ctx||this.timer)return;this.ctx.resume();this.timer=setInterval(()=>this.play(),214)},
 stop(){if(this.timer){clearInterval(this.timer);this.timer=null}},
 toggle(){this.on=!this.on;if(this.on)this.start();else this.stop();return this.on}};
document.getElementById('musicBtn').onclick=function(){this.textContent=Audio2.toggle()?'🔊':'🔇'};
let started=false;
document.addEventListener('touchstart',()=>{if(!started){started=true;Audio2.start()}},{once:true});
document.addEventListener('click',()=>{if(!started){started=true;Audio2.start()}},{once:true});

/* ====== 网络 ====== */
const WS=(location.protocol==='https:'?'wss':'ws')+'://'+location.host;
let ws=null,myId=null,room=null,sel=new Set(),cueFoul=false;
const $=id=>document.getElementById(id);
function show(id){['start','room','game','over'].forEach(s=>$(s).classList.toggle('on',s===id))}
function send(o){if(ws&&ws.readyState===1)ws.send(JSON.stringify(o))}
function connect(){return new Promise(res=>{ws=new WebSocket(WS);
 ws.onopen=()=>res();ws.onmessage=e=>handle(JSON.parse(e.data));
 ws.onclose=()=>setTimeout(connect,1500)})}
$('btnCreate').onclick=async()=>{await connect();send({t:'create',name:$('myName').value})};
$('btnJoin').onclick=async()=>{const c=$('inCode').value.trim().toUpperCase();if(!c)return;
 await connect();send({t:'join',code:c,name:$('myName').value})};
$('btnReady').onclick=()=>send({t:'ready'});
$('btnAgain').onclick=()=>send({t:'restart'});
$('btnBack').onclick=()=>{send({t:'leave'});show('start')};
$('btnQuit').onclick=()=>{send({t:'leave'});show('start')};
$('btnFoul').onclick=function(){cueFoul=!cueFoul;this.style.background=cueFoul?'#ef4444':'';this.style.color=cueFoul?'#fff':'';draw()};
$('btnClear').onclick=()=>{sel.clear();cueFoul=false;$('btnFoul').style.background='';$('btnFoul').style.color='';draw()};
$('btnShoot').onclick=()=>{if(!room)return;if(room.turn!==myId){toast('还没轮到你') ;return}
 shootAnim(()=>{send({t:'shot',pocketed:[...sel],cueFoul});sel.clear();cueFoul=false;$('btnFoul').style.background='';$('btnFoul').style.color=''})};
function toast(m){const e=$('startMsg');$('startMsg').textContent=m;setTimeout(()=>{if($('startMsg').textContent===m)$('startMsg').textContent=''},1500)}

function handle(m){
 if(m.t==='hello'){myId=m.id}
 else if(m.t==='created'){$('roomCode').textContent=m.code;show('room')}
 else if(m.t==='error'){$('startMsg').textContent=m.msg}
 else if(m.t==='state'){room=m;render()}
 else if(m.t==='peerLeft'){$('roomMsg').textContent='好友已离开'}}
function render(){
 if(!room)return;
 if(room.status==='waiting'||room.status==='over'){
  if(room.status==='waiting'){show('room');$('roomCode').textContent=room.code;
   $('plist').innerHTML=room.players.map(p=>p.name+(p.ready?' ✅':'')).join('　vs　')||'';}
 }
 if(room.status==='playing'){show('game');
  const ps=room.players,a=ps[0],b=ps[1];
  const box=(p,el)=>{const g=p.group||(room.group==='solid'?'全色':room.group==='stripe'?'半色':'未定');
   $(el).className='pbox'+(p.id===myId?' me':'')+(room.turn===p.id?' turn':'');
   $(el).innerHTML='<b>'+p.name+'</b> <span class="tag">'+g+'</span>'+(room.turn===p.id?'<br><span style="color:#d97706">●击球中</span>':'');};
  if(a)box(a,'p1');if(b)box(b,'p2');
  $('log').innerHTML=(room.log||[]).slice(-3).join('<br>');
  drawPots();draw()}
 if(room.status==='over'){show('over');
  const me=room.players.find(p=>p.id===myId);
  $('winTxt').textContent=(room.winner===me?.name)?'🎉 你赢了！':'😅 你输了';
  $('winReason').textContent=(room.log||[]).slice(-2).join(' ');}
}
function drawPots(){const c=$('pots');c.innerHTML='';
 const nums=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15];
 nums.forEach(n=>{const d=document.createElement('div');d.className='pb '+(n===8?'e':n<=7?'s':'t')+(sel.has(n)?' sel':'');
  d.textContent=n;d.onclick=()=>{if(room&&room.turn!==myId)return;sel.has(n)?sel.delete(n):sel.add(n);drawPots();draw()};c.appendChild(d)});
 const w=document.createElement('div');w.className='pb c'+(cueFoul?' sel':'');w.textContent='白';w.style.fontSize='8px';
 w.onclick=()=>{$('btnFoul').click();drawPots()};c.appendChild(w)}

/* ====== 台面渲染 ====== */
const cv=$('cv'),ctx=cv.getContext('2d');
let W=0,H=0,cue={x:0,y:0},aim=0,pow=0.6,ballPos={},anim=null;
const COL=n=>n===0?'#fff':n<=7?(n===1?'#ffd400':n===2?'#1d4ed8':n===3?'#ef4444':n===4?'#7c3aed':n===5?'#f97316':n===6?'#15803d':n===7?'#7f1d1d'):n===8?'#111':(n===9?'#ffd400':n===10?'#1d4ed8':n===11?'#ef4444':n===12?'#7c3aed':n===13?'#f97316':n===14?'#15803d':n===15?'#7f1d1d');
function resize(){const p=cv.parentElement;W=Math.min(p.clientWidth,760);H=Math.min(p.clientHeight,440);
 cv.width=W;cv.height=H;const r=W/H;cv.style.width=(r>1.6?W:W)+'px';
 if(!Object.keys(ballPos).length)resetBalls()}
function resetBalls(){ballPos={};for(let i=1;i<=15;i++)ballPos[i]={x:W*0.62+(Math.random()*W*0.2),y:H*0.3+(Math.random()*H*0.4),v:0};cue={x:W*0.25,y:H*0.5};aim=0}
window.addEventListener('resize',resize);
function draw(){
 if(!W)resize();ctx.clearRect(0,0,W,H);
 ctx.fillStyle='#0d7a4f';ctx.fillRect(0,0,W,H);
 ctx.strokeStyle='#8b5a2b';ctx.lineWidth=6;ctx.strokeRect(14,14,W-28,H-28);
 ctx.strokeStyle='rgba(255,255,255,.35)';ctx.lineWidth=1;ctx.beginPath();ctx.arc(W*0.25,H*0.5,12,0,7);ctx.stroke();
 // 球
 const R=Math.max(7,W*0.017);
 for(const[k,p]of Object.entries(ballPos)){const n=+k;if(room&&room.onTable&&!room.onTable.has(n))continue;
  ctx.beginPath();ctx.arc(p.x,p.y,R,0,7);ctx.fillStyle=COL(n);ctx.fill();
  if(n!==0&&n!==8){ctx.fillStyle='#fff';ctx.beginPath();ctx.arc(p.x,p.y,R*0.5,0,7);ctx.fill();ctx.fillStyle='#111';ctx.font=R*0.7+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(n,p.x,p.y)}
  if(n===8){ctx.fillStyle='#fff';ctx.beginPath();ctx.arc(p.x,p.y,R*0.4,0,7);ctx.fill();ctx.fillStyle='#111';ctx.font=R*0.6+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('8',p.x,p.y)}}
 // 母球
 const canShoot=room&&room.turn===myId&&room.status==='playing';
 ctx.beginPath();ctx.arc(cue.x,cue.y,R,0,7);ctx.fillStyle='#fff';ctx.fill();ctx.strokeStyle=canShoot?'#f59e0b':'#ccc';ctx.lineWidth=2;ctx.stroke();
 if(canShoot){const L=30+pow*40;ctx.strokeStyle='rgba(255,255,255,.7)';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(cue.x,cue.y);ctx.lineTo(cue.x+Math.cos(aim)*L,cue.y+Math.sin(aim)*L);ctx.stroke();
  ctx.fillStyle='rgba(245,158,11,.8)';ctx.beginPath();ctx.arc(cue.x-Math.cos(aim)*pow*20,cue.y-Math.sin(aim)*pow*20,R*0.5,0,7);ctx.fill()}}
// 触摸瞄准
let drag=null;
cv.addEventListener('touchstart',e=>{if(!room||room.turn!==myId)return;const t=e.touches[0],r=cv.getBoundingClientRect();
 drag={x:t.clientX-r.left,y:t.clientY-r.top};e.preventDefault()},{passive:false});
cv.addEventListener('touchmove',e=>{if(!drag)return;const t=e.touches[0],r=cv.getBoundingClientRect();
 const x=t.clientX-r.left,y=t.clientY-r.top;aim=Math.atan2(y-cue.y,x-cue.x);
 const d=Math.hypot(x-cue.x,y-cue.y);pow=Math.max(.2,Math.min(1,d/120));$('power').value=pow*100;draw();e.preventDefault()},{passive:false});
cv.addEventListener('touchend',()=>drag=null);
$('power').oninput=function(){pow=this.value/100;draw()};
// 击球动画
function shootAnim(cb){const dx=Math.cos(aim),dy=Math.sin(aim);let s=0;const max=pow*60;
 cancelAnimationFrame(anim);
 function f(){s+=4;cue.x+=dx*4;cue.y+=dy*4;if(s<max){anim=requestAnimationFrame(f)}else{cue.x=W*0.25;cue.y=H*0.5;draw();cb&&cb()}}
 f()}
resize();draw();
</script></body></html>`;

/* ============ HTTP + HTTPS/WSS ============ */
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(HTML);
});

server.on('upgrade', (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

// 本地自签证书（有 certs 目录则自动启用 HTTPS/WSS）
let sslReady = false;
try {
  const key = fs.readFileSync(path.join(CERT_DIR, 'key.pem'));
  const cert = fs.readFileSync(path.join(CERT_DIR, 'cert.pem'));
  https.createServer({ key, cert }, (req, res) => { res.writeHead(301, { Location: 'https://' + req.headers.host + req.url }); res.end(); });
  require('https').createServer({ key, cert }, server);
  sslReady = true;
} catch (e) { sslReady = false; }

server.listen(PORT, () => {
  console.log('中式八球服务已启动: http://localhost:' + PORT);
  console.log('WSS: 部署到支持 HTTPS 的平台（Render/Railway）后自动启用 wss://');
  if (!sslReady) console.log('提示：本地未找到 certs/key.pem，使用 ws://（本地测试足够）');
});
