import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AtlasDatabase, stableId, type SyncProgressEvent } from '@agent-atlas/core';
import {
  AntigravityAdapter,
  CodexAdapter,
  SyncManager,
  WorkBuddyAdapter,
  exportCollectionBundle,
  extractPathsFromCommand,
  extractScriptOutputPaths,
  isReadOnlyInspectionCommand,
  isVisualInspectionRenderCommand,
} from './index.js';
import { extractPathsFromText } from './extractors/artifact-extractor.js';

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const base = process.env.ATLAS_TEST_DIR || path.join(os.homedir(), '.agent-atlas', 'test-tmp');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('@agent-atlas/adapters', () => {
  it('extracts script outputs and command paths accurately', () => {
    const dir = makeTmpDir('atlas-ext-');
    const figPath = path.join(dir, 'fig1_roc.png');
    const csvPath = path.join(dir, 'summary.csv');
    fs.writeFileSync(figPath, 'fake-png-bytes');
    fs.writeFileSync(csvPath, 'a,b\n1,2\n');

    const pyPath = path.join(dir, 'plot.py');
    fs.writeFileSync(
      pyPath,
      `import matplotlib.pyplot as plt\nplt.savefig('fig1_roc.png')\ndf.to_csv("summary.csv")\n`
    );

    const scriptOuts = extractScriptOutputPaths(pyPath, dir);
    expect(scriptOuts.sort()).toEqual([figPath, csvPath].sort());

    const cmdOuts = extractPathsFromCommand(
      'python3 plot.py -o fig1_roc.png',
      `Done. Saved to ${csvPath}`,
      dir
    );
    expect(cmdOuts.sort()).toEqual([figPath, csvPath].sort());
    expect(extractPathsFromText(`输出：\`${csvPath}\``, dir)).toEqual([csvPath]);
    expect(extractPathsFromText(`[输出](${pathToFileURL(csvPath).href})`, dir)).toEqual([csvPath]);

    // Read-only listing commands must NEVER emit command_output artifacts
    expect(isReadOnlyInspectionCommand(`/bin/zsh -lc "pwd && rg --files -g '*.png' -g '*.pdf' | head -40"`)).toBe(true);
    expect(isReadOnlyInspectionCommand(`/bin/zsh -lc "find outputs -maxdepth 2 -name '*.csv'"`)).toBe(true);
    expect(isReadOnlyInspectionCommand(`/bin/zsh -lc "ls -lh outputs && cat summary.csv"`)).toBe(true);
    expect(isReadOnlyInspectionCommand(`python3 plot.py -o fig1_roc.png`)).toBe(false);
    expect(isReadOnlyInspectionCommand('pwsh.exe -NoProfile -Command "Get-ChildItem | Select-Object Name"')).toBe(true);
    expect(isReadOnlyInspectionCommand('powershell.exe -Command "Set-Content -Path out.csv hello"')).toBe(false);
    expect(isReadOnlyInspectionCommand(`/bin/zsh -lc "cat > run.R <<'EOF'\nwrite.csv(df,'summary.csv')\nEOF"`)).toBe(false);
    expect(
      extractPathsFromCommand(`/bin/zsh -lc "pwd && rg --files"`, `${figPath}\n${csvPath}\n`, dir)
    ).toEqual([]);

    // PyMuPDF / pdftoppm visual inspection renders must not register PNGs as deliverables
    const renderCmd = `/bin/zsh -lc "python3 - <<'PY'\nimport pymupdf\np=pymupdf.open('x.pdf');p[0].get_pixmap().save('${figPath}')\nPY"`;
    expect(isVisualInspectionRenderCommand(renderCmd)).toBe(true);
    expect(extractPathsFromCommand(renderCmd, `Saved ${figPath}`, dir)).toEqual([]);
  });

  it('syncs Codex, WorkBuddy, and Antigravity fixtures idempotently and exports bundle with manifest', async () => {
    const root = makeTmpDir('atlas-e2e-');
    const projectDir = path.join(root, 'paper-project');
    fs.mkdirSync(projectDir, { recursive: true });

    const figPng = path.join(projectDir, 'fig1.png');
    const screenshotPng = path.join(projectDir, 'Screenshot 2026-12-01.png');
    const oldInputPdf = path.join(projectDir, 'old_reference_paper.pdf');
    const plotPy = path.join(projectDir, 'make_fig.py');
    const refsBib = path.join(projectDir, 'refs.bib');
    const reportMd = path.join(projectDir, 'notes.md');

    fs.writeFileSync(figPng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(screenshotPng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(oldInputPdf, '%PDF-1.4 old paper');
    const oldTime = new Date(Date.now() - 86_400_000 * 10);
    fs.utimesSync(oldInputPdf, oldTime, oldTime);
    fs.writeFileSync(plotPy, `plt.savefig("fig1.png")\n`);
    fs.writeFileSync(refsBib, `@article{demo2026, title={Demo}}\n`);
    fs.writeFileSync(reportMd, `# Analysis Notes\n`);

    const now = Date.now();

    // 1. Mock Codex directory
    const codexDir = path.join(root, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    const cState = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
    cState.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at_ms INT, updated_at_ms INT);
      CREATE TABLE project_roots (project_id TEXT, position INT, path TEXT);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, created_at INT, updated_at INT,
        created_at_ms INT, updated_at_ms INT, cwd TEXT, name TEXT, title TEXT,
        first_user_message TEXT, preview TEXT, model TEXT, archived INT,
        project_id TEXT, attached_thread_parent_id TEXT
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
    `);
    cState.prepare('INSERT INTO projects VALUES (?,?,?,?)').run('cp1', 'Paper2026', now, now);
    cState.prepare('INSERT INTO project_roots VALUES (?,?,?)').run('cp1', 0, projectDir);
    cState
      .prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        'ct1',
        '',
        Math.floor(now / 1000),
        Math.floor(now / 1000),
        now,
        now,
        projectDir,
        '绘制 ROC 曲线图',
        '# Files mentioned by the user:\n\n## foo.docx: /Users/demo/foo.docx',
        '画 ROC 图',
        '画 ROC 图',
        'gpt-5',
        0,
        'cp1',
        null
      );
    cState
      .prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('ct_guard', '', Math.floor(now / 1000), Math.floor(now / 1000), now, now, projectDir, 'Guardian review', 'Guardian review', '', '', 'gpt-5', 0, 'cp1', null);
    cState.close();

    const cHist = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
    cHist.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INT,
        created_at_ms INT, item_json TEXT, item_type TEXT
      );
    `);
    cHist
      .prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)')
      .run(
        'ct1',
        'turn1',
        'i1',
        1,
        now,
        JSON.stringify({ type: 'userMessage', content: [{ type: 'text', text: '请帮我画一张 ROC 曲线图 fig1.png' }] }),
        'userMessage'
      );
    cHist
      .prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)')
      .run(
        'ct1',
        'turn1',
        'i2',
        2,
        now + 10,
        JSON.stringify({
          type: 'fileChange',
          changes: [{ path: plotPy, kind: { type: 'add', move_path: null }, diff: '+plt.savefig("fig1.png")\n' }],
        }),
        'fileChange'
      );
    cHist
      .prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)')
      .run('ct1', 'turn1', 'i3', 3, now + 20, JSON.stringify({ type: 'imageView', path: figPng }), 'imageView');
    cHist
      .prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)')
      .run('ct1', 'turn1', 'i4', 4, now + 25, JSON.stringify({ type: 'imageView', path: screenshotPng }), 'imageView');
    cHist
      .prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)')
      .run(
        'ct1',
        'turn1',
        'i5',
        5,
        now + 30,
        JSON.stringify({ type: 'agentMessage', text: `I checked your reference paper at ${oldInputPdf}` }),
        'agentMessage'
      );
    cHist.close();

    // 2. Mock WorkBuddy directory
    const wbDir = path.join(root, '.workbuddy');
    const workbuddyThreadId = '20000000-0000-0000-0000-000000000001';
    fs.mkdirSync(path.join(wbDir, 'artifact-index'), { recursive: true });
    const wbDb = new DatabaseSync(path.join(wbDir, 'workbuddy.db'));
    wbDb.exec(`
      CREATE TABLE spaces (id TEXT PRIMARY KEY, name TEXT, primary_folder_path TEXT, create_folder_path TEXT, created_at INT, updated_at INT);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, title TEXT, custom_title TEXT, model TEXT, space_id TEXT, created_at INT, updated_at INT, last_activity_at INT, deleted_at INT);
    `);
    const wrappedTitle = '# Files mentioned by the user:\n## input.pdf: /Users/example/input.pdf\n## My request: 整理参考文献';
    wbDb.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)').run(workbuddyThreadId, projectDir, wrappedTitle, '', 'wb', null, now, now, now, null);
    wbDb.close();
    fs.writeFileSync(
      path.join(wbDir, 'artifact-index', `${workbuddyThreadId}.json`),
      JSON.stringify({
        version: 1,
        artifacts: [{ name: 'refs.bib', title: '参考文献库', uri: pathToFileURL(refsBib).href, createdAt: now, updatedAt: now }],
      })
    );
    const workbuddyProjectDir = path.join(wbDir, 'projects', 'paper-project');
    fs.mkdirSync(workbuddyProjectDir, { recursive: true });
    fs.writeFileSync(path.join(workbuddyProjectDir, `${workbuddyThreadId}.jsonl`), [
      JSON.stringify({ type: 'message', role: 'user', content: wrappedTitle, timestamp: now }),
      JSON.stringify({ type: 'ai-title', aiTitle: '轨迹中的旧标题', timestamp: now }),
    ].join('\n'));

    // 3. Mock Antigravity directory
    const agyDir = path.join(root, '.antigravity');
    const brainConvDir = path.join(agyDir, 'brain', 'ac1');
    fs.mkdirSync(path.join(brainConvDir, '.system_generated', 'logs'), { recursive: true });
    const agyDb = new DatabaseSync(path.join(agyDir, 'conversation_summaries.db'));
    agyDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT,
        last_modified_time TEXT, workspace_uris TEXT, project_id TEXT,
        parent_conversation_id TEXT, agent_name TEXT
      );
      CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT);
    `);
    agyDb
      .prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?)')
      .run('ac1', '分析实验笔记', '整理笔记', new Date(now).toISOString(), projectDir, 'p1', '', 'Antigravity');
    agyDb.close();
    fs.writeFileSync(
      path.join(brainConvDir, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'USER_INPUT', created_at: new Date(now).toISOString(), content: '帮我写一份实验分析笔记' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: new Date(now + 50).toISOString(),
          content: '已写入笔记文件',
          tool_calls: [{ name: 'write_file', args: { Path: reportMd } }],
        }),
      ].join('\n')
    );

    // Run SyncManager across all 3 adapters
    const atlasDb = new AtlasDatabase(':memory:');
    const manager = new SyncManager(atlasDb, [
      new AntigravityAdapter({ antigravityDir: agyDir }),
      new CodexAdapter({ codexDir }),
      new WorkBuddyAdapter({ workbuddyDir: wbDir, workbuddyWorkspaceDir: path.join(root, 'WorkBuddy') }),
    ]);

    const stats1 = await manager.syncAll();
    expect(stats1.codex.sessionsIndexed).toBe(1);
    expect(stats1.workbuddy.sessionsIndexed).toBe(1);
    expect(stats1.antigravity.sessionsIndexed).toBe(1);
    const wbProvenance = atlasDb.getArtifactProvenance(atlasDb.getArtifactByPath(refsBib)!.id);
    const wbEvent = wbProvenance?.events.find(event => event.agentType === 'workbuddy');
    expect(wbEvent?.sessionTitle).toBe('整理参考文献');
    expect(wbEvent?.canOpenChat).toBe(true);
    expect(atlasDb.getOriginalChatLink(wbEvent!.sessionId)).toBe(`workbuddy://chat/${workbuddyThreadId}`);

    // Verify all 6 files indexed, Guardian review skipped, old referenced PDF downgraded to 'viewed',
    // real Codex name used, and process screenshot filtered by default
    const overview = atlasDb.getOverviewStats();
    expect(overview.totalArtifacts).toBe(6);
    expect(overview.deliverableArtifacts).toBe(3); // fig1.png, refs.bib, notes.md (purely viewed screenshot & old PDF excluded!)

    const oldPdfArt = atlasDb.getArtifactByPath(oldInputPdf);
    expect(oldPdfArt).not.toBeNull();
    expect(atlasDb.getArtifactProvenance(oldPdfArt!.id)?.events[0]?.eventType).toBe('viewed');

    const producedImageTree = atlasDb.buildTree({ mode: 'agent', categoryGroup: 'image', producedOnly: true });
    const codexAgentNode = producedImageTree.children.find((c) => c.agentType === 'codex');
    expect(codexAgentNode?.children[0]?.children[0]?.label).toBe('绘制 ROC 曲线图');
    expect(codexAgentNode?.stats?.deliverables).toBe(1); // Only fig1.png, not Screenshot 2026-12-01.png

    const allImageTree = atlasDb.buildTree({ mode: 'agent', categoryGroup: 'image', producedOnly: false });
    expect(allImageTree.children.find((c) => c.agentType === 'codex')?.stats?.artifacts).toBe(2);

    const figArt = atlasDb.getArtifactByPath(figPng);
    expect(figArt).not.toBeNull();
    const prov = atlasDb.getArtifactProvenance(figArt!.id);
    expect(prov?.upstream.some((u) => u.canonicalPath === plotPy)).toBe(true);

    // Verify idempotent second sync (no duplicates)
    const stats2 = await manager.syncAll();
    expect(stats2.codex.artifactsIndexed).toBe(0);
    expect(atlasDb.getOverviewStats().totalArtifacts).toBe(6);
    const renamedWorkBuddy = new DatabaseSync(path.join(wbDir, 'workbuddy.db'));
    renamedWorkBuddy.prepare('UPDATE sessions SET custom_title = ? WHERE id = ?').run('手动命名的引文任务', workbuddyThreadId);
    renamedWorkBuddy.close();
    await manager.syncAll({ agents: ['workbuddy'], forceFull: true });
    expect(atlasDb.getSessionById(wbEvent!.sessionId)?.title).toBe('手动命名的引文任务');

    // Verify Collection export bundle & PROVENANCE_MANIFEST.md
    atlasDb.updateArtifactMeta(figArt!.id, { statusFlag: 'final', userNote: '正文 Figure 1' });
    const col = atlasDb.createCollection({ name: '测试论文', description: '全量归档测试' });
    const fNode = atlasDb.createCollectionNode({ collectionId: col.id, name: '01_正文图表' });
    atlasDb.addCollectionItem({ collectionId: col.id, nodeId: fNode.id, itemType: 'artifact', refId: figArt!.id });
    const codexSessionId = prov!.events.find(e => e.agentType === 'codex')!.sessionId;
    atlasDb.addCollectionItem({ collectionId: col.id, nodeId: fNode.id, itemType: 'session', refId: codexSessionId });

    const exportTarget = path.join(root, 'exports');
    fs.mkdirSync(exportTarget, { recursive: true });
    const expRes = exportCollectionBundle(atlasDb, {
      collectionId: col.id,
      targetDir: exportTarget,
      mode: 'copy',
      onlyFinal: true,
    });
    expect(expRes.exportedFiles).toBe(1);
    expect(fs.existsSync(path.join(expRes.exportRoot, '01_正文图表', 'fig1.png'))).toBe(true);
    expect(fs.existsSync(expRes.manifestMarkdownPath)).toBe(true);
    const mdText = fs.readFileSync(expRes.manifestMarkdownPath, 'utf8');
    expect(mdText).toContain('正文 Figure 1');
    expect(mdText).toContain('ROC 曲线图');
    const secondExport = exportCollectionBundle(atlasDb, {
      collectionId: col.id, targetDir: exportTarget, mode: 'copy',
    });
    expect(secondExport.exportRoot).not.toBe(expRes.exportRoot);
    const manifest = JSON.parse(fs.readFileSync(secondExport.manifestJsonPath, 'utf8'));
    expect(manifest.entries.some((entry: {fileName: string}) => entry.fileName === 'old_reference_paper.pdf')).toBe(false);
    expect(manifest.entries.find((entry: {fileName: string}) => entry.fileName === 'fig1.png').originalPath).toBeUndefined();

    atlasDb.close();
  });

  it('ingests Tier-0 artifact-manifest.json, build records, historical README/R backfill, role overrides, and multi-format grouping', async () => {
    const root = makeTmpDir('atlas-manifest-');
    const projDir = path.join(root, 'older-hiv');
    const batchDir = path.join(projDir, 'outputs', '20261206_batch');
    const workDir = path.join(batchDir, 'work');
    const buildDir = path.join(projDir, '04_构建记录');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(buildDir, { recursive: true });

    const v4Png = path.join(batchDir, 'mechanism_v4.png');
    const v4Pdf = path.join(batchDir, 'mechanism_v4.pdf');
    const workAcceptedPng = path.join(workDir, 'page1.png');
    const tempCheckPng = path.join(batchDir, 'check_temp_v1.png');
    const risFile = path.join(batchDir, '02_纳入75篇_含本机原文路径.ris');
    const readmeMd = path.join(batchDir, '00_先看这里_导入与引用说明.md');
    const rScript = path.join(batchDir, '重新计算.R');
    const dlCsv = path.join(batchDir, '各省合并结果_DL.csv');
    const buildOutXlsx = path.join(projDir, '患者问卷填写核查_汇报图表版.xlsx');
    const buildSrcXlsx = path.join(projDir, '患者问卷填写核查_原表.xlsx');
    const threadId = '10000000-0000-0000-0000-000000000001';
    const lateThreadId = '10000000-0000-0000-0000-000000000002';

    fs.writeFileSync(v4Png, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(v4Pdf, '%PDF-1.4 mechanism');
    fs.writeFileSync(workAcceptedPng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(tempCheckPng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(risFile, 'TY  - JOUR\nTI  - Older HIV\nER  -\n');
    fs.writeFileSync(dlCsv, 'province,estimate\nGD,0.03\n');
    fs.writeFileSync(buildOutXlsx, 'fake-xlsx-output');
    fs.writeFileSync(buildSrcXlsx, 'fake-xlsx-source');

    fs.writeFileSync(
      readmeMd,
      [
        '# 导入与引用说明',
        '| 文件 | 用途 |',
        '|---|---|',
        '| 02_纳入75篇_含本机原文路径.ris | 75条完整书目并指向本机原文路径 |',
      ].join('\n')
    );
    fs.writeFileSync(rScript, `write.csv(r, file.path(out, '各省合并结果_DL.csv'), row.names=FALSE)\n`);

    const now = Date.now();
    // Write Tier-0 artifact-manifest.json bound to Codex thread ct_manifest
    fs.writeFileSync(
      path.join(batchDir, 'artifact-manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        taskId: '20261206_batch',
        sessionId: threadId,
        generatedAt: new Date(now).toISOString(),
        items: [
          { path: 'mechanism_v4.png', role: 'deliverable', groupId: 'mech-v4', purpose: '正文机制图 PNG' },
          { path: 'mechanism_v4.pdf', role: 'deliverable', groupId: 'mech-v4', purpose: '正文机制图 PDF' },
          // Even inside work/ and named page1.png, explicit manifest deliverable MUST win over soft path hints!
          { path: 'work/page1.png', role: 'deliverable', purpose: '用户明确验收的界面截图' },
          { path: 'check_temp_v1.png', role: 'process', purpose: '仅做临时自检' },
        ],
      })
    );

    // Write structured build record JSON
    fs.writeFileSync(
      path.join(buildDir, '催填图表构建记录_20261123.json'),
      JSON.stringify({
        time: new Date(now).toISOString(),
        source: buildSrcXlsx,
        output: buildOutXlsx,
      })
    );

    // Minimal Codex DB with thread ct_manifest that created README & R script
    const codexDir = path.join(root, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    const cState = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
    cState.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at_ms INT, updated_at_ms INT);
      CREATE TABLE project_roots (project_id TEXT, position INT, path TEXT);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, created_at INT, updated_at INT,
        created_at_ms INT, updated_at_ms INT, cwd TEXT, name TEXT, title TEXT,
        first_user_message TEXT, preview TEXT, model TEXT, archived INT,
        project_id TEXT, attached_thread_parent_id TEXT
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
    `);
    cState.prepare('INSERT INTO projects VALUES (?,?,?,?)').run('cp1', '老年HIV', now, now);
    cState.prepare('INSERT INTO project_roots VALUES (?,?,?)').run('cp1', 0, projDir);
    cState
      .prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(threadId, '', Math.floor(now / 1000), Math.floor(now / 1000), now, now, projDir, '绘制机制图与引文库', '绘制机制图', '绘制机制图', '绘制机制图', 'gpt-5', 0, 'cp1', null);
    cState.close();

    const cHist = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
    cHist.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INT,
        created_at_ms INT, item_json TEXT, item_type TEXT
      );
    `);
    cHist
      .prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)')
      .run(
        threadId,
        't1',
        'i1',
        1,
        now,
        JSON.stringify({
          type: 'fileChange',
          changes: [
            { path: readmeMd, kind: { type: 'add' }, diff: '' },
            { path: rScript, kind: { type: 'add' }, diff: '' },
          ],
        }),
        'fileChange'
      );
    cHist.close();

    const atlasDb = new AtlasDatabase(':memory:');
    const manager = new SyncManager(atlasDb, [new CodexAdapter({ codexDir })]);
    await manager.syncAll({ forceFull: true });

    // 1. Manifest items bound to exact Codex session & share groupId
    const pngArt = atlasDb.getArtifactByPath(v4Png)!;
    const pdfArt = atlasDb.getArtifactByPath(v4Pdf)!;
    expect(pngArt.role).toBe('deliverable');
    expect(pdfArt.role).toBe('deliverable');
    expect(pngArt.groupId).toBe(pdfArt.groupId);
    expect(pngArt.purpose).toBe('正文机制图 PNG');
    expect(pngArt.reasonCodes).toContain('manifest_delivery');

    // 2. work/page1.png explicitly registered in manifest wins over soft directory/name filter!
    const workAcc = atlasDb.getArtifactByPath(workAcceptedPng)!;
    expect(workAcc.role).toBe('deliverable');
    expect(workAcc.reasonCodes).toContain('manifest_delivery');

    // 3. check_temp_v1.png marked process in manifest stays hidden from deliverables
    const tempChk = atlasDb.getArtifactByPath(tempCheckPng)!;
    expect(tempChk.role).toBe('process');

    // 4. Historical README backfill recovered silent RIS with purpose
    const risArt = atlasDb.getArtifactByPath(risFile)!;
    expect(risArt.role).toBe('deliverable');
    expect(risArt.purpose).toContain('75条完整书目');
    expect(risArt.reasonCodes).toContain('readme_backfill');

    // 5. Historical R script static backfill recovered `各省合并结果_DL.csv` with lineage
    const csvArt = atlasDb.getArtifactByPath(dlCsv)!;
    expect(csvArt.role).toBe('deliverable');
    const csvProv = atlasDb.getArtifactProvenance(csvArt.id)!;
    expect(csvProv.upstream.some((u) => u.canonicalPath === rScript)).toBe(true);

    // 6. Build record JSON recovered Excel deliverable + source lineage
    const buildOutArt = atlasDb.getArtifactByPath(buildOutXlsx)!;
    expect(buildOutArt.role).toBe('deliverable');
    expect(buildOutArt.reasonCodes).toContain('build_record_json');
    const buildProv = atlasDb.getArtifactProvenance(buildOutArt.id)!;
    expect(buildProv.upstream.some((u) => u.canonicalPath === buildSrcXlsx)).toBe(true);

    // 7. User manual role override wins over everything and can be cleared back to auto
    atlasDb.updateArtifactMeta(tempChk.id, { userRoleOverride: 'deliverable' });
    expect(atlasDb.getArtifactById(tempChk.id)?.role).toBe('deliverable');
    expect(atlasDb.getArtifactById(tempChk.id)?.reasonCodes).toContain('user_override');
    atlasDb.updateArtifactMeta(tempChk.id, { userRoleOverride: '' });
    expect(atlasDb.getArtifactById(tempChk.id)?.role).toBe('process');

    const [initialBatch] = atlasDb.listDeliveryBatches({ projectKey: projDir });
    expect(initialBatch.files.map(entry => entry.artifact.fileName).sort()).toEqual(
      ['mechanism_v4.pdf', 'mechanism_v4.png', 'page1.png']
    );
    expect(atlasDb.getOriginalChatLink(initialBatch.sessionId!)).toBe(`codex://threads/${threadId}`);

    const lateDir = path.join(projDir, 'figures', 'exports', 'batch');
    fs.mkdirSync(lateDir, { recursive: true });
    const lateOutput = path.join(lateDir, 'late.csv');
    fs.writeFileSync(lateOutput, 'n\n1\n');
    fs.writeFileSync(path.join(lateDir, 'artifact-manifest.json'), JSON.stringify({
      schemaVersion: 1, generatedAt: new Date(now).toISOString(), sessionId: lateThreadId,
      items: [{ path: 'late.csv', role: 'deliverable' }],
    }));
    await manager.syncAll();
    const pending = atlasDb.listDeliveryBatches({ projectKey: projDir }).find(batch => batch.claimedThreadId === lateThreadId)!;
    expect(pending.sessionId).toBeNull();
    const lateState = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
    lateState.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      lateThreadId, '', Math.floor(now / 1000), Math.floor(now / 1000), now, now, projDir,
      '另一条聊天', '', '', '', 'gpt-5', 0, 'cp1', null
    );
    lateState.close();
    await manager.syncAll();
    const bound = atlasDb.listDeliveryBatches().find(batch => batch.id === pending.id)!;
    expect(atlasDb.getOriginalChatLink(bound.sessionId!)).toBe(`codex://threads/${lateThreadId}`);
    expect(atlasDb.getArtifactProvenance(bound.files[0].artifact.id)?.events.map(e => e.sessionId)).toEqual([bound.sessionId]);
    expect(bound.files[0].changedSinceIndexed).toBe(false);
    fs.writeFileSync(lateOutput, 'n\n1\n2\n3\n');
    await manager.syncAll();
    expect(atlasDb.listDeliveryBatches().find(batch => batch.id === pending.id)?.files[0].changedSinceIndexed).toBe(true);
    fs.unlinkSync(lateOutput);
    await manager.syncAll();
    expect(atlasDb.getArtifactByPath(lateOutput)?.existsOnDisk).toBe(false);

    const replyFile = path.join(batchDir, '结果 表(v2).csv');
    const plainReplyFile = path.join(batchDir, 'plain_summary_v1.csv');
    const onlyMentionedFile = path.join(batchDir, '仅提到的输入.csv');
    const unrelatedFile = path.join(batchDir, '人工另存.csv');
    for (const file of [replyFile, plainReplyFile, onlyMentionedFile, unrelatedFile]) fs.writeFileSync(file, 'n\n2\n');
    const lateHistory = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
    const insert = lateHistory.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)');
    insert.run(threadId, 't2', 'inspect', 2, now, JSON.stringify({
      command: 'ls', cwd: batchDir, status: 'completed', aggregatedOutput: unrelatedFile,
    }), 'commandExecution');
    insert.run(threadId, 't2', 'progress', 3, now, JSON.stringify({
      phase: 'commentary', text: `正在查看 [输入](<${onlyMentionedFile}>)`,
    }), 'agentMessage');
    insert.run(threadId, 't2', 'final', 4, now + 1, JSON.stringify({
      phase: 'final_answer', text: `已交付 [结果](<${replyFile}>)，补充汇总表位于 \`${plainReplyFile}\``,
    }), 'agentMessage');
    lateHistory.close();
    await manager.syncAll();
    expect(atlasDb.getArtifactByPath(unrelatedFile)).toBeNull();
    expect(atlasDb.getArtifactByPath(onlyMentionedFile)?.role).toBe('reference');
    const plainArt = atlasDb.getArtifactByPath(plainReplyFile)!;
    expect(plainArt.role).toBe('deliverable');
    expect(atlasDb.getArtifactProvenance(plainArt.id)?.events.some(e => e.eventType === 'referenced')).toBe(true);
    const replyBatch = atlasDb.listDeliveryBatches().find(batch => batch.source === 'codex_reply')!;
    expect(replyBatch.files.map(entry => entry.artifact.canonicalPath)).toEqual([replyFile]);
    expect(replyBatch.canOpenChat).toBe(true);
    expect(atlasDb.getArtifactProvenance(replyBatch.files[0].artifact.id)?.events.some(e => e.turnId === 't2' && e.canOpenChat)).toBe(true);

    // Non-Codex manifest batch keeps its linked session and title while marking canOpenChat = false
    const agyProjId = 'proj_agy_delivery_001';
    atlasDb.upsertProject({
      id: agyProjId,
      agentType: 'antigravity',
      externalId: projDir,
      name: 'proj',
      rootPath: projDir,
      unifiedKey: projDir,
      createdAtMs: now,
      updatedAtMs: now,
    });
    const agyExternalId = 'agy-conv-delivery-001';
    const agySessionId = 'sess_agy_delivery_001';
    atlasDb.upsertSession({
      id: agySessionId,
      agentType: 'antigravity',
      externalId: agyExternalId,
      projectId: agyProjId,
      parentSessionId: null,
      title: 'Antigravity 正式绘图表',
      preview: '',
      cwd: projDir,
      model: '',
      archived: false,
      createdAtMs: now,
      updatedAtMs: now,
    });
    const agyBatchDir = path.join(projDir, 'outputs', 'agy_delivery');
    fs.mkdirSync(agyBatchDir, { recursive: true });
    const agyOut = path.join(agyBatchDir, 'agy_figure.png');
    fs.writeFileSync(agyOut, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    fs.writeFileSync(path.join(agyBatchDir, 'artifact-manifest.json'), JSON.stringify({
      schemaVersion: 1,
      generatedAt: new Date(now + 2000).toISOString(),
      sessionId: agyExternalId,
      taskId: 'Antigravity 批次交付',
      items: [{ path: 'agy_figure.png', role: 'deliverable', purpose: 'Antigravity 输出图' }],
    }));
    await manager.syncAll();
    const agyBatch = atlasDb.listDeliveryBatches({ projectKey: projDir }).find(batch => batch.title === 'Antigravity 批次交付')!;
    expect(agyBatch.agentType).toBe('antigravity');
    expect(agyBatch.sessionId).toBe(agySessionId);
    expect(agyBatch.sessionTitle).toBe('Antigravity 正式绘图表');
    expect(agyBatch.canOpenChat).toBe(false);

    atlasDb.close();
  });

  it('A1: protects original files and reserved manifest files in both copy and hardlink exports', () => {
    const root = makeTmpDir('atlas-a1-export-');
    const srcDir = path.join(root, 'src');
    const exportDir = path.join(root, 'exports');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(exportDir, { recursive: true });

    const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

    const runCase = (mode: 'copy' | 'hardlink') => {
      const subSrc = path.join(srcDir, mode);
      fs.mkdirSync(subSrc, { recursive: true });

      const userManifestJson = path.join(subSrc, 'manifest.json');
      const userManifestMd = path.join(subSrc, 'PROVENANCE_MANIFEST.md');
      const normalCsv = path.join(subSrc, 'results.csv');

      const jsonBytes = Buffer.from(JSON.stringify({ customUserPayload: mode, secret: 12345 }), 'utf8');
      const mdBytes = Buffer.from(`# USER ORIGINAL MARKDOWN (${mode})\nDO NOT OVERWRITE\n`, 'utf8');
      const csvBytes = Buffer.from(`col1,col2\n${mode},42\n`, 'utf8');

      fs.writeFileSync(userManifestJson, jsonBytes);
      fs.writeFileSync(userManifestMd, mdBytes);
      fs.writeFileSync(normalCsv, csvBytes);

      const jsonOrigHash = sha256(jsonBytes);
      const mdOrigHash = sha256(mdBytes);
      const csvOrigHash = sha256(csvBytes);

      const db = new AtlasDatabase(':memory:');
      const now = Date.now();
      const registerFile = (filePath: string, cat: 'code' | 'document' | 'data', mime: string) => {
        const id = db.upsertArtifact({
          id: stableId('art', filePath),
          canonicalPath: filePath,
          fileName: path.basename(filePath),
          ext: path.extname(filePath).toLowerCase(),
          category: cat,
          mimeType: mime,
          fileSize: fs.statSync(filePath).size,
          mtimeMs: now,
          existsOnDisk: true,
          contentHash: '',
          firstSeenMs: now,
          lastSeenMs: now,
        });
        return id;
      };

      const idJson = registerFile(userManifestJson, 'code', 'application/json');
      const idMd = registerFile(userManifestMd, 'document', 'text/markdown');
      const idCsv = registerFile(normalCsv, 'data', 'text/csv');

      const col = db.createCollection({ name: `A1_${mode}` });
      // Also create a subfolder colliding with reserved name `manifest.json`
      const collidingFolder = db.createCollectionNode({ collectionId: col.id, name: 'manifest.json' });
      db.addCollectionItem({ collectionId: col.id, nodeId: null, itemType: 'artifact', refId: idJson });
      db.addCollectionItem({ collectionId: col.id, nodeId: null, itemType: 'artifact', refId: idMd });
      db.addCollectionItem({ collectionId: col.id, nodeId: collidingFolder.id, itemType: 'artifact', refId: idCsv });

      const res = exportCollectionBundle(db, {
        collectionId: col.id,
        targetDir: exportDir,
        mode,
        includeManifest: true,
      });

      expect(res.errors).toEqual([]);
      expect(res.exportedFiles).toBe(3);
      expect(res.skippedMissing).toBe(0);

      // Verify original source bytes & hashes are completely intact
      expect(sha256(fs.readFileSync(userManifestJson))).toBe(jsonOrigHash);
      expect(sha256(fs.readFileSync(userManifestMd))).toBe(mdOrigHash);
      expect(sha256(fs.readFileSync(normalCsv))).toBe(csvOrigHash);

      // Verify generated manifests exist and are NOT overwritten by attachments
      const generatedJson = JSON.parse(fs.readFileSync(res.manifestJsonPath, 'utf8')) as {
        exportedFiles: number;
        entries: Array<{ fileName: string; exportedRelativePath: string; contentHash: string; fileSize: number }>;
      };
      const generatedMd = fs.readFileSync(res.manifestMarkdownPath, 'utf8');
      expect(generatedJson.exportedFiles).toBe(3);
      expect(generatedMd).toContain(`# A1_${mode} — 产出溯源归档清单`);

      // Verify every exported attachment exists at its manifest relative path with exact original bytes & hash
      const relPaths = new Set<string>();
      for (const entry of generatedJson.entries) {
        relPaths.add(entry.exportedRelativePath);
        const exportedAbs = path.join(res.exportRoot, entry.exportedRelativePath);
        expect(fs.existsSync(exportedAbs)).toBe(true);
        const exportedBytes = fs.readFileSync(exportedAbs);
        const exportedHash = sha256(exportedBytes);
        expect(exportedHash).toBe(entry.contentHash);
        expect(exportedBytes.length).toBe(entry.fileSize);

        if (entry.fileName === 'manifest.json') {
          expect(entry.exportedRelativePath).not.toBe('manifest.json');
          expect(exportedHash).toBe(jsonOrigHash);
          if (mode === 'hardlink') {
            expect(fs.statSync(exportedAbs).nlink).toBeGreaterThanOrEqual(2);
          }
        } else if (entry.fileName === 'PROVENANCE_MANIFEST.md') {
          expect(entry.exportedRelativePath).not.toBe('PROVENANCE_MANIFEST.md');
          expect(exportedHash).toBe(mdOrigHash);
          if (mode === 'hardlink') {
            expect(fs.statSync(exportedAbs).nlink).toBeGreaterThanOrEqual(2);
          }
        } else if (entry.fileName === 'results.csv') {
          expect(exportedHash).toBe(csvOrigHash);
          expect(entry.exportedRelativePath.startsWith('manifest.json_2')).toBe(true);
        }
      }
      expect(relPaths.size).toBe(3);

      // Without manifest: no generated manifest files, and attachments are safely deduplicated against sibling folder names
      const noManifestRes = exportCollectionBundle(db, {
        collectionId: col.id,
        targetDir: exportDir,
        mode: 'copy',
        includeManifest: false,
      });
      expect(noManifestRes.exportedFiles).toBe(3);
      expect(noManifestRes.errors).toEqual([]);
      expect(noManifestRes.manifestJsonPath).toBe('');
      expect(noManifestRes.manifestMarkdownPath).toBe('');
      expect(sha256(fs.readFileSync(path.join(noManifestRes.exportRoot, 'manifest_2.json')))).toBe(jsonOrigHash);
      expect(sha256(fs.readFileSync(path.join(noManifestRes.exportRoot, 'PROVENANCE_MANIFEST.md')))).toBe(mdOrigHash);
      expect(sha256(fs.readFileSync(path.join(noManifestRes.exportRoot, 'manifest.json', 'results.csv')))).toBe(csvOrigHash);

      db.close();
    };

    runCase('copy');
    runCase('hardlink');
  });

  it('C1: preserves turn-1 final reply delivery when user references that file in turn-2', async () => {
    const root = makeTmpDir('atlas-c1-chrono-');
    const projDir = path.join(root, 'proj');
    const codexDir = path.join(root, '.codex');
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(codexDir, { recursive: true });

    const reportCsv = path.join(projDir, 'report.csv');
    const rawInputCsv = path.join(projDir, 'raw_input.csv');
    fs.writeFileSync(reportCsv, 'metric,val\nacc,0.95\n');
    fs.writeFileSync(rawInputCsv, 'raw,x\n1,2\n');

    const now = Date.now();
    const threadId = '30000000-0000-0000-0000-000000000001';
    const cState = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
    cState.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at_ms INT, updated_at_ms INT);
      CREATE TABLE project_roots (project_id TEXT, position INT, path TEXT);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, created_at INT, updated_at INT,
        created_at_ms INT, updated_at_ms INT, cwd TEXT, name TEXT, title TEXT,
        first_user_message TEXT, preview TEXT, model TEXT, archived INT,
        project_id TEXT, attached_thread_parent_id TEXT
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
    `);
    cState.prepare('INSERT INTO projects VALUES (?,?,?,?)').run('p1', 'ChronoProj', now, now);
    cState.prepare('INSERT INTO project_roots VALUES (?,?,?)').run('p1', 0, projDir);
    cState
      .prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(threadId, '', Math.floor(now / 1000), Math.floor(now / 1000), now, now, projDir, '交付测试', '', '请分析', '请分析', 'gpt-5', 0, 'p1', null);
    cState.close();

    const cHist = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
    cHist.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INT,
        created_at_ms INT, item_json TEXT, item_type TEXT
      );
    `);
    const ins = cHist.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)');
    // Turn 1: user supplies raw_input.csv, assistant delivers report.csv via final_answer markdown link only
    ins.run(
      threadId,
      'turn1',
      'i1',
      1,
      now,
      JSON.stringify({ type: 'userMessage', content: [{ type: 'text', text: `请基于 \`${rawInputCsv}\` 生成结果表` }] }),
      'userMessage'
    );
    ins.run(
      threadId,
      'turn1',
      'i2',
      2,
      now + 100,
      JSON.stringify({ phase: 'final_answer', text: `分析完成，请查看 [报告](<${reportCsv}>) 与输入 \`${rawInputCsv}\`` }),
      'agentMessage'
    );
    // Turn 2: user references report.csv asking for review!
    ins.run(
      threadId,
      'turn2',
      'i3',
      3,
      now + 200,
      JSON.stringify({ type: 'userMessage', content: [{ type: 'text', text: `请再帮我复核一下 \`${reportCsv}\` 的数值` }] }),
      'userMessage'
    );
    ins.run(
      threadId,
      'turn2',
      'i4',
      4,
      now + 300,
      JSON.stringify({ phase: 'final_answer', text: `已复核 \`${reportCsv}\`，结论无误` }),
      'agentMessage'
    );
    cHist.close();

    const db = new AtlasDatabase(':memory:');
    const manager = new SyncManager(db, [new CodexAdapter({ codexDir })]);
    await manager.syncAll();

    expect(db.getArtifactByPath(reportCsv)?.role).toBe('deliverable');
    expect(db.getArtifactByPath(rawInputCsv)?.role).toBe('reference');
    const batchesAfterInc = db.listDeliveryBatches();
    expect(batchesAfterInc.some((b) => b.files.some((f) => f.artifact.canonicalPath === reportCsv))).toBe(true);

    // Full resync must also preserve turn-1 delivery
    await manager.syncAll({ forceFull: true });
    expect(db.getArtifactByPath(reportCsv)?.role).toBe('deliverable');
    expect(db.getArtifactByPath(rawInputCsv)?.role).toBe('reference');
    expect(db.listDeliveryBatches().some((b) => b.files.some((f) => f.artifact.canonicalPath === reportCsv))).toBe(true);

    db.close();
  });

  it('C2: isolates malformed Codex item_json per session, reports errors without advancing bad watermark, and recovers on fix', async () => {
    const root = makeTmpDir('atlas-c2-corrupt-');
    const projDir = path.join(root, 'proj');
    const codexDir = path.join(root, '.codex');
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(codexDir, { recursive: true });

    const goodCsv = path.join(projDir, 'good.csv');
    const recoveredCsv = path.join(projDir, 'recovered.csv');
    fs.writeFileSync(goodCsv, 'a\n1\n');
    fs.writeFileSync(recoveredCsv, 'b\n2\n');

    const now = Date.now();
    const goodThread = '40000000-0000-0000-0000-000000000001';
    const badThread = '40000000-0000-0000-0000-000000000002';

    const cState = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
    cState.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at_ms INT, updated_at_ms INT);
      CREATE TABLE project_roots (project_id TEXT, position INT, path TEXT);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, created_at INT, updated_at INT,
        created_at_ms INT, updated_at_ms INT, cwd TEXT, name TEXT, title TEXT,
        first_user_message TEXT, preview TEXT, model TEXT, archived INT,
        project_id TEXT, attached_thread_parent_id TEXT
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
    `);
    cState.prepare('INSERT INTO projects VALUES (?,?,?,?)').run('p1', 'IsolateProj', now, now);
    cState.prepare('INSERT INTO project_roots VALUES (?,?,?)').run('p1', 0, projDir);
    const insT = cState.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    insT.run(goodThread, '', Math.floor(now / 1000), Math.floor(now / 1000), now, now, projDir, 'Good', '', 'Good', 'Good', 'gpt-5', 0, 'p1', null);
    insT.run(badThread, '', Math.floor(now / 1000), Math.floor(now / 1000), now, now, projDir, 'Bad', '', 'Bad', 'Bad', 'gpt-5', 0, 'p1', null);
    cState.close();

    const cHist = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
    cHist.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INT,
        created_at_ms INT, item_json TEXT, item_type TEXT
      );
    `);
    const insI = cHist.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)');
    insI.run(goodThread, 't1', 'g1', 1, now, JSON.stringify({ type: 'fileChange', changes: [{ path: goodCsv, kind: { type: 'add' } }] }), 'fileChange');
    insI.run(badThread, 't1', 'b1', 1, now, '{corrupt_json', 'agentMessage');
    cHist.close();

    const db = new AtlasDatabase(':memory:');
    const manager = new SyncManager(db, [new CodexAdapter({ codexDir })]);
    const events1: SyncProgressEvent[] = [];
    const stats1 = await manager.syncAll({ onProgress: (e) => events1.push(e) });

    // Good thread indexed despite bad thread's corrupt JSON
    expect(db.getArtifactByPath(goodCsv)).not.toBeNull();
    expect(stats1.codex.errorCount).toBe(1);
    expect(stats1.codex.error).toBeTruthy();

    // Terminal event must report error, NEVER "本地索引已是最新"
    const lastEv1 = events1[events1.length - 1];
    expect(lastEv1.phase).toBe('error');
    expect(lastEv1.failedAgents?.[0]?.agentType).toBe('codex');
    expect(lastEv1.message).not.toContain('本地索引已是最新');

    // Bad thread watermark was NOT advanced
    expect(db.getWatermark(`codex:thread:${goodThread}`)).not.toBeNull();
    expect(db.getWatermark(`codex:thread:${badThread}`)).toBeNull();

    // Repair the corrupt item_json without changing thread updated_at_ms -> next incremental sync must recover it
    const repairHist = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
    repairHist
      .prepare('UPDATE thread_items SET item_json = ?, item_type = ? WHERE item_id = ?')
      .run(JSON.stringify({ type: 'fileChange', changes: [{ path: recoveredCsv, kind: { type: 'add' } }] }), 'fileChange', 'b1');
    repairHist.close();

    const events2: SyncProgressEvent[] = [];
    const stats2 = await manager.syncAll({ onProgress: (e) => events2.push(e) });
    expect(stats2.codex.errorCount).toBeUndefined();
    expect(db.getArtifactByPath(recoveredCsv)).not.toBeNull();
    expect(db.getWatermark(`codex:thread:${badThread}`)).not.toBeNull();
    expect(events2[events2.length - 1].phase).toBe('completed');

    db.close();
  });

  it('C3/C4/D1/D3: handles path alias replay after relocation, disk deletion/recovery, zero-change syncs, and batch export', async () => {
    const root = makeTmpDir('atlas-c3c4d1d3-');
    const projDir = path.join(root, 'proj');
    const codexDir = path.join(root, '.codex');
    const exportDir = path.join(root, 'exports');
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(exportDir, { recursive: true });

    const oldPath = path.join(projDir, 'draft_report.csv');
    const movedPath = path.join(projDir, 'final_report.csv');
    const replyOnlyPath = path.join(projDir, 'reply_attached.csv');
    fs.writeFileSync(oldPath, 'x\n1\n');
    fs.writeFileSync(replyOnlyPath, 'y\n2\n');

    const now = Date.now();
    const threadId = '50000000-0000-0000-0000-000000000001';

    const cState = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
    cState.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at_ms INT, updated_at_ms INT);
      CREATE TABLE project_roots (project_id TEXT, position INT, path TEXT);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, created_at INT, updated_at INT,
        created_at_ms INT, updated_at_ms INT, cwd TEXT, name TEXT, title TEXT,
        first_user_message TEXT, preview TEXT, model TEXT, archived INT,
        project_id TEXT, attached_thread_parent_id TEXT
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
    `);
    cState.prepare('INSERT INTO projects VALUES (?,?,?,?)').run('p1', 'E2EProj', now, now);
    cState.prepare('INSERT INTO project_roots VALUES (?,?,?)').run('p1', 0, projDir);
    cState
      .prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(threadId, '', Math.floor(now / 1000), Math.floor(now / 1000), now, now, projDir, 'E2E', '', 'E2E', 'E2E', 'gpt-5', 0, 'p1', null);
    cState.close();

    const cHist = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
    cHist.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INT,
        created_at_ms INT, item_json TEXT, item_type TEXT
      );
    `);
    const ins = cHist.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?)');
    ins.run(threadId, 't1', 'i1', 1, now, JSON.stringify({ type: 'fileChange', changes: [{ path: oldPath, kind: { type: 'add' } }] }), 'fileChange');
    ins.run(threadId, 't1', 'i2', 2, now + 10, JSON.stringify({ phase: 'final_answer', text: `见 [附件](${replyOnlyPath})` }), 'agentMessage');
    cHist.close();

    const db = new AtlasDatabase(':memory:');
    const manager = new SyncManager(db, [new CodexAdapter({ codexDir })]);
    await manager.syncAll();

    const oldArt = db.getArtifactByPath(oldPath)!;
    db.updateArtifactMeta(oldArt.id, { statusFlag: 'final', userNote: '保留备注' });
    const col = db.createCollection({ name: 'RelocCol' });
    db.addCollectionItem({ collectionId: col.id, itemType: 'artifact', refId: oldArt.id });

    // C3: move file & relocate -> forceFull replay of oldPath event must NOT throw UNIQUE constraint failed: artifacts.id
    fs.renameSync(oldPath, movedPath);
    db.relocateArtifact(oldArt.id, movedPath, { exists: true, fileSize: 4, mtimeMs: now + 50, contentHash: 'h' });
    await expect(manager.syncAll({ forceFull: true })).resolves.toBeDefined();

    const afterReloc = db.getArtifactById(oldArt.id)!;
    expect(afterReloc.canonicalPath).toBe(movedPath);
    expect(afterReloc.statusFlag).toBe('final');
    expect(afterReloc.userNote).toBe('保留备注');
    expect(db.getArtifactProvenance(oldArt.id)?.collections.length).toBe(1);

    // C4: delete replyOnlyPath without touching Codex DB -> incremental sync detects missing; restore -> recovers
    fs.unlinkSync(replyOnlyPath);
    await manager.syncAll();
    expect(db.getArtifactByPath(replyOnlyPath)?.existsOnDisk).toBe(false);

    fs.writeFileSync(replyOnlyPath, 'y\n2\n');
    await manager.syncAll();
    expect(db.getArtifactByPath(replyOnlyPath)?.existsOnDisk).toBe(true);

    // D1: zero-change incremental sync triggers zero unnecessary DB writes
    const changesBefore = (db.db.prepare('SELECT total_changes() AS c').get() as { c: number }).c;
    const zeroStats = await manager.syncAll();
    const changesAfter = (db.db.prepare('SELECT total_changes() AS c').get() as { c: number }).c;
    expect(zeroStats.codex.sessionsIndexed).toBe(0);
    expect(zeroStats.codex.artifactsIndexed).toBe(0);
    expect(changesAfter - changesBefore).toBe(0);

    // D3: batch export of 100 files completes fast and cleanly
    const batchCol = db.createCollection({ name: 'Perf100' });
    db.runInTransaction(() => {
      for (let i = 0; i < 100; i++) {
        const f = path.join(projDir, `bulk_${i}.csv`);
        fs.writeFileSync(f, 'a,b\n1,2\n');
        const id = db.upsertArtifact({
          id: stableId('art', f),
          canonicalPath: f,
          fileName: `bulk_${i}.csv`,
          ext: '.csv',
          category: 'data',
          mimeType: 'text/csv',
          fileSize: 8,
          mtimeMs: now,
          existsOnDisk: true,
          contentHash: '',
          firstSeenMs: now,
          lastSeenMs: now,
        });
        db.addCollectionItem({ collectionId: batchCol.id, itemType: 'artifact', refId: id });
      }
    });
    const t0 = performance.now();
    const bulkRes = exportCollectionBundle(db, {
      collectionId: batchCol.id,
      targetDir: exportDir,
      mode: 'copy',
      includePrivateProvenance: false,
    });
    const exportMs = performance.now() - t0;
    expect(bulkRes.exportedFiles).toBe(100);
    expect(bulkRes.errors).toEqual([]);
    expect(exportMs).toBeLessThan(1500);

    db.close();
  });
});

