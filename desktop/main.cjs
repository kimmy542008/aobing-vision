const {app,BrowserWindow,ipcMain,dialog,nativeImage,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),dns=require('node:dns');
try{dns.setDefaultResultOrder('ipv4first')}catch{}
const root=__dirname,token=crypto.randomBytes(24).toString('hex');let win,server,base,settings;
const defaults={api:'https://api.changzhang.tv/api.php/provide/vod/from/changzhangm3u8/',live:''};
// jsDelivr first: raw.githubusercontent is frequently unreachable in mainland China.
const liveSubscriptions={
 中国:['https://cdn.jsdelivr.net/gh/kimmy542008/aobing-vision@main/android/resources/app/src/main/assets/aobing/live-global.m3u','https://raw.githubusercontent.com/kimmy542008/aobing-vision/main/android/resources/app/src/main/assets/aobing/live-global.m3u'],
 香港:['https://cdn.jsdelivr.net/gh/iptv-org/iptv@gh-pages/countries/hk.m3u','https://iptv-org.github.io/iptv/countries/hk.m3u'],
 台湾:['https://cdn.jsdelivr.net/gh/iptv-org/iptv@gh-pages/countries/tw.m3u','https://iptv-org.github.io/iptv/countries/tw.m3u'],
 体育:['https://cdn.jsdelivr.net/gh/iptv-org/iptv@gh-pages/categories/sports.m3u','https://iptv-org.github.io/iptv/categories/sports.m3u']
};
const blocked=/伦理|三级|两性|写真|福利|成人|情色|擦边/;
function valid(raw){const u=new URL(raw);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error('只支持 HTTP(S) 地址');return u.href}
const cacheRoot=()=>path.join(app.getPath('userData'),'cache');
const refreshing=new Map();
function cacheKey(prefix,value){return prefix+'-'+crypto.createHash('sha1').update(String(value)).digest('hex')}
function cacheRead(key){try{const j=JSON.parse(fs.readFileSync(path.join(cacheRoot(),key+'.json'),'utf8'));return j&&typeof j.t==='number'?j:null}catch{return null}}
function cacheWrite(key,value){try{fs.mkdirSync(cacheRoot(),{recursive:true});fs.writeFileSync(path.join(cacheRoot(),key+'.json'),JSON.stringify({t:Date.now(),v:value}))}catch{}}
function refreshCache(key,load){if(!refreshing.has(key)){const task=Promise.resolve().then(load).then(value=>{cacheWrite(key,value);return value}).finally(()=>refreshing.delete(key));refreshing.set(key,task)}return refreshing.get(key)}
// Show cached data instantly; refresh in the background once it is older than its TTL.
async function swr(key,ttl,load){const hit=cacheRead(key);if(hit){if(Date.now()-hit.t<ttl)return hit.v;refreshCache(key,load).catch(()=>{});return hit.v}return refreshCache(key,load)}
async function get(url,kind='text',timeout=10000,attempts=2){
 let last;
 for(let attempt=0;attempt<attempts;attempt++){
  try{
   const r=await fetch(valid(url),{signal:AbortSignal.timeout(timeout),headers:{'User-Agent':'Mozilla/5.0'}});
   if(!r.ok)throw Object.assign(Error('源返回 HTTP '+r.status),{status:r.status});
   return kind==='json'?await r.json():await r.text();
  }catch(err){
   last=err;
   if(err.status&&[403,404,444].includes(err.status))break;
   if(attempt+1<attempts)await new Promise(resolve=>setTimeout(resolve,350));
  }
 }
 throw last;
}
async function getFirst(urls,kind='text',timeout=8000){
 let last;
 for(const url of urls){try{return await get(url,kind,timeout,1)}catch(err){last=err}}
 throw last;
}
function parseM3u(s){let name='',group='电视直播',logo='',id='',out=[];for(const line of s.split(/\r?\n/)){let l=line.trim();if(l.startsWith('#EXTINF')){const comma=l.search(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);if(comma<0)continue;name=l.slice(comma+1);logo=l.match(/tvg-logo="([^"]*)"/)?.[1]||'';id=l.match(/tvg-id="([^"]*)"/)?.[1]||'';group=(l.match(/group-title="([^"]*)"/)||[])[1]||'电视直播'}else if(/^https?:\/\//.test(l)&&name){out.push({name,group,logo,id,url:l});name=''}}return out}
function catalogUrl(params={}){const u=new URL(settings.api);Object.entries(params).forEach(([k,v])=>u.searchParams.set(k,String(v)));return u.href}
async function fetchCatalog(url){const j=await get(url,'json');if(!Array.isArray(j.list))throw Error('此地址不是兼容的 JSON 点播接口');j.list=j.list.filter(v=>!blocked.test(v.type_name||''));if(j.class)j.class=j.class.filter(c=>!blocked.test(c.type_name||''));return j}
async function catalog(params={}){
 const url=catalogUrl(params);
 const ttl=params.wd?120000:params.ac==='detail'?300000:1800000;
 return swr(cacheKey('catalog',url),ttl,()=>fetchCatalog(url));
}
async function liveList(name){
 if(name&&Object.hasOwn(liveSubscriptions,name)){
  const urls=liveSubscriptions[name];
  return swr(cacheKey('live',name+'|'+urls[0]),1800000,async()=>parseM3u(await getFirst(urls)));
 }
 const custom=settings.live;
 if(custom)return swr(cacheKey('live',custom),1800000,async()=>parseM3u(await get(custom)));
 const channels=path.join(root,'assets/live-channels.json');
 return fs.existsSync(channels)?JSON.parse(fs.readFileSync(channels,'utf8')):parseM3u(fs.readFileSync(path.join(root,'assets/live.m3u'),'utf8'));
}
function openHongguoPage(url,title){
 const page=new BrowserWindow({parent:win,width:1160,height:840,title,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,partition:'persist:hongguo-official'}});
 page.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 page.webContents.on('will-navigate',(event,target)=>{if(!target.startsWith('https://'))event.preventDefault();});
 page.webContents.session.setPermissionRequestHandler((_,permission,callback)=>callback(permission==='fullscreen'));
 page.webContents.session.on('will-download',(_,item)=>item.cancel());
 page.loadURL(url).catch(()=>{});
 return true;
}
function cleanCache(){try{const cutoff=Date.now()-7*24*60*60*1000;for(const name of fs.readdirSync(cacheRoot())){const file=path.join(cacheRoot(),name);try{if(fs.statSync(file).mtimeMs<cutoff)fs.unlinkSync(file)}catch{}}}catch{}}
ipcMain.handle('tv',async(e,action,data)=>{if(e.sender!==win.webContents)throw Error('无效窗口');try{switch(action){case 'hongguo-search':return await swr(cacheKey('hongguo-search',String(data?.query||'').trim()+'|'+String(data?.page||1)),300000,()=>require('./hongguo.cjs').search(data?.query,data?.page));case 'hongguo-catalog':return await swr(cacheKey('hongguo-catalog',String(data)),600000,()=>require('./hongguo.cjs').catalog(data));case 'hongguo-search-page':{
 const query=String(data||'').trim();if(!query||Array.from(query).length>30)throw Error('请输入1–30个字符的搜索词');
 return openHongguoPage('https://hongguoduanju.com/search/'+encodeURIComponent(query),'红果漫剧 · 官网搜索结果');
}case 'hongguo-play':{
 if(typeof data!=='string'||!/^\d{1,30}$/.test(data))throw Error('剧集编号无效');
 return openHongguoPage('https://hongguoduanju.com/player/'+data,'红果漫剧 · 官方网页播放');
}case 'init':return {settings,base,version:app.getVersion()};case 'catalog':return await catalog(data);case 'live':return await liveList(data);case 'topic':{const urls={'NBA':'https://www.nba.com/watch','游戏':'https://live.bilibili.com/','舞蹈':'https://search.bilibili.com/all?keyword=舞蹈','广场舞':'https://search.bilibili.com/all?keyword=广场舞','养生操':'https://search.bilibili.com/all?keyword=养生操'};if(!urls[data])throw Error('无效专题');await shell.openExternal(urls[data]);return true}case 'save':settings={api:valid(data.api),live:data.live?valid(data.live):''};fs.writeFileSync(path.join(app.getPath('userData'),'sources.json'),JSON.stringify(settings,null,2));return settings;case 'reset':settings={...defaults};fs.writeFileSync(path.join(app.getPath('userData'),'sources.json'),JSON.stringify(settings));return settings;case 'import':{const result=await dialog.showOpenDialog(win,{properties:['openFile'],filters:[{name:'配置 JSON',extensions:['json']}]});if(result.canceled)return null;const j=JSON.parse(fs.readFileSync(result.filePaths[0],'utf8'));const site=(j.sites||[]).find(v=>v.type===1&&/^https?:/.test(v.api||''));const live=(j.lives||[]).find(v=>/^https?:/.test(v.url||''));return {api:site?.api||settings.api,live:live?.url||settings.live}}case 'fullscreen':win.setFullScreen(!win.isFullScreen());return true;default:throw Error('未知操作')}}catch(err){return {error:err.message}}});
async function proxy(req,res){let url;try{url=valid(new URL(req.url,'http://localhost').searchParams.get('url'));const headers={'User-Agent':'Mozilla/5.0'};if(req.headers.range)headers.Range=req.headers.range;const r=await fetch(url,{headers,signal:AbortSignal.timeout(30000)});res.setHeader('Access-Control-Allow-Origin','*');if(!r.ok){res.writeHead(r.status);res.end();return}const ct=r.headers.get('content-type')||'';if(/mpegurl/i.test(ct)||/\.m3u8(?:\?|$)/i.test(url)){let text=await r.text();const wrap=x=>base+'/proxy?url='+encodeURIComponent(new URL(x,r.url).href);text=text.split(/\r?\n/).map(l=>{if(l.startsWith('#'))return l.replace(/URI="([^"]+)"/g,(_,x)=>'URI="'+wrap(x)+'"');return l.trim()?wrap(l.trim()):l}).join('\n');res.writeHead(200,{'Content-Type':'application/vnd.apple.mpegurl'});res.end(text)}else{for(const k of ['content-type','content-length','content-range','accept-ranges'])if(r.headers.has(k))res.setHeader(k,r.headers.get(k));res.writeHead(r.status);const reader=r.body.getReader();res.on('close',()=>reader.cancel().catch(()=>{}));while(!res.destroyed){const {done,value}=await reader.read();if(done)break;if(!res.write(value))await new Promise(resolve=>{const done=()=>{res.off('drain',done);res.off('close',done);resolve()};res.once('drain',done);res.once('close',done)})}res.end()}}catch(err){if(!res.headersSent)res.writeHead(502);res.end('无法连接播放源')}}
app.whenReady().then(async()=>{cleanCache();try{settings={...defaults,...JSON.parse(fs.readFileSync(path.join(app.getPath('userData'),'sources.json'),'utf8'))}}catch{settings={...defaults}}server=http.createServer((req,res)=>{if(!req.url.startsWith('/'+token+'/proxy?')){res.writeHead(404);res.end();return}proxy(req,res)});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port+'/'+token;win=new BrowserWindow({width:1440,height:900,minWidth:1000,minHeight:680,backgroundColor:'#091323',title:'敖丙视界',icon:nativeImage.createFromPath(path.join(root,'assets/icon.png')),webPreferences:{preload:path.join(root,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());await win.loadFile('index.html');if(process.argv.includes('--smoke')){setTimeout(async()=>{if(process.argv.includes('--live-smoke')){await win.webContents.executeJavaScript("state.page='live';load()");await new Promise(r=>setTimeout(r,1500));}const result=await win.webContents.executeJavaScript(`({title:document.title,cards:document.querySelectorAll('.card').length,error:document.querySelector('#status').textContent,hls:typeof Hls})`);if(process.argv.includes('--playtest')){const test=fs.readFileSync(path.join(root,'playtest.js'),'utf8');result.playback=await win.webContents.executeJavaScript(test+';runPlaybackTest()');}fs.writeFileSync(path.join(root,'smoke.json'),JSON.stringify(result,null,2));try{const image=await win.webContents.capturePage();fs.writeFileSync(path.join(root,'preview.png'),image.toPNG())}catch(e){console.error('Capture:',e.message)}finally{app.quit()}},18000)}});
app.on('window-all-closed',()=>app.quit());app.on('before-quit',()=>server?.close());
