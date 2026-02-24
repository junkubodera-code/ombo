// Ombo server — pure Node.js built-ins only (no npm packages required)
const http = require('http');
const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT    = process.env.PORT || 3000;
const PUBLIC  = path.join(__dirname, 'public');
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data.json');

// ── JSON "DATABASE" ───────────────────────────────────────────────────────────
function readDb() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return { companies: {}, responses: {} }; }
}
function writeDb(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// ── MIME TYPES ────────────────────────────────────────────────────────────────
const MIME = { '.html':'text/html;charset=utf-8', '.js':'application/javascript', '.css':'text/css', '.json':'application/json', '.png':'image/png', '.ico':'image/x-icon' };

// ── SCORING ENGINE ────────────────────────────────────────────────────────────
const CATS   = ['Inform', 'Welcome', 'Guide'];
const AXES   = ['情報設計', '役割設計', '関係設計', '文化設計'];
const PHASES = ['入社前', '初日〜1週間', '1ヶ月', '3ヶ月'];
const CAT_NAMES = { Inform: '情報共有', Welcome: '受け入れ', Guide: '育成' };

function avg(arr) { return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0; }
function pct(v)   { return Math.round(v * 100) + '%'; }
function quadrant(impl, eff) {
  if (impl >= .5 && eff >= .5) return '再現可能';
  if (impl >= .5)              return '形骸化';
  if (eff  >= .5)              return '属人化';
  return '未着手';
}

function generateReport(companyName, answers) {
  const norm = answers.map(a => ({ ...a, impl_n: a.implementation_score / 3, eff_n: a.effect_score / 5 }));

  const category_scores = {};
  CATS.forEach(c => {
    const g = norm.filter(a => a.category === c);
    category_scores[c] = { implementation: +avg(g.map(a => a.impl_n)).toFixed(2), effect: +avg(g.map(a => a.eff_n)).toFixed(2) };
  });

  const design_axis_scores = {};
  AXES.forEach(ax => {
    const g = norm.filter(a => a.design_axis === ax);
    design_axis_scores[ax] = { implementation: +avg(g.map(a => a.impl_n)).toFixed(2), effect: +avg(g.map(a => a.eff_n)).toFixed(2) };
  });

  const phase_scores = {};
  PHASES.forEach(ph => {
    const g = norm.filter(a => a.phase === ph);
    phase_scores[ph] = { implementation: +avg(g.map(a => a.impl_n)).toFixed(2), effect: +avg(g.map(a => a.eff_n)).toFixed(2) };
  });

  const matrix = {};
  AXES.forEach(ax => {
    matrix[ax] = {};
    CATS.forEach(cat => {
      const g = norm.filter(a => a.design_axis === ax && a.category === cat);
      matrix[ax][cat] = g.length ? +avg(g.map(a => a.impl_n)).toFixed(2) : 0;
    });
  });

  const topCat = CATS.reduce((a, b) => category_scores[a].implementation >= category_scores[b].implementation ? a : b);
  const botCat = CATS.reduce((a, b) => category_scores[a].implementation <= category_scores[b].implementation ? a : b);
  const summary_text = `${CAT_NAMES[topCat]}分類の取り組み平均が${pct(category_scores[topCat].implementation)}と全分類中最高。${CAT_NAMES[botCat]}分類は${pct(category_scores[botCat].implementation)}と最低水準。`;

  const today = new Date();
  const dateStr = `${today.getFullYear()}/${String(today.getMonth()+1).padStart(2,'0')}/${String(today.getDate()).padStart(2,'0')}`;

  return {
    slide_1_cover:    { title: 'オンボーディング診断レポート', company_name: companyName, date: dateStr },
    slide_2_summary:  { category_scores, design_axis_scores, summary_text },
    slide_3_quadrant: { policies: norm.map(a => ({ policy_name: a.policy_name, implementation: +a.impl_n.toFixed(2), effect: +a.eff_n.toFixed(2), quadrant: quadrant(a.impl_n, a.eff_n) })) },
    slide_4_heatmap:  { matrix },
    slide_5_optional: { phase_scores },
  };
}

// ── HTTP ROUTER ───────────────────────────────────────────────────────────────
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 2e6) reject(new Error('Too large')); });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function serveStatic(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function rowToCompany(c, r) {
  return {
    id: c.id, name: c.name, createdAt: c.createdAt,
    response: r ? { respondent: r.respondent, answers: r.answers, submittedAt: r.submittedAt } : null,
    report:   r ? { slides_data: r.report, generatedAt: r.submittedAt } : null,
  };
}

const DEMO_QUESTIONS = [
  {id:'Q1',  text:'入社前に必要な情報（持ち物・初日の流れ・業務内容）を伝えられていますか？',     category:'Inform',  design_axis:'情報設計', phase:'入社前'},
  {id:'Q2',  text:'役割・評価基準を入社早期に明確に伝えられていますか？',                         category:'Inform',  design_axis:'情報設計', phase:'初日〜1週間'},
  {id:'Q3',  text:'組織図・チーム構成・キーパーソンの情報を早期に共有できていますか？',           category:'Inform',  design_axis:'情報設計', phase:'初日〜1週間'},
  {id:'Q4',  text:'最初の1ヶ月でやること・やらなくていいことを明示できていますか？',              category:'Inform',  design_axis:'役割設計', phase:'1ヶ月'},
  {id:'Q5',  text:'入社初日に歓迎の気持ちを伝える機会（挨拶・歓迎ランチなど）を設けていますか？', category:'Welcome', design_axis:'文化設計', phase:'初日〜1週間'},
  {id:'Q6',  text:'チームメンバーとの交流の場（ランチ・懇親会など）を設けていますか？',           category:'Welcome', design_axis:'関係設計', phase:'初日〜1週間'},
  {id:'Q7',  text:'会社の文化・価値観・行動規範を入社早期に共有していますか？',                   category:'Welcome', design_axis:'文化設計', phase:'1ヶ月'},
  {id:'Q8',  text:'新入社員が気軽に相談できる環境（メンター・バディ制度など）がありますか？',      category:'Welcome', design_axis:'関係設計', phase:'初日〜1週間'},
  {id:'Q9',  text:'段階的に業務を任せる仕組み（ステップ型の業務移管など）がありますか？',          category:'Guide',   design_axis:'役割設計', phase:'1ヶ月'},
  {id:'Q10', text:'最初の「小さな成功体験」を意図的に設計・サポートできていますか？',              category:'Guide',   design_axis:'役割設計', phase:'初日〜1週間'},
  {id:'Q11', text:'3ヶ月後の期待値・目標を具体的に伝えていますか？',                              category:'Guide',   design_axis:'役割設計', phase:'3ヶ月'},
  {id:'Q12', text:'定期的な1on1・フィードバックの仕組みがありますか？',                            category:'Guide',   design_axis:'関係設計', phase:'1ヶ月'},
];
const DEMO_SCORES = [[3,4],[2,2],[2,3],[1,2],[3,5],[2,3],[1,2],[1,3],[1,1],[0,2],[2,3],[2,4]];

const server = http.createServer(async (req, res) => {
  // CORS for local dev
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const url = new URL(req.url, `http://localhost`);
  const pathname = url.pathname;
  const method = req.method;

  // ── STATIC FILES ───────────────────────────────────────────────────────────
  if (method === 'GET' && !pathname.startsWith('/api/')) {
    let filePath = path.join(PUBLIC, pathname === '/' ? 'admin.html' : pathname);
    // Security: prevent path traversal
    if (!filePath.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
    // If no extension, try .html
    if (!path.extname(filePath)) filePath += '.html';
    return serveStatic(res, filePath);
  }

  // ── API ROUTES ─────────────────────────────────────────────────────────────
  try {
    const db = readDb();

    // GET /api/companies
    if (method === 'GET' && pathname === '/api/companies') {
      const list = Object.values(db.companies).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return json(res, 200, list.map(c => rowToCompany(c, db.responses[c.id])));
    }

    // POST /api/companies
    if (method === 'POST' && pathname === '/api/companies') {
      const body = await parseBody(req);
      const name = (body.name || '').trim();
      if (!name) return json(res, 400, { error: 'Name required' });
      if (Object.values(db.companies).find(c => c.name === name)) {
        return json(res, 409, { error: '同じ会社名が既に存在します' });
      }
      const id = crypto.randomUUID();
      const company = { id, name, createdAt: new Date().toISOString() };
      db.companies[id] = company;
      writeDb(db);
      return json(res, 200, rowToCompany(company, null));
    }

    // GET /api/companies/:id
    const matchGet = pathname.match(/^\/api\/companies\/([^/]+)$/);
    if (method === 'GET' && matchGet) {
      const id = matchGet[1];
      const c = db.companies[id];
      if (!c) return json(res, 404, { error: 'Not found' });
      return json(res, 200, rowToCompany(c, db.responses[id]));
    }

    // DELETE /api/companies/:id
    const matchDel = pathname.match(/^\/api\/companies\/([^/]+)$/);
    if (method === 'DELETE' && matchDel) {
      const id = matchDel[1];
      if (!db.companies[id]) return json(res, 404, { error: 'Not found' });
      delete db.companies[id];
      delete db.responses[id];
      writeDb(db);
      return json(res, 200, { ok: true });
    }

    // POST /api/responses/:companyId
    const matchResp = pathname.match(/^\/api\/responses\/([^/]+)$/);
    if (method === 'POST' && matchResp) {
      const companyId = matchResp[1];
      const c = db.companies[companyId];
      if (!c) return json(res, 404, { error: 'Company not found' });
      if (db.responses[companyId]) return json(res, 409, { error: 'Already submitted' });

      const body = await parseBody(req);
      if (!Array.isArray(body.answers) || !body.answers.length) {
        return json(res, 400, { error: 'Invalid answers' });
      }

      const report = generateReport(c.name, body.answers);
      const submittedAt = new Date().toISOString();
      db.responses[companyId] = {
        companyId,
        respondent: body.respondent || { name: '', role: '' },
        answers: body.answers,
        report,
        submittedAt,
      };
      writeDb(db);
      return json(res, 200, { ok: true, report });
    }

    // POST /api/demo
    if (method === 'POST' && pathname === '/api/demo') {
      // Remove existing sample
      const existingId = Object.values(db.companies).find(c => c.name === '株式会社サンプル')?.id;
      if (existingId) { delete db.companies[existingId]; delete db.responses[existingId]; }

      const id = crypto.randomUUID();
      db.companies[id] = { id, name: '株式会社サンプル', createdAt: new Date().toISOString() };

      const answers = DEMO_QUESTIONS.map((q, i) => ({
        question_id: q.id, policy_name: q.text, category: q.category,
        design_axis: q.design_axis, phase: q.phase,
        implementation_score: DEMO_SCORES[i][0], effect_score: DEMO_SCORES[i][1],
      }));
      const report = generateReport('株式会社サンプル', answers);
      const submittedAt = new Date().toISOString();
      db.responses[id] = { companyId: id, respondent: { name: '山田 太郎', role: '人事責任者' }, answers, report, submittedAt };
      writeDb(db);
      return json(res, 200, rowToCompany(db.companies[id], db.responses[id]));
    }

    json(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: 'Server error' });
  }
});

server.listen(PORT, () => console.log(`Ombo running on http://localhost:${PORT}`));
