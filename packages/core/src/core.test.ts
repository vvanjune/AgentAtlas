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
});