it('exports Windows device names, dotted aliases and case collisions as distinct safe files', () => {
  const root = makeTmpDir('atlas-windows-');
  const db = new AtlasDatabase(':memory:');
  try {
    const col = db.createCollection({ name: 'CON.project' });
    const folder = db.createCollectionNode({ collectionId: col.id, name: 'NUL.draft' });
    const names = ['aux.test.csv', 'AUX.TEST.csv', 'lpt1.csv', 'PRN.csv', '新\n表.csv'];
    for (const [index, customLabel] of names.entries()) {
      const fileName = index + '.csv';
      const canonicalPath = path.join(root, fileName);
      fs.writeFileSync(canonicalPath, String(index));
      const refId = db.upsertArtifact({ id: String(index), canonicalPath, fileName, ext: '.csv',
        category: 'data', mimeType: 'text/csv', fileSize: 1, existsOnDisk: true, contentHash: '',
        firstSeenMs: 1, lastSeenMs: 1, mtimeMs: 1 });
      db.addCollectionItem({ collectionId: col.id, nodeId: folder.id, itemType: 'artifact', refId, customLabel });
    }
    const res = exportCollectionBundle(db, { collectionId: col.id, targetDir: root, mode: 'copy' });
    expect(res.errors).toEqual([]);
    expect(path.basename(res.exportRoot)).toMatch(/^_CON\.project/);
    const files = fs.readdirSync(path.join(res.exportRoot, '_NUL.draft'));
    expect(new Set(files.map(n => n.toLowerCase())).size).toBe(names.length);
    for (const file of files) expect(file).not.toMatch(/^(aux|prn|lpt1)\.|[\r\n]/i);
  } finally {
    db.close();
  }
});
