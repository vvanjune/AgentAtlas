// Run with Electron after building. The optional argument is an extracted app.asar.
const { app, dialog, shell, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'AgentAtlas 测试 '));
const dest = path.join(root, '归档');
fs.mkdirSync(dest);
app.setPath('userData', root);
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
Object.assign(process.env, {
  AGENT_ATLAS_DATA_DIR: root, AGENT_ATLAS_CODEX_DIR: path.join(root, 'codex'),
  AGENT_ATLAS_WORKBUDDY_DIR: path.join(root, 'wb'), AGENT_ATLAS_ANTIGRAVITY_DIR: path.join(root, 'ag'),
});
delete process.env.ATLAS_DEV_URL;
delete process.env.ATLAS_SMOKE_DIR;
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
  enabledAgents: ['codex'], autoSyncOnStartup: false, backgroundWatchEnabled: false,
  defaultLayoutView: 'gallery', defaultMergeMultiFormat: false,
}));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dest] });
shell.openPath = async () => '';
let queries = 0;
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => handle(channel, (...args) => {
  if (channel === 'atlas:queryBranchArtifacts') ++queries;
  return fn(...args);
});
function seed() {
  const db = new DatabaseSync(path.join(root, 'atlas.db'));
  db.exec("INSERT INTO projects VALUES('p','codex','p','模拟项目','project','project',1,1); INSERT INTO sessions(id,agent_type,external_id,title,project_id,created_at_ms,updated_at_ms) VALUES('s','codex','s','模拟会话','p',1,1)");
  const insert = db.prepare("INSERT INTO artifacts(id,canonical_path,file_name,ext,category,role,mtime_ms,first_seen_ms,last_seen_ms) VALUES(?,?,?,'.csv','data','deliverable',?,1,?)");
  const event = db.prepare("INSERT INTO artifact_events(id,artifact_id,session_id,agent_type,event_type,extraction_tier,confidence,occurred_at_ms) VALUES(?,?,'s','codex','created','tier1_explicit',1,1)");
  for (let i=1;i<=25;i++) {
    const name='结果 '+i+'.csv', file=path.join(root,name);
    fs.writeFileSync(file, 'n\n'+i);
    insert.run('a'+i,file,name,i,i);
    event.run('e'+i,'a'+i);
  }
  for (const [i,name] of ['专题甲','专题乙'].entries()) {
    db.prepare("INSERT INTO collections(id,name,created_at_ms,updated_at_ms) VALUES(?,?,1,1)").run(name,name);
    db.prepare("INSERT INTO collection_items(id,collection_id,item_type,ref_id,created_at_ms) VALUES(?,?,'artifact',?,1)").run(name,name,'a'+(i+1));
  }
  db.close();
}
async function exercise() {
  const all = s => [...document.querySelectorAll(s)];
  const button = text => all('button').find(b=>b.textContent.includes(text));
  const until = async (fn, label) => {
    for (let i=0;i<100;i++) {
      const result=fn();
      if (result) return result;
      await new Promise(r=>setTimeout(r,60));
    }
    throw new Error('Timeout: '+label);
  };
  await until(()=>all('[data-artifact-id]').length===25,'gallery 25');
  all('aside button').find(b=>b.textContent.includes('模拟项目')).click();
  await until(()=>document.querySelector('main h2')?.textContent==='模拟项目','project focus');
  button('树画布').click();
  const nodes=()=>all('.react-flow__node');
  for(let i=0;i<2;i++){
    const more=await until(()=>nodes().find(n=>n.textContent.includes('展开其余') && (i===0 || n.textContent.includes('7 个文件'))),'expand '+i);
    more.querySelector('div').click();
  }
  await until(()=>nodes().filter(n=>n.textContent.includes('.csv')).length===25,'canvas 25');
  button('画廊').click();
  button('文章专题').click();
  for(const name of ['专题甲','专题乙']){
    const open=await until(()=>all('[title="一键打包导出此专题"]').find(e=>e.parentElement.parentElement.textContent.includes(name)),name);
    open.click();
    (await until(()=>button('选择目录'),'open '+name)).click();
    (await until(()=>{const b=button('开始打包导出');return b&&!b.disabled&&b},'export '+name)).click();
    await until(()=>document.body.innerText.includes(name+'_bundle_'),'complete '+name);
    all('button').find(b=>b.textContent.trim()==='完成').click();
    await until(()=>!button('完成'),'closed');
  }
  return window.atlasApi.platform;
}
function fail(e){ console.error(e); app.exit(1); }
setTimeout(()=>fail(new Error('Desktop test timed out')),35000);
app.once('browser-window-created', (_,win)=>{
  win.show=()=>{};
  win.webContents.setBackgroundThrottling(false);
  seed();
  win.webContents.once('did-finish-load',async()=>{
    try{
      const platform=await win.webContents.executeJavaScript('('+exercise.toString()+')()');
      assert.equal(platform,process.platform);
      assert.equal(fs.readdirSync(dest).length,2);
      for(const dir of fs.readdirSync(dest)){
        const m=JSON.parse(fs.readFileSync(path.join(dest,dir,'manifest.json'),'utf8'));
        assert.equal(m.exportedFiles,1);
        assert.equal(m.entries[0].fileName,dir.startsWith('专题甲')?'结果 1.csv':'结果 2.csv');
      }
      assert.ok(queries>0&&queries<40);
      console.log('PASS',platform,'gallery=25 canvas=25 exports=2 queries='+queries);
      app.quit();
    }catch(e){ fail(e); }
  });
});
app.once('quit',()=>{try{fs.rmSync(root,{recursive:true,force:true})}catch{}});
const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname,'..');
import(pathToFileURL(path.join(dir,'dist/electron/main.mjs')).href).catch(fail);
