const express=require('express');
const http=require('http');
const {Server}=require('socket.io');
const crypto=require('crypto');

const app=express();
const server=http.createServer(app);
const io=new Server(server,{cors:{origin:true}});
app.use(express.static('public'));

const rooms=new Map();
const DEFAULT_WORDS=['astronaut','banana','castle','dragon','pizza','rainbow','guitar','volcano','robot','snowman','treasure','penguin','football','camera','lighthouse','pirate','rocket','mermaid','campfire','crown','fireworks','submarine','dinosaur','ice cream','popcorn','superhero','telescope','parachute','unicorn','skateboard','hamburger','toothbrush','sandcastle','wizard','jellyfish'];
const MAX_PLAYERS=12;

const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
const normalizeName=n=>String(n||'Player').trim().replace(/\s+/g,' ').slice(0,18)||'Player';
const cleanWords=value=>String(value||'').split(',').map(w=>w.trim().toLowerCase()).filter(w=>w.length>0&&w.length<=32).slice(0,200);
const makeCode=()=>crypto.randomBytes(3).toString('hex').toUpperCase();
const shuffle=a=>a.map(v=>[Math.random(),v]).sort((x,y)=>x[0]-y[0]).map(x=>x[1]);
const wordsFor=r=>r.settings.customOnly&&r.settings.customWords.length?r.settings.customWords:[...new Set([...r.settings.customWords,...DEFAULT_WORDS])];
const pickWord=r=>wordsFor(r)[Math.floor(Math.random()*wordsFor(r).length)];
const hintString=(word,reveals=0)=>word.split('').map((c,i)=>c===' '? '·': i<reveals?c:'_').join(' ');
const levenshtein=(a,b)=>{const prev=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){const cur=[i];for(let j=1;j<=b.length;j++)cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));for(let j=0;j<cur.length;j++)prev[j]=cur[j];}return prev[b.length]};
const isClose=(a,b)=>a!==b&&Math.max(a.length,b.length)<=24&&levenshtein(a,b)<=Math.max(2,Math.floor(Math.min(a.length,b.length)/3));
const scoreFor=(r,elapsed)=>Math.max(50,Math.round(1000*(1-elapsed/r.settings.drawtime)));

function publicPlayers(r){return [...r.players.values()].map(p=>({id:p.id,name:p.name,score:p.score,ready:p.ready}));}
function broadcastRoom(r){io.to(r.code).emit('room:update',{code:r.code,hostId:r.hostId,state:r.state,settings:r.settings,players:publicPlayers(r),round:r.round,totalRounds:r.settings.rounds,turnIndex:r.turnIndex,artistId:r.artistId,guessedCount:r.guessed?.size||0,playersToGuess:Math.max(0,r.players.size-1)});}
function broadcastScores(r){io.to(r.code).emit('scores:update',{players:[...r.players.values()].map(p=>({id:p.id,name:p.name,score:p.score}))});}
function clearTurnTimer(r){if(r.timer){clearTimeout(r.timer);r.timer=null;}}
function endGame(r){clearTurnTimer(r);r.state='finished';r.artistId=null;const ranking=[...r.players.values()].sort((a,b)=>b.score-a.score).map((p,i)=>({rank:i+1,id:p.id,name:p.name,score:p.score}));io.to(r.code).emit('game:finished',{players:ranking});broadcastRoom(r);}
function nextArtist(r){if(r.state==='finished')return;const ids=[...r.players.keys()];if(ids.length<2)return endGame(r);r.turnIndex++;if(r.turnIndex>=ids.length){r.turnIndex=0;r.round++;}if(r.round>r.settings.rounds)return endGame(r);startTurn(r);}
function startTurn(r){clearTurnTimer(r);r.state='playing';r.artistId=[...r.players.keys()][r.turnIndex];r.word=pickWord(r);r.guessed=new Set();r.startedAt=Date.now();r.hintReveals=0;r.canvasRevision=(r.canvasRevision||0)+1;r.options=shuffle([r.word,...shuffle(wordsFor(r).filter(w=>w!==r.word)).slice(0,2)]);io.to(r.code).emit('canvas:clear');io.to(r.code).emit('turn:start',{round:r.round,totalRounds:r.settings.rounds,artistId:r.artistId,artistName:r.players.get(r.artistId)?.name,options:r.options,duration:r.settings.drawtime,hints:hintString(r.word,0)});broadcastRoom(r);broadcastScores(r);r.timer=setTimeout(()=>endTurn(r,'timeout'),r.settings.drawtime*1000);}
function endTurn(r,reason='completed'){if(r.state!=='playing')return;clearTurnTimer(r);r.state='between';io.to(r.code).emit('turn:end',{word:r.word,reason});broadcastRoom(r);setTimeout(()=>{if(rooms.has(r.code))nextArtist(r)},1600);}

