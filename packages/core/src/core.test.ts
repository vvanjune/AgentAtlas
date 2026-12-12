import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AtlasDatabase,
  classifyFile,
  computeFastContentHash,
  findArtifactVersionCandidates,
  isProcessOrIntermediateArtifact,
  isProcessScreenshotImage,
  isPathWithin,
  matchArtifactVersion,
  normalizeFilePath,
  shouldIgnoreArtifactPath,
  stableId,
} from './index.js';

describe('@agent-atlas/core', () => {
  it('distinguishes genuine figures from working/QA/browser screenshots', () => {
    // Working/process screenshots should be filtered
    expect(isProcessScreenshotImage('/Users/u/proj/working/workbook_qa/sheet1.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/flowchart/WOS_main_results.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/CNKI_repeat_verification.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/02_地图_预览.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/tmp/deck/ppt/media/image1.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/AppIcon.iconset/icon_256x256.png')).toBe(true);

    // PDF reading crops & nested project downloads should also be filtered
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/补充检索_20261029/downloads/Shi2016_0.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/补充检索_20261029/downloads/ruan_table.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/补充检索_20261029/78_top.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/补充检索_20261029/79_page3.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/补充检索_20261029/80_table1.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/Downloads/微信图片_2026-12-02_200218_250.jpg')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/WorkBuddy/WattPort/dist/WattPort-预览-详情窗口.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/WorkBuddy/ego-shots/user-tab-01.png')).toBe(true);
    expect(isProcessScreenshotImage('/Users/u/WorkBuddy/coverage/rendered/38-Jiang 2018.png')).toBe(true);

    // Cross-format intermediate files (HTML search caches, working CSVs, OCR txt dumps, raw input folders)
    expect(isProcessOrIntermediateArtifact('/Users/u/proj/outputs/CNKI/CNKI_all_005.html', 'CNKI_all_005.html', 'document')).toBe(true);
    expect(isProcessOrIntermediateArtifact('/Users/u/proj/meta/cnki/p05.html', 'p05.html', 'document')).toBe(true);
    expect(isProcessOrIntermediateArtifact('/Users/u/proj/work/73_text.txt', '73_text.txt', 'document')).toBe(true);
    expect(isProcessOrIntermediateArtifact('/Users/u/proj/outputs/a/working/health/t.csv', 't.csv', 'data')).toBe(true);
    expect(isProcessOrIntermediateArtifact('/Users/u/Desktop/数据整理/01_原始收集表/患者总表.xlsx', '患者总表.xlsx', 'data')).toBe(true);

    // Real research outputs across all formats must be preserved
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/02_省级研究数_样本量_人群构成_图例修订_20261110_v3.png')).toBe(false);
    expect(isProcessScreenshotImage('/Users/u/proj/meta_results/overall_forest.png')).toBe(false);
    expect(isProcessScreenshotImage('/Users/u/proj/03_图/Figure_1_observed_bubbles.png')).toBe(false);
    expect(isProcessScreenshotImage('/Users/u/proj/outputs/Ageing_HIV_burden_interplay_revised_v4.png')).toBe(false);
    expect(isProcessOrIntermediateArtifact('/Users/u/proj/outputs/Methods_投稿润色版.docx', 'Methods_投稿润色版.docx', 'document')).toBe(false);
    expect(isProcessOrIntermediateArtifact('/Users/u/proj/02_数据表/overall_and_sensitivity.csv', 'overall_and_sensitivity.csv', 'data')).toBe(false);
    expect(isProcessOrIntermediateArtifact('/Users/u/proj/outputs/01_Included_83.ris', '01_Included_83.ris', 'citation')).toBe(false);
  });

  it('classifies deliverable and code files accurately', () => {
    expect(classifyFile('/tmp/fig1_roc.png').category).toBe('image');
    expect(classifyFile('/tmp/paper.pdf').category).toBe('document');
    expect(classifyFile('/tmp/table2.csv').category).toBe('data');
    expect(classifyFile('/tmp/refs.bib').category).toBe('citation');
    expect(classifyFile('/tmp/plot.py').category).toBe('code');
  });

  it('normalizes file:// URIs and relative paths safely', () => {
    const projectDir = path.join(os.homedir(), '项目 文件夹');
    const figure = path.join(projectDir, 'fig.png');
    expect(normalizeFilePath(pathToFileURL(figure).href)).toBe(figure);
    expect(normalizeFilePath('figures/out.pdf', projectDir)).toBe(path.join(projectDir, 'figures', 'out.pdf'));
    expect(isPathWithin(projectDir, figure)).toBe(true);
    expect(isPathWithin(projectDir, path.join(projectDir + '-other', 'fig.png'))).toBe(false);
    expect(normalizeFilePath('https://example.com/a.png')).toBeNull();
    expect(shouldIgnoreArtifactPath('/Users/test/repo/node_modules/a.js')).toBe(true);
    expect(shouldIgnoreArtifactPath('/Users/test/paper/fig1.png')).toBe(false);
  });

  it('computes consistent fast content hashes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-core-'));
    const f1 = path.join(tmpDir, 'sample.txt');
    fs.writeFileSync(f1, 'hello agent atlas 溯源测试');
    const h1 = computeFastContentHash(f1);
    const h2 = computeFastContentHash(f1);
    expect(h1).toBe(h2);
    expect(h1.length).toBe(64);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports indexing, dual-tree projection, Chinese FTS5 search, and collections', () => {
    const db = new AtlasDatabase(':memory:');
    const now = Date.now();

    db.upsertProject({
      id: 'proj_codex_1',
      agentType: 'codex',
      externalId: 'p1',
      name: 'Paper-2026',
      rootPath: '/Users/demo/paper',
      unifiedKey: '/Users/demo/paper',
      createdAtMs: now - 10000,
      updatedAtMs: now,
    });
    db.upsertProject({
      id: 'proj_wb_1',
      agentType: 'workbuddy',
      externalId: 'p2',
      name: 'Paper-2026',
      rootPath: '/Users/demo/paper',
      unifiedKey: '/Users/demo/paper',
      createdAtMs: now - 5000,
      updatedAtMs: now,
    });

    db.upsertSession({
      id: 'sess_codex_1',
      agentType: 'codex',
      externalId: 't1',
      projectId: 'proj_codex_1',
      parentSessionId: null,
      title: '绘制消融实验误差棒图',
      preview: '帮我画一张误差棒折线图',
      cwd: '/Users/demo/paper',
      model: 'gpt-5',
      archived: false,
      createdAtMs: now - 9000,
      updatedAtMs: now - 1000,
    });

    const artId = db.upsertArtifact({
      id: stableId('art', '/Users/demo/paper/fig3_ablation.png'),
      canonicalPath: '/Users/demo/paper/fig3_ablation.png',
      fileName: 'fig3_ablation.png',
      ext: '.png',
      category: 'image',
      mimeType: 'image/png',
      fileSize: 20480,
      mtimeMs: now,
      existsOnDisk: true,
      contentHash: 'abc123',
      firstSeenMs: now - 2000,
      lastSeenMs: now,
    });

    db.upsertArtifactEvent({
      id: 'ev_1',
      artifactId: artId,
      sessionId: 'sess_codex_1',
      agentType: 'codex',
      eventType: 'command_output',
      extractionTier: 'tier3_command',
      confidence: 0.85,
      promptSnippet: '用蓝色和橙色配色画一张消融实验误差棒折线图',
      agentSummary: '已通过 plot_ablation.py 生成高清图像',
      commandSnippet: 'python3 plot_ablation.py --dpi 300',
      occurredAtMs: now - 1000,
    });

    db.rebuildSearchIndex([artId]);

    // Chinese trigram FTS5 search + category & producedOnly filters
    const hits = db.searchArtifacts('误差棒');
    expect(hits.length).toBe(1);
    expect(hits[0].artifact.fileName).toBe('fig3_ablation.png');

    expect(db.searchArtifacts('误差棒', { categories: ['image'] }).length).toBe(1);
    expect(db.searchArtifacts('误差棒', { categories: ['data'] }).length).toBe(0);
    expect(db.searchArtifacts('', { categories: ['image'] }).length).toBe(1);
    expect(db.searchArtifacts('', { categories: ['data'] }).length).toBe(0);

    // Tree building (legacy categoryGroup + multi-select categories)
    const agentTree = db.buildTree({ mode: 'agent', categoryGroup: 'deliverables' });
    const codexNode = agentTree.children.find((c) => c.agentType === 'codex');
    expect(codexNode?.stats?.deliverables).toBe(1);

    const multiTree = db.buildTree({ mode: 'agent', categories: ['image', 'data'] });
    expect(multiTree.children.find((c) => c.agentType === 'codex')?.stats?.deliverables).toBe(1);

    const codeOnlyTree = db.buildTree({ mode: 'agent', categories: ['code'] });
    expect(codeOnlyTree.children.find((c) => c.agentType === 'codex')?.stats?.artifacts).toBe(0);

    const emptyCatTree = db.buildTree({ mode: 'agent', categories: [] });
    expect(emptyCatTree.children.find((c) => c.agentType === 'codex')?.stats?.artifacts).toBe(0);

    // Enabled agents multi-source filtering across stats, trees, and search
    const statsAll = db.getOverviewStats();
    expect(statsAll.totalSessions).toBe(1);
    expect(statsAll.byAgent.codex.sessions).toBe(1);

    const statsWbOnly = db.getOverviewStats(['workbuddy']);
    expect(statsWbOnly.totalSessions).toBe(0);
    expect(statsWbOnly.totalArtifacts).toBe(0);
    expect(statsWbOnly.byAgent.codex.sessions).toBe(1); // byAgent retains per-agent totals for Settings display

    const statsEmpty = db.getOverviewStats([]);
    expect(statsEmpty.totalSessions).toBe(0);
    expect(statsEmpty.deliverableArtifacts).toBe(0);

    const wbOnlyTree = db.buildTree({ mode: 'agent', enabledAgents: ['workbuddy'] });
    expect(wbOnlyTree.children.map((c) => c.agentType)).toEqual(['workbuddy']);
    expect(wbOnlyTree.stats?.artifacts).toBe(0);

    const emptyAgentTree = db.buildTree({ mode: 'project', enabledAgents: [] });
    expect(emptyAgentTree.children.length).toBe(0);

    expect(db.searchArtifacts('误差棒', { enabledAgents: ['codex'] }).length).toBe(1);
    expect(db.searchArtifacts('误差棒', { enabledAgents: ['workbuddy'] }).length).toBe(0);
    expect(db.searchArtifacts('误差棒', { enabledAgents: [] }).length).toBe(0);

    // Collections & provenance
    const col = db.createCollection({ name: '我的主论文', description: '审稿与正文图表' });
    const folder = db.createCollectionNode({ collectionId: col.id, name: '正文图表' });
    db.addCollectionItem({ collectionId: col.id, nodeId: folder.id, itemType: 'artifact', refId: artId });

    const prov = db.getArtifactProvenance(artId);
    expect(prov?.events.length).toBe(1);
    expect(prov?.collections.length).toBe(1);
    expect(prov?.collections[0].collectionName).toBe('我的主论文');

    db.close();
  });

  it('matches Chinese/English iterative versions accurately while avoiding cross-figure false positives', () => {
    const dir = '/Users/demo/paper/outputs';
    // Chinese suffixes: 修改版 / 添加版 / 名称版 / 排版修订 / 图例修订
    expect(
      matchArtifactVersion(
        { canonicalPath: `${dir}/03_地图与证据构成_组合图.png`, fileName: '03_地图与证据构成_组合图.png' },
        {
          canonicalPath: `${dir}/03_地图与证据构成_组合图_图例修订_20261110_v3.png`,
          fileName: '03_地图与证据构成_组合图_图例修订_20261110_v3.png',
        }
      )?.score
    ).toBe(1);

    const cnAdd = matchArtifactVersion(
      { canonicalPath: `${dir}/森林图.png`, fileName: '森林图.png' },
      { canonicalPath: `${dir}/森林图_指标添加版.png`, fileName: '森林图_指标添加版.png' }
    );
    expect(cnAdd?.score).toBe(1);
    expect(cnAdd?.versionLabel).toContain('指标添加版');

    const cnRename = matchArtifactVersion(
      { canonicalPath: `${dir}/年龄趋势图_原始修改版.png`, fileName: '年龄趋势图_原始修改版.png' },
      { canonicalPath: `${dir}/年龄趋势图_中文名称版.png`, fileName: '年龄趋势图_中文名称版.png' }
    );
    expect(cnRename?.score).toBe(1);
    expect(cnRename?.versionLabel).toContain('中文名称版');

    // Prefix modifier (导师建议版_xxx)
    const cnPrefix = matchArtifactVersion(
      { canonicalPath: `${dir}/省级感染率地图.png`, fileName: '省级感染率地图.png' },
      { canonicalPath: `${dir}/导师建议版_省级感染率地图.png`, fileName: '导师建议版_省级感染率地图.png' }
    );
    expect(cnPrefix?.score).toBe(1);
    expect(cnPrefix?.versionLabel).toContain('导师建议版');

    // Cross-date-folder revision
    const crossDir = matchArtifactVersion(
      {
        canonicalPath: '/Users/demo/paper/开题报告_20261111/深圳大学硕士开题报告_明确队列A版.docx',
        fileName: '深圳大学硕士开题报告_明确队列A版.docx',
      },
      {
        canonicalPath: '/Users/demo/paper/开题报告_20261112/深圳大学硕士开题报告_全文审核修订_红字版.docx',
        fileName: '深圳大学硕士开题报告_全文审核修订_红字版.docx',
      }
    );
    expect(crossDir).not.toBeNull();
    expect(crossDir!.score).toBeGreaterThanOrEqual(0.95);

    // Negative cases: different primary figure numbers or unrelated figures must NOT match
    expect(
      matchArtifactVersion(
        { canonicalPath: `${dir}/01_省级患病率地图.png`, fileName: '01_省级患病率地图.png' },
        { canonicalPath: `${dir}/02_省级研究数_样本量.png`, fileName: '02_省级研究数_样本量.png' }
      )
    ).toBeNull();
    expect(
      matchArtifactVersion(
        { canonicalPath: `${dir}/04_年龄OR_按人群_全线性横轴.png`, fileName: '04_年龄OR_按人群_全线性横轴.png' },
        { canonicalPath: `${dir}/05_年龄OR_按人群_分段横轴.png`, fileName: '05_年龄OR_按人群_分段横轴.png' }
      )
    ).toBeNull();
    expect(
      matchArtifactVersion(
        { canonicalPath: `${dir}/collection_time_model_comparison.png`, fileName: 'collection_time_model_comparison.png' },
        { canonicalPath: `${dir}/collection_time_scatter.png`, fileName: 'collection_time_scatter.png' }
      )
    ).toBeNull();

    // Deduplication of multi-format siblings in findArtifactVersionCandidates
    const now = Date.now();
    const makeArt = (id: string, fn: string, ext: string, groupId = '') => ({
      id,
      canonicalPath: `${dir}/${fn}`,
      fileName: fn,
      ext,
      category: (ext === '.pdf' ? 'document' : 'image') as 'image' | 'document',
      mimeType: ext === '.pdf' ? 'application/pdf' : 'image/png',
      fileSize: 1024,
      mtimeMs: now,
      existsOnDisk: true,
      contentHash: '',
      statusFlag: 'none' as const,
      userNote: '',
      role: 'deliverable' as const,
      userRoleOverride: '' as const,
      reasonCodes: [],
      groupId,
      purpose: '',
      origin: 'ai' as const,
      firstSeenMs: now,
      lastSeenMs: now,
    });
    const target = makeArt('v4_png', 'Ageing_HIV_revised_v4.png', '.png', 'grp_v4');
    const cands = [
      makeArt('v4_pdf', 'Ageing_HIV_revised_v4.pdf', '.pdf', 'grp_v4'), // same group -> excluded
      makeArt('v3_pdf', 'Ageing_HIV_revised_v3.pdf', '.pdf', 'grp_v3'),
      makeArt('v3_png', 'Ageing_HIV_revised_v3.png', '.png', 'grp_v3'), // preferred over v3_pdf
      makeArt('v1_png', 'Ageing_HIV.png', '.png', ''),
    ];
    const results = findArtifactVersionCandidates(target, cands);
    expect(results.map((r) => r.artifact.id).sort()).toEqual(['v1_png', 'v3_png']);
  });

  it('A3: builds collections beyond 2,000 artifacts and allows repeated root adds without UNIQUE errors', () => {
    const db = new AtlasDatabase(':memory:');
    const now = Date.now();
    db.upsertProject({
      id: 'p_a3',
      agentType: 'codex',
      externalId: 'p_a3',
      name: 'LargeProj',
      rootPath: '/Users/demo/large',
      unifiedKey: '/Users/demo/large',
      createdAtMs: now,
      updatedAtMs: now,
    });
    db.upsertSession({
      id: 's_a3',
      agentType: 'codex',
      externalId: 's_a3',
      projectId: 'p_a3',
      parentSessionId: null,
      title: 'Big Session',
      preview: '',
      cwd: '/Users/demo/large',
      model: 'gpt-5',
      archived: false,
      createdAtMs: now,
      updatedAtMs: now,
    });

    // Insert 2,001 artifacts; target item is the oldest (last in global DESC order)
    let oldestArtId = '';
    db.runInTransaction(() => {
      for (let i = 0; i < 2001; i++) {
        const ts = now - i * 1000;
        const p = `/Users/demo/large/out_${String(i).padStart(4, '0')}.csv`;
        const id = db.upsertArtifact({
          id: stableId('art', p),
          canonicalPath: p,
          fileName: path.basename(p),
          ext: '.csv',
          category: 'data',
          mimeType: 'text/csv',
          fileSize: 64,
          mtimeMs: ts,
          existsOnDisk: true,
          contentHash: '',
          firstSeenMs: ts,
          lastSeenMs: ts,
        });
        db.upsertArtifactEvent({
          id: `ev_a3_${i}`,
          artifactId: id,
          sessionId: 's_a3',
          agentType: 'codex',
          eventType: 'created',
          extractionTier: 'tier1_explicit',
          confidence: 1,
          promptSnippet: 'gen',
          agentSummary: '',
          commandSnippet: '',
          occurredAtMs: ts,
        });
        if (i === 2000) oldestArtId = id;
      }
    });

    const col = db.createCollection({ name: 'A3 Collection' });
    const folder = db.createCollectionNode({ collectionId: col.id, name: '子目录' });

    // Adding twice to root must not throw UNIQUE constraint failed and must preserve existing note
    const first = db.addCollectionItem({
      collectionId: col.id,
      nodeId: null,
      itemType: 'artifact',
      refId: oldestArtId,
      note: '首版保留备注',
    });
    const second = db.addCollectionItem({
      collectionId: col.id,
      nodeId: null,
      itemType: 'artifact',
      refId: oldestArtId,
      note: '',
    });
    expect(second.id).toBe(first.id);
    expect(second.note).toBe('首版保留备注');
    expect(db.listCollectionItems(col.id).length).toBe(1);

    // Same file can also be added to a subfolder separately
    db.addCollectionItem({
      collectionId: col.id,
      nodeId: folder.id,
      itemType: 'artifact',
      refId: oldestArtId,
      note: '子目录副本',
    });
    expect(db.listCollectionItems(col.id).length).toBe(2);

    const colTree = db.buildTree({ mode: 'collection', collectionId: col.id });
    const colNode = colTree.children[0];
    expect(colNode.stats?.artifacts).toBe(2);
    expect(colNode.children.some((n) => n.nodeType === 'artifact' && n.refId === oldestArtId)).toBe(true);

    const branchPage = db.queryBranchArtifacts({
      mode: 'collection',
      branchKind: 'collection',
      branchRefId: col.id,
    });
    expect(branchPage.totalArtifacts).toBe(1); // deduplicated across root + subfolder
    expect(branchPage.items[0].id).toBe(oldestArtId);

    db.close();
  });

  it('B1: loads full gallery pages, expands session/project overflows, deduplicates cross-session files, and respects filters', () => {
    const db = new AtlasDatabase(':memory:');
    const now = Date.now();
    db.upsertProject({
      id: 'p_b1',
      agentType: 'codex',
      externalId: 'p_b1',
      name: 'OverflowProj',
      rootPath: '/Users/demo/overflow',
      unifiedKey: '/Users/demo/overflow',
      createdAtMs: now,
      updatedAtMs: now,
    });

    // Create 35 sessions; first 30 have artifacts, last 5 have none (should be skipped under strict filter)
    // Session 0 has 25 formal CSVs + a pair of png/pdf multi-format files
    db.runInTransaction(() => {
      for (let s = 0; s < 35; s++) {
        const sid = `sess_b1_${String(s).padStart(2, '0')}`;
        db.upsertSession({
          id: sid,
          agentType: 'codex',
          externalId: sid,
          projectId: 'p_b1',
          parentSessionId: null,
          title: `Session ${s}`,
          preview: '',
          cwd: '/Users/demo/overflow',
          model: 'gpt-5',
          archived: false,
          createdAtMs: now - s * 1000,
          updatedAtMs: now - s * 1000,
        });

        if (s === 0) {
          for (let f = 0; f < 25; f++) {
            const p = `/Users/demo/overflow/table_${String(f).padStart(2, '0')}.csv`;
            const aid = db.upsertArtifact({
              id: stableId('art', p),
              canonicalPath: p,
              fileName: path.basename(p),
              ext: '.csv',
              category: 'data',
              mimeType: 'text/csv',
              fileSize: 128 + f,
              mtimeMs: now - f * 100,
              existsOnDisk: true,
              contentHash: '',
              firstSeenMs: now,
              lastSeenMs: now,
            });
            db.upsertArtifactEvent({
              id: `ev_b1_0_${f}`,
              artifactId: aid,
              sessionId: sid,
              agentType: 'codex',
              eventType: 'created',
              extractionTier: 'tier1_explicit',
              confidence: 1,
              promptSnippet: 'csv',
              agentSummary: '',
              commandSnippet: '',
              occurredAtMs: now - f * 100,
            });
          }
        } else if (s < 32) {
          // Sessions 1 and 2 share the same artifact to verify deduplication in gallery
          const p = s <= 2 ? '/Users/demo/overflow/shared_fig.png' : `/Users/demo/overflow/sess_out_${s}.csv`;
          const isImg = p.endsWith('.png');
          const aid = db.upsertArtifact({
            id: stableId('art', p),
            canonicalPath: p,
            fileName: path.basename(p),
            ext: isImg ? '.png' : '.csv',
            category: isImg ? 'image' : 'data',
            mimeType: isImg ? 'image/png' : 'text/csv',
            fileSize: 256,
            mtimeMs: now - s * 500,
            existsOnDisk: true,
            contentHash: '',
            firstSeenMs: now,
            lastSeenMs: now,
          });
          db.upsertArtifactEvent({
            id: `ev_b1_${s}`,
            artifactId: aid,
            sessionId: sid,
            agentType: 'codex',
            eventType: 'created',
            extractionTier: 'tier1_explicit',
            confidence: 1,
            promptSnippet: 'gen',
            agentSummary: '',
            commandSnippet: '',
            occurredAtMs: now - s * 500,
          });
        }
      }
      // Also add multi-format pair to verify group vs file count
      for (const ext of ['.png', '.pdf']) {
        const p = `/Users/demo/overflow/shared_fig${ext}`;
        const aid = db.upsertArtifact({
          id: stableId('art', p),
          canonicalPath: p,
          fileName: path.basename(p),
          ext,
          category: ext === '.png' ? 'image' : 'document',
          mimeType: ext === '.png' ? 'image/png' : 'application/pdf',
          fileSize: 512,
          mtimeMs: now - 10,
          existsOnDisk: true,
          contentHash: '',
          firstSeenMs: now,
          lastSeenMs: now,
        });
        db.upsertArtifactEvent({
          id: `ev_b1_mf_${ext}`,
          artifactId: aid,
          sessionId: 'sess_b1_01',
          agentType: 'codex',
          eventType: 'created',
          extractionTier: 'tier1_explicit',
          confidence: 1,
          promptSnippet: 'fig',
          agentSummary: '',
          commandSnippet: '',
          occurredAtMs: now - 10,
        });
      }
    });
    db.recomputeArtifactRoles();

    const filter = {
      mode: 'agent' as const,
      roles: ['deliverable' as const],
      categories: ['data' as const],
      limitSessionsPerProject: 28,
    };

    const agentTree = db.buildTree(filter);
    const projNode = agentTree.children.find((c) => c.agentType === 'codex')!.children[0];
    const sess0Node = projNode.children.find((c) => c.refId === 'sess_b1_00')!;
    expect(sess0Node.children.filter((c) => c.nodeType === 'artifact').length).toBe(18);
    const sessOv = sess0Node.children.find((c) => c.nodeType === 'overflow')!;
    expect(sessOv.overflow?.remaining).toBe(7);

    // Load remaining 7 artifacts for session 0 -> reaches 25
    const loadedArts = db.loadTreeOverflow({ ...sessOv.overflow!, filter });
    expect(loadedArts.nodes.length).toBe(7);
    expect(loadedArts.remaining).toBe(0);
    expect(loadedArts.overflowNode).toBeNull();

    // Under categories=['data'], sessions 1 & 2 (image/pdf) and empty sessions 32-34 are excluded: 30 matching sessions total
    const projOv = projNode.children.find((c) => c.nodeType === 'overflow')!;
    expect(projOv.overflow?.remaining).toBe(2); // 30 - 28 = 2
    const loadedSess = db.loadTreeOverflow({ ...projOv.overflow!, filter });
    expect(loadedSess.nodes.length).toBe(2);
    expect(loadedSess.remaining).toBe(0);

    // Unified project tree overflow & gallery query
    const uFilter = { ...filter, mode: 'project' as const };
    const uTree = db.buildTree(uFilter);
    const uProjOv = uTree.children[0].children.find((c) => c.nodeType === 'overflow')!;
    expect(uProjOv.overflow?.kind).toBe('unified_project_sessions');
    expect(uProjOv.overflow?.remaining).toBe(2);
    const uLoaded = db.loadTreeOverflow({ ...uProjOv.overflow!, filter: uFilter });
    expect(uLoaded.nodes.length).toBe(2);

    // Gallery query on session 0 returns all 25 CSVs directly without 18-child cap
    const sessGallery = db.queryBranchArtifacts({
      mode: 'agent',
      branchKind: 'session',
      branchRefId: 'sess_b1_00',
      roles: ['deliverable'],
      categories: ['data'],
      limit: 100,
    });
    expect(sessGallery.totalArtifacts).toBe(25);
    expect(sessGallery.items.length).toBe(25);

    // Gallery query across project with multi-format merge: shared_fig.png + shared_fig.pdf merge into 1 group (2 files)
    const projGallery = db.queryBranchArtifacts({
      mode: 'agent',
      branchKind: 'project',
      branchRefId: 'p_b1',
      roles: ['deliverable'],
      categories: ['image', 'document', 'data'],
      mergeMultiFormat: true,
      limit: 100,
    });
    // 25 CSVs in sess0 + 29 CSVs in sess3..31 + shared_fig.png + shared_fig.pdf = 56 unique files, 55 groups
    expect(projGallery.totalArtifacts).toBe(56);
    expect(projGallery.totalGroups).toBe(55);

    db.close();
  });

  it('B2: filters before LIMIT, deduplicates by artifact_id, escapes % and _, and fills up to 50 unique results', () => {
    const db = new AtlasDatabase(':memory:');
    const now = Date.now();
    db.upsertProject({
      id: 'p_b2',
      agentType: 'codex',
      externalId: 'p_b2',
      name: 'SearchProj',
      rootPath: '/Users/demo/search',
      unifiedKey: '/Users/demo/search',
      createdAtMs: now,
      updatedAtMs: now,
    });
    db.upsertSession({
      id: 's_b2',
      agentType: 'codex',
      externalId: 's_b2',
      projectId: 'p_b2',
      parentSessionId: null,
      title: 'Search Session',
      preview: '',
      cwd: '/Users/demo/search',
      model: 'gpt-5',
      archived: false,
      createdAtMs: now,
      updatedAtMs: now,
    });

    // Old PDF whose note contains "早期研究结果" (older than 400 newer images)
    const oldPdfId = db.upsertArtifact({
      id: stableId('art', '/Users/demo/search/legacy_report.pdf'),
      canonicalPath: '/Users/demo/search/legacy_report.pdf',
      fileName: 'legacy_report.pdf',
      ext: '.pdf',
      category: 'document',
      mimeType: 'application/pdf',
      fileSize: 100,
      mtimeMs: now - 900_000,
      existsOnDisk: true,
      contentHash: '',
      userNote: '早期研究结果归档',
      firstSeenMs: now - 900_000,
      lastSeenMs: now - 900_000,
    });
    // Add multiple events with different prompts to verify no duplicates in short-word LIKE search
    for (let e = 0; e < 3; e++) {
      db.upsertArtifactEvent({
        id: `ev_b2_pdf_${e}`,
        artifactId: oldPdfId,
        sessionId: 's_b2',
        agentType: 'codex',
        eventType: 'created',
        extractionTier: 'tier1_explicit',
        confidence: 1,
        promptSnippet: `研究第 ${e} 轮输出`,
        agentSummary: '',
        commandSnippet: '',
        occurredAtMs: now - 900_000 + e,
      });
    }

    // 400 newer images containing "研究结果" + 60 docs with literal 100%_test vs 100ABtest
    db.runInTransaction(() => {
      for (let i = 0; i < 400; i++) {
        const p = `/Users/demo/search/研究结果_${i}.png`;
        const id = db.upsertArtifact({
          id: stableId('art', p),
          canonicalPath: p,
          fileName: path.basename(p),
          ext: '.png',
          category: 'image',
          mimeType: 'image/png',
          fileSize: 50,
          mtimeMs: now - i,
          existsOnDisk: true,
          contentHash: '',
          firstSeenMs: now - i,
          lastSeenMs: now - i,
        });
        db.upsertArtifactEvent({
          id: `ev_b2_img_${i}`,
          artifactId: id,
          sessionId: 's_b2',
          agentType: 'codex',
          eventType: 'generated_image',
          extractionTier: 'tier1_explicit',
          confidence: 1,
          promptSnippet: '生成图表',
          agentSummary: '',
          commandSnippet: '',
          occurredAtMs: now - i,
        });
      }
      for (let d = 0; d < 55; d++) {
        const p = `/Users/demo/search/doc_batch_${d}.md`;
        const id = db.upsertArtifact({
          id: stableId('art', p),
          canonicalPath: p,
          fileName: path.basename(p),
          ext: '.md',
          category: 'document',
          mimeType: 'text/markdown',
          fileSize: 50,
          mtimeMs: now - 10_000 - d,
          existsOnDisk: true,
          contentHash: '',
          userNote: d === 0 ? '包含 100%_val 标记' : '包含 100ABval 对比',
          firstSeenMs: now - 10_000 - d,
          lastSeenMs: now - 10_000 - d,
        });
        db.upsertArtifactEvent({
          id: `ev_b2_doc_${d}`,
          artifactId: id,
          sessionId: 's_b2',
          agentType: 'codex',
          eventType: 'created',
          extractionTier: 'tier1_explicit',
          confidence: 1,
          promptSnippet: 'doc_batch',
          agentSummary: '',
          commandSnippet: '',
          occurredAtMs: now - 10_000 - d,
        });
      }
    });
    db.rebuildSearchIndex();

    // Both 2-char LIKE ("研究") and 4-char FTS5 ("研究结果") under document category must return legacy_report.pdf once
    const likeHits = db.searchArtifacts('研究', { categories: ['document'] });
    expect(likeHits.map((h) => h.artifact.id)).toEqual([oldPdfId]);

    const ftsHits = db.searchArtifacts('研究结果', { categories: ['document'] });
    expect(ftsHits.map((h) => h.artifact.id)).toEqual([oldPdfId]);

    // Empty query + category filter returns full 50 unique documents
    const emptyBrowse = db.searchArtifacts('', { categories: ['document'], limit: 50 });
    expect(emptyBrowse.length).toBe(50);
    expect(new Set(emptyBrowse.map((h) => h.artifact.id)).size).toBe(50);

    // Literal % and _ must NOT act as SQL LIKE wildcards
    const wildcardHits = db.searchArtifacts('100%_val', { categories: ['document'] });
    expect(wildcardHits.length).toBe(1);
    expect(wildcardHits[0].artifact.fileName).toBe('doc_batch_0.md');

    // Enabled agent filtering
    expect(db.searchArtifacts('研究结果', { categories: ['document'], enabledAgents: ['workbuddy'] })).toEqual([]);
    expect(db.searchArtifacts('研究结果', { categories: ['document'], enabledAgents: ['codex'] }).length).toBe(1);

    db.close();
  });

  it('C3/C4/D2: safely relocates with path aliases, tracks disk state without reading cloud placeholders, and maps FTS5 rowids', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-c3c4d2-'));
    try {
      const db = new AtlasDatabase(':memory:');
      const now = Date.now();
      db.upsertProject({
        id: 'p_c',
        agentType: 'codex',
        externalId: 'p_c',
        name: 'RelocProj',
        rootPath: tmpDir,
        unifiedKey: tmpDir,
        createdAtMs: now,
        updatedAtMs: now,
      });
      db.upsertSession({
        id: 's_c',
        agentType: 'codex',
        externalId: 's_c',
        projectId: 'p_c',
        parentSessionId: null,
        title: 'Reloc Session',
        preview: '',
        cwd: tmpDir,
        model: 'gpt-5',
        archived: false,
        createdAtMs: now,
        updatedAtMs: now,
      });

      const oldPath = path.join(tmpDir, 'old_name.csv');
      const newPath = path.join(tmpDir, 'moved_name.csv');
      fs.writeFileSync(oldPath, 'a,b\n1,2\n');

      const artId = db.upsertArtifact({
        id: stableId('art', oldPath),
        canonicalPath: oldPath,
        fileName: 'old_name.csv',
        ext: '.csv',
        category: 'data',
        mimeType: 'text/csv',
        fileSize: 8,
        mtimeMs: now,
        existsOnDisk: true,
        contentHash: 'orig-hash',
        firstSeenMs: now,
        lastSeenMs: now,
      });
      db.upsertArtifactEvent({
        id: 'ev_reloc_1',
        artifactId: artId,
        sessionId: 's_c',
        agentType: 'codex',
        eventType: 'created',
        extractionTier: 'tier1_explicit',
        confidence: 1,
        promptSnippet: 'old prompt word',
        agentSummary: '',
        commandSnippet: '',
        occurredAtMs: now,
      });
      db.updateArtifactMeta(artId, { statusFlag: 'final', userNote: '重要旧词ALPHA' });
      const col = db.createCollection({ name: 'RelocCol' });
      db.addCollectionItem({ collectionId: col.id, itemType: 'artifact', refId: artId });

      // Collision artifact already indexed at newPath
      fs.renameSync(oldPath, newPath);
      const colArtId = db.upsertArtifact({
        id: stableId('art', newPath),
        canonicalPath: newPath,
        fileName: 'moved_name.csv',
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
      db.upsertArtifactEvent({
        id: 'ev_reloc_2',
        artifactId: colArtId,
        sessionId: 's_c',
        agentType: 'codex',
        eventType: 'modified',
        extractionTier: 'tier1_explicit',
        confidence: 1,
        promptSnippet: 'new prompt word',
        agentSummary: '',
        commandSnippet: '',
        occurredAtMs: now + 100,
      });

      // Relocate must merge collision safely, preserve star/note/collection, and register oldPath alias
      const relocated = db.relocateArtifact(artId, newPath, { exists: true, fileSize: 8, mtimeMs: now + 100, contentHash: 'new-h' });
      expect(relocated?.id).toBe(artId);
      expect(relocated?.statusFlag).toBe('final');
      expect(relocated?.userNote).toBe('重要旧词ALPHA');
      expect(db.getArtifactByPath(newPath)?.id).toBe(artId);
      expect(db.getArtifactByAlias(oldPath)?.id).toBe(artId);
      expect(db.getArtifactProvenance(artId)?.events.length).toBe(2);
      expect(db.getArtifactProvenance(artId)?.collections.length).toBe(1);

      // FTS5 rowid mapping: old path/word replaced, new path searchable without duplicates
      expect(db.searchArtifacts('old_name.csv').length).toBe(0);
      expect(db.searchArtifacts('moved_name.csv').length).toBe(1);
      db.updateArtifactMeta(artId, { userNote: '新词BETA' });
      expect(db.searchArtifacts('旧词ALPHA').length).toBe(0);
      expect(db.searchArtifacts('新词BETA').length).toBe(1);

      // C4: delete, recover, and overwrite in-place
      fs.unlinkSync(newPath);
      expect(db.refreshArtifactsDiskStatus([artId])).toEqual([artId]);
      expect(db.getArtifactById(artId)?.existsOnDisk).toBe(false);
      // No-op recheck produces 0 updates
      expect(db.refreshArtifactsDiskStatus([artId])).toEqual([]);

      fs.writeFileSync(newPath, 'a,b,c\n1,2,3\n4,5,6\n');
      expect(db.refreshArtifactsDiskStatus([artId])).toEqual([artId]);
      expect(db.getArtifactById(artId)?.existsOnDisk).toBe(true);
      expect(db.getArtifactById(artId)?.fileSize).toBe(18);

      // In-place overwrite with different size/mtime clears stale contentHash
      db.updateArtifactMeta(artId, { contentHash: 'stale-hash' });
      fs.writeFileSync(newPath, 'changed-content-length');
      expect(db.refreshArtifactsDiskStatus([artId])).toEqual([artId]);
      expect(db.getArtifactById(artId)?.contentHash).toBe('');

      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('D2: incremental FTS5 rebuild via docid rowid mapping is fast and accurate at 5,000 artifacts', () => {
    const db = new AtlasDatabase(':memory:');
    const now = Date.now();
    const ids: string[] = [];

    db.runInTransaction(() => {
      for (let i = 0; i < 5000; i++) {
        const p = `/Users/demo/perf/file_${i}.csv`;
        const id = db.upsertArtifact({
          id: stableId('art', p),
          canonicalPath: p,
          fileName: `file_${i}.csv`,
          ext: '.csv',
          category: 'data',
          mimeType: 'text/csv',
          fileSize: 100,
          mtimeMs: now - i,
          existsOnDisk: true,
          contentHash: '',
          userNote: `初始词条_${String(i).padStart(4, '0')}_tag`,
          firstSeenMs: now,
          lastSeenMs: now,
        });
        ids.push(id);
      }
    });
    db.rebuildSearchIndex();

    const subset = ids.slice(0, 500);
    db.runInTransaction(() => {
      const upd = db.db.prepare('UPDATE artifacts SET user_note = ? WHERE id = ?');
      for (let i = 0; i < subset.length; i++) {
        upd.run(`替换词条_${String(i).padStart(4, '0')}_tag`, subset[i]);
      }
    });

    const t0 = performance.now();
    db.rebuildSearchIndex(subset);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(1500);

    expect(db.searchArtifacts('初始词条_0042_tag', { producedOnly: false }).length).toBe(0);
    expect(db.searchArtifacts('替换词条_0042_tag', { producedOnly: false }).length).toBe(1);
    expect(db.searchArtifacts('初始词条_0999_tag', { producedOnly: false }).length).toBe(1);

    db.close();
  });
});

it('ignores malformed file URLs without aborting an import', () => {
  expect(normalizeFilePath('file:///bad%ZZname.csv')).toBeNull();
});

it('cycles disk checks beyond recent files and clears stale fingerprints after recovery', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cycle-'));
  const db = new AtlasDatabase(':memory:');
  try {
    for (let n = 0; n < 10; n++) {
      const fileName = n + '.csv';
      db.upsertArtifact({
        id: String(n), canonicalPath: path.join(root, fileName), fileName,
        ext: '.csv', category: 'data', mimeType: 'text/csv', fileSize: 1,
        mtimeMs: 100, existsOnDisk: true, contentHash: 'old', firstSeenMs: 1, lastSeenMs: n + 1,
      });
    }
    const changed = new Set<string>();
    for (let turn = 0; turn < 10; turn++) {
      const ids = db.refreshArtifactsDiskStatus(undefined, { limit: 4 });
      expect(ids.length).toBeLessThanOrEqual(4);
      ids.forEach(id => changed.add(id));
    }
    expect(changed.size).toBe(10);
    fs.writeFileSync(path.join(root, '1.csv'), 'restored');
    db.refreshArtifactsDiskStatus(['1']);
    expect(db.getArtifactById('1')).toMatchObject({ existsOnDisk: true, contentHash: '' });
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