io.on('connection',socket=>{
  socket.on('room:create',({name,settings={}}={})=>{
    let code=makeCode();while(rooms.has(code))code=makeCode();
    const r={code,hostId:socket.id,state:'lobby',players:new Map(),round:0,turnIndex:-1,artistId:null,settings:{rounds:clamp(Number(settings.rounds)||5,2,10),drawtime:clamp(Number(settings.drawtime)||80,15,240),customWords:cleanWords(settings.customWords),customOnly:!!settings.customOnly}};
    rooms.set(code,r);socket.join(code);socket.data.room=code;socket.data.playerId=socket.id;
    r.players.set(socket.id,{id:socket.id,name:normalizeName(name),score:0,ready:true});
    socket.emit('room:created',{code});broadcastRoom(r);
  });
  socket.on('room:join',({code,name}={})=>{
    const r=rooms.get(String(code||'').trim().toUpperCase());
    if(!r)return socket.emit('error:msg','Room not found. Check the code or invite link.');
    if(r.state!=='lobby')return socket.emit('error:msg','That game has already started.');
    if(r.players.size>=MAX_PLAYERS)return socket.emit('error:msg','This room is full (12 players max).');
    const requested=normalizeName(name);const taken=new Set([...r.players.values()].map(p=>p.name.toLowerCase()));let final=requested;let i=2;while(taken.has(final.toLowerCase()))final=`${requested.slice(0,15)} ${i++}`;
    socket.join(r.code);socket.data.room=r.code;socket.data.playerId=socket.id;r.players.set(socket.id,{id:socket.id,name:final,score:0,ready:false});socket.emit('room:joined',{code:r.code,name:final});broadcastRoom(r);
  });
  socket.on('room:settings',({settings={}}={})=>{const r=rooms.get(socket.data.room);if(!r||r.hostId!==socket.id||r.state!=='lobby')return;r.settings.rounds=clamp(Number(settings.rounds)||5,2,10);r.settings.drawtime=clamp(Number(settings.drawtime)||80,15,240);r.settings.customWords=cleanWords(settings.customWords);r.settings.customOnly=!!settings.customOnly;broadcastRoom(r)});
  socket.on('room:ready',()=>{const r=rooms.get(socket.data.room);if(!r||r.state!=='lobby')return;const p=r.players.get(socket.id);if(!p)return;p.ready=!p.ready;broadcastRoom(r)});
  socket.on('game:start',()=>{const r=rooms.get(socket.data.room);if(!r||r.hostId!==socket.id||r.state!=='lobby'||r.players.size<2)return socket.emit('error:msg','At least 2 players are required.');r.players.forEach(p=>{p.score=0;p.ready=true});r.round=1;r.turnIndex=0;startTurn(r)});
  socket.on('word:choose',({word}={})=>{const r=rooms.get(socket.data.room);if(!r||r.state!=='playing'||r.artistId!==socket.id||!r.options?.includes(word))return;r.word=word;r.options=null;io.to(r.code).emit('turn:chosen',{artistId:r.artistId,hints:hintString(r.word,0)});});
  socket.on('draw:stroke',data=>{const r=rooms.get(socket.data.room);if(!r||r.state!=='playing'||r.artistId!==socket.id)return;if(!data||typeof data!=='object')return;socket.to(r.code).emit('draw:stroke',data)});
  socket.on('draw:clear',()=>{const r=rooms.get(socket.data.room);if(r&&r.state==='playing'&&r.artistId===socket.id)io.to(r.code).emit('canvas:clear')});
  socket.on('guess',({text}={})=>{const r=rooms.get(socket.data.room);if(!r||r.state!=='playing'||r.artistId===socket.id||r.guessed.has(socket.id))return;const p=r.players.get(socket.id);const g=String(text||'').trim().toLowerCase().slice(0,60);if(!g)return;io.to(r.code).emit('chat:guess',{id:socket.id,name:p.name,text:String(text).trim().slice(0,60)});if(g===r.word.toLowerCase()){const elapsed=(Date.now()-r.startedAt)/1000;const pts=scoreFor(r,elapsed);p.score+=pts;r.guessed.add(socket.id);const artist=r.players.get(r.artistId);if(artist)artist.score+=Math.round(pts*0.35);socket.emit('guess:correct',{points:pts});io.to(r.code).emit('player:guessed',{id:p.id,name:p.name,points:pts});broadcastScores(r);broadcastRoom(r);if(r.guessed.size>=r.players.size-1)endTurn(r,'everyone-guessed');}else if(isClose(g,r.word.toLowerCase()))socket.emit('guess:close');else socket.emit('guess:wrong')});
  socket.on('disconnect',()=>{const r=rooms.get(socket.data.room);if(!r)return;r.players.delete(socket.id);if(r.players.size===0){clearTurnTimer(r);rooms.delete(r.code);return}if(r.hostId===socket.id)r.hostId=[...r.players.keys()][0];if(r.state==='playing'&&r.artistId===socket.id)endTurn(r,'artist-left');broadcastRoom(r);broadcastScores(r)});
});

// Progressive hint reveal: a couple of letters near the end of a turn.
setInterval(()=>{for(const r of rooms.values()){if(r.state!=='playing'||!r.word)continue;const elapsed=(Date.now()-r.startedAt)/1000;const ratio=elapsed/r.settings.drawtime;const target=ratio>.78?Math.max(1,Math.ceil(r.word.replace(/ /g,'').length*.35)):ratio>.55?Math.max(1,Math.ceil(r.word.replace(/ /g,'').length*.15)):0;if(target>r.hintReveals){r.hintReveals=target;io.to(r.code).emit('hint:update',{hints:hintString(r.word,target)})}}},500);

const port=process.env.PORT||3000;
server.listen(port,()=>console.log(`Scribble Party running on http://localhost:${port}`));
