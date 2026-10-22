'use strict';

// ── state ─────────────────────────────────────────────────────
let currentPage = 'dashboard';
let modalSaveFn = null;
let confirmFn   = null;
let lists = {};
let lookups = {};

// ── init ──────────────────────────────────────────────────────
async function init() {
  try {
    _usuarioAtual = await fetch('/api/me').then(r => r.json());
  } catch(_) { _usuarioAtual = { autenticado: false }; }

  // eleva as permissões conforme o perfil (padrão: somente leitura)
  if (_usuarioAtual.autenticado) {
    _perfil = _usuarioAtual.perfil || (_usuarioAtual.isAdmin ? 'ADMIN' : 'LEITURA');
    if (_usuarioAtual.isAdmin) {
      _permissoes = { ver:true, criar:true, editar:true, excluir:true, descoberta:true, senhas:true };
    } else if (_usuarioAtual.isDBA) {
      // DBA: cria/edita e usa descoberta; NÃO exclui e NÃO gerencia senhas
      _permissoes = { ver:true, criar:true, editar:true, excluir:false, descoberta:true, senhas:false };
    }
  }
  _atualizarTopbarUsuario();
  _atualizarSidebar();
  document.querySelectorAll('.nav-item[data-page]').forEach(el => {
    el.addEventListener('click', e => { e.preventDefault(); navigate(el.dataset.page); });
  });

  // sem autenticação: nenhuma informação é carregada nem exibida
  if (!_usuarioAtual.autenticado) {
    _mostrarTelaLogin();
    return;
  }

  lists = await api('/listas');
  await loadLookups();
  navigate('dashboard');
}

// tela exibida enquanto o usuário não estiver autenticado
function _mostrarTelaLogin() {
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
  document.getElementById('page-title').textContent = 'Inventory';

  // modo SAML (legado): botão de SSO. Modo AD (padrão): formulário usuário/senha.
  const modo = (_usuarioAtual && _usuarioAtual.authMode) || 'AD';
  const page = document.getElementById('page');

  if (modo === 'SAML') {
    page.innerHTML =
      '<div class="empty-state" style="padding:80px 20px">' +
        '<div class="empty-icon">🔒</div>' +
        '<p style="font-size:15px;color:var(--text2);margin-bottom:4px">Acesso restrito</p>' +
        '<p style="margin-bottom:20px">Faça login para visualizar as informações do inventário.</p>' +
        '<a href="/auth/saml" class="btn btn-primary">Login</a>' +
      '</div>';
    return;
  }

  page.innerHTML =
    '<div class="login-wrap">' +
      '<div class="login-card">' +
        '<div class="login-icon">🔒</div>' +
        '<h2 class="login-title">DBO Inventory</h2>' +
        '<p class="login-sub">Acesse com seu usuário de rede (Active Directory).</p>' +
        '<form id="login-form" autocomplete="on" onsubmit="return _fazerLoginAD(event)">' +
          '<div class="field">' +
            '<label for="login-usuario">Usuário</label>' +
            '<input id="login-usuario" name="username" autocomplete="username" autofocus placeholder="ID de rede">' +
          '</div>' +
          '<div class="field">' +
            '<label for="login-senha">Senha</label>' +
            '<input id="login-senha" name="password" type="password" autocomplete="current-password" placeholder="Senha">' +
          '</div>' +
          '<div class="login-erro" id="login-erro"></div>' +
          '<button type="submit" class="btn btn-primary login-btn" id="login-btn">Entrar</button>' +
        '</form>' +
      '</div>' +
    '</div>';
}

// envia usuário/senha ao backend (modo AD) e, em caso de sucesso, recarrega a SPA
async function _fazerLoginAD(ev) {
  ev.preventDefault();
  const usuario = (document.getElementById('login-usuario').value || '').trim();
  const senha   = document.getElementById('login-senha').value || '';
  const erroEl  = document.getElementById('login-erro');
  const btn     = document.getElementById('login-btn');
  erroEl.textContent = '';

  if (!usuario || !senha) { erroEl.textContent = 'Informe usuário e senha.'; return false; }

  btn.disabled = true;
  btn.classList.add('loading');
  btn.textContent = 'Entrando…';
  try {
    const r = await fetch('/auth/login', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ usuario, senha }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) throw new Error(data.error || 'Falha na autenticação');
    // sessão criada — recarrega a SPA já autenticada (evita re-registrar listeners)
    location.reload();
  } catch (e) {
    erroEl.textContent = e.message || 'Falha na autenticação';
    btn.disabled = false;
    btn.classList.remove('loading');
    btn.textContent = 'Entrar';
  }
  return false;
}

async function loadLookups() {
  const [usuarios, softwares, bancos, servidores, racs, senhas,
         usuariosBD, usuariosColaborador, usuariosSO,
         softwaresSO, softwaresBD] = await Promise.all([
    api('/lookup/usuarios'),
    api('/lookup/softwares'),
    api('/lookup/bancos'),
    api('/lookup/servidores'),
    api('/lookup/racs'),
    api('/lookup/senhas'),
    api('/lookup/usuarios?tipo=BANCO DE DADOS'),
    api('/lookup/usuarios?tipo=COLABORADOR'),
    api('/lookup/usuarios?tipo=SISTEMA OPERACIONAL'),
    api('/lookup/softwares-so'),
    api('/lookup/softwares-bd')
  ]);
  // garantir ordenação alfabética nos lookups
  const sortNome = function(a,b){ return (a.NOME||'').localeCompare(b.NOME||''); };
  servidores.sort(sortNome);
  bancos.sort(sortNome);
  racs.sort(sortNome);
  usuarios.sort(sortNome);
  usuariosBD.sort(sortNome);
  usuariosColaborador.sort(sortNome);
  usuariosSO.sort(sortNome);
  softwares.sort(sortNome);
  softwaresSO.sort(sortNome);
  softwaresBD.sort(sortNome);
  senhas.sort(sortNome);
  lookups = { usuarios, softwares, bancos, servidores, racs, senhas,
              usuariosBD, usuariosColaborador, usuariosSO,
              softwaresSO, softwaresBD };
}

// ── router ────────────────────────────────────────────────────
function navigate(page) {
  // bloqueia acesso a qualquer página de dados antes do login
  if (!_usuarioAtual.autenticado) { _mostrarTelaLogin(); return; }
  _monStop();
  currentPage = page;
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.page === page));
  const titles = {
    dashboard: 'Dashboard', inventario: 'Inventário', descoberta: 'Descoberta de Bancos',
    monitoracao: 'Monitoração', operacao: 'Operação', chat: 'Assistente',
    bancos: 'Bancos de Dados', instancias: 'Instâncias',
    servidores: 'Servidores', racs: 'RACs / Clusters', pdbs: 'PDBs',
    acessos: 'Acessos', auditoria: 'Auditoria',
    senhas: 'Senhas', usuarios: 'Usuários', softwares: 'Softwares'
  };
  document.getElementById('page-title').textContent = titles[page] || page;
  const pages = { dashboard, bancos, instancias, servidores, racs, pdbs,
    acessos, auditoria,
    senhas, usuarios, softwares,
    descoberta,
    inventario,
    monitoracao,
    operacao,
    chat
  };
  if (pages[page]) pages[page]();
  else document.getElementById('page').innerHTML = '<p style="padding:32px;color:var(--text3)">Em breve.</p>';
}

// ── api helper ────────────────────────────────────────────────
async function api(path, opts) {
  const base = '/api';
  const r = await fetch(base + path, opts);
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || r.statusText); }
  return r.json();
}

// ── toast ─────────────────────────────────────────────────────
function toast(msg, type) {
  const el = document.createElement('div');
  el.className = 'toast ' + (type || '');
  el.textContent = msg;
  document.getElementById('toast-container').appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// ── modal ─────────────────────────────────────────────────────
function openModal(title, bodyHtml, saveFn) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  modalSaveFn = saveFn;
  // sempre resetar estado do botão salvar ao abrir um modal
  const saveBtn = document.getElementById('modal-save');
  if (saveBtn) { saveBtn.disabled = false; saveBtn.style.opacity = ''; }
  document.getElementById('modal-overlay').classList.add('open');
}
function closeModal() {
  document.getElementById('modal-overlay').classList.remove('open');
  const saveBtn = document.getElementById('modal-save');
  if (saveBtn) saveBtn.textContent = 'Salvar';
}
function saveModal() { if (modalSaveFn) modalSaveFn(); }

function openConfirm(fn) {
  document.getElementById('confirm-msg').textContent = 'Esta ação não pode ser desfeita. Deseja continuar?';
  const det = document.getElementById('confirm-details');
  det.innerHTML = '';
  det.style.display = 'none';
  document.getElementById('confirm-ok').onclick = () => { closeConfirm(); fn(); };
  document.getElementById('confirm-overlay').classList.add('open');
}
function openConfirmCascade(msgHtml, detailsHtml, fn) {
  document.getElementById('confirm-msg').innerHTML = msgHtml;
  const det = document.getElementById('confirm-details');
  det.innerHTML = detailsHtml;
  det.style.display = '';
  document.getElementById('confirm-ok').onclick = () => { closeConfirm(); fn(); };
  document.getElementById('confirm-overlay').classList.add('open');
}
function closeConfirm() {
  document.getElementById('confirm-overlay').classList.remove('open');
  var titulo = document.getElementById('confirm-title');
  if (titulo) titulo.textContent = 'Confirmar exclusão';   // restaura o título padrão (as operações o alteram)
  var ok = document.getElementById('confirm-ok');
  if (ok) {
    ok.textContent = 'Excluir';   // restaura o rótulo padrão (usado pelas exclusões)
    ok.disabled = false;          // a confirmação por digitação (stop de banco) desabilita o botão
    ok.style.opacity = '';        // → resetar aqui evita travar as exclusões seguintes
  }
}

// ── select helpers ────────────────────────────────────────────
function selOpts(arr, val, label, selected) {
  return arr.map(r => `<option value="${r[val]}" ${r[val]==selected?'selected':''}>${r[label]}</option>`).join('');
}
function listOpts(arr, selected) {
  return arr.map(v => `<option value="${v}" ${v===selected?'selected':''}>${v}</option>`).join('');
}

function fmtDate(d) {
  if (!d) return '';
  return new Date(d).toLocaleDateString('pt-BR');
}
function chipAmb(a) {
  if (!a) return '';
  const map = { PRD:'chip-prd', HML:'chip-hml', DEV:'chip-dev', TST:'chip-tst' };
  return `<span class="chip ${map[a]||'chip-default'}">${a}</span>`;
}
function chipYN(v) { return `<span class="chip ${v==='Y'||v==='y'?'chip-y':'chip-n'}">${v||'—'}</span>`; }

// ── filtro em memória ─────────────────────────────────────────
function filterRows(rows, fields) {
  return rows.filter(function(r) {
    return fields.every(function(f) {
      var el = document.getElementById('ff-' + f.id);
      if (!el) return true;
      var raw = el.value;
      if (raw == null || raw === '') return true;
      var term = String(raw).trim().toLowerCase();
      if (!term) return true;
      var cellVal = r[f.col];
      var val = cellVal == null ? '' : String(cellVal).toLowerCase();
      // select: comparação exata; input texto: includes
      return el.tagName === 'SELECT' ? val === term : val.indexOf(term) >= 0;
    });
  });
}

function bindFilters(rows, fields, renderFn) {
  fields.forEach(function(f) {
    var el = document.getElementById('ff-' + f.id);
    if (!el) {
      return;
    }
    var handler = function() {
      renderFn(filterRows(rows, fields));
    };
    el.addEventListener('input',  handler);
    el.addEventListener('change', handler);
  });
}

function fi(id, ph) {
  return `<input class="ff filter-input" id="ff-${id}" placeholder="${ph}" autocomplete="off">`;
}
function fs(id, ph, opts) {
  return `<select class="ff filter-select" id="ff-${id}"><option value="">${ph}</option>${opts}</select>`;
}

// ── table builder ─────────────────────────────────────────────
function renderTable(headers, rows) {
  if (!rows.length) return `<div class="empty-state"><div class="empty-icon">◎</div><p>Nenhum registro encontrado.</p></div>`;
  const ths = headers.map(h => `<th>${h}</th>`).join('');
  const trs = rows.map(r => `<tr>${r}</tr>`).join('');
  return `<div class="table-wrap"><table><thead><tr>${ths}<th>Ações</th></tr></thead><tbody>${trs}</tbody></table></div>`;
}

function actionBtns(id, editFn, delFn) {
  const btnEdit = _permissoes.editar
    ? `<button class="btn btn-ghost btn-sm" onclick="${editFn}(${id})">Editar</button>`
    : '';
  const btnDel = _permissoes.excluir
    ? `<button class="btn btn-danger btn-sm" onclick="${delFn}(${id})">Excluir</button>`
    : '';
  return `<td style="display:flex;gap:6px;">${btnEdit}${btnDel}</td>`;
}

function pageShell(title, btnLabel, btnFn, filterHtml, tableHtml) {
  const btnNovo = _permissoes.criar
    ? `<button class="btn btn-primary" onclick="${btnFn}()">＋ ${btnLabel}</button>`
    : '';
  return `<div class="card">
    <div class="table-header">
      <h2>${title}</h2>
      <div style="display:flex;align-items:center;gap:8px">
        <span id="page-counter" class="row-counter"></span>
        <button class="btn btn-ghost btn-sm" onclick="_pageExportCSV()">⬇ CSV</button>
        <button class="btn btn-ghost btn-sm" onclick="_pageExportXLSX()">⬇ XLSX</button>
        <button class="btn btn-ghost btn-sm" onclick="_pageExportPDF()">⬇ PDF</button>
        ${btnNovo}
      </div>
    </div>
    ${filterHtml ? `<div class="filter-bar">${filterHtml}</div>` : ''}
    <div id="table-area">${tableHtml}</div>
  </div>`;
}

function setTable(html) {
  const el = document.getElementById('table-area');
  if (el) { el.innerHTML = html; }
}

// ── tabela com filtros embutidos no thead ─────────────────────
function renderTableF(cols, rowStrings) {
  if (!rowStrings.length) return `<div class="empty-state"><div class="empty-icon">◎</div><p>Nenhum registro encontrado.</p></div>`;
  const ths = cols.map(function(col) {
    if (!col.fk) return `<th>${col.label}</th>`;
    var inp = col.sel
      ? `<select class="inv-ff" data-col="${col.fk}"><option value=""></option>${col.opts||''}</select>`
      : `<input class="inv-ff" data-col="${col.fk}" autocomplete="off">`;
    return `<th><div class="inv-filter-cell"><span class="inv-filter-label">${col.label}</span>${inp}</div></th>`;
  }).join('');
  const trs = rowStrings.map(r => `<tr>${r}</tr>`).join('');
  return `<div class="table-wrap"><table class="table-f"><thead><tr>${ths}<th>Ações</th></tr></thead><tbody>${trs}</tbody></table></div>`;
}

// variante somente-leitura: mesma tabela com filtros no thead, mas SEM a coluna "Ações"
// (usada em telas de consulta como Auditoria). bindTableFiltersF continua funcionando —
// ele reconstrói o tbody a partir do rowFn (que também não emite célula de ações).
function renderTableRO(cols, rowStrings) {
  if (!rowStrings.length) return `<div class="empty-state"><div class="empty-icon">◎</div><p>Nenhum registro encontrado.</p></div>`;
  const ths = cols.map(function(col) {
    if (!col.fk) return `<th>${col.label}</th>`;
    var inp = col.sel
      ? `<select class="inv-ff" data-col="${col.fk}"><option value=""></option>${col.opts||''}</select>`
      : `<input class="inv-ff" data-col="${col.fk}" autocomplete="off">`;
    return `<th><div class="inv-filter-cell"><span class="inv-filter-label">${col.label}</span>${inp}</div></th>`;
  }).join('');
  const trs = rowStrings.map(r => `<tr>${r}</tr>`).join('');
  return `<div class="table-wrap"><table class="table-f"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

function bindTableFiltersF(allRows, rowFn) {
  _pageAllRows = allRows;
  _pageFilteredRows = allRows;
  document.querySelectorAll('#table-area .inv-ff').forEach(function(el) {
    el.addEventListener('input',  applyF);
    el.addEventListener('change', applyF);
  });
  function applyF() {
    var active = [];
    document.querySelectorAll('#table-area .inv-ff').forEach(function(el) {
      var val = el.value.trim().toLowerCase();
      if (val) active.push({ col: el.dataset.col, val: val, isSel: el.tagName === 'SELECT' });
    });
    var filtered = allRows.filter(function(r) {
      return active.every(function(f) {
        var v = ((r[f.col] || '') + '').toLowerCase();
        return f.isSel ? v === f.val : v.includes(f.val);
      });
    });
    _pageFilteredRows = filtered;
    var tbody = document.querySelector('#table-area tbody');
    if (!tbody) return;
    tbody.innerHTML = filtered.length
      ? filtered.map(r => `<tr>${rowFn(r)}</tr>`).join('')
      : `<tr><td colspan="20" style="text-align:center;padding:32px;color:var(--text3)">Nenhum registro encontrado.</td></tr>`;
    var counter = document.getElementById('page-counter');
    if (counter) counter.textContent = `${filtered.length} registro${filtered.length !== 1 ? 's' : ''}`;
  }
}

function loadingHtml(cols) {
  return `<div class="table-wrap"><table><thead><tr>${Array(cols).fill('<th>·</th>').join('')}</tr></thead>
    <tbody><tr class="loading-row"><td colspan="${cols}"><div class="spinner" style="margin:auto"></div></td></tr></tbody></table></div>`;
}

// ══════════════════════════════════════════════════════════════
// DASHBOARD
// ══════════════════════════════════════════════════════════════
function renderMatriz(d) {
  const cols = ['RAC', 'Servidor', 'Instância', 'Banco', 'PDB'];
  const keys = ['N_RAC', 'N_SRV', 'N_INST', 'N_BANCO', 'N_PDB'];
  // only: restringe quais colunas exibir (undefined = todas)
  const groups = [
    { label: 'Site',        data: d.matrizSite       || [] },
    { label: 'Ambiente',    data: d.matrizAmbiente   || [] },
    { label: 'Empresa',     data: d.matrizEmpresa    || [] },
    { label: 'Software SO', data: d.matrizSoftwareSO || [], only: 'N_SRV'   },
    { label: 'Versão DB',   data: d.matrizVersaoDB   || [], only: 'N_BANCO' }
  ];
  const header = `<tr><th></th>${cols.map(c => `<th>${c}</th>`).join('')}</tr>`;
  const body = groups.map(g => {
    const cell = (k, v) => g.only && g.only !== k
      ? `<td class="mz-num mz-zero">—</td>`
      : `<td class="mz-num${!v ? ' mz-zero' : ''}">${v || 0}</td>`;
    const totals = keys.map(k => g.data.reduce((s, r) => s + (r[k] || 0), 0));
    const gRow = `<tr class="mz-group">
      <td>${g.label}</td>
      ${keys.map((k, i) => g.only && g.only !== k
        ? `<td class="mz-num mz-zero">—</td>`
        : `<td class="mz-num">${totals[i] || 0}</td>`
      ).join('')}
    </tr>`;
    const dRows = g.data.map(r =>
      `<tr class="mz-row"><td class="mz-dim">${r.DIM || '—'}</td>${
        keys.map(k => cell(k, r[k])).join('')
      }</tr>`
    ).join('');
    return gRow + dRows;
  }).join('');
  return `<div class="dash-section-title">Resumo do Inventário</div>
    <div class="mz-wrap"><table class="mz-table">
      <thead>${header}</thead><tbody>${body}</tbody>
    </table></div>`;
}

function renderDiag(d) {
  const { resumo } = d;
  const diffSrv   = resumo.siteSrv   - resumo.empSrv;
  const diffBanco = resumo.siteBanco - resumo.empBanco;

  const summaryRows = [
    ['Site',       resumo.siteSrv,   resumo.siteBanco],
    ['Empresa',    resumo.empSrv,    resumo.empBanco],
    ['Diferença',  diffSrv,          diffBanco]
  ].map(([l, s, b]) => `<tr class="${l==='Diferença'?'diag-total':''}">
    <td class="diag-lbl">${l}</td>
    <td class="diag-num">${s}</td>
    <td class="diag-num">${b}</td>
  </tr>`).join('');

  const summary = `<table class="diag-table diag-sum">
    <thead><tr><th></th><th>Servidor</th><th>Banco</th></tr></thead>
    <tbody>${summaryRows}</tbody>
  </table>`;

  const sections = [
    { id:'A', label:'Servidores com site, sem instâncias',
      note:'Contam em Site/Servidor mas não em Empresa/Servidor',
      data: d.srvSemInstancia,
      hdrs:['Cód','Servidor','Site','Desativado em'],
      cols:['COD_SERVIDOR','NOME_SERVIDOR','SITE','DATA_DESATIVACAO'] },
    { id:'B', label:'Servidores sem site',
      note:'Não aparecem em nenhuma linha de Site',
      data: d.srvSemSite,
      hdrs:['Cód','Servidor','Instâncias'],
      cols:['COD_SERVIDOR','NOME_SERVIDOR','N_INSTANCIAS'] },
    { id:'C', label:'Bancos sem empresa',
      note:'Contam em Site/Banco mas não em Empresa/Banco',
      data: d.bancoSemEmpresa,
      hdrs:['Cód','Banco','Ambiente','Instâncias'],
      cols:['COD_BANCO','NOME_BANCO','AMBIENTE','N_INSTANCIAS'] },
    { id:'D', label:'Bancos sem instâncias',
      note:'Contam em Empresa/Banco mas não em Site/Banco',
      data: d.bancoSemInst,
      hdrs:['Cód','Banco','Empresa','Ambiente','Desativado em'],
      cols:['COD_BANCO','NOME_BANCO','EMPRESA','AMBIENTE','DATA_DESATIVACAO'] },
    { id:'E', label:'Bancos com instâncias em servidores sem site',
      note:'Contam em Empresa/Banco mas não em Site/Banco',
      data: d.bancoSrvSemSite,
      hdrs:['Cód Banco','Banco','Empresa','Cód Srv','Servidor'],
      cols:['COD_BANCO','NOME_BANCO','EMPRESA','COD_SERVIDOR','NOME_SERVIDOR'] },
    { id:'F', label:'Bancos em mais de um site',
      note:'Causam dupla contagem na soma por site',
      data: d.bancoMultiSite,
      hdrs:['Cód','Banco','Empresa','Nº Sites','Sites'],
      cols:['COD_BANCO','NOME_BANCO','EMPRESA','N_SITES','SITES'] },
    { id:'G', label:'Usuários sem nenhum acesso',
      note:'Sem acesso ativo em tb_acesso (exclui tipos COLABORADOR e TERCEIRO)',
      data: d.usuarioSemAcesso,
      hdrs:['Cód','Usuário','Tipo'],
      cols:['COD_USUARIO','NOME_USUARIO','TIPO'] },
    { id:'H', label:'Softwares sem referência',
      note:'Não utilizados por nenhum servidor nem banco ativos',
      data: d.softwareSemRef,
      hdrs:['Cód','Software','Tipo'],
      cols:['COD_SOFTWARE','NOME_SOFTWARE','TIPO_SOFTWARE'] },
    { id:'I', label:'Senhas sem referência',
      note:'Não utilizadas por nenhum acesso nem banco ativos',
      data: d.senhaSemRef,
      hdrs:['Cód','Senha'],
      cols:['COD_SENHA','NOME_SENHA'] },
    { id:'J', label:'Acessos sem nenhuma instância',
      note:'Registros em tb_acesso sem nenhuma instância ativa vinculada',
      data: d.acessoSemInstancia,
      hdrs:['Cód','Banco','Servidor','Usuário'],
      cols:['COD_ACESSO','NOME_BANCO','NOME_SERVIDOR','NOME_USUARIO'] },
    { id:'K', label:'RACs sem nenhum servidor',
      note:'Clusters cadastrados sem nenhum servidor ativo vinculado',
      data: d.racSemServidor,
      hdrs:['Cód','RAC','Scan Name'],
      cols:['COD_RAC','NOME_RAC','SCAN_NAME'] }
  ];

  const secsHtml = sections.map(s => {
    const badge = s.data.length
      ? `<span class="diag-badge">${s.data.length}</span>`
      : `<span class="diag-badge diag-badge-ok">0</span>`;
    const body = s.data.length ? `
      <div class="diag-note">${s.note}</div>
      <div class="mz-wrap"><table class="diag-table">
        <thead><tr>${s.hdrs.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
        <tbody>${s.data.map(r=>`<tr>${s.cols.map(c=>`<td>${r[c]??'—'}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>` : '';
    return `<div class="diag-sec">
      <div class="diag-sec-hd">[${s.id}] ${s.label} ${badge}</div>
      ${body}
    </div>`;
  }).join('');

  return `<div class="dash-section-title">Diagnóstico de Divergências</div>
    <div class="diag-body">
      <div class="diag-sum-wrap">${summary}</div>
      ${secsHtml}
    </div>`;
}

async function dashboard() {
  const page = document.getElementById('page');
  page.innerHTML = `<div class="dash-grid" id="stat-grid">${[...Array(8)].map(()=>`<div class="stat-card"><div class="spinner"></div></div>`).join('')}</div>
  <div style="margin-top:16px"><div class="card" id="card-matriz"><div class="spinner" style="margin:32px auto"></div></div></div>
  <div style="margin-top:16px"><div class="card" id="card-diag"><div class="spinner" style="margin:32px auto"></div></div></div>`;

  try {
    const d = await api('/dashboard');
    document.getElementById('stat-grid').innerHTML = [
      ['RACs',        d.racs,        '◉', ''],
      ['Servidores',  d.servidores,  '▣', `${d.servidoresAtivos} ativos`],
      ['Instâncias',  d.instancias,  '⬢', ''],
      ['Bancos',      d.bancos,      '◈', `${d.bancosAtivos} ativos`],
      ['PDBs',        d.pdbs,        '◎', ''],
      ['Usuários',    d.usuarios,    '◇', ''],
      ['Senhas',      d.senhas,      '◆', ''],
      ['Softwares',   d.softwares,   '◈', '']
    ].map(([lbl, val, icon, sub]) => `
      <div class="stat-card">
        <div class="stat-icon">${icon}</div>
        <div class="stat-label">${lbl}</div>
        <div class="stat-value">${val}</div>
        ${sub ? `<div class="stat-sub">${sub}</div>` : ''}
      </div>`).join('');

    document.getElementById('card-matriz').innerHTML = renderMatriz(d);

    api('/diagnostico').then(diag => {
      document.getElementById('card-diag').innerHTML = renderDiag(diag);
    }).catch(e => {
      document.getElementById('card-diag').innerHTML = `<div class="empty-state"><p>${e.message}</p></div>`;
    });
  } catch(e) { toast(e.message, 'error'); }
}

// ══════════════════════════════════════════════════════════════
// NODES
// ══════════════════════════════════════════════════════════════
async function racs() {
  const page = document.getElementById('page');
  const cols = [
    { label:'#' },
    { label:'Nome RAC',  fk:'NOME_RAC' },
    { label:'Scan Name', fk:'SCAN_NAME' },
    { label:'Scan Port' }
  ];
  page.innerHTML = pageShell('RACs / Clusters', 'Novo RAC', 'racNew', null, loadingHtml(5));
  try {
    const rows = await api('/racs');
    const rowFn = r => `<td class="mono">${r.COD_RAC}</td>
      <td>${r.NOME_RAC||'—'}</td>
      <td class="mono">${r.SCAN_NAME||'—'}</td>
      <td class="mono">${r.SCAN_PORT||'—'}</td>
      ${actionBtns(r.COD_RAC,'racEdit','racDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'racs';
    _pageExportCols = [
      { label: '#',         key: 'COD_RAC' },
      { label: 'Nome RAC',  key: 'NOME_RAC' },
      { label: 'Scan Name', key: 'SCAN_NAME' },
      { label: 'Scan Port', key: 'SCAN_PORT' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function racForm(r) {
  r = r||{};
  return `<div class="field"><label>Nome do RAC / Cluster</label><input id="f-nome" value="${r.NOME_RAC||''}"></div>
  <div class="field-row">
    <div class="field"><label>Scan Name</label><input id="f-scan-name" value="${r.SCAN_NAME||''}"></div>
    <div class="field"><label>Scan Port</label><input id="f-scan-port" type="number" value="${r.SCAN_PORT||''}"></div>
  </div>`;
}
function racNew() {
  openModal('Novo RAC', racForm(), async () => {
    try {
      await api('/racs', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_rac: v('f-nome'), scan_name: v('f-scan-name'), scan_port: vn('f-scan-port') }) });
      toast('RAC criado!','success'); closeModal(); racs();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function racEdit(id) {
  const r = await api('/racs/'+id);
  openModal('Editar RAC', racForm(r), async () => {
    try {
      await api('/racs/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_rac: v('f-nome'), scan_name: v('f-scan-name'), scan_port: vn('f-scan-port') }) });
      toast('RAC atualizado!','success'); closeModal(); racs();
    } catch(e) { toast(e.message,'error'); }
  });
}
function racDel(id) { openConfirm(async()=>{ try{ await api('/racs/'+id,{method:'DELETE'}); toast('Excluído','success'); racs(); }catch(e){toast(e.message,'error');} }); }

// ══════════════════════════════════════════════════════════════
// SERVIDORES
// ══════════════════════════════════════════════════════════════
async function servidores() {
  const page = document.getElementById('page');
  const siteopts = lists.site.map(s=>`<option value="${s.nome||s}">${s.nome||s}</option>`).join('');
  const cols = [
    { label:'#' },
    { label:'Servidor',   fk:'NOME_SERVIDOR' },
    { label:'IP',         fk:'IP' },
    { label:'Site',       fk:'SITE',         sel:true, opts:siteopts },
    { label:'CPU' },
    { label:'RAM (GB)' },
    { label:'RAC',        fk:'NOME_RAC' },
    { label:'Software',   fk:'SOFTWARE_NOME' }
  ];
  page.innerHTML = pageShell('Servidores', 'Novo Servidor', 'servidorNew', null, loadingHtml(9));
  try {
    const rows = await api('/servidores');
    await loadLookups();
    const rowFn = r => `<td class="mono">${r.COD_SERVIDOR}</td>
      <td title="${r.DOMINIO||''}"><strong>${r.NOME_SERVIDOR}</strong></td>
      <td class="mono">${r.IP||'—'}</td>
      <td>${r.SITE||'—'}</td>
      <td class="mono">${r.CPU_CORES||'—'}</td>
      <td class="mono">${r.MEMORIA_GB||'—'}</td>
      <td>${r.NOME_RAC||'—'}</td>
      <td>${r.SOFTWARE_NOME||'—'}</td>
      ${actionBtns(r.COD_SERVIDOR,'servidorEdit','servidorDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'servidores';
    _pageExportCols = [
      { label: '#',            key: 'COD_SERVIDOR' },
      { label: 'Servidor',     key: 'NOME_SERVIDOR' },
      { label: 'IP',           key: 'IP' },
      { label: 'Domínio',      key: 'DOMINIO' },
      { label: 'Nome CMDB',    key: 'NOME_CMDB' },
      { label: 'Site',         key: 'SITE' },
      { label: 'CPU Cores',    key: 'CPU_CORES' },
      { label: 'Memória (GB)', key: 'MEMORIA_GB' },
      { label: 'RAC',          key: 'NOME_RAC' },
      { label: 'Software',     key: 'SOFTWARE_NOME' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function servidorForm(r, modoEdicao) {
  r = r||{};
  // badge com SO atual (preenchido após Check ou exibido no Editar)
  const soBadge = r.SOFTWARE_NOME
    ? `<span class="check-badge" id="srv-so-badge">✓ ${r.SOFTWARE_NOME}</span>`
    : `<span class="check-badge" id="srv-so-badge" style="display:none"></span>`;

  const checkBtn = !modoEdicao
    ? `<button type="button" class="btn btn-check" id="btn-check-srv" onclick="servidorCheck()" style="margin-top:20px;align-self:flex-end;white-space:nowrap">🔍 Check</button>`
    : `<button type="button" class="btn btn-check" id="btn-check-srv" onclick="servidorReCheck()" style="margin-top:20px;align-self:flex-end;white-space:nowrap">🔄 Re-Check</button>`;

  return `
  <div style="display:flex;gap:10px;align-items:flex-end">
    <div class="field" style="flex:1">
      <label>Nome Servidor * ${soBadge}</label>
      <input id="f-hostname" value="${r.NOME_SERVIDOR||''}" ${modoEdicao ? 'readonly' : ''}>
    </div>
    ${checkBtn}
  </div>
  <div class="field-row">
    <div class="field"><label>IP</label><input id="f-ip" value="${r.IP||''}"></div>
    <div class="field"><label>Domínio</label><input id="f-dominio" value="${r.DOMINIO||''}"></div>
  </div>
  <div class="field-row">
    <div class="field"><label>Nome CMDB</label><input id="f-cmdb" value="${r.NOME_CMDB||''}"></div>
    <div class="field"><label>Site</label><select id="f-site"><option value="">—</option>${lists.site.map(s=>`<option value="${s.nome||s}" ${(s.nome||s)===r.SITE?'selected':''}>${s.nome||s}</option>`).join('')}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>CPU Cores</label><input id="f-cpu" type="number" value="${r.CPU_CORES||''}"></div>
    <div class="field"><label>Memória (GB)</label><input id="f-mem" type="number" value="${r.MEMORIA_GB||''}"></div>
  </div>
  <div class="field">
    <label>RAC / Cluster</label>
    <select id="f-node"><option value="">— Single Instance —</option>${selOpts(lookups.racs,'ID','NOME',r.FK_COD_RAC)}</select>
  </div>
  <div class="field">
    <label>Software (SO)</label>
    <select id="f-sw"><option value="">—</option>${selOpts(lookups.softwaresSO,'ID','NOME',r.FK_COD_SOFTWARE)}</select>
  </div>`;
}

function servidorNew() {
  openModal('Novo Servidor', servidorForm(null, false), async () => {
    try {
      await api('/servidores', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_servidor:v('f-hostname'), ip:v('f-ip'), dominio:v('f-dominio'),
          nome_cmdb:v('f-cmdb'), site:v('f-site'), cpu_cores:vn('f-cpu'), memoria_gb:vn('f-mem'),
          fk_cod_rac:vn('f-node'), fk_cod_software:vn('f-sw') }) });
      toast('Servidor criado!','success'); closeModal(); servidores();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function servidorEdit(id) {
  const r = await api('/servidores/'+id);
  openModal('Editar Servidor', servidorForm(r, true), async () => {
    // garantir botão salvar habilitado
    const saveBtn = document.getElementById('modal-save');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.style.opacity = ''; }
    try {
      await api('/servidores/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_servidor:v('f-hostname'), ip:v('f-ip'), dominio:v('f-dominio'),
          nome_cmdb:v('f-cmdb'), site:v('f-site'), cpu_cores:vn('f-cpu'), memoria_gb:vn('f-mem'),
          fk_cod_rac:vn('f-node'), fk_cod_software:vn('f-sw') }) });
      toast('Servidor atualizado!','success'); closeModal(); servidores();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function servidorDel(id) {
  let deps;
  try { deps = await api('/servidores/' + id + '/dependencias'); }
  catch(e) { toast(e.message, 'error'); return; }
  const rac = deps.rac || null;
  const software = deps.software || null;
  if (!rac && !software) {
    openConfirm(async () => {
      try { await api('/servidores/'+id,{method:'DELETE'}); toast('Excluído','success'); servidores(); }
      catch(e) { toast(e.message,'error'); }
    });
    return;
  }
  const parts = [];
  if (rac) parts.push(`o RAC <strong>${rac.NOME_RAC}</strong> sem outras referências`);
  if (software) parts.push(`o software <strong>${software.NOME_SOFTWARE}</strong> sem outras referências`);
  let detHtml = '';
  if (rac) detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-srv-rac" checked>
    Excluir também o RAC vinculado:
    <span class="cascade-names">${rac.NOME_RAC}</span></label>`;
  if (software) detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-srv-sw" checked>
    Excluir também o software vinculado:
    <span class="cascade-names">${software.NOME_SOFTWARE}</span></label>`;
  openConfirmCascade(
    `Esta ação afeta ${parts.join(' e ')}. Esta ação não pode ser desfeita.`,
    detHtml,
    async () => {
      const casc_rac = rac      && document.getElementById('cb-srv-rac') && document.getElementById('cb-srv-rac').checked;
      const casc_sw  = software && document.getElementById('cb-srv-sw')  && document.getElementById('cb-srv-sw').checked;
      try {
        await api('/servidores/'+id, { method:'DELETE', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ cascade_rac: !!casc_rac, cascade_software: !!casc_sw }) });
        toast('Excluído','success'); servidores();
      } catch(e) { toast(e.message,'error'); }
    }
  );
}

// ══════════════════════════════════════════════════════════════
// AUDITORIA (log de operações — TB_OPERACAO_LOG, somente leitura)
// ══════════════════════════════════════════════════════════════
// Tela de consulta modelada na de Servidores (mesmo card + filtros no thead +
// exportação CSV/XLSX/PDF), mas SEM Novo/Editar/Excluir: é um log de auditoria.
async function auditoria() {
  const page = document.getElementById('page');
  const resultOpts = ['OK', 'ERRO'].map(o => `<option value="${o}">${o}</option>`).join('');
  const cols = [
    { label: '#' },
    { label: 'Data/Hora',  fk: 'DATA_EXECUCAO' },
    { label: 'Usuário',    fk: 'LOGIN_USUARIO' },
    { label: 'Instância',  fk: 'NOME_INSTANCIA' },
    { label: 'Operação',   fk: 'OPERACAO' },
    { label: 'Parâmetros', fk: 'PARAMETROS' },
    { label: 'Resultado',  fk: 'RESULTADO', sel: true, opts: resultOpts },
    { label: 'Mensagem',   fk: 'MENSAGEM' }
  ];
  // card sem botão "Novo" (só exportação) — não usa pageShell porque este é read-only
  page.innerHTML = `<div class="card">
    <div class="table-header">
      <h2>Auditoria de Operações</h2>
      <div style="display:flex;align-items:center;gap:8px">
        <span id="page-counter" class="row-counter"></span>
        <button class="btn btn-ghost btn-sm" onclick="_pageExportCSV()">⬇ CSV</button>
        <button class="btn btn-ghost btn-sm" onclick="_pageExportXLSX()">⬇ XLSX</button>
        <button class="btn btn-ghost btn-sm" onclick="_pageExportPDF()">⬇ PDF</button>
      </div>
    </div>
    <div id="table-area">${loadingHtml(8)}</div>
  </div>`;

  const rowFn = r => {
    const inst = r.NOME_INSTANCIA || (r.COD_INSTANCIA ? '#' + r.COD_INSTANCIA : '—');
    const msg  = r.MENSAGEM || '';
    const msgCurta = msg.length > 90 ? msg.slice(0, 90) + '…' : msg;
    const resOk = String(r.RESULTADO || '').toUpperCase() === 'OK';
    const resCor = r.RESULTADO ? (resOk ? '#16a34a' : '#dc2626') : 'var(--text3)';
    return `<td class="mono">${r.COD_LOG}</td>
      <td class="mono">${r.DATA_EXECUCAO || '—'}</td>
      <td>${r.LOGIN_USUARIO || '—'}</td>
      <td>${inst}</td>
      <td>${r.OPERACAO || '—'}</td>
      <td class="mono" title="${_attr(r.PARAMETROS)}">${r.PARAMETROS || '—'}</td>
      <td style="font-weight:600;color:${resCor}">${r.RESULTADO || '—'}</td>
      <td title="${_attr(msg)}">${msgCurta || '—'}</td>`;
  };

  try {
    const rows = await api('/auditoria');
    setTable(renderTableRO(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'auditoria';
    _pageExportCols = [
      { label: '#',          key: 'COD_LOG' },
      { label: 'Data/Hora',  key: 'DATA_EXECUCAO' },
      { label: 'Usuário',    key: 'LOGIN_USUARIO' },
      { label: 'Instância',  key: 'NOME_INSTANCIA' },
      { label: 'Operação',   key: 'OPERACAO' },
      { label: 'Parâmetros', key: 'PARAMETROS' },
      { label: 'Resultado',  key: 'RESULTADO' },
      { label: 'Mensagem',   key: 'MENSAGEM' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) {
    setTable('<div class="empty-state"><p>' + e.message + '</p></div>');
  }
}

// escapa aspas para uso seguro em atributo HTML (title=...)
function _attr(s) { return String(s == null ? '' : s).replace(/"/g, '&quot;'); }

// ══════════════════════════════════════════════════════════════
// BANCOS
// ══════════════════════════════════════════════════════════════
let _bancosRows = [], _bancosSel = null;

async function bancos() {
  const page = document.getElementById('page');
  const btnNovo = _permissoes.criar
    ? `<button class="btn btn-primary" onclick="bancoNew()">＋ Novo Banco</button>` : '';
  page.innerHTML = `
    <div class="visao-wrap">
      <div class="painel-banco card" id="painel-banco-bm">
        <div class="table-header">
          <h2>Bancos de Dados</h2>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="row-counter" id="bm-counter">carregando…</span>
            <button class="btn btn-ghost btn-sm" onclick="_pageExportCSV()">⬇ CSV</button>
            <button class="btn btn-ghost btn-sm" onclick="_pageExportXLSX()">⬇ XLSX</button>
            <button class="btn btn-ghost btn-sm" onclick="_pageExportPDF()">⬇ PDF</button>
            ${btnNovo}
          </div>
        </div>
        <div id="table-area">${loadingHtml(12)}</div>
      </div>
      <div class="painel-detalhe" id="painel-detalhe-bm">
        <div class="detalhe-header">
          <span class="detalhe-title">Instâncias e Servidores</span>
          <span class="detalhe-banco" id="bm-detalhe-nome"></span>
          <span class="detalhe-dbid"  id="bm-detalhe-dbid"></span>
        </div>
        <div class="detalhe-empty" id="bm-detalhe-empty">
          ↑ Selecione um banco acima para ver as instâncias e servidores
        </div>
        <div id="bm-detalhe-content" style="display:none"></div>
      </div>
    </div>`;
  try {
    const rows = await api('/bancos');
    await loadLookups();
    _bancosRows = rows;
    _bancosSel  = null;
    _pageAllRows = rows;
    _pageFilteredRows = rows;
    _pageExportTitle = 'bancos';
    _pageExportCols = [
      { label: '#',              key: 'COD_BANCO' },
      { label: 'Nome Banco',     key: 'NOME_BANCO' },
      { label: 'DB Unique',      key: 'DB_UNIQUE_NAME' },
      { label: 'DBID',           key: 'DBID' },
      { label: 'Alias DNS',      key: 'ALIAS_DNS' },
      { label: 'Empresa',        key: 'EMPRESA' },
      { label: 'Ambiente',       key: 'AMBIENTE' },
      { label: 'Storage',        key: 'STORAGE' },
      { label: 'Log Mode',       key: 'LOG_MODE' },
      { label: 'CDB',            key: 'CDB' },
      { label: 'Charset',        key: 'CHARACTERSET' },
      { label: 'Porta Listener', key: 'PORTA_LISTENER' },
      { label: 'Software',       key: 'SOFTWARE_NOME' },
      { label: 'Oracle Home',    key: 'ORACLE_HOME' },
      { label: 'Observação',     key: 'OBSERVACAO' }
    ];
    _bancosRenderTabela(rows);
  } catch(e) { toast(e.message,'error'); }
}

function bancoForm(r, id) {
  r = r||{};
  // Re-Check só na edição (id presente) e para quem pode editar — coleta os dados
  // reais via SSH em uma instância e preenche o form para revisão (igual ao servidor).
  const reCheckBtn = (id && _permissoes.editar)
    ? `<button type="button" class="btn btn-check" onclick="bancoReCheck(${id})" style="margin-top:20px;align-self:flex-end;white-space:nowrap">🔄 Re-Check</button>`
    : '';
  return `
  <div style="display:flex;gap:10px;align-items:flex-end">
    <div class="field" style="flex:1"><label>Nome Banco *</label><input id="f-dbname" value="${r.NOME_BANCO||''}"></div>
    <div class="field" style="flex:1"><label>DB Unique Name</label><input id="f-dbunique" value="${r.DB_UNIQUE_NAME||''}"></div>
    ${reCheckBtn}
  </div>
  <div class="field-row">
    <div class="field"><label>DBID</label><input id="f-dbid" type="number" value="${r.DBID||''}"></div>
    <div class="field"><label>Alias DNS</label><input id="f-dns" value="${r.ALIAS_DNS||''}"></div>
  </div>
  <div class="field-row3">
    <div class="field"><label>Empresa</label><select id="f-empresa" required>${listOpts(lists.empresa,r.EMPRESA||'OI')}</select></div>
    <div class="field"><label>Ambiente</label><select id="f-amb"><option value="">—</option>${listOpts(lists.ambiente.map(a=>a.nome),r.AMBIENTE||'')}</select></div>
    <div class="field"><label>Storage</label><select id="f-storage"><option value="">—</option>${listOpts(lists.storage,r.STORAGE||'')}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>Log Mode</label><select id="f-logmode"><option value="">—</option>${listOpts(lists.log_mode,r.LOG_MODE)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>CDB</label><select id="f-cdb" required><option value="Y" ${r.CDB==='Y'||!r.CDB?'selected':''}>Y</option><option value="N" ${r.CDB==='N'?'selected':''}>N</option></select></div>
    <div class="field"><label>Charset</label><select id="f-charset"><option value="">—</option>${listOpts(lists.characterset,r.CHARACTERSET)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>Porta Listener</label><input id="f-porta" type="number" value="${r.PORTA_LISTENER||''}"></div>
    <div class="field"><label>Software (Oracle)</label><select id="f-sw"><option value="">—</option>${selOpts(lookups.softwaresBD,'ID','NOME',r.FK_COD_SOFTWARE)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>Oracle Home</label><input id="f-ohome" value="${r.ORACLE_HOME||''}"></div>
    <div class="field"><label>Senha SYS/SYSTEM</label><select id="f-senha"><option value="">—</option>${selOpts(lookups.senhas,'ID','NOME',r.FK_COD_SENHA)}</select></div>
  </div>
  <div class="field"><label>Observação</label><textarea id="f-obs">${r.OBSERVACAO||''}</textarea></div>`;
}

function bancoNew() {
  openModal('Novo Banco de Dados', bancoForm(), async () => {
    try {
      await api('/bancos', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_banco:v('f-dbname'), db_unique_name:v('f-dbunique'), dbid:vn('f-dbid'),
          alias_dns:v('f-dns'), empresa:v('f-empresa'), ambiente:v('f-amb'), storage:v('f-storage'),
          cdb:v('f-cdb'), log_mode:v('f-logmode'), characterset:v('f-charset'), porta_listener:vn('f-porta'),
          fk_cod_software:vn('f-sw'), oracle_home:v('f-ohome'),
          fk_cod_senha:vn('f-senha'), observacao:v('f-obs') }) });
      toast('Banco criado!','success'); closeModal(); bancos();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function bancoEdit(id) {
  const r = await api('/bancos/'+id);
  openModal('Editar Banco', bancoForm(r, id), async () => {
    try {
      await api('/bancos/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_banco:v('f-dbname'), db_unique_name:v('f-dbunique'), dbid:vn('f-dbid'),
          alias_dns:v('f-dns'), empresa:v('f-empresa'), ambiente:v('f-amb'), storage:v('f-storage'),
          cdb:v('f-cdb'), log_mode:v('f-logmode'), characterset:v('f-charset'), porta_listener:vn('f-porta'),
          fk_cod_software:vn('f-sw'), oracle_home:v('f-ohome'),
          fk_cod_senha:vn('f-senha'), observacao:v('f-obs') }) });
      toast('Banco atualizado!','success'); closeModal(); bancos();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function bancoDel(id) {
  let deps;
  try { deps = await api('/bancos/' + id + '/dependencias'); }
  catch(e) { toast(e.message, 'error'); return; }
  const inst = deps.instancias || [];
  const software = deps.software || null;
  const senha = deps.senha || null;
  if (!inst.length && !software && !senha) {
    openConfirm(async () => {
      try { await api('/bancos/'+id,{method:'DELETE'}); toast('Excluído','success'); bancos(); }
      catch(e) { toast(e.message,'error'); }
    });
    return;
  }
  const parts = [];
  if (inst.length) parts.push(`<strong>${inst.length}</strong> instância(s) vinculada(s)`);
  if (software) parts.push(`o software <strong>${software.NOME_SOFTWARE}</strong> sem outras referências`);
  if (senha) parts.push(`a senha <strong>${senha.NOME_SENHA}</strong> sem outras referências`);
  let detHtml = '';
  if (inst.length) {
    const nomes = inst.map(i => i.NOME_INSTANCIA).join(', ');
    detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-banco-inst" checked>
      Excluir também as ${inst.length} instância(s) vinculada(s):
      <span class="cascade-names">${nomes}</span></label>`;
  }
  if (software) detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-banco-sw" checked>
    Excluir também o software vinculado:
    <span class="cascade-names">${software.NOME_SOFTWARE}</span></label>`;
  if (senha) detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-banco-senha" checked>
    Excluir também a senha vinculada:
    <span class="cascade-names">${senha.NOME_SENHA}</span></label>`;
  openConfirmCascade(
    `Esta ação afeta ${parts.join(' e ')}. Esta ação não pode ser desfeita.`,
    detHtml,
    async () => {
      const casc_inst  = inst.length && document.getElementById('cb-banco-inst')  && document.getElementById('cb-banco-inst').checked;
      const casc_sw    = software    && document.getElementById('cb-banco-sw')    && document.getElementById('cb-banco-sw').checked;
      const casc_senha = senha       && document.getElementById('cb-banco-senha') && document.getElementById('cb-banco-senha').checked;
      try {
        await api('/bancos/'+id, { method:'DELETE', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ cascade_instancias: !!casc_inst, cascade_software: !!casc_sw, cascade_senha: !!casc_senha }) });
        toast('Excluído','success'); bancos();
      } catch(e) { toast(e.message,'error'); }
    }
  );
}

// ── Re-Check de banco ─────────────────────────────────────────
// Conecta via SSH a uma das instâncias do banco, coleta os dados reais
// (reusa a descoberta) e preenche o form de edição para revisão + Salvar.
async function bancoReCheck(id) {
  let insts;
  try { insts = await api('/bancos/' + id + '/instancias'); }
  catch(e) { toast(e.message, 'error'); return; }

  if (!insts || !insts.length) {
    toast('Banco sem instância cadastrada — cadastre uma instância para poder re-checar.', 'error');
    return;
  }
  if (insts.length === 1) { _bancoReCheckConectar(id, insts[0]); return; }

  // várias instâncias (ex.: RAC): usuário escolhe. openConfirmCascade usa o
  // #confirm-overlay, separado do modal de edição — não destrói o form aberto.
  const opts = insts.map((it, i) =>
    `<option value="${i}">${it.NOME_INSTANCIA} @ ${it.NOME_SERVIDOR}</option>`).join('');
  openConfirmCascade(
    'Selecione a instância para conectar:',
    `<select id="rc-inst-pick" style="width:100%;padding:8px;margin-top:8px">${opts}</select>`,
    () => {
      const sel = document.getElementById('rc-inst-pick');
      const idx = sel ? Number(sel.value) : 0;
      _bancoReCheckConectar(id, insts[idx] || insts[0]);
    }
  );
  const titulo = document.getElementById('confirm-title');
  if (titulo) titulo.textContent = 'Confirmar Ambiente';   // não é exclusão — closeConfirm() restaura o padrão
  const ok = document.getElementById('confirm-ok');
  if (ok) ok.textContent = 'Conectar';
}

function _bancoReCheckConectar(id, inst) {
  _sshHostAlvo = inst.NOME_SERVIDOR;
  _sshCallback = (usuario, senha) => _bancoReCheckExecutar(inst, usuario, senha);
  openSshModal(inst.NOME_SERVIDOR);
}

async function _bancoReCheckExecutar(inst, usuario, senha) {
  toast('Conectando a ' + inst.NOME_SERVIDOR + ' e coletando dados…', 'success');
  try {
    const res = await fetch('/api/descoberta/descobrir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: inst.NOME_SERVIDOR, usuario, senha })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erro na coleta SSH');

    const bancos = data.bancos || [];
    const alvoInst = String(inst.NOME_INSTANCIA || '').toUpperCase();
    // primário: casar pela instância escolhida; fallback: por DBID (só dígitos)
    let b = bancos.find(x => String(x.nome_instancia || '').toUpperCase() === alvoInst);
    if (!b) {
      // fallback: DBID do banco editado (já carregado no campo f-dbid do form)
      const fDbid = document.getElementById('f-dbid');
      const alvoDbid = String((fDbid && fDbid.value) || '').replace(/\D/g, '');
      if (alvoDbid) b = bancos.find(x => String(x.dbid || '').replace(/\D/g, '') === alvoDbid);
    }
    if (!b) {
      toast('Instância "' + inst.NOME_INSTANCIA + '" não encontrada em execução no servidor.', 'error');
      return;
    }
    _bancoPreencherFormSSH(b);
    toast('Dados coletados via SSH. Revise e clique em Salvar.', 'success');
  } catch(e) {
    toast(e.message, 'error');
  }
}

function _bancoPreencherFormSSH(b) {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = (val == null ? '' : val); };
  set('f-dbname',   (b.nome_banco || '').toUpperCase());
  set('f-dbunique', (b.db_unique_name || '').toUpperCase());
  set('f-dbid',     b.dbid || '');
  set('f-logmode',  b.log_mode || '');
  set('f-cdb',      b.cdb || 'N');
  set('f-charset',  b.characterset || '');
  set('f-storage',  b.storage || '');
  set('f-porta',    b.porta_listener || '');
  set('f-ohome',    b.oracle_home || '');
  // software: mapear a versão coletada para um Software (BD) cadastrado
  const sw = _descMatchSoftware(b.versao);
  if (sw) set('f-sw', sw.ID);
  else if (b.versao) toast('Versão "' + b.versao + '" não casou com nenhum Software (BD) cadastrado — selecione manualmente.', 'error');
  // NÃO altera: f-dns, f-empresa, f-amb, f-senha, f-obs (campos manuais)
}

function _bancosRenderTabela(rows) {
  if (!document.getElementById('bm-tbody')) {
    const cols = [
      { label:'#',                  fk:null },
      { label:'Nome Banco',         fk:'NOME_BANCO',    sel:false },
      { label:'DB Unique',          fk:'DB_UNIQUE_NAME',sel:false },
      { label:'DBID',               fk:'DBID',          sel:false },
      { label:'Alias DNS',          fk:'ALIAS_DNS',     sel:false },
      { label:'Empresa',            fk:'EMPRESA',       sel:true,  opts:lists.empresa.map(s=>`<option value="${s}">${s}</option>`).join('') },
      { label:'Ambiente',           fk:'AMBIENTE',      sel:true,  opts:lists.ambiente.map(s=>`<option value="${s.nome}">${s.nome}</option>`).join('') },
      { label:'Storage',            fk:'STORAGE',       sel:true,  opts:lists.storage.map(s=>`<option value="${s}">${s}</option>`).join('') },
      { label:'Log Mode',           fk:'LOG_MODE',      sel:true,  opts:lists.log_mode.map(s=>`<option value="${s}">${s}</option>`).join('') },
      { label:'CDB',                fk:'CDB',           sel:true,  opts:'<option value="Y">Y</option><option value="N">N</option>' },
      { label:'Charset',            fk:'CHARACTERSET',  sel:true,  opts:lists.characterset.map(s=>`<option value="${s}">${s}</option>`).join('') },
      { label:'Software (Oracle)',  fk:'SOFTWARE_NOME', sel:false }
    ];
    const ths = cols.map(function(col) {
      if (!col.fk) return `<th>${col.label}</th>`;
      const inp = col.sel
        ? `<select class="inv-ff" data-col="${col.fk}"><option value=""></option>${col.opts}</select>`
        : `<input class="inv-ff" data-col="${col.fk}" autocomplete="off">`;
      return `<th><div class="inv-filter-cell"><span class="inv-filter-label">${col.label}</span>${inp}</div></th>`;
    }).join('');
    document.getElementById('table-area').innerHTML =
      `<div class="table-wrap"><table class="table-f">` +
      `<thead><tr>${ths}<th>Ações</th></tr></thead>` +
      `<tbody id="bm-tbody"></tbody></table></div>`;
    document.querySelectorAll('#table-area .inv-ff').forEach(function(el) {
      el.addEventListener('input',  _bancosAplicarFiltro);
      el.addEventListener('change', _bancosAplicarFiltro);
    });
  }
  _bancosRenderTbody(rows);
}

function _bancosAplicarFiltro() {
  const active = [];
  document.querySelectorAll('#table-area .inv-ff').forEach(function(el) {
    const val = el.value.trim().toLowerCase();
    if (val) active.push({ col: el.dataset.col, val: val, isSel: el.tagName === 'SELECT' });
  });
  const filtered = _bancosRows.filter(function(r) {
    return active.every(function(f) {
      const v = ((r[f.col] || '') + '').toLowerCase();
      return f.isSel ? v === f.val : v.includes(f.val);
    });
  });
  _bancosRenderTbody(filtered);
}

function _bancosRenderTbody(rows) {
  _pageFilteredRows = rows;
  const counter = document.getElementById('bm-counter');
  if (counter) counter.textContent = `${rows.length} registro${rows.length!==1?'s':''}`;
  const tbody = document.getElementById('bm-tbody');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="14" style="text-align:center;padding:32px;color:var(--text3)">Nenhum banco encontrado.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr data-id="${r.COD_BANCO}" onclick="_bancosSelBanco(${r.COD_BANCO},'${(r.NOME_BANCO||'').replace(/'/g,"\\'")}','${r.DBID||''}')">
      <td class="mono">${r.COD_BANCO}</td>
      <td><strong>${r.NOME_BANCO||'—'}</strong></td>
      <td class="mono">${r.DB_UNIQUE_NAME||'—'}</td>
      <td class="mono">${r.DBID||'—'}</td>
      <td class="mono">${r.ALIAS_DNS||'—'}</td>
      <td>${r.EMPRESA||'—'}</td>
      <td>${chipAmb(r.AMBIENTE)}</td>
      <td><span class="chip chip-default">${r.STORAGE||'—'}</span></td>
      <td class="mono">${r.LOG_MODE||'—'}</td>
      <td>${chipYN(r.CDB)}</td>
      <td class="mono">${r.CHARACTERSET||'—'}</td>
      <td>${r.SOFTWARE_NOME||'—'}</td>
      ${actionBtns(r.COD_BANCO,'bancoEdit','bancoDel')}
    </tr>`).join('');
  if (_bancosSel !== null) {
    const tr = document.querySelector(`#bm-tbody tr[data-id="${_bancosSel}"]`);
    if (tr) tr.classList.add('selected');
  }
}

async function _bancosSelBanco(id, nome, dbid) {
  _bancosSel = id;
  document.querySelectorAll('#bm-tbody tr').forEach(tr => tr.classList.remove('selected'));
  const tr = document.querySelector(`#bm-tbody tr[data-id="${id}"]`);
  if (tr) tr.classList.add('selected');
  document.getElementById('bm-detalhe-nome').textContent = nome;
  document.getElementById('bm-detalhe-dbid').textContent = dbid ? `DBID: ${dbid}` : '';
  document.getElementById('bm-detalhe-empty').style.display = 'none';
  const cont = document.getElementById('bm-detalhe-content');
  cont.style.display = 'block';
  cont.innerHTML = `<div class="detalhe-empty"><div class="spinner"></div></div>`;
  try {
    const rows = await api(`/visao/banco/${id}/detalhe`);
    _bancosRenderDetalhe(rows);
  } catch(e) { toast(e.message,'error'); }
}

function _bancosRenderDetalhe(rows) {
  const el = document.getElementById('bm-detalhe-content');
  if (!rows || !rows.length) {
    el.innerHTML = `<div class="detalhe-empty">Nenhuma instância encontrada.</div>`;
    return;
  }
  const ths = ['Instância','String Conexão','Servidor','IP','Site','CPU','Mem (GB)','RAC','Software SO'].map(h=>`<th>${h}</th>`).join('');
  const trs = rows.map(r => `<tr>
    <td class="mono"><strong>${r.NOME_INSTANCIA||'—'}</strong></td>
    <td class="mono">${r.STRING_CONEXAO||'—'}</td>
    <td class="mono">${r.NOME_SERVIDOR||'—'}</td>
    <td class="mono">${r.IP||'—'}</td>
    <td>${r.SITE||'—'}</td>
    <td class="mono">${r.CPU_CORES||'—'}</td>
    <td class="mono">${r.MEMORIA_GB||'—'}</td>
    <td>${r.NOME_RAC||'—'}</td>
    <td>${r.SO_NOME||'—'}</td>
  </tr>`).join('');
  el.innerHTML = `<div class="detalhe-grid" style="display:block;padding:0">
    <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
  </div>`;
}

// ══════════════════════════════════════════════════════════════
// INSTÂNCIAS
// ══════════════════════════════════════════════════════════════
async function instancias() {
  const page = document.getElementById('page');
  const cols = [
    { label:'#' },
    { label:'Instância',      fk:'NOME_INSTANCIA' },
    { label:'Banco',          fk:'NOME_BANCO' },
    { label:'Servidor',       fk:'NOME_SERVIDOR' },
    { label:'Acesso Servidor', fk:'NOME_ACESSO' },
    { label:'String Conexão', fk:'STRING_CONEXAO' },
    { label:'Propaga Script', fk:'PROPAGA_SCRIPT', sel:true, opts:'<option value="Y">Y</option><option value="N">N</option>' },
    { label:'Criação' }
  ];
  page.innerHTML = pageShell('Instâncias', 'Nova Instância', 'instanciaNew', null, loadingHtml(10));
  try {
    const rows = await api('/instancias');
    await loadLookups();
    const rowFn = r => `<td class="mono">${r.COD_INSTANCIA}</td>
      <td><strong>${r.NOME_INSTANCIA||'—'}</strong></td>
      <td>${r.NOME_BANCO ? r.NOME_BANCO + (r.BANCO_DBID ? ' (' + r.BANCO_DBID + ')' : '') : '—'}</td>
      <td>${r.NOME_SERVIDOR||'—'}</td>
      <td>${r.NOME_ACESSO||'—'}</td>
      <td class="mono">${r.STRING_CONEXAO||'—'}</td>
      <td>${chipYN(r.PROPAGA_SCRIPT)}</td>
      <td>${fmtDate(r.DATA_CRIACAO)}</td>
      ${actionBtns(r.COD_INSTANCIA,'instanciaEdit','instanciaDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'instancias';
    _pageExportCols = [
      { label: '#',               key: 'COD_INSTANCIA' },
      { label: 'Instância',       key: 'NOME_INSTANCIA' },
      { label: 'Banco',           key: 'NOME_BANCO' },
      { label: 'Servidor',        key: 'NOME_SERVIDOR' },
      { label: 'Acesso Servidor', key: 'NOME_ACESSO' },
      { label: 'String Conexão',  key: 'STRING_CONEXAO' },
      { label: 'Propaga Script',  key: 'PROPAGA_SCRIPT' },
      { label: 'Observação',      key: 'OBSERVACAO' },
      { label: 'Criação',         key: 'DATA_CRIACAO' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function instanciaForm(r) {
  r = r||{};
  return `
  <div class="field"><label>Nome da Instância *</label><input id="f-nome" value="${r.NOME_INSTANCIA||''}"></div>
  <div class="field-row">
    <div class="field"><label>Banco de Dados</label><select id="f-banco"><option value="">—</option>${selOpts(lookups.bancos,'ID','NOME',r.FK_COD_BANCO)}</select></div>
    <div class="field"><label>Servidor</label><select id="f-srv"><option value="">—</option>${selOpts(lookups.servidores,'ID','NOME',r.FK_COD_SERVIDOR)}</select></div>
  </div>
  <div class="field"><label>Acesso Servidor</label><select id="f-acesso"><option value="">—</option></select></div>
  <div class="field-row">
    <div class="field"><label>String de Conexão</label><input id="f-conn" value="${r.STRING_CONEXAO||''}" class="mono"></div>
    <div class="field"><label>Propaga Script</label><select id="f-propaga"><option value="N" ${(r.PROPAGA_SCRIPT||'N')==='N'?'selected':''}>N</option><option value="Y" ${r.PROPAGA_SCRIPT==='Y'?'selected':''}>Y</option></select></div>
  </div>
  <div class="field"><label>Observação</label><textarea id="f-obs">${r.OBSERVACAO||''}</textarea></div>`;
}

async function instanciaInitAcesso(srvId, selectedId) {
  const sel = document.getElementById('f-acesso');
  if (!sel) return;
  sel.innerHTML = '<option value="">—</option>';
  if (!srvId) return;
  try {
    const rows = await api('/lookup/acessos-por-servidor?fk_cod_servidor=' + srvId);
    rows.forEach(a => {
      const opt = document.createElement('option');
      opt.value = a.ID;
      opt.textContent = a.NOME;
      if (Number(a.ID) === Number(selectedId)) opt.selected = true;
      sel.appendChild(opt);
    });
  } catch(e) { /* silencioso */ }
}

function instanciaNew() {
  openModal('Nova Instância', instanciaForm(), async () => {
    try {
      await api('/instancias', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_instancia:v('f-nome'), fk_cod_banco:vn('f-banco'), fk_cod_servidor:vn('f-srv'),
          fk_cod_acesso:vn('f-acesso'), string_conexao:v('f-conn'),
          propaga_script:v('f-propaga'), observacao:v('f-obs') }) });
      toast('Instância criada!','success'); closeModal(); instancias();
    } catch(e) { toast(e.message,'error'); }
  });
  const srvSel = document.getElementById('f-srv');
  if (srvSel) srvSel.onchange = () => instanciaInitAcesso(vn('f-srv'), null);
}
async function instanciaEdit(id) {
  const r = await api('/instancias/'+id);
  openModal('Editar Instância', instanciaForm(r), async () => {
    try {
      await api('/instancias/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_instancia:v('f-nome'), fk_cod_banco:vn('f-banco'), fk_cod_servidor:vn('f-srv'),
          fk_cod_acesso:vn('f-acesso'), string_conexao:v('f-conn'),
          propaga_script:v('f-propaga'), observacao:v('f-obs') }) });
      toast('Instância atualizada!','success'); closeModal(); instancias();
    } catch(e) { toast(e.message,'error'); }
  });
  instanciaInitAcesso(r.FK_COD_SERVIDOR, r.FK_COD_ACESSO);
  const srvSel = document.getElementById('f-srv');
  if (srvSel) srvSel.onchange = () => instanciaInitAcesso(vn('f-srv'), null);
}
function instanciaDel(id) { openConfirm(async()=>{ try{ await api('/instancias/'+id,{method:'DELETE'}); toast('Excluído','success'); instancias(); }catch(e){toast(e.message,'error');} }); }

// ══════════════════════════════════════════════════════════════
// PDBs
// ══════════════════════════════════════════════════════════════
async function pdbs() {
  const page = document.getElementById('page');
  const cols = [
    { label:'#' },
    { label:'Nome PDB',   fk:'NOME_PDB' },
    { label:'Banco (CDB)',fk:'NOME_BANCO' },
    { label:'Charset',    fk:'CHARACTERSET', sel:true, opts:lists.characterset.map(s=>`<option value="${s}">${s}</option>`).join('') },
    { label:'CPU' },
    { label:'Disco (GB)' },
    { label:'Mem (GB)' }
  ];
  page.innerHTML = pageShell('PDBs', 'Novo PDB', 'pdbNew', null, loadingHtml(8));
  try {
    const rows = await api('/pdbs');
    await loadLookups();
    const rowFn = r => `<td class="mono">${r.COD_PDB}</td>
      <td><strong>${r.NOME_PDB||'—'}</strong></td>
      <td>${r.NOME_BANCO||'—'}</td>
      <td class="mono">${r.CHARACTERSET||'—'}</td>
      <td class="mono">${r.CPU_CORES||'—'}</td>
      <td class="mono">${r.GB_DISCO||'—'}</td>
      <td class="mono">${r.GB_MEMORIA||'—'}</td>
      ${actionBtns(r.COD_PDB,'pdbEdit','pdbDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'pdbs';
    _pageExportCols = [
      { label: '#',              key: 'COD_PDB' },
      { label: 'Nome PDB',       key: 'NOME_PDB' },
      { label: 'Banco (CDB)',    key: 'NOME_BANCO' },
      { label: 'Charset',        key: 'CHARACTERSET' },
      { label: 'Alias DNS',      key: 'ALIAS_DNS' },
      { label: 'CPU Cores',      key: 'CPU_CORES' },
      { label: 'Disco (GB)',     key: 'GB_DISCO' },
      { label: 'Memória (GB)',   key: 'GB_MEMORIA' },
      { label: 'String Conexão', key: 'STRING_CONEXAO' },
      { label: 'Observação',     key: 'OBSERVACAO' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function pdbForm(r) {
  r = r||{};
  return `
  <div class="field-row">
    <div class="field"><label>Nome PDB *</label><input id="f-nome" value="${r.NOME_PDB||''}"></div>
    <div class="field"><label>Banco (CDB)</label><select id="f-banco"><option value="">—</option>${selOpts(lookups.bancos,'ID','NOME',r.FK_COD_BANCO)}</select></div>
  </div>
  <div class="field-row">
    <div class="field"><label>Characterset</label><select id="f-charset"><option value="">—</option>${listOpts(lists.characterset,r.CHARACTERSET)}</select></div>
    <div class="field"><label>Alias DNS</label><input id="f-dns" value="${r.ALIAS_DNS||''}"></div>
  </div>
  <div class="field-row3">
    <div class="field"><label>CPU Cores</label><input id="f-cpu" type="number" value="${r.CPU_CORES||''}"></div>
    <div class="field"><label>GB Disco</label><input id="f-gb" type="number" value="${r.GB_DISCO||''}"></div>
    <div class="field"><label>GB Memória</label><input id="f-mem" type="number" value="${r.GB_MEMORIA||''}"></div>
  </div>
  <div class="field"><label>String de Conexão</label><input id="f-conn" value="${r.STRING_CONEXAO||''}" class="mono"></div>
  <div class="field"><label>Observação</label><textarea id="f-obs">${r.OBSERVACAO||''}</textarea></div>`;
}

function pdbNew() {
  openModal('Novo PDB', pdbForm(), async () => {
    try {
      await api('/pdbs', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_pdb:v('f-nome'), fk_cod_banco:vn('f-banco'), characterset:v('f-charset'),
          alias_dns:v('f-dns'), cpu_cores:vn('f-cpu'), gb_disco:vn('f-gb'), gb_memoria:vn('f-mem'),
          string_conexao:v('f-conn'), observacao:v('f-obs') }) });
      toast('PDB criado!','success'); closeModal(); pdbs();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function pdbEdit(id) {
  const r = await api('/pdbs/'+id);
  openModal('Editar PDB', pdbForm(r), async () => {
    try {
      await api('/pdbs/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_pdb:v('f-nome'), fk_cod_banco:vn('f-banco'), characterset:v('f-charset'),
          alias_dns:v('f-dns'), cpu_cores:vn('f-cpu'), gb_disco:vn('f-gb'), gb_memoria:vn('f-mem'),
          string_conexao:v('f-conn'), observacao:v('f-obs') }) });
      toast('PDB atualizado!','success'); closeModal(); pdbs();
    } catch(e) { toast(e.message,'error'); }
  });
}
function pdbDel(id) { openConfirm(async()=>{ try{ await api('/pdbs/'+id,{method:'DELETE'}); toast('Excluído','success'); pdbs(); }catch(e){toast(e.message,'error');} }); }

// ══════════════════════════════════════════════════════════════
// SENHAS
// ══════════════════════════════════════════════════════════════
async function senhas() {
  const page = document.getElementById('page');
  const cols = [
    { label:'#' },
    { label:'Nome', fk:'NOME_SENHA' },
    { label:'Criação' }
  ];
  page.innerHTML = pageShell('Senhas', 'Nova Senha', 'senhaNew', null, loadingHtml(5));
  try {
    const rows = await api('/senhas');
    const rowFn = r => `<td class="mono">${r.COD_SENHA}</td>
      <td><strong>${r.NOME_SENHA||'—'}</strong></td>
      <td>${fmtDate(r.DATA_CRIACAO)}</td>
      ${actionBtns(r.COD_SENHA,'senhaEdit','senhaDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'senhas';
    _pageExportCols = [
      { label: '#',      key: 'COD_SENHA' },
      { label: 'Nome',   key: 'NOME_SENHA' },
      { label: 'Criação', key: 'DATA_CRIACAO' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function senhaForm(r) {
  r = r||{};
  return `
  <div class="field"><label>Nome / Identificador *</label><input id="f-nome" value="${r.NOME_SENHA||''}"></div>
  <div class="field"><label>Senha (hash/encriptada) *</label><input id="f-hash" type="password" value="${r.SENHA_ENCRIPTADA||''}" autocomplete="new-password"></div>`;
}

function senhaNew() {
  openModal('Nova Senha', senhaForm(), async () => {
    try {
      await api('/senhas', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_senha:v('f-nome'), senha_encriptada:v('f-hash') }) });
      toast('Senha criada!','success'); closeModal(); senhas();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function senhaEdit(id) {
  const r = await api('/senhas/'+id);
  openModal('Editar Senha', senhaForm(r), async () => {
    try {
      await api('/senhas/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_senha:v('f-nome'), senha_encriptada:v('f-hash') }) });
      toast('Senha atualizada!','success'); closeModal(); senhas();
    } catch(e) { toast(e.message,'error'); }
  });
}
function senhaDel(id) { openConfirm(async()=>{ try{ await api('/senhas/'+id,{method:'DELETE'}); toast('Excluído','success'); senhas(); }catch(e){toast(e.message,'error');} }); }

// ══════════════════════════════════════════════════════════════
// USUÁRIOS
// ══════════════════════════════════════════════════════════════
async function usuarios() {
  const page = document.getElementById('page');
  const cols = [
    { label:'#' },
    { label:'Nome', fk:'NOME_USUARIO' },
    { label:'Tipo', fk:'TIPO', sel:true, opts:lists.tipo_usuario.map(s=>`<option value="${s}">${s}</option>`).join('') }
  ];
  page.innerHTML = pageShell('Usuários', 'Novo Usuário', 'usuarioNew', null, loadingHtml(4));
  try {
    const rows = await api('/usuarios');
    const rowFn = r => `<td class="mono">${r.COD_USUARIO}</td>
      <td><strong>${r.NOME_USUARIO||'—'}</strong></td>
      <td><span class="chip chip-default">${r.TIPO||'—'}</span></td>
      ${actionBtns(r.COD_USUARIO,'usuarioEdit','usuarioDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'usuarios';
    _pageExportCols = [
      { label: '#',     key: 'COD_USUARIO' },
      { label: 'Nome',  key: 'NOME_USUARIO' },
      { label: 'Tipo',  key: 'TIPO' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function usuarioForm(r) {
  r = r||{};
  return `
  <div class="field"><label>Nome *</label><input id="f-nome" value="${r.NOME_USUARIO||''}"></div>
  <div class="field"><label>Tipo</label><select id="f-tipo"><option value="">—</option>${listOpts(lists.tipo_usuario,r.TIPO)}</select></div>`;
}

function usuarioNew() {
  openModal('Novo Usuário', usuarioForm(), async () => {
    try {
      await api('/usuarios', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_usuario:v('f-nome'), tipo:v('f-tipo') }) });
      toast('Usuário criado!','success'); closeModal(); usuarios();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function usuarioEdit(id) {
  const r = await api('/usuarios/'+id);
  openModal('Editar Usuário', usuarioForm(r), async () => {
    try {
      await api('/usuarios/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_usuario:v('f-nome'), tipo:v('f-tipo') }) });
      toast('Usuário atualizado!','success'); closeModal(); usuarios();
    } catch(e) { toast(e.message,'error'); }
  });
}
function usuarioDel(id) { openConfirm(async()=>{ try{ await api('/usuarios/'+id,{method:'DELETE'}); toast('Excluído','success'); usuarios(); }catch(e){toast(e.message,'error');} }); }

// ══════════════════════════════════════════════════════════════
// SOFTWARES
// ══════════════════════════════════════════════════════════════
async function softwares() {
  const page = document.getElementById('page');
  const cols = [
    { label:'#' },
    { label:'Nome',       fk:'NOME_SOFTWARE' },
    { label:'Plataforma', fk:'PLATAFORMA',    sel:true, opts:lists.plataforma.map(s=>`<option value="${s}">${s}</option>`).join('') },
    { label:'Tipo',       fk:'TIPO_SOFTWARE',  sel:true, opts:lists.tipo_software.map(s=>`<option value="${s}">${s}</option>`).join('') }
  ];
  page.innerHTML = pageShell('Softwares', 'Novo Software', 'softwareNew', null, loadingHtml(5));
  try {
    const rows = await api('/softwares');
    const rowFn = r => `<td class="mono">${r.COD_SOFTWARE}</td>
      <td><strong>${r.NOME_SOFTWARE||'—'}</strong></td>
      <td><span class="chip chip-default">${r.PLATAFORMA||'—'}</span></td>
      <td><span class="chip chip-default">${r.TIPO_SOFTWARE||'—'}</span></td>
      ${actionBtns(r.COD_SOFTWARE,'softwareEdit','softwareDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'softwares';
    _pageExportCols = [
      { label: '#',          key: 'COD_SOFTWARE' },
      { label: 'Nome',       key: 'NOME_SOFTWARE' },
      { label: 'Plataforma', key: 'PLATAFORMA' },
      { label: 'Tipo',       key: 'TIPO_SOFTWARE' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function softwareForm(r) {
  r = r||{};
  return `
  <div class="field"><label>Nome *</label><input id="f-nome" value="${r.NOME_SOFTWARE||''}"></div>
  <div class="field-row">
    <div class="field"><label>Plataforma</label><select id="f-plat"><option value="">—</option>${listOpts(lists.plataforma,r.PLATAFORMA)}</select></div>
    <div class="field"><label>Tipo de Software</label><select id="f-tipo"><option value="">—</option>${listOpts(lists.tipo_software,r.TIPO_SOFTWARE)}</select></div>
  </div>`;
}

function softwareNew() {
  openModal('Novo Software', softwareForm(), async () => {
    try {
      await api('/softwares', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_software:v('f-nome'), plataforma:v('f-plat'), tipo_software:v('f-tipo') }) });
      toast('Software criado!','success'); closeModal(); softwares();
    } catch(e) { toast(e.message,'error'); }
  });
}
async function softwareEdit(id) {
  const r = await api('/softwares/'+id);
  openModal('Editar Software', softwareForm(r), async () => {
    try {
      await api('/softwares/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nome_software:v('f-nome'), plataforma:v('f-plat'), tipo_software:v('f-tipo') }) });
      toast('Software atualizado!','success'); closeModal(); softwares();
    } catch(e) { toast(e.message,'error'); }
  });
}
function softwareDel(id) { openConfirm(async()=>{ try{ await api('/softwares/'+id,{method:'DELETE'}); toast('Excluído','success'); softwares(); }catch(e){toast(e.message,'error');} }); }

// ══════════════════════════════════════════════════════════════
// ACESSOS (TB_ACESSO unificada)
// ══════════════════════════════════════════════════════════════
async function acessos() {
  const page = document.getElementById('page');
  const cols = [
    { label:'#' },
    { label:'Banco',     fk:'NOME_BANCO' },
    { label:'Servidor',  fk:'NOME_SERVIDOR' },
    { label:'Usuário',   fk:'NOME_USUARIO' },
    { label:'Senha',     fk:'NOME_SENHA' },
    { label:'Observação' }
  ];
  page.innerHTML = pageShell('Acessos', 'Novo Acesso', 'acessoNew', null, loadingHtml(7));
  try {
    const rows = await api('/acessos');
    await loadLookups();
    const rowFn = r => `<td class="mono">${r.COD_ACESSO}</td>
      <td>${r.NOME_BANCO||'—'}</td>
      <td>${r.NOME_SERVIDOR||'—'}</td>
      <td>${r.NOME_USUARIO||'—'}</td>
      <td>${r.NOME_SENHA||'—'}</td>
      <td>${r.OBSERVACAO||'—'}</td>
      ${actionBtns(r.COD_ACESSO,'acessoEdit','acessoDel')}`;
    setTable(renderTableF(cols, rows.map(rowFn)));
    const _c = document.getElementById('page-counter');
    if (_c) _c.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''}`;
    _pageExportTitle = 'acessos';
    _pageExportCols = [
      { label: '#',          key: 'COD_ACESSO' },
      { label: 'Banco',      key: 'NOME_BANCO' },
      { label: 'Servidor',   key: 'NOME_SERVIDOR' },
      { label: 'Usuário',    key: 'NOME_USUARIO' },
      { label: 'Senha',      key: 'NOME_SENHA' },
      { label: 'Observação', key: 'OBSERVACAO' }
    ];
    bindTableFiltersF(rows, rowFn);
  } catch(e) { toast(e.message,'error'); }
}

function acessoForm(r) {
  r = r||{};
  return `
  <div class="field-row">
    <div class="field"><label>Banco de Dados *</label><select id="f-banco" onchange="acessoOnBancoChange()"><option value="">—</option>${selOpts(lookups.bancos,'ID','NOME',r.FK_COD_BANCO)}</select></div>
    <div class="field"><label>Servidor *</label><select id="f-srv" onchange="acessoOnSrvChange()"><option value="">—</option>${selOpts(lookups.servidores,'ID','NOME',r.FK_COD_SERVIDOR)}</select></div>
  </div>
  <small style="color:var(--text3);margin-top:-8px;display:block">Preencha <em>Banco de Dados</em> <strong>ou</strong> <em>Servidor</em> — não ambos.</small>
  <div class="field-row" style="margin-top:12px">
    <div class="field"><label>Usuário *</label><select id="f-user"><option value="">—</option></select></div>
    <div class="field"><label>Senha *</label><select id="f-senha"><option value="">—</option>${selOpts(lookups.senhas,'ID','NOME',r.FK_COD_SENHA)}</select></div>
  </div>
  <div class="field"><label>Observação</label><textarea id="f-obs">${r.OBSERVACAO||''}</textarea></div>`;
}

function _acessoPopularUsuarios(lista, selectedId) {
  const sel = document.getElementById('f-user');
  if (!sel) return;
  sel.innerHTML = '<option value="">—</option>' + selOpts(lista,'ID','NOME', selectedId);
}

function acessoOnBancoChange() {
  const bancoVal = vn('f-banco');
  const srv = document.getElementById('f-srv');
  if (bancoVal) {
    srv.value = ''; srv.disabled = true;
    _acessoPopularUsuarios(lookups.usuariosBD, null);
  } else {
    srv.disabled = false;
    _acessoPopularUsuarios([], null);
  }
}

function acessoOnSrvChange() {
  const srvVal = vn('f-srv');
  const banco = document.getElementById('f-banco');
  if (srvVal) {
    banco.value = ''; banco.disabled = true;
    _acessoPopularUsuarios(lookups.usuariosSO, null);
  } else {
    banco.disabled = false;
    _acessoPopularUsuarios([], null);
  }
}

function _acessoInitSelects(r) {
  if (r && r.FK_COD_BANCO) {
    document.getElementById('f-srv').disabled = true;
    _acessoPopularUsuarios(lookups.usuariosBD, r.FK_COD_USUARIO);
  } else if (r && r.FK_COD_SERVIDOR) {
    document.getElementById('f-banco').disabled = true;
    _acessoPopularUsuarios(lookups.usuariosSO, r.FK_COD_USUARIO);
  }
}

function acessoNew() {
  openModal('Novo Acesso', acessoForm(), async () => {
    const banco = vn('f-banco'), srv = vn('f-srv');
    if (!banco && !srv) { toast('Selecione um Banco de Dados ou um Servidor.','error'); return; }
    try {
      await api('/acessos', { method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ fk_cod_banco:banco, fk_cod_servidor:srv, fk_cod_usuario:vn('f-user'), fk_cod_senha:vn('f-senha'), observacao:v('f-obs') }) });
      toast('Acesso criado!','success'); closeModal(); acessos();
    } catch(e) { toast(e.message,'error'); }
  });
  _acessoInitSelects(null);
}
async function acessoEdit(id) {
  const r = await api('/acessos/'+id);
  openModal('Editar Acesso', acessoForm(r), async () => {
    const banco = vn('f-banco'), srv = vn('f-srv');
    if (!banco && !srv) { toast('Selecione um Banco de Dados ou um Servidor.','error'); return; }
    try {
      await api('/acessos/'+id, { method:'PUT', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ fk_cod_banco:banco, fk_cod_servidor:srv, fk_cod_usuario:vn('f-user'), fk_cod_senha:vn('f-senha'), observacao:v('f-obs') }) });
      toast('Acesso atualizado!','success'); closeModal(); acessos();
    } catch(e) { toast(e.message,'error'); }
  });
  _acessoInitSelects(r);
}
async function acessoDel(id) {
  let deps;
  try { deps = await api('/acessos/' + id + '/dependencias'); }
  catch(e) { toast(e.message, 'error'); return; }
  const inst = deps.instancias || [];
  const senha = deps.senha || null;
  const usuario = deps.usuario || null;
  if (!inst.length && !senha && !usuario) {
    openConfirm(async () => {
      try { await api('/acessos/'+id,{method:'DELETE'}); toast('Excluído','success'); acessos(); }
      catch(e) { toast(e.message,'error'); }
    });
    return;
  }
  const parts = [];
  if (inst.length) parts.push(`<strong>${inst.length}</strong> instância(s) vinculada(s)`);
  if (senha) parts.push(`a senha <strong>${senha.NOME_SENHA}</strong> sem outras referências`);
  if (usuario) parts.push(`o usuário <strong>${usuario.NOME_USUARIO}</strong> sem outras referências`);
  let detHtml = '';
  if (inst.length) {
    const nomes = inst.map(i => i.NOME_INSTANCIA).join(', ');
    detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-acesso-inst" checked>
      Excluir também as ${inst.length} instância(s) vinculada(s):
      <span class="cascade-names">${nomes}</span></label>`;
  }
  if (senha) {
    detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-acesso-senha" checked>
      Excluir também a senha vinculada:
      <span class="cascade-names">${senha.NOME_SENHA}</span></label>`;
  }
  if (usuario) {
    detHtml += `<label class="cascade-opt"><input type="checkbox" id="cb-acesso-usuario" checked>
      Excluir também o usuário vinculado:
      <span class="cascade-names">${usuario.NOME_USUARIO}</span></label>`;
  }
  openConfirmCascade(
    `Este acesso possui ${parts.join(' e ')}. Esta ação não pode ser desfeita.`,
    detHtml,
    async () => {
      const casc_inst    = inst.length && document.getElementById('cb-acesso-inst')    && document.getElementById('cb-acesso-inst').checked;
      const casc_senha   = senha       && document.getElementById('cb-acesso-senha')   && document.getElementById('cb-acesso-senha').checked;
      const casc_usuario = usuario     && document.getElementById('cb-acesso-usuario') && document.getElementById('cb-acesso-usuario').checked;
      try {
        await api('/acessos/'+id, { method:'DELETE', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ cascade_instancias: !!casc_inst, cascade_senha: !!casc_senha, cascade_usuario: !!casc_usuario }) });
        toast('Excluído','success'); acessos();
      } catch(e) { toast(e.message,'error'); }
    }
  );
}


// ══════════════════════════════════════════════════════════════
// CHECK SERVIDOR + SSH
// ══════════════════════════════════════════════════════════════
let _sshHostAlvo  = '';
let _sshCallback  = null;
let _perfil       = null;
let _usuarioAtual = {};
// padrão: somente leitura — elevado para admin após verificar /api/me
let _permissoes = { ver:true, criar:false, editar:false, excluir:false, descoberta:false, senhas:false };

function _atualizarSidebar() {
  const isAdmin = !!(_usuarioAtual && _usuarioAtual.isAdmin);
  const isDBA   = !!(_usuarioAtual && _usuarioAtual.isDBA);
  // .nav-admin: só admin | .nav-dba: admin OU DBA (ex.: Descoberta, Monitoração)
  document.querySelectorAll('.nav-admin').forEach(function(el) {
    el.style.display = isAdmin ? 'block' : 'none';
  });
  document.querySelectorAll('.nav-dba').forEach(function(el) {
    el.style.display = (isAdmin || isDBA) ? 'block' : 'none';
  });
}

function _atualizarTopbarUsuario() {
  const topbar  = document.getElementById('topbar-user');
  const sidebar = document.getElementById('sidebar-user');
  if (_usuarioAtual && _usuarioAtual.autenticado) {
    if (topbar)  topbar.innerHTML  = `<span class="badge-user" style="font-size:12px;font-family:var(--font-mono);color:var(--text2)">${_usuarioAtual.login}</span>`
                                   + `<a href="/auth/logout" class="btn btn-ghost btn-sm" style="margin-left:8px">Sair</a>`;
    if (sidebar) sidebar.innerHTML = `<span class="badge-user">${_usuarioAtual.login}</span>`;
  } else {
    // sem login: o botão fica apenas na tela central (_mostrarTelaLogin)
    if (topbar)  topbar.innerHTML  = '';
    if (sidebar) sidebar.innerHTML = '';
  }
}

async function servidorCheck() {
  const nome = v('f-hostname');
  if (!nome) { toast('Informe o Nome do Servidor antes de verificar.', 'error'); return; }

  const btn = document.getElementById('btn-check-srv');
  if (btn) { btn.classList.add('loading'); btn.textContent = '⌛ Verificando…'; }

  try {
    const res = await api('/servidor/check/' + encodeURIComponent(nome));

    if (res.existe) {
      // servidor já existe: preencher campos e bloquear inclusão
      const s = res.servidor;
      _preencherFormServidor(s);
      toast('Servidor já cadastrado — dados carregados. Verifique antes de salvar.', 'error');
      document.getElementById('modal-save').disabled = true;
      document.getElementById('modal-save').style.opacity = '0.4';
    } else {
      // servidor não existe: abrir modal SSH
      _sshHostAlvo = nome;
      _bloquearFormServidor(false);
      document.getElementById('modal-save').disabled = false;
      document.getElementById('modal-save').style.opacity = '';
      openSshModal(nome);
    }
  } catch(e) {
    toast(e.message, 'error');
  } finally {
    if (btn) { btn.classList.remove('loading'); btn.textContent = '🔍 Check'; }
  }
}


// Re-Check SSH no modo edição — atualiza dados sem verificar existência
async function servidorReCheck() {
  const nome = v('f-hostname');
  if (!nome) { toast('Informe o Nome do Servidor antes de re-verificar.', 'error'); return; }
  _sshHostAlvo = nome;
  openSshModal(nome);
}

function _preencherFormServidor(s) {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val||''; };
  set('f-hostname', s.NOME_SERVIDOR);
  set('f-ip',       s.IP);
  set('f-dominio',  s.DOMINIO);
  set('f-cmdb',     s.NOME_CMDB);
  set('f-site',     s.SITE);
  set('f-cpu',      s.CPU_CORES);
  set('f-mem',      s.MEMORIA_GB);
  set('f-node',     s.FK_COD_RAC);
  set('f-sw',       s.FK_COD_SOFTWARE);
}

async function _preencherFormServidorSSH(d) {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val||''; };
  set('f-hostname', d.hostname);
  set('f-ip',       d.ip);
  set('f-dominio',  d.dominio);
  set('f-cmdb',     d.hostname);   // CMDB = hostname por padrão
  set('f-site',     d.site);
  set('f-cpu',      d.cpu_cores);
  set('f-mem',      d.memoria_gb);

  // casa o SO coletado com os softwares (SO) cadastrados; se não houver equivalente,
  // CADASTRA o software primeiro e então o seleciona.
  const so = d.so;
  if (!so) return;
  const listaSO = lookups.softwaresSO || [];
  const soLower = so.toLowerCase().trim();
  const soWords = soLower.split(/[\s.]+/).filter(w => w.length > 1);
  const soVer   = (soLower.match(/\d+(\.\d+)+/) || [''])[0];   // versão detectada, ex.: "9.8"

  // 1: containment (software contido no SO, ou vice-versa) — já inclui a versão
  let match = listaSO.find(sw => {
    const nome = (sw.NOME || '').toLowerCase().trim();
    return nome && (soLower.includes(nome) || nome.includes(soLower));
  });
  // 2: score por palavras — exige a MESMA versão quando detectada (evita 9.8 casar com 4.4)
  if (!match) {
    let bestMatch = null, bestScore = 0;
    listaSO.forEach(sw => {
      const nomeLower = (sw.NOME || '').toLowerCase();
      if (soVer && nomeLower.indexOf(soVer) < 0) return;
      const nomeWords = nomeLower.split(/[\s.]+/).filter(w => w.length > 1);
      const score = nomeWords.filter(w => soWords.includes(w)).length;
      if (score > bestScore) { bestScore = score; bestMatch = sw; }
    });
    if (bestMatch && bestScore > 0) match = bestMatch;
  }

  if (match) { set('f-sw', match.ID); return; }

  // sem equivalente: cadastra o Software (SO) e já seleciona no formulário
  try {
    const r = await api('/softwares', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome_software: so, plataforma: 'UNIX', tipo_software: 'SISTEMA OPERACIONAL' })
    });
    const novo = { ID: r.id, NOME: so };
    listaSO.push(novo);
    if (lookups.softwares) lookups.softwares.push(novo);
    const el = document.getElementById('f-sw');
    if (el) {
      const opt = document.createElement('option');
      opt.value = r.id; opt.textContent = so;
      el.appendChild(opt);
      el.value = r.id;
    }
    toast('Software (SO) "' + so + '" cadastrado e selecionado.', 'success');
  } catch(e) {
    set('f-sw', '');
    toast('Falha ao cadastrar Software (SO) "' + so + '": ' + e.message, 'error');
  }
}
function _bloquearFormServidor(lock) {
  ['f-hostname'].forEach(id => {
    const el = document.getElementById(id);
    if (el) lock ? el.setAttribute('readonly','') : el.removeAttribute('readonly');
  });
}

// ── modal SSH ─────────────────────────────────────────────────
async function openSshModal(host) {
  document.getElementById('ssh-host-label').textContent = host;
  document.getElementById('ssh-status').className = 'ssh-status';
  document.getElementById('ssh-status').textContent = '';
  document.getElementById('ssh-senha').value = '';
  // buscar usuário cadastrado em tb_acesso_servidor para sugerir
  const usuarioEl = document.getElementById('ssh-usuario');
  usuarioEl.value = '';
  try {
    const res = await api('/servidor/usuario/' + encodeURIComponent(host));
    usuarioEl.value = res.usuario || '';
    if (res.usuario) {
      _sshStatus('Usuário sugerido: ' + res.usuario, 'ok');
    }
  } catch(_) { /* silencioso — campo fica vazio para digitação */ }
  document.getElementById('ssh-modal').classList.add('open');
}
function closeSshModal() {
  document.getElementById('ssh-modal').classList.remove('open');
}

async function sshExecutar() {
  const usuario = document.getElementById('ssh-usuario').value.trim();
  const senha   = document.getElementById('ssh-senha').value;
  const status  = document.getElementById('ssh-status');
  const btn     = document.getElementById('ssh-ok-btn');

  if (!usuario) { _sshStatus('Informe o usuário SSH.', 'err'); return; }

  btn.disabled = true; btn.textContent = '⌛ Conectando…';

  // Na Descoberta de Bancos o check_servidor.sh não é necessário —
  // as credenciais são suficientes para o check_banco.sh.
  if (_sshCallback) {
    const cb = _sshCallback; _sshCallback = null;
    closeSshModal();
    cb(usuario, senha);
    btn.disabled = false; btn.textContent = 'OK';
    return;
  }

  _sshStatus('Conectando ao servidor ' + _sshHostAlvo + '…', '');

  try {
    const res = await fetch('/api/ssh/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: _sshHostAlvo, usuario, senha })
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Erro SSH');

    _sshStatus('✓ Conectado! Dados coletados: ' + d.hostname + ' | ' + d.ip + ' | ' + d.so, 'ok');
    setTimeout(() => {
      closeSshModal();
      _preencherFormServidorSSH(d);
      // exibir badge com SO coletado
      const badge = document.getElementById('srv-so-badge');
      if (badge) { badge.textContent = '✓ ' + d.so; badge.style.display = 'inline-flex'; }
      else {
        const lbl = document.querySelector('#f-hostname')?.closest('.field')?.querySelector('label');
        if (lbl) {
          const b = document.createElement('span');
          b.className = 'check-badge'; b.id = 'srv-so-badge';
          b.textContent = '✓ ' + d.so;
          lbl.appendChild(b);
        }
      }
      toast('Dados coletados via SSH. Revise e clique em Salvar.', 'success');
    }, 800);
  } catch(e) {
    _sshStatus('Erro: ' + e.message, 'err');
  } finally {
    btn.disabled = false; btn.textContent = 'OK';
  }
}

function _sshStatus(msg, tipo) {
  const el = document.getElementById('ssh-status');
  el.textContent = msg;
  el.className = 'ssh-status show' + (tipo ? ' ' + tipo : '');
}


// ══════════════════════════════════════════════════════════════
// DESCOBERTA DE BANCOS
// ══════════════════════════════════════════════════════════════
let _descServidorId   = null;
let _descServidorNome = null;
let _descResultado    = [];
let _descIgnorados    = [];
let _descSrvIdx       = -1;

async function descoberta() {
  await loadLookups();
  const page = document.getElementById('page');
  page.innerHTML = `
    <div class="descoberta-wrap">
      <div class="descoberta-config card">
        <div class="field" style="flex:2">
          <label>Servidor</label>
          <input id="desc-srv-input" placeholder="— digite para filtrar —"
                 oninput="_descSrvInput(this)" onfocus="_descSrvFocus(this)"
                 onblur="_descSrvBlur()" onkeydown="_descSrvKeydown(event)" autocomplete="off">
        </div>
        <div class="field">
          <label>Empresa (default)</label>
          <select id="desc-empresa"><option value="">—</option>${listOpts(lists.empresa,'OI')}</select>
        </div>
        <div class="field">
          <label>Ambiente (default)</label>
          <select id="desc-amb"><option value="">—</option>${listOpts(lists.ambiente.map(a=>a.nome),'')}</select>
        </div>
        <div class="field" style="max-width:120px">
          <label>Porta (default)</label>
          <input id="desc-porta" placeholder="ex: 1521" maxlength="4" oninput="this.value=this.value.replace(/[^0-9]/g,'').slice(0,4)" autocomplete="off">
        </div>
        <div>
          <button class="btn btn-primary" onclick="_descIniciar()">🔍 Descobrir</button>
        </div>
      </div>
      <div class="descoberta-resultado card" id="desc-resultado" style="display:none">
        <div class="table-header">
          <h2>Bancos Encontrados <span id="desc-srv-titulo" style="color:var(--accent);font-weight:400;font-size:14px"></span></h2>
          <div style="display:flex;gap:10px;align-items:center">
            <span id="desc-count" style="font-size:12px;color:var(--text3)"></span>
            <button class="btn btn-ghost btn-sm" onclick="_descSelecionarNovos()">Selecionar Novos</button>
            <button class="btn btn-primary" onclick="_descConfirmar()">✓ Confirmar Selecionados</button>
          </div>
        </div>
        <div id="desc-table"></div>
      </div>
    </div>`;
}

function _descSrvInput(el) {
  var query = el.value.trim().toLowerCase();
  var lista = query
    ? lookups.servidores.filter(function(s){ return (s.NOME||'').toLowerCase().includes(query); })
    : lookups.servidores;
  // selecionar automaticamente se match exato
  var srv = lookups.servidores.find(function(s){ return (s.NOME||'').toLowerCase() === query; });
  _descServidorId   = srv ? srv.ID   : null;
  _descServidorNome = srv ? srv.NOME : null;
  if (_descServidorNome) _descAmbienteAutoDetect(_descServidorNome);
  _descSrvMostrarDropdown(lista);
}

function _descSrvFocus(el) {
  var query = el.value.trim().toLowerCase();
  var lista = query
    ? lookups.servidores.filter(function(s){ return (s.NOME||'').toLowerCase().includes(query); })
    : lookups.servidores;
  _descSrvMostrarDropdown(lista);
}

function _descSrvBlur() {
  setTimeout(_descSrvOcultarDropdown, 200);
}

function _descSrvMostrarDropdown(lista) {
  var inp = document.getElementById('desc-srv-input');
  if (!inp) return;

  var dd = document.getElementById('desc-srv-dropdown');
  if (!dd) {
    dd = document.createElement('div');
    dd.id = 'desc-srv-dropdown';
    dd.style.cssText = 'position:fixed;z-index:9999;background:#fff;border:1px solid #e2e6f0;' +
      'border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.15);overflow-y:auto;max-height:320px;' +
      'min-width:200px;color:#111827;font-size:13px;font-family:\'JetBrains Mono\',monospace';
    document.body.appendChild(dd);
  }

  if (!lista.length) { dd.style.display = 'none'; return; }

  var rect = inp.getBoundingClientRect();
  dd.style.top    = (rect.bottom + 4) + 'px';
  dd.style.left   = rect.left + 'px';
  dd.style.width  = rect.width + 'px';
  dd.style.display = 'block';

  _descSrvIdx = -1;
  dd.innerHTML = lista.map(function(s, idx) {
    var nome = (s.NOME || '').replace(/'/g, '&#39;');
    return '<div data-idx="' + idx + '" data-id="' + s.ID + '" data-nome="' + nome + '"' +
      ' onmousedown="_descSrvSelecionar(\'' + s.ID + '\',\'' + nome + '\')"' +
      ' onmouseover="_descSrvIdx=' + idx + ';_descSrvHighlight()"' +
      ' style="padding:9px 14px;cursor:pointer;border-bottom:1px solid #e2e6f0">' +
      s.NOME + '</div>';
  }).join('');
}

function _descSrvOcultarDropdown() {
  var dd = document.getElementById('desc-srv-dropdown');
  if (dd) dd.style.display = 'none';
  _descSrvIdx = -1;
}

function _descSrvKeydown(e) {
  var dd = document.getElementById('desc-srv-dropdown');
  var ddVisible = dd && dd.style.display !== 'none';

  if (e.key === 'Enter') {
    e.preventDefault();
    if (ddVisible) {
      var items = dd.querySelectorAll('[data-idx]');
      if (_descSrvIdx >= 0 && _descSrvIdx < items.length) {
        var item = items[_descSrvIdx];
        _descSrvSelecionar(item.dataset.id, item.dataset.nome);
      } else {
        _descSrvOcultarDropdown();
      }
    } else {
      _descIniciar();
    }
    return;
  }

  if (!ddVisible) return;
  var items = dd.querySelectorAll('[data-idx]');
  if (!items.length) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    _descSrvIdx = Math.min(_descSrvIdx + 1, items.length - 1);
    _descSrvHighlight();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    _descSrvIdx = Math.max(_descSrvIdx - 1, 0);
    _descSrvHighlight();
  } else if (e.key === 'Escape') {
    _descSrvOcultarDropdown();
  }
}

function _descSrvHighlight() {
  var dd = document.getElementById('desc-srv-dropdown');
  if (!dd) return;
  dd.querySelectorAll('[data-idx]').forEach(function(item, i) {
    item.style.background = i === _descSrvIdx ? '#e8edfb' : '';
  });
  var active = dd.querySelector('[data-idx="' + _descSrvIdx + '"]');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

function _descSrvSelecionar(id, nome) {
  _descServidorId   = id   || null;
  _descServidorNome = nome || null;
  var inp = document.getElementById('desc-srv-input');
  if (inp) inp.value = nome;
  _descSrvOcultarDropdown();
  if (_descServidorNome) _descAmbienteAutoDetect(_descServidorNome);
}

function _descAmbienteAutoDetect(nomeServidor) {
  var nome  = nomeServidor.toLowerCase();
  var match = lists.ambiente.find(function(amb) {
    return amb.infixo.some(function(inf){ return nome.includes(inf.toLowerCase()); });
  });
  var ambEl = document.getElementById('desc-amb');
  if (ambEl) ambEl.value = match ? match.nome : '';
}

async function _descIniciar() {
  if (!_descServidorId) { toast('Selecione um servidor.', 'error'); return; }
  // abrir modal SSH igual ao Check
  _sshHostAlvo = _descServidorNome;
  _sshCallback = _descExecutar;
  openSshModal(_descServidorNome);
}

async function _descExecutar(usuario, senha) {
  const res = document.getElementById('desc-resultado');
  const tbl = document.getElementById('desc-table');
  // garantir que o servidor esteja resolvido pelo valor atual do input
  if (!_descServidorId) {
    var srvInput = document.getElementById('desc-srv-input');
    if (srvInput && srvInput.value.trim()) {
      var _nome = srvInput.value.trim();
      var _srv  = lookups.servidores.find(function(s){ return (s.NOME||'').toLowerCase() === _nome.toLowerCase(); });
      _descServidorId   = _srv ? _srv.ID   : null;
      _descServidorNome = _srv ? _srv.NOME : null;
    }
  }
  res.style.display = 'block';
  const tituloSrv = document.getElementById('desc-srv-titulo');
  if (tituloSrv) tituloSrv.textContent = _descServidorNome ? 'em ' + _descServidorNome : '';
  tbl.innerHTML = '<div style="padding:32px;text-align:center"><div class="spinner" style="margin:auto"></div><p style="margin-top:12px;color:var(--text3)">Conectando e coletando dados...</p></div>';

  try {
    const r = await fetch('/api/descoberta/descobrir', {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ host: _descServidorNome, usuario, senha })
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Erro na descoberta');
    _descResultado = data.bancos || data;
    _descIgnorados = data.ignorados || [];
    _descRenderTabela(_descResultado, _descIgnorados);
    if (data.versoes_novas && data.versoes_novas.length) {
      _descMostrarModalSoftware(data.versoes_novas);
    }
  } catch(e) {
    tbl.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠</div><p>${e.message}</p></div>`;
    toast(e.message, 'error');
  }
}

function _descMostrarModalSoftware(versoes) {
  var itens = versoes.map(function(v) {
    return `<label style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--border)">
      <input type="checkbox" class="sw-nova-chk" data-versao="${v}" checked>
      <span class="mono" style="font-size:13px">${v}</span>
    </label>`;
  }).join('');

  var body = `<p style="margin-bottom:12px;color:var(--text2)">
    As versões abaixo foram encontradas e não estão cadastradas em <strong>Softwares (Banco de Dados)</strong>.
    Deseja incluí-las automaticamente?
  </p>
  <div style="padding:0 2px">${itens}</div>`;

  openModal('Novas Versões Oracle Encontradas', body, async function() {
    var selecionadas = [];
    document.querySelectorAll('.sw-nova-chk:checked').forEach(function(cb) {
      selecionadas.push(cb.dataset.versao);
    });
    if (!selecionadas.length) { closeModal(); return; }
    try {
      const r = await fetch('/api/descoberta/incluir-softwares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versoes: selecionadas })
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      if (data.inseridos.length) toast(data.inseridos.length + ' software(s) incluído(s) com sucesso.', 'success');
      if (data.erros.length) data.erros.forEach(function(e) { toast('Erro ao incluir ' + e.nome + ': ' + e.erro, 'error'); });
      closeModal();
      // atualizar lookup e re-renderizar para auto-selecionar software na tabela
      const swBD = await api('/lookup/softwares-bd');
      swBD.sort(function(a,b){ return (a.NOME||'').localeCompare(b.NOME||''); });
      lookups.softwaresBD = swBD;
      _descRenderTabela(_descResultado, _descIgnorados);
    } catch(e) {
      toast(e.message, 'error');
    }
  });

  const saveBtn = document.getElementById('modal-save');
  if (saveBtn) saveBtn.textContent = 'Incluir';
}

// match EXATO: versao retornada pelo script == nome_software em tb_software
// ex: 'ORACLE DATABASE 11.2.0.4' deve ser igual a sw.NOME para retornar.
// Escopo de módulo p/ ser reusado tanto na renderização quanto no diff de "Atualizar".
function _descMatchSoftware(versao) {
  if (!versao || !lookups.softwaresBD || !lookups.softwaresBD.length) return null;
  var v = versao.trim().toUpperCase();
  return lookups.softwaresBD.find(function(sw) {
    return (sw.NOME || '').trim().toUpperCase() === v;
  }) || null;
}

// Campos comparados no botão "Atualizar" (descoberta x inventário). Software é tratado à parte.
var _DESC_CAMPOS = [
  { campo: 'nome_banco',     label: 'Nome do Banco',  norm: 'upper' },
  { campo: 'db_unique_name', label: 'DB Unique Name', norm: 'upper' },
  { campo: 'dbid',           label: 'DBID',           norm: 'num'   },
  { campo: 'log_mode',       label: 'Log Mode',       norm: 'upper' },
  { campo: 'cdb',            label: 'CDB',            norm: 'upper' },
  { campo: 'characterset',   label: 'Characterset',   norm: 'upper' },
  { campo: 'oracle_home',    label: 'Oracle Home',    norm: 'text'  },
  { campo: 'storage',        label: 'Storage',        norm: 'upper' },
  { campo: 'porta_listener', label: 'Porta Listener', norm: 'num'   }
];

function _descNorm(v, tipo) {
  if (v == null) return '';
  var s = String(v).trim();
  if (s === '' || s === '—') return '';
  if (tipo === 'num')   return s.replace(/\D/g, '');
  if (tipo === 'upper') return s.toUpperCase();
  return s;
}

function _descFmtVal(v) {
  return (v == null || String(v).trim() === '') ? '—' : String(v);
}

// Compara os valores descobertos (r.*, já considerando edições inline) com os
// cadastrados (r.cadastro.*). Só para bancos CADASTRADO. Regra: só conta divergência
// quando AMBOS têm valor e diferem após normalização (evita falso-positivo por vazio/caixa).
// Retorna [{ campo, label, de, para, valor? }]. Para software, 'valor' é o id a gravar.
function _descDiff(r) {
  var diffs = [];
  if (!r || r.status !== 'CADASTRADO' || !r.cadastro) return diffs;
  var cad = r.cadastro;
  _DESC_CAMPOS.forEach(function(c) {
    var atual  = _descNorm(r[c.campo],   c.norm);
    var antigo = _descNorm(cad[c.campo], c.norm);
    if (atual && antigo && atual !== antigo) {
      diffs.push({ campo: c.campo, label: c.label, de: cad[c.campo], para: r[c.campo] });
    }
  });
  // software: comparar por ID (versao descoberta -> software cadastrado)
  var sw      = _descMatchSoftware(r.versao);
  var swId    = sw ? Number(sw.ID) : null;
  var cadSwId = cad.fk_cod_software != null ? Number(cad.fk_cod_software) : null;
  if (swId != null && swId !== cadSwId) {
    diffs.push({
      campo: 'fk_cod_software', label: 'Software (DB)',
      de: cad.software_nome || '—', para: sw.NOME, valor: swId
    });
  }
  return diffs;
}

function _descRenderTabela(rows, ignorados) {
  ignorados = ignorados || [];
  const tbl  = document.getElementById('desc-table');
  const count = document.getElementById('desc-count');
  const novos       = rows.filter(r => r.status === 'NOVO').length;
  const existentes  = rows.filter(r => r.status === 'EXISTENTE').length;
  const cadastrados = rows.filter(r => r.status === 'CADASTRADO').length;
  count.textContent = `${rows.length} banco(s) — ${novos} novo(s)` +
    (existentes  ? ` — ${existentes} outro servidor`      : '') +
    (cadastrados ? ` — ${cadastrados} já neste servidor`  : '') +
    (ignorados.length ? ` — ${ignorados.length} ignorado(s)` : '');

  // só retorna vazio se não há elegíveis NEM ignorados
  if (!rows.length && !ignorados.length) {
    tbl.innerHTML = '<div class="empty-state"><div class="empty-icon">◎</div><p>Nenhum banco encontrado.</p></div>';
    return;
  }

  // quando só há ignorados, renderizar apenas a tabela com as linhas ignoradas
  if (!rows.length && ignorados.length) {
    const thDefs2 = [['','40px'],['Instância','90px'],['Motivo','1fr'],['Status','90px']];
    const ths2 = thDefs2.map(function(h){ return `<th style="min-width:${h[1]}">${h[0]}</th>`; }).join('');
    const trsIgn2 = ignorados.map(function(ig){ return `
      <tr style="opacity:.65;background:var(--surface2)">
        <td></td>
        <td class="mono">${ig.sid||'—'}</td>
        <td style="color:var(--text3);font-size:12px">${ig.motivo||'não elegível'}</td>
        <td><span class="chip chip-default" style="font-size:10px">✗ Ignorado</span></td>
      </tr>`; }).join('');
    tbl.innerHTML = `<div class="table-wrap"><table><thead><tr>${ths2}</tr></thead><tbody>${trsIgn2}</tbody></table></div>`;
    return;
  }

  const emp   = document.getElementById('desc-empresa') ? document.getElementById('desc-empresa').value : '';
  const amb   = document.getElementById('desc-amb') ? document.getElementById('desc-amb').value : '';
  const porta = document.getElementById('desc-porta') ? document.getElementById('desc-porta').value : '';

  const swBdOpts = selOpts(lookups.softwaresBD,'ID','NOME',null);
  const stoOpts  = listOpts(lists.storage, '');
  const lmOpts   = listOpts(lists.log_mode, '');

  const thDefs = [
    ['', '40px'],
    ['Instância', '90px'],
    ['Nome Banco', '110px'],
    ['DBID', '100px'],
    ['Log Mode', '110px'],
    ['CDB', '50px'],
    ['Charset', '120px'],
    ['Oracle Home', '180px'],
    ['Storage', '90px'],
    ['Software (DB)', '220px'],
    ['Status', '90px']
  ];
  const ths = thDefs.map(function(h){ return `<th style="min-width:${h[1]};width:${h[1]}">${h[0]}</th>`; }).join('');

  // linhas elegíveis
  const trs = rows.map((r,i) => {
    const cad   = r.status === 'CADASTRADO';
    const exist = r.status === 'EXISTENTE';
    const chk = `<input type="checkbox" class="desc-chk" data-idx="${i}">`;
    const chip = cad
      ? `<span class="chip chip-cadastrado" title="Banco já cadastrado neste servidor">✓ Neste servidor</span>`
      : exist
      ? `<span class="chip chip-default" style="background:#e8edfb;color:#4361ee" title="Banco já cadastrado em outro servidor — marcar para inserir apenas a instância neste servidor">↗ Outro servidor</span><div style="font-size:10px;color:var(--accent);margin-top:2px">+ instância</div>`
      : `<span class="chip chip-novo">✓ Novo</span>`;
    // banco já neste servidor com dados divergentes → botão para atualizar o inventário
    const diffs = cad ? _descDiff(r) : [];
    const btnAtualizar = (cad && diffs.length && _permissoes.editar)
      ? `<button class="btn btn-primary btn-sm" style="margin-top:4px;font-size:10px;padding:2px 8px" onclick="_descAtualizar(${i})" title="Atualizar os dados deste banco no inventário com os valores descobertos">↻ Atualizar (${diffs.length})</button>`
      : '';
    return `<tr class="${cad?'cadastrado':''}">
      <td>${chk}</td>
      <td class="mono">${r.nome_instancia||'—'}</td>
      <td><strong>${(r.nome_banco||'').toUpperCase()||'—'}</strong></td>
      <td class="mono">${r.dbid||'—'}</td>
      <td><select class="desc-inline-select" data-idx="${i}" data-f="log_mode" style="width:100px">${listOpts(lists.log_mode, r.log_mode)}</select></td>
      <td><select class="desc-inline-select" data-idx="${i}" data-f="cdb" style="width:46px"><option value="Y" ${r.cdb==='Y'?'selected':''}>Y</option><option value="N" ${r.cdb!=='Y'?'selected':''}>N</option></select></td>
      <td class="mono">${r.characterset||'—'}</td>
      <td class="mono" title="${r.oracle_home||''}">${r.oracle_home||'—'}</td>
      <td><select class="desc-inline-select" data-idx="${i}" data-f="storage"><option value="">—</option>${listOpts(lists.storage, r.storage||'')}</select></td>
      <td><select class="desc-inline-select" data-idx="${i}" data-f="fk_cod_software" style="width:210px"><option value="">—</option>${selOpts(lookups.softwaresBD,'ID','NOME', (function(){ var m=_descMatchSoftware(r.versao); if(m){ _descResultado[i].fk_cod_software=m.ID; return m.ID; } return null; })())}</select></td>
      <td>${chip}${btnAtualizar}</td>
    </tr>`;
  }).join('');

  // linhas não elegíveis — mostradas na tabela com campos disponíveis
  const trsIgn = ignorados.map(ig => `
    <tr style="opacity:.6;background:var(--surface2)">
      <td></td>
      <td class="mono">${ig.sid||'—'}</td>
      <td colspan="9" style="color:var(--text3);font-size:12px">${ig.motivo||'não elegível'}</td>
      <td><span class="chip chip-default" style="font-size:10px">✗ Ignorado</span></td>
    </tr>`).join('');

  tbl.innerHTML = `<div class="table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}${trsIgn}</tbody></table></div>`;

  // bind: atualizar _descResultado ao editar campos inline
  tbl.querySelectorAll('.desc-inline-edit, .desc-inline-select').forEach(el => {
    el.addEventListener('change', () => {
      const idx = Number(el.dataset.idx);
      const f   = el.dataset.f;
      if (f) _descResultado[idx][f] = el.value;
    });
  });
}

function _descSelecionarNovos() {
  document.querySelectorAll('.desc-chk').forEach(function(cb) {
    const idx = Number(cb.dataset.idx);
    if (_descResultado[idx] && (_descResultado[idx].status === 'NOVO' || _descResultado[idx].status === 'EXISTENTE')) cb.checked = true;
  });
}

async function _descConfirmar() {
  // ler defaults do painel
  var defEmpresa = document.getElementById('desc-empresa') ? document.getElementById('desc-empresa').value : '';
  var defAmb     = document.getElementById('desc-amb')     ? document.getElementById('desc-amb').value     : '';
  var defPorta   = document.getElementById('desc-porta')   ? document.getElementById('desc-porta').value   : '';

  const selecionados = [];
  document.querySelectorAll('.desc-chk:checked').forEach(cb => {
    const idx = Number(cb.dataset.idx);
    var b = Object.assign({}, _descResultado[idx]);
    // aplicar defaults do painel se o campo não foi preenchido inline
    if (!b.empresa)        b.empresa        = defEmpresa || null;
    if (!b.ambiente)       b.ambiente       = defAmb     || null;
    if (!b.porta_listener) b.porta_listener = defPorta   || null;
    selecionados.push(b);
  });
  if (!selecionados.length) { toast('Nenhum banco selecionado.', 'error'); return; }

  try {
    const r = await fetch('/api/descoberta/confirmar', {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ cod_servidor: _descServidorId, bancos: selecionados })
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);

    if (data.inseridos.length) toast(`${data.inseridos.length} banco(s) inserido(s): ${data.inseridos.join(', ')}`, 'success');
    if (data.erros.length) data.erros.forEach(e => toast(`Erro em ${e.banco}: ${e.erro}`, 'error'));

    // re-executar descoberta para atualizar status
    await _descExecutar(document.getElementById('ssh-usuario')?.value || '', '');
  } catch(e) { toast(e.message, 'error'); }
}

// Atualiza um banco CADASTRADO cujos dados descobertos divergem do inventário.
// Mostra o diff (DE → PARA) com checkbox por campo e só grava após confirmação.
function _descAtualizar(idx) {
  const r = _descResultado[idx];
  if (!r) return;
  const diffs = _descDiff(r);
  if (!diffs.length) { toast('Nenhuma divergência para atualizar.', 'success'); return; }

  const linhas = diffs.map((d, i) => `
    <label style="display:flex;align-items:flex-start;gap:10px;padding:8px 0;border-bottom:1px solid var(--border)">
      <input type="checkbox" class="desc-upd-chk" data-i="${i}" checked style="margin-top:3px">
      <span style="flex:1">
        <strong style="font-size:13px">${d.label}</strong><br>
        <span style="font-size:12px">
          <span class="mono" style="color:var(--danger)" title="valor cadastrado">${_descFmtVal(d.de)}</span>
          <span style="color:var(--text3)"> → </span>
          <span class="mono" style="color:var(--accent)" title="valor descoberto">${_descFmtVal(d.para)}</span>
        </span>
      </span>
    </label>`).join('');

  const body = `<p style="margin-bottom:12px;color:var(--text2)">
      O banco <strong>${(r.nome_banco||'').toUpperCase()}</strong> tem ${diffs.length} campo(s) divergente(s)
      do inventário. Marque os que deseja atualizar (<span style="color:var(--danger)">cadastrado</span>
      → <span style="color:var(--accent)">descoberto</span>):
    </p>
    <div style="padding:0 2px">${linhas}</div>`;

  openModal('Atualizar dados do banco', body, async function() {
    const campos = {};
    document.querySelectorAll('.desc-upd-chk:checked').forEach(function(cb) {
      const d = diffs[Number(cb.dataset.i)];
      campos[d.campo] = (d.campo === 'fk_cod_software') ? d.valor : d.para;
    });
    if (!Object.keys(campos).length) { closeModal(); return; }
    try {
      const resp = await fetch('/api/descoberta/atualizar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cod_banco: r.cod_banco, campos: campos })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Erro ao atualizar');
      toast(`Banco atualizado (${(data.campos || []).length} campo(s)).`, 'success');
      closeModal();
      // re-executar descoberta para refletir o novo estado (botão some se não houver mais diff)
      await _descExecutar(document.getElementById('ssh-usuario')?.value || '', '');
    } catch(e) { toast(e.message, 'error'); }
  });

  const saveBtn = document.getElementById('modal-save');
  if (saveBtn) saveBtn.textContent = 'Atualizar';
}


// ══════════════════════════════════════════════════════════════
// INVENTÁRIO
// ══════════════════════════════════════════════════════════════
async function inventario() {
  const page = document.getElementById('page');
  page.innerHTML = `<div class="card">
    <div class="table-header">
      <h2>Inventário Oracle</h2>
      <div style="display:flex;gap:8px;align-items:center">
        <span id="inv-count" style="font-size:12px;color:var(--text3)"></span>
        <button class="btn btn-ghost btn-sm" onclick="_invExportCSV()">⬇ CSV</button>
        <button class="btn btn-ghost btn-sm" onclick="_invExportXLSX()">⬇ XLSX</button>
        <button class="btn btn-ghost btn-sm" onclick="_invExportPDF()">⬇ PDF</button>
      </div>
    </div>
    <div id="inv-table">${loadingHtml(8)}</div>
  </div>`;

  try {
    const rows = await api('/inventario');
    const countEl = document.getElementById('inv-count');
    if (countEl) countEl.textContent = rows.length + ' registro(s)';
    _invRender(rows);
  } catch(e) {
    document.getElementById('inv-table').innerHTML =
      '<div class="empty-state"><p>' + e.message + '</p></div>';
  }
}

// exportação genérica (telas com pageShell + bindTableFiltersF)
let _pageAllRows      = [];
let _pageFilteredRows = [];
let _pageExportCols   = [];
let _pageExportTitle  = 'dados';

// dados originais para filtro
var _invAllRows      = [];
var _invFilteredRows = [];

function _invRender(rows) {
  _invAllRows = rows;
  const tbl = document.getElementById('inv-table');
  if (!rows.length) {
    tbl.innerHTML = '<div class="empty-state"><div class="empty-icon">◎</div><p>Nenhum registro encontrado.</p></div>';
    return;
  }

  // ── colunas: label (cabeçalho e placeholder filtro) + key + largura ──
  const cols = [
    { key:'NOME_RAC',        label:'RAC',         w:'90px'  },
    { key:'NOME_SERVIDOR',   label:'Servidor',    w:'110px' },
    { key:'IP',              label:'IP',          w:'100px' },
    { key:'SITE',            label:'Site',        w:'60px'  },
    { key:'SOFTWARE_SO',     label:'Software SO', w:'420px' },
    { key:'NOME_INSTANCIA',  label:'Instância',  w:'90px'  },
    { key:'NOME_BANCO',      label:'Banco',       w:'100px' },
    { key:'DBID',            label:'DBID',        w:'100px' },
    { key:'CHARACTERSET_DB', label:'Charset DB',  w:'90px'  },
    { key:'STORAGE',         label:'Storage',     w:'80px'  },
    { key:'LOG_MODE',        label:'Log Mode',    w:'100px' },
    { key:'SOFTWARE_DB',     label:'Software DB', w:'420px' },
    { key:'AMBIENTE',        label:'Ambiente',    w:'70px'  },
    { key:'EMPRESA',         label:'Empresa',     w:'60px'  },
    { key:'NOME_PDB',        label:'PDB',         w:'90px'  },
    { key:'CHARACTERSET_PDB',label:'Charset PDB', w:'90px'  }
  ];

  const gridCols = cols.map(function(col){ return col.w; }).join(' ');
  // filtros agora embutidos no thead da tabela

  const ths = cols.map(function(col){ return '<th>' + col.label + '</th>'; }).join('');

  // filtros dentro do thead — site, characterset, storage, log_mode, ambiente, empresa = selects
  const filterRow = '<tr class="inv-filter-row">' +
    cols.map(function(col){
      var inp = '';
      if (col.key === 'SITE') {
        inp = '<select class="inv-ff" data-col="' + col.key + '"><option value=""></option>' +
              lists.site.map(function(s){ return '<option value="' + (s.nome||s) + '">' + (s.nome||s) + '</option>'; }).join('') +
              '</select>';
      } else if (col.key === 'CHARACTERSET_DB' || col.key === 'CHARACTERSET_PDB') {
        inp = '<select class="inv-ff" data-col="' + col.key + '"><option value=""></option>' +
              lists.characterset.map(function(cs){ return '<option value="' + cs + '">' + cs + '</option>'; }).join('') +
              '</select>';
      } else if (col.key === 'STORAGE') {
        inp = '<select class="inv-ff" data-col="' + col.key + '"><option value=""></option>' +
              lists.storage.map(function(st){ return '<option value="' + st + '">' + st + '</option>'; }).join('') +
              '</select>';
      } else if (col.key === 'LOG_MODE') {
        inp = '<select class="inv-ff" data-col="' + col.key + '"><option value=""></option>' +
              lists.log_mode.map(function(lm){ return '<option value="' + lm + '">' + lm + '</option>'; }).join('') +
              '</select>';
      } else if (col.key === 'AMBIENTE') {
        inp = '<select class="inv-ff" data-col="' + col.key + '"><option value=""></option>' +
              lists.ambiente.map(function(amb){ return '<option value="' + amb.nome + '">' + amb.nome + '</option>'; }).join('') +
              '</select>';
      } else if (col.key === 'EMPRESA') {
        inp = '<select class="inv-ff" data-col="' + col.key + '"><option value=""></option>' +
              lists.empresa.map(function(emp){ return '<option value="' + emp + '">' + emp + '</option>'; }).join('') +
              '</select>';
      } else {
        inp = '<input class="inv-ff" data-col="' + col.key + '" autocomplete="off">';
      }
      return '<th><div class="inv-filter-cell">' +
             '<span class="inv-filter-label">' + col.label + '</span>' +
             inp + '</div></th>';
    }).join('') + '</tr>';

  tbl.innerHTML =
    '<div class="table-wrap"><table>' +
    '<thead><tr class="inv-filter-row">' + filterRow + '</tr></thead>' +
    '<tbody id="inv-tbody"></tbody></table></div>';

  // bind filtros
  tbl.querySelectorAll('.inv-ff').forEach(function(el) {
    el.addEventListener('input',  function() { _invApplyFilter(); });
    el.addEventListener('change', function() { _invApplyFilter(); });
  });

  _invApplyFilter();
}

function _invApplyFilter() {
  // ler valores dos filtros
  var filters = [];
  document.querySelectorAll('.inv-ff').forEach(function(el) {
    filters.push({
      col: el.dataset.col,
      val: el.value.trim().toLowerCase(),
      isSelect: el.tagName === 'SELECT'
    });
  });

  // filtrar (selects = comparação exata, inputs = includes)
  var filtered = _invAllRows.filter(function(r) {
    return filters.every(function(f) {
      if (!f.val) return true;
      var cellVal = ((r[f.col] || '') + '').toLowerCase();
      var isSelect = f.isSelect;
      return isSelect ? cellVal === f.val : cellVal.includes(f.val);
    });
  });
  _invFilteredRows = filtered;

  // atualizar contador
  var countEl = document.getElementById('inv-count');
  if (countEl) countEl.textContent = filtered.length + ' / ' + _invAllRows.length + ' registro(s)';

  // renderizar linhas com agrupamento
  var prevRac  = null, prevSrv  = null, prevInst  = null;
  var prevBanco = null, prevPdb = null;

  var trs = filtered.map(function(r) {
    var rac   = r.NOME_RAC       || '';
    var srv   = r.NOME_SERVIDOR  || '';
    var inst  = r.NOME_INSTANCIA || '';
    var banco = r.NOME_BANCO     || '';
    var pdb   = r.NOME_PDB       || '';

    var showRac   = rac   !== prevRac;
    var showSrv   = srv   !== prevSrv   || showRac;
    var showInst  = inst  !== prevInst  || showSrv;
    var showBanco = banco !== prevBanco || showInst;
    var showPdb   = pdb   !== prevPdb   || showBanco;

    prevRac   = rac;   prevSrv   = srv;
    prevInst  = inst;  prevBanco = banco;  prevPdb = pdb;

    var isRac    = !!r.NOME_RAC;
    var bgClass  = isRac ? 'inv-row-rac' : 'inv-row-single';
    var sepClass = showRac ? (rac ? 'inv-sep-rac' : 'inv-sep-single') : (showSrv ? 'inv-sep-srv' : '');
    var trClass  = ' class="' + bgClass + (sepClass ? ' ' + sepClass : '') + '"';

    function cel(show, val, cls) {
      return '<td class="' + (cls||'') + '">' + (show && val ? val : '') + '</td>';
    }

    return '<tr' + trClass + '>' +
      cel(true,      r.NOME_RAC || '---', 'mono inv-rac') +
      cel(showSrv,   r.NOME_SERVIDOR,    'mono inv-srv') +
      cel(showSrv,   r.IP,               'mono') +
      cel(showSrv,   r.SITE,             '') +
      cel(showSrv,   r.SOFTWARE_SO,      '') +
      cel(showInst,  r.NOME_INSTANCIA,   'mono') +
      cel(showBanco, r.NOME_BANCO,       'mono inv-banco') +
      cel(showBanco, r.DBID,             'mono') +
      cel(showBanco, r.CHARACTERSET_DB,  'mono') +
      cel(showBanco, r.STORAGE,          '') +
      cel(showBanco, r.LOG_MODE,         '') +
      cel(showBanco, r.SOFTWARE_DB,      '') +
      cel(showBanco, r.AMBIENTE,         '') +
      cel(showBanco, r.EMPRESA,          '') +
      cel(showPdb,   r.NOME_PDB,         'mono') +
      cel(showPdb,   r.CHARACTERSET_PDB, 'mono') +
      '</tr>';
  }).join('');

  var tbody = document.getElementById('inv-tbody');
  if (tbody) tbody.innerHTML = trs;
}

// ── exportação do inventário ───────────────────────────────────
function _invExportCols() {
  return [
    { label: 'RAC',          key: 'NOME_RAC' },
    { label: 'Servidor',     key: 'NOME_SERVIDOR' },
    { label: 'IP',           key: 'IP' },
    { label: 'Site',         key: 'SITE' },
    { label: 'Software SO',  key: 'SOFTWARE_SO' },
    { label: 'Instância',    key: 'NOME_INSTANCIA' },
    { label: 'Banco',        key: 'NOME_BANCO' },
    { label: 'DBID',         key: 'DBID' },
    { label: 'Charset DB',   key: 'CHARACTERSET_DB' },
    { label: 'Storage',      key: 'STORAGE' },
    { label: 'Log Mode',     key: 'LOG_MODE' },
    { label: 'Software DB',  key: 'SOFTWARE_DB' },
    { label: 'Ambiente',     key: 'AMBIENTE' },
    { label: 'Empresa',      key: 'EMPRESA' },
    { label: 'PDB',          key: 'NOME_PDB' },
    { label: 'Charset PDB',  key: 'CHARACTERSET_PDB' }
  ];
}

function _invExportCSV() {
  if (!_invFilteredRows.length) { toast('Nenhum registro para exportar.', 'error'); return; }
  var cols  = _invExportCols();
  var lines = [cols.map(function(c){ return c.label; }).join(';')];
  _invFilteredRows.forEach(function(r) {
    lines.push(cols.map(function(c) {
      var val = r[c.key] == null ? '' : String(r[c.key]);
      if (val.includes(';') || val.includes('"') || val.includes('\n'))
        val = '"' + val.replace(/"/g, '""') + '"';
      return val;
    }).join(';'));
  });
  var blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'inventario_' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

function _invExportXLSX() {
  if (!_invFilteredRows.length) { toast('Nenhum registro para exportar.', 'error'); return; }
  if (typeof XLSX === 'undefined') {
    var s = document.createElement('script');
    s.src = '/js/vendor/xlsx.full.min.js';
    s.onload = _invExportXLSX;
    s.onerror = function(){ toast('Falha ao carregar a biblioteca XLSX.', 'error'); };
    document.head.appendChild(s);
    return;
  }
  var cols = _invExportCols();
  var data = [cols.map(function(c){ return c.label; })];
  _invFilteredRows.forEach(function(r) {
    data.push(cols.map(function(c){ return r[c.key] == null ? '' : r[c.key]; }));
  });
  var ws = XLSX.utils.aoa_to_sheet(data);
  var wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Inventário');
  XLSX.writeFile(wb, 'inventario_' + new Date().toISOString().slice(0, 10) + '.xlsx');
}

function _invExportPDF() {
  if (!_invFilteredRows.length) { toast('Nenhum registro para exportar.', 'error'); return; }
  if (typeof window.jspdf === 'undefined') {
    var s = document.createElement('script');
    s.src = '/js/vendor/jspdf.umd.min.js';
    s.onload = function() {
      var s2 = document.createElement('script');
      s2.src = '/js/vendor/jspdf.plugin.autotable.min.js';
      s2.onload = _invExportPDF;
      s2.onerror = function(){ toast('Falha ao carregar a biblioteca PDF (autotable).', 'error'); };
      document.head.appendChild(s2);
    };
    s.onerror = function(){ toast('Falha ao carregar a biblioteca PDF (jsPDF).', 'error'); };
    document.head.appendChild(s);
    return;
  }
  var cols = _invExportCols().filter(function(c) {
    return c.key !== 'NOME_PDB' && c.key !== 'CHARACTERSET_PDB';
  });
  var { jsPDF } = window.jspdf;
  var doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  doc.setFontSize(11);
  doc.text('Inventário Oracle — ' + new Date().toLocaleDateString('pt-BR'), 14, 14);
  doc.autoTable({
    head: [cols.map(function(c){ return c.label; })],
    body: _invFilteredRows.map(function(r) {
      return cols.map(function(c){ return r[c.key] == null ? '' : String(r[c.key]); });
    }),
    startY: 20,
    styles: { fontSize: 7, cellPadding: 1 },
    headStyles: { fillColor: [0, 137, 123] },
    columnStyles: {
      0:  { cellWidth: 14 },
      2:  { cellWidth: 22 },
      3:  { cellWidth:  8 },
      4:  { cellWidth: 25 },
      7:  { cellWidth: 20 },
      8:  { cellWidth: 22 },
      9:  { cellWidth: 20 },
      10: { cellWidth: 22 },
      11: { cellWidth: 33 },
      12: { cellWidth: 15 },
      13: { cellWidth: 13 }
    }
  });
  doc.save('inventario_' + new Date().toISOString().slice(0, 10) + '.pdf');
}

// ══════════════════════════════════════════════════════════════
// OPERAÇÃO (nível 1 — start/stop, tablespaces, avaliação de espaço)
// Fonte de dados: /monitoracao/lista (mesmos campos da Monitoração).
// Filtro por coluna embutido no thead, no estilo da tela de Inventário.
// ══════════════════════════════════════════════════════════════
var _opAllRows      = [];
var _opFilteredRows = [];
var _opInstancia    = null;

function _opCols() {
  return [
    { key:'NOME_BANCO',     label:'Banco',          w:'120px' },
    { key:'DB_UNIQUE_NAME', label:'DB Unique Name', w:'130px' },
    { key:'EMPRESA',        label:'Empresa',        w:'90px',  sel:'empresa'  },
    { key:'AMBIENTE',       label:'Ambiente',       w:'90px',  sel:'ambiente' },
    { key:'NOME_INSTANCIA', label:'Instância',      w:'110px' },
    { key:'NOME_SERVIDOR',  label:'Servidor',       w:'120px' },
    { key:'IP',             label:'IP',             w:'110px' },
    { key:'SOFTWARE_DB',    label:'Software DB',    w:'200px' }
  ];
}

async function operacao() {
  const page = document.getElementById('page');
  page.innerHTML = `<div class="card">
    <div class="table-header">
      <h2>Operação</h2>
      <div style="display:flex;gap:8px;align-items:center">
        <span id="op-count" style="font-size:12px;color:var(--text3)"></span>
      </div>
    </div>
    <div id="op-table">${loadingHtml(8)}</div>
  </div>`;

  try {
    const rows = await api('/monitoracao/lista');
    _opRender(rows);
  } catch(e) {
    document.getElementById('op-table').innerHTML =
      '<div class="empty-state"><p>' + e.message + '</p></div>';
  }
}

function _opRender(rows) {
  _opAllRows = rows;
  const tbl = document.getElementById('op-table');
  if (!rows.length) {
    tbl.innerHTML = '<div class="empty-state"><div class="empty-icon">◎</div><p>Nenhum registro encontrado.</p></div>';
    return;
  }
  const cols = _opCols();

  // filtros embutidos no thead — empresa/ambiente como select; demais como texto
  const filterRow = cols.map(function(col) {
    var inp;
    if (col.sel === 'empresa') {
      inp = '<select class="op-ff" data-col="' + col.key + '"><option value=""></option>' +
            lists.empresa.map(function(e){ return '<option value="' + e + '">' + e + '</option>'; }).join('') +
            '</select>';
    } else if (col.sel === 'ambiente') {
      inp = '<select class="op-ff" data-col="' + col.key + '"><option value=""></option>' +
            lists.ambiente.map(function(a){ return '<option value="' + a.nome + '">' + a.nome + '</option>'; }).join('') +
            '</select>';
    } else {
      inp = '<input class="op-ff" data-col="' + col.key + '" autocomplete="off">';
    }
    return '<th><div class="inv-filter-cell"><span class="inv-filter-label">' + col.label + '</span>' + inp + '</div></th>';
  }).join('') + '<th>Ações</th>';

  tbl.innerHTML =
    '<div class="table-wrap"><table>' +
    '<thead><tr>' + filterRow + '</tr></thead>' +
    '<tbody id="op-tbody"></tbody></table></div>';

  tbl.querySelectorAll('.op-ff').forEach(function(el) {
    el.addEventListener('input',  _opApplyFilter);
    el.addEventListener('change', _opApplyFilter);
  });

  _opApplyFilter();
}

function _opApplyFilter() {
  var filters = [];
  document.querySelectorAll('.op-ff').forEach(function(el) {
    filters.push({ col: el.dataset.col, val: el.value.trim().toLowerCase(), isSelect: el.tagName === 'SELECT' });
  });

  var filtered = _opAllRows.filter(function(r) {
    return filters.every(function(f) {
      if (!f.val) return true;
      var cellVal = ((r[f.col] || '') + '').toLowerCase();
      return f.isSelect ? cellVal === f.val : cellVal.includes(f.val);
    });
  });
  _opFilteredRows = filtered;

  var countEl = document.getElementById('op-count');
  if (countEl) countEl.textContent = filtered.length + ' / ' + _opAllRows.length + ' registro(s)';

  var cols = _opCols();
  var trs = filtered.map(function(r) {
    var tds = cols.map(function(c) {
      var val = r[c.key];
      if (c.key === 'AMBIENTE') return '<td>' + chipAmb(val) + '</td>';
      var mono = (c.key === 'DB_UNIQUE_NAME' || c.key === 'NOME_INSTANCIA' || c.key === 'IP') ? ' class="mono"' : '';
      return '<td' + mono + '>' + (val == null || val === '' ? '—' : val) + '</td>';
    }).join('');
    return '<tr>' + tds + _opAcoes(r) + '</tr>';
  }).join('');

  var tbody = document.getElementById('op-tbody');
  if (tbody) tbody.innerHTML = trs;
}

// ponto de entrada para as operações de nível 1 (start/stop, tablespaces, espaço)
// por enquanto placeholder — as ações serão implementadas nas próximas etapas
function _opAcoes(r) {
  return '<td style="white-space:nowrap">' +
    '<button class="btn btn-ghost btn-sm" onclick="_opAbrir(' + r.COD_INSTANCIA + ')">⚙ Operações</button>' +
    '</td>';
}

function _opAbrir(codInstancia) {
  var r = _opAllRows.find(function(x){ return Number(x.COD_INSTANCIA) === Number(codInstancia); });
  if (!r) return;
  _opInstancia = r;

  function info(label, val) {
    return '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<span style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--text3)">' + label + '</span>' +
      '<span style="font-size:13px;color:var(--text)">' + (val || '—') + '</span></div>';
  }

  var page = document.getElementById('page');
  page.innerHTML =
    '<div class="card">' +
      '<div class="table-header">' +
        '<h2>Operações — ' + (r.NOME_INSTANCIA || '') + '</h2>' +
        '<button class="btn btn-ghost btn-sm" onclick="operacao()">← Voltar</button>' +
      '</div>' +
      '<div style="padding:20px 20px 24px">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:16px 20px;padding:2px 0 18px;border-bottom:1px solid var(--border)">' +
          info('Banco',          r.NOME_BANCO) +
          info('DB Unique Name', r.DB_UNIQUE_NAME) +
          info('Empresa',        r.EMPRESA) +
          info('Ambiente',       chipAmb(r.AMBIENTE)) +
          info('Instância',      r.NOME_INSTANCIA) +
          info('Servidor',       r.NOME_SERVIDOR) +
          info('IP',             r.IP) +
          info('Software DB',    r.SOFTWARE_DB) +
        '</div>' +
        '<div class="field-row" style="max-width:520px;margin-top:18px">' +
          '<div class="field"><label>Usuário Oracle</label>' +
            '<input id="op-user" value="SYSTEM" autocomplete="off"></div>' +
          '<div class="field"><label>Senha (fallback)</label>' +
            '<input id="op-pass" type="password" autocomplete="new-password" placeholder="usa a cadastrada se vazio"></div>' +
        '</div>' +
        '<button class="btn btn-primary" id="op-btn-aval" onclick="_opAvaliarEspaco()" style="margin-top:16px">📊 Avaliar TBS</button>' +

        // ── Disponibilidade (avaliar → start/stop; e Avaliar FS) — Canal B: SSH ──
        '<div style="margin-top:24px;padding-top:18px;border-top:1px solid var(--border)">' +
          '<h3 style="margin:0 0 4px;font-size:14px">Disponibilidade</h3>' +
          '<p style="margin:0 0 14px;font-size:12px;color:var(--text3)">Via SSH (autenticação por SO — <code>sqlplus / as sysdba</code>). <strong>Avaliar</strong> checa o estado da instância e oferece a ação cabível; <strong>Avaliar FS</strong> mostra a ocupação dos file systems dos softwares Oracle (banco e grid). Não usa a senha Oracle acima.</p>' +
          '<div class="field-row" style="max-width:520px">' +
            '<div class="field"><label>Usuário SSH</label>' +
              '<input id="op-ssh-user" value="oracle" autocomplete="off"></div>' +
            '<div class="field"><label>Senha SSH (fallback)</label>' +
              '<input id="op-ssh-pass" type="password" autocomplete="new-password" placeholder="usa a chave se vazio"></div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;margin-top:14px">' +
            '<button class="btn btn-primary btn-sm" onclick="_opAvaliarDisp()">🔍 Check Status</button>' +
            '<button class="btn btn-primary btn-sm" onclick="_opAvaliarFS()">🔍 Avaliar FS</button>' +
          '</div>' +
        '</div>' +

        // painel ÚNICO de resultado — toda avaliação (espaço/disponibilidade/FS)
        // renderiza aqui, substituindo a anterior: só o resultado da última ação fica visível.
        '<div id="op-result" style="margin-top:18px"></div>' +
      '</div>' +
    '</div>';
}

// ── Disponibilidade: avaliar → start/stop (Canal B) ───────────
// "Avaliar" chama STATUS (read-only) e renderiza banco/servidor/estado + o botão
// da ação cabível (Ativa → Parar; Inativa → Iniciar).
async function _opAvaliarDisp() {
  if (!_opInstancia) return;
  var out = document.getElementById('op-result');
  if (out) out.innerHTML = _opSpinner('Avaliando disponibilidade…');
  _opScrollResult();
  try {
    var data = await api('/operacao/power/' + _opInstancia.COD_INSTANCIA, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acao: 'STATUS', ssh_user: v('op-ssh-user'), ssh_senha: v('op-ssh-pass') })
    });
    _opRenderDisp(data);
  } catch(e) {
    if (out) out.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + e.message + '</p></div>';
    toast(e.message, 'error');
  }
}

function _opRenderDisp(data) {
  var out = document.getElementById('op-result');
  if (!out) return;
  var ativo = !!data.ativo;
  var chip = '<span class="chip ' + (ativo ? 'chip-y' : 'chip-n') + '">' + (ativo ? 'ATIVA' : 'INATIVA') + '</span>' +
             (ativo && data.status ? ' <span style="font-size:11px;color:var(--text3)">(' + data.status + ')</span>' : '');
  // botão ÚNICO conforme o estado avaliado
  var acaoBtn = ativo
    ? '<button class="btn btn-danger btn-sm" onclick="_opStop()">⏹ Parar (SHUTDOWN IMMEDIATE)</button>'
    : '<button class="btn btn-primary btn-sm" onclick="_opStart()">▶ Iniciar (STARTUP)</button>';

  function campo(label, val) {
    return '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<span style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--text3)">' + label + '</span>' +
      '<span style="font-size:13px;color:var(--text)">' + (val || '—') + '</span></div>';
  }

  // saída bruta do sqlplus (útil p/ diagnóstico — ex.: "Connected to an idle instance",
  // ORA-01034, ORA-01031). Mostrada num <details> recolhível.
  var detalhe = data.saida ? (
    '<details style="margin-top:14px">' +
      '<summary style="cursor:pointer;font-size:12px;color:var(--text3)">Detalhes técnicos (saída do sqlplus)</summary>' +
      '<pre style="margin-top:8px;padding:12px;background:var(--bg2);border:1px solid var(--border);border-radius:6px;font-size:11px;white-space:pre-wrap;color:var(--text3);overflow:auto;max-height:240px">' + _opEsc(data.saida) + '</pre>' +
    '</details>') : '';

  out.innerHTML =
    '<div class="card" style="padding:16px">' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:14px 20px">' +
        campo('Banco',     _opInstancia.NOME_BANCO) +
        campo('Servidor',  _opInstancia.NOME_SERVIDOR || _opInstancia.IP) +
        campo('Instância', _opInstancia.NOME_INSTANCIA) +
        campo('Estado',    chip) +
      '</div>' +
      '<div style="margin-top:16px">' + acaoBtn + '</div>' +
      detalhe +
    '</div>';
}

// escape mínimo de HTML para a saída bruta do sqlplus (evita quebrar o markup)
function _opEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function _opStart() {
  if (!_opInstancia) return;
  _opConfirmar('Iniciar (STARTUP) a instância <strong>' + _opInstancia.NOME_INSTANCIA + '</strong>?',
    'Servidor ' + (_opInstancia.NOME_SERVIDOR || _opInstancia.IP || '—') + ' · via SSH como ' + (v('op-ssh-user') || 'oracle'),
    function(){ _opPowerExec('START'); });
}

function _opStop() {
  if (!_opInstancia) return;
  // SHUTDOWN é destrutivo → confirmação por digitação do nome da instância
  _opConfirmarDigitar(_opInstancia.NOME_INSTANCIA,
    '⚠ Parar (SHUTDOWN IMMEDIATE) a instância <strong>' + _opInstancia.NOME_INSTANCIA + '</strong>?<br>' +
    'Transações ativas serão desfeitas e as sessões desconectadas.',
    'Servidor ' + (_opInstancia.NOME_SERVIDOR || _opInstancia.IP || '—') + ' · via SSH como ' + (v('op-ssh-user') || 'oracle'),
    function(){ _opPowerExec('STOP'); });
}

async function _opPowerExec(acao) {
  if (!_opInstancia) return;
  var out = document.getElementById('op-result');
  var rotulo = (acao === 'START') ? 'STARTUP' : 'SHUTDOWN IMMEDIATE';
  if (out) out.innerHTML = _opSpinner('Executando ' + rotulo + '… isso pode levar alguns minutos.');
  _opScrollResult();
  try {
    var body = { acao: acao, ssh_user: v('op-ssh-user'), ssh_senha: v('op-ssh-pass') };
    if (acao === 'STOP') body.confirmacao = _opInstancia.NOME_INSTANCIA;   // exigido pelo backend
    var data = await api('/operacao/power/' + _opInstancia.COD_INSTANCIA, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    toast((acao === 'START' ? 'Instância iniciada' : 'Instância parada') + (data.status ? (' — ' + data.status) : ''), 'success');
    await _opAvaliarDisp();   // reavalia → atualiza estado e "vira" o botão para a ação oposta
  } catch(e) {
    if (out) out.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + e.message + '</p></div>';
    toast(e.message, 'error');
  }
}

function _opSpinner(txt) {
  return '<div style="padding:24px;text-align:center"><div class="spinner" style="margin:auto"></div>' +
    '<p style="margin-top:10px;color:var(--text3);font-size:12px">' + txt + '</p></div>';
}

// leva a tela ao painel de resultado (fica no rodapé do modal) ao iniciar uma avaliação
function _opScrollResult() {
  var el = document.getElementById('op-result');
  if (el) { try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch(e) {} }
}

// ── Continuidade: file systems dos softwares Oracle (Canal B: SSH + df) ────────
// KB → GB (df coleta em KB); mesma apresentação da avaliação de tablespaces.
function _opFsGb(kb) { return (kb == null) ? '—' : (Number(kb) / 1024 / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

async function _opAvaliarFS() {
  if (!_opInstancia) return;
  var out = document.getElementById('op-result');
  if (out) out.innerHTML = _opSpinner('Coletando file systems via SSH…');
  _opScrollResult();
  try {
    var data = await api('/operacao/fs/' + _opInstancia.COD_INSTANCIA, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ssh_user: v('op-ssh-user'), ssh_senha: v('op-ssh-pass') })
    });
    _opRenderFS(data);
  } catch(e) {
    if (out) out.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + e.message + '</p></div>';
    toast(e.message, 'error');
  }
}

function _opRenderFS(data) {
  var out = document.getElementById('op-result');
  if (!out) return;
  var rows = (data && data.filesystems) || [];
  if (!rows.length) {
    var msg = (data && data.erro === 'oratab_nao_encontrado')
      ? 'oratab não encontrado no servidor.'
      : 'Nenhum file system de software Oracle encontrado (oratab sem homes válidos).';
    out.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + msg + '</p></div>';
    return;
  }
  var trs = rows.map(function(f) {
    var pct = Number(f.pct) || 0;
    var cor = pct >= 90 ? 'var(--danger)' : pct >= 75 ? 'var(--warn)' : 'var(--success)';
    var homes = (f.homes || []).map(_opEsc).join('<br>');
    var tipoChip = '<span class="chip ' + (f.tipo && f.tipo.indexOf('GRID') >= 0 ? 'chip-hml' : 'chip-default') + '">' + (f.tipo || '—') + '</span>';
    return '<tr>' +
      '<td class="mono">' + _opEsc(f.mount || f.fs || '—') + '</td>' +
      '<td style="text-align:center">' + tipoChip + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFsGb(f.total_kb) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFsGb(f.used_kb) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFsGb(f.avail_kb) + '</td>' +
      '<td style="min-width:130px"><div style="background:var(--border);border-radius:4px;height:15px;position:relative">' +
        '<div style="width:' + Math.min(pct, 100) + '%;background:' + cor + ';height:100%;border-radius:4px"></div>' +
        '<span style="position:absolute;inset:0;text-align:center;font-size:10px;line-height:15px;color:var(--text);font-weight:600">' + pct + '%</span>' +
      '</div></td>' +
      '<td class="mono" style="font-size:11px;color:var(--text3)">' + (homes || '—') + '</td>' +
    '</tr>';
  }).join('');
  out.innerHTML =
    '<div style="font-size:12px;color:var(--text3);margin-bottom:8px">Servidor ' + _opEsc(data.servidor || _opInstancia.NOME_SERVIDOR || '') + (data.os ? (' · ' + _opEsc(data.os)) : '') + '</div>' +
    '<div class="table-wrap" style="max-height:360px"><table><thead><tr>' +
      '<th>File System</th>' +
      '<th style="text-align:center">Tipo</th>' +
      '<th style="text-align:right">Total (GB)</th>' +
      '<th style="text-align:right">Usado (GB)</th>' +
      '<th style="text-align:right">Livre (GB)</th>' +
      '<th>% Uso</th>' +
      '<th>Oracle Home(s)</th>' +
    '</tr></thead><tbody>' + trs + '</tbody></table></div>';
}

// confirmação por DIGITAÇÃO do nome (operações destrutivas: stop de banco).
// Reusa o overlay de confirmação; o botão só habilita quando o texto casa.
function _opConfirmarDigitar(nome, msgHtml, detalhe, fn) {
  var titulo = document.getElementById('confirm-title');
  if (titulo) titulo.textContent = 'Confirmar Ação';   // não é exclusão — closeConfirm() restaura o padrão
  document.getElementById('confirm-msg').innerHTML = msgHtml;
  var det = document.getElementById('confirm-details');
  det.style.display = '';
  det.innerHTML = (detalhe ? '<div style="font-size:12px;color:var(--text3);margin-bottom:10px">' + detalhe + '</div>' : '') +
    '<label style="font-size:12px;color:var(--text3)">Digite <strong>' + nome + '</strong> para confirmar:</label>' +
    '<input id="op-confirm-nome" autocomplete="off" style="margin-top:6px" placeholder="' + nome + '">';
  var ok  = document.getElementById('confirm-ok');
  var inp = document.getElementById('op-confirm-nome');
  ok.textContent = 'Parar banco';
  ok.disabled = true; ok.style.opacity = '.5';
  function casa() { return inp.value.trim().toUpperCase() === String(nome).toUpperCase(); }
  inp.addEventListener('input', function() { ok.disabled = !casa(); ok.style.opacity = casa() ? '' : '.5'; });
  ok.onclick = function() { if (casa()) { closeConfirm(); fn(); } };
  document.getElementById('confirm-overlay').classList.add('open');
  setTimeout(function(){ inp.focus(); }, 50);
}

async function _opAvaliarEspaco() {
  if (!_opInstancia) return;
  var res = document.getElementById('op-result');
  var btn = document.getElementById('op-btn-aval');
  if (res) res.innerHTML = '<div style="padding:24px;text-align:center"><div class="spinner" style="margin:auto"></div>' +
    '<p style="margin-top:10px;color:var(--text3);font-size:12px">Conectando e avaliando…</p></div>';
  _opScrollResult();
  if (btn) { btn.disabled = true; btn.style.opacity = '.6'; }
  try {
    var data = await api('/operacao/espaco/' + _opInstancia.COD_INSTANCIA, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: v('op-user'), senha: v('op-pass') })
    });
    _opRenderEspaco(data);
  } catch(e) {
    if (res) res.innerHTML = '<div class="empty-state" style="padding:24px"><p>' + e.message + '</p></div>';
  } finally {
    if (btn) { btn.disabled = false; btn.style.opacity = ''; }
  }
}

function _opMb(v) { return (v == null) ? '—' : Number(v).toLocaleString('pt-BR'); }
// avaliação de espaço em GB (o SQL coleta em MB; converte só na exibição, 2 casas)
function _opGb(v) { return (v == null) ? '—' : (Number(v) / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
// formata um valor JÁ em GB (crescimento AWR), 2 casas — sem dividir por 1024
function _opFmtGb(v) { return (v == null) ? '—' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

// seção "Média da Variação de Ocupação" (crescimento diário via AWR).
// Título dinâmico com os dias de retenção do AWR (data.retencao_dias). Resiliente:
// mostra aviso amigável se o AWR estiver indisponível ou sem dados.
function _opCrescimentoHtml(data) {
  var dias = (data && data.retencao_dias != null) ? data.retencao_dias : '—';
  var head = '<h3 style="margin:22px 0 8px;font-size:14px">Média da Variação de Ocupação — Dados dos Últimos ' + dias + ' Dias</h3>';
  if (data && data.crescimento_erro) {
    return head + '<div class="empty-state" style="padding:16px"><p style="font-size:12px;color:var(--text3)">Crescimento AWR indisponível: ' + data.crescimento_erro + '</p></div>';
  }
  var rows = (data && data.crescimento) || [];
  if (!rows.length) {
    return head + '<div class="empty-state" style="padding:16px"><p style="font-size:12px;color:var(--text3)">Sem dados de crescimento no AWR para o período (snapshots insuficientes).</p></div>';
  }
  var trs = rows.map(function (c) {
    var pct = Number(c.PCTUSED) || 0;
    var cor = pct >= 90 ? 'var(--danger)' : pct >= 75 ? 'var(--warn)' : 'var(--success)';
    return '<tr>' +
      '<td class="mono">' + (c.TBS || '—') + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFmtGb(c.INITALLOC) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFmtGb(c.INITUSED) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFmtGb(c.CURRALLOC) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFmtGb(c.CURRUSED) + '</td>' +
      '<td class="mono" style="text-align:right;color:' + cor + ';font-weight:600">' + _opFmtGb(c.PCTUSED) + '%</td>' +
      '<td class="mono" style="text-align:right">' + _opFmtGb(c.ALLOC_GBPD) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opFmtGb(c.USED_GBPD) + '</td>' +
    '</tr>';
  }).join('');
  return head +
    '<div class="table-wrap" style="max-height:320px"><table><thead><tr>' +
      '<th>Tablespace</th>' +
      '<th style="text-align:right">Aloc. Inicial (GB)</th>' +
      '<th style="text-align:right">Usado Inicial (GB)</th>' +
      '<th style="text-align:right">Aloc. Atual (GB)</th>' +
      '<th style="text-align:right">Usado Atual (GB)</th>' +
      '<th style="text-align:right">% Uso</th>' +
      '<th style="text-align:right" title="crescimento médio de alocação por dia">Aloc/dia (GB)</th>' +
      '<th style="text-align:right" title="crescimento médio de uso por dia">Usado/dia (GB)</th>' +
    '</tr></thead><tbody>' + trs + '</tbody></table></div>';
}

function _opRenderEspaco(data) {
  var res = document.getElementById('op-result');
  if (!res) return;
  var rows = (data && data.tablespaces) || [];
  if (!rows.length) {
    res.innerHTML = '<div class="empty-state" style="padding:20px"><p>Nenhuma tablespace retornada.</p></div>'
      + _opCrescimentoHtml(data);
    return;
  }
  var trs = rows.map(function(t) {
    var pct = Number(t.PCT_USADO) || 0;
    var pctFmt = Math.round(pct * 10) / 10;   // 1 casa decimal, sem ruído de float
    var cor = pct >= 90 ? 'var(--danger)' : pct >= 75 ? 'var(--warn)' : 'var(--success)';
    var tbs = (t.TABLESPACE_NAME || '').replace(/'/g, '');
    return '<tr>' +
      '<td class="mono">' + (t.TABLESPACE_NAME || '—') + '</td>' +
      '<td class="mono" style="text-align:right">' + _opGb(t.TOTAL_MB) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opGb(t.USADO_MB) + '</td>' +
      '<td class="mono" style="text-align:right">' + _opGb(t.LIVRE_MB) + '</td>' +
      '<td style="min-width:130px"><div style="background:var(--border);border-radius:4px;height:15px;position:relative">' +
        '<div style="width:' + Math.min(pct, 100) + '%;background:' + cor + ';height:100%;border-radius:4px"></div>' +
        '<span style="position:absolute;inset:0;text-align:center;font-size:10px;line-height:15px;color:var(--text);font-weight:600">' + pctFmt + '%</span>' +
      '</div></td>' +
      '<td style="text-align:center">' + (t.AUTOEXTENSIVEL === 'YES' ? 'Sim' : 'Não') + '</td>' +
      '<td style="text-align:center"><button class="btn btn-ghost btn-sm" onclick="_opTbsPainel(\'' + tbs + '\')">⚙ Ajustar</button></td>' +
    '</tr>';
  }).join('');
  res.innerHTML =
    '<div class="table-wrap" style="max-height:360px">' +
    '<table><thead><tr>' +
      '<th>Tablespace</th>' +
      '<th style="text-align:right">Total (GB)</th>' +
      '<th style="text-align:right">Usado (GB)</th>' +
      '<th style="text-align:right">Livre (GB)</th>' +
      '<th>% Uso</th>' +
      '<th style="text-align:center">Autoext.</th>' +
      '<th style="text-align:center">Ações</th>' +
    '</tr></thead><tbody>' + trs + '</tbody></table></div>' +
    _opCrescimentoHtml(data) +
    '<div id="op-tbs-panel" style="margin-top:16px"></div>';
}

// ── ajuste de tablespace (resize / autoextend / add datafile) ──
async function _opTbsPainel(tbs) {
  var panel = document.getElementById('op-tbs-panel');
  if (!panel || !_opInstancia) return;
  panel.innerHTML = '<div style="padding:16px;text-align:center"><div class="spinner" style="margin:auto"></div></div>';
  try {
    var data = await api('/operacao/datafiles/' + _opInstancia.COD_INSTANCIA, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: v('op-user'), senha: v('op-pass'), tablespace: tbs })
    });
    _opRenderTbsPanel(tbs, data.datafiles || []);
  } catch(e) {
    panel.innerHTML = '<div class="empty-state" style="padding:16px"><p>' + e.message + '</p></div>';
  }
}

function _opRenderTbsPanel(tbs, dfs) {
  var panel = document.getElementById('op-tbs-panel');
  if (!panel) return;
  var num = 'style="width:80px;font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:6px"';

  var linhas = dfs.map(function(d) {
    var fid = d.FILE_ID;
    return '<tr>' +
      '<td class="mono" style="font-size:11px">' + (d.FILE_NAME || '') + '</td>' +
      '<td class="mono" style="text-align:right">' + _opMb(d.MB) + '</td>' +
      '<td style="text-align:center">' + (d.AUTOEXTENSIBLE === 'YES' ? 'Sim' : 'Não') + '</td>' +
      '<td class="mono" style="text-align:right">' + (d.AUTOEXTENSIBLE === 'YES' ? _opMb(d.MAX_MB) : '—') + '</td>' +
      '<td style="white-space:nowrap">' +
        '<input id="op-rs-' + fid + '" type="number" placeholder="MB" ' + num + '> ' +
        '<button class="btn btn-ghost btn-sm" onclick="_opResize(' + fid + ',\'' + tbs + '\')">Redimensionar</button>' +
      '</td>' +
      '<td style="white-space:nowrap">' +
        '<select id="op-ae-' + fid + '" style="font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:6px">' +
          '<option value="ON">Ligar</option><option value="OFF">Desligar</option></select> ' +
        'next <input id="op-aen-' + fid + '" type="number" placeholder="MB" ' + num + '> ' +
        'max <input id="op-aem-' + fid + '" type="number" placeholder="∞" ' + num + '> ' +
        '<button class="btn btn-ghost btn-sm" onclick="_opAutoext(' + fid + ',\'' + tbs + '\')">Aplicar</button>' +
      '</td>' +
    '</tr>';
  }).join('');

  panel.innerHTML =
    '<div class="card">' +
      '<div class="table-header"><h2 style="font-size:14px">Datafiles — ' + tbs + '</h2>' +
        '<button class="btn btn-ghost btn-sm" onclick="document.getElementById(\'op-tbs-panel\').innerHTML=\'\'">✕ Fechar</button>' +
      '</div>' +
      '<div class="table-wrap" style="max-height:300px"><table><thead><tr>' +
        '<th>Datafile</th><th style="text-align:right">Tam (MB)</th><th style="text-align:center">Autoext.</th>' +
        '<th style="text-align:right">Max (MB)</th><th>Redimensionar</th><th>Autoextend</th>' +
      '</tr></thead><tbody>' + linhas + '</tbody></table></div>' +
      '<div style="padding:14px 20px;border-top:1px solid var(--border);display:flex;flex-wrap:wrap;align-items:center;gap:8px">' +
        '<strong style="font-size:12px">Adicionar datafile:</strong> ' +
        'tam <input id="op-add-size" type="number" placeholder="MB" ' + num + '> ' +
        '<label style="font-size:12px;display:flex;align-items:center;gap:4px"><input type="checkbox" id="op-add-ae"> autoextend</label> ' +
        'next <input id="op-add-next" type="number" placeholder="MB" ' + num + '> ' +
        'max <input id="op-add-max" type="number" placeholder="∞" ' + num + '> ' +
        '<button class="btn btn-primary btn-sm" onclick="_opAddDatafile(\'' + tbs + '\')">Adicionar</button>' +
      '</div>' +
    '</div>';
}

function _opResize(fileId, tbs) {
  var n = Number((document.getElementById('op-rs-' + fileId) || {}).value);
  if (!Number.isInteger(n) || n <= 0) { toast('Informe um tamanho válido (MB).', 'error'); return; }
  _opConfirmar('Redimensionar datafile #' + fileId + ' para <strong>' + n + ' MB</strong>?',
    'Instância ' + _opInstancia.NOME_INSTANCIA + ' · Tablespace ' + tbs,
    function(){ _opExecTbs({ acao: 'RESIZE', file_id: fileId, tamanho_mb: n }, tbs); });
}

function _opAutoext(fileId, tbs) {
  var on = (document.getElementById('op-ae-' + fileId) || {}).value === 'ON';
  var body = { acao: 'AUTOEXTEND', file_id: fileId, autoextend: on };
  var desc;
  if (on) {
    var next = Number((document.getElementById('op-aen-' + fileId) || {}).value);
    if (!Number.isInteger(next) || next <= 0) { toast('Informe o incremento (Next MB).', 'error'); return; }
    body.next_mb = next;
    var maxv = (document.getElementById('op-aem-' + fileId) || {}).value;
    if (maxv !== '' && maxv != null) {
      var m = Number(maxv);
      if (!Number.isInteger(m) || m <= 0) { toast('Max inválido.', 'error'); return; }
      body.maxsize_mb = m;
    }
    desc = 'Ligar autoextend (next ' + next + 'M, max ' + (body.maxsize_mb ? body.maxsize_mb + 'M' : 'ilimitado') + ')';
  } else {
    desc = 'Desligar autoextend';
  }
  _opConfirmar(desc + ' no datafile #' + fileId + '?',
    'Instância ' + _opInstancia.NOME_INSTANCIA + ' · Tablespace ' + tbs,
    function(){ _opExecTbs(body, tbs); });
}

function _opAddDatafile(tbs) {
  var size = Number((document.getElementById('op-add-size') || {}).value);
  if (!Number.isInteger(size) || size <= 0) { toast('Informe o tamanho (MB).', 'error'); return; }
  var body = { acao: 'ADD_DATAFILE', tablespace: tbs, tamanho_mb: size };
  var desc = 'Adicionar datafile de <strong>' + size + ' MB</strong> à tablespace ' + tbs;
  if ((document.getElementById('op-add-ae') || {}).checked) {
    var next = Number((document.getElementById('op-add-next') || {}).value);
    if (!Number.isInteger(next) || next <= 0) { toast('Informe o incremento (Next MB).', 'error'); return; }
    body.autoextend = true; body.next_mb = next;
    var maxv = (document.getElementById('op-add-max') || {}).value;
    if (maxv !== '' && maxv != null) {
      var m = Number(maxv);
      if (!Number.isInteger(m) || m <= 0) { toast('Max inválido.', 'error'); return; }
      body.maxsize_mb = m;
    }
    desc += ' (autoextend next ' + next + 'M, max ' + (body.maxsize_mb ? body.maxsize_mb + 'M' : 'ilimitado') + ')';
  }
  _opConfirmar(desc + '?', 'Instância ' + _opInstancia.NOME_INSTANCIA,
    function(){ _opExecTbs(body, tbs); });
}

async function _opExecTbs(body, tbs) {
  body.usuario = v('op-user');
  body.senha   = v('op-pass');
  try {
    var data = await api('/operacao/tablespace/' + _opInstancia.COD_INSTANCIA, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    toast('Executado: ' + (data.ddl || 'OK'), 'success');
    await _opAvaliarEspaco();   // atualiza a tabela de espaço (recria o painel vazio)
    _opTbsPainel(tbs);          // reabre o painel da tablespace ajustada
  } catch(e) { toast(e.message, 'error'); }
}

// confirmação para operações de escrita (reusa o overlay de confirmação)
function _opConfirmar(msgHtml, detalhe, fn) {
  document.getElementById('confirm-msg').innerHTML = msgHtml;
  var det = document.getElementById('confirm-details');
  det.innerHTML = detalhe ? '<div style="font-size:12px;color:var(--text3)">' + detalhe + '</div>' : '';
  det.style.display = detalhe ? '' : 'none';
  var ok = document.getElementById('confirm-ok');
  ok.textContent = 'Executar';
  ok.onclick = function(){ closeConfirm(); fn(); };
  document.getElementById('confirm-overlay').classList.add('open');
}

// ── exportação genérica (pageShell + bindTableFiltersF) ────────
function _pageExportCSV() {
  if (!_pageFilteredRows.length) { toast('Nenhum registro para exportar.', 'error'); return; }
  var cols  = _pageExportCols;
  var lines = [cols.map(function(c){ return c.label; }).join(';')];
  _pageFilteredRows.forEach(function(r) {
    lines.push(cols.map(function(c) {
      var val = r[c.key] == null ? '' : String(r[c.key]);
      if (val.includes(';') || val.includes('"') || val.includes('\n'))
        val = '"' + val.replace(/"/g, '""') + '"';
      return val;
    }).join(';'));
  });
  var blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = _pageExportTitle + '_' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

function _pageExportXLSX() {
  if (!_pageFilteredRows.length) { toast('Nenhum registro para exportar.', 'error'); return; }
  if (typeof XLSX === 'undefined') {
    var s = document.createElement('script');
    s.src = '/js/vendor/xlsx.full.min.js';
    s.onload = _pageExportXLSX;
    s.onerror = function(){ toast('Falha ao carregar a biblioteca XLSX.', 'error'); };
    document.head.appendChild(s);
    return;
  }
  var cols = _pageExportCols;
  var data = [cols.map(function(c){ return c.label; })];
  _pageFilteredRows.forEach(function(r) {
    data.push(cols.map(function(c){ return r[c.key] == null ? '' : r[c.key]; }));
  });
  var ws = XLSX.utils.aoa_to_sheet(data);
  var wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, _pageExportTitle);
  XLSX.writeFile(wb, _pageExportTitle + '_' + new Date().toISOString().slice(0, 10) + '.xlsx');
}

function _pageExportPDF() {
  if (!_pageFilteredRows.length) { toast('Nenhum registro para exportar.', 'error'); return; }
  if (typeof window.jspdf === 'undefined') {
    var s = document.createElement('script');
    s.src = '/js/vendor/jspdf.umd.min.js';
    s.onload = function() {
      var s2 = document.createElement('script');
      s2.src = '/js/vendor/jspdf.plugin.autotable.min.js';
      s2.onload = _pageExportPDF;
      s2.onerror = function(){ toast('Falha ao carregar a biblioteca PDF (autotable).', 'error'); };
      document.head.appendChild(s2);
    };
    s.onerror = function(){ toast('Falha ao carregar a biblioteca PDF (jsPDF).', 'error'); };
    document.head.appendChild(s);
    return;
  }
  var cols = _pageExportCols;
  var { jsPDF } = window.jspdf;
  var doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  doc.setFontSize(11);
  doc.text(_pageExportTitle.charAt(0).toUpperCase() + _pageExportTitle.slice(1) +
    ' — ' + new Date().toLocaleDateString('pt-BR'), 14, 14);
  doc.autoTable({
    head: [cols.map(function(c){ return c.label; })],
    body: _pageFilteredRows.map(function(r) {
      return cols.map(function(c){ return r[c.key] == null ? '' : String(r[c.key]); });
    }),
    startY: 20,
    styles: { fontSize: 8, cellPadding: 1.5 },
    headStyles: { fillColor: [0, 137, 123] }
  });
  doc.save(_pageExportTitle + '_' + new Date().toISOString().slice(0, 10) + '.pdf');
}

// ══════════════════════════════════════════════════════════════
// MONITORAÇÃO
// ══════════════════════════════════════════════════════════════

let _monTimer       = null;
let _monInterval    = 0;
let _monRows        = [];
let _monStatus      = {};   // cod_instancia -> {inst_status, open_mode, ts}
let _monChecando    = false;
let _monAbortCtrl   = null;
let _monLogEntradas = [];

function _monStop() {
  if (_monTimer) { clearInterval(_monTimer); _monTimer = null; }
  _monInterval = 0;
  if (_monAbortCtrl) { _monAbortCtrl.abort(); _monAbortCtrl = null; }
}

async function monitoracao() {
  _monStop();
  const page = document.getElementById('page');
  page.innerHTML = `
    <div class="card">
      <div class="table-header">
        <h2>Monitoração Oracle</h2>
        <div style="display:flex;align-items:center;gap:8px">
          <span class="row-counter" id="mon-counter"></span>
          <span id="mon-ultima" style="font-size:12px;color:var(--text3)"></span>
        </div>
      </div>
      <div class="filter-bar" style="gap:10px;flex-wrap:wrap;align-items:center">
        <input class="ff filter-input" id="mon-ff-texto" placeholder="Banco / Instância / Servidor" autocomplete="off" style="min-width:200px">
        <select class="ff filter-select" id="mon-ff-empresa"><option value="">Empresa</option>${listOpts(lists.empresa,'')}</select>
        <select class="ff filter-select" id="mon-ff-amb"><option value="">Ambiente</option>${listOpts(lists.ambiente.map(a=>a.nome),'')}</select>
        <label style="display:flex;align-items:center;gap:5px;font-size:13px;color:var(--text2);cursor:pointer;white-space:nowrap">
          <input type="checkbox" id="mon-ff-problema"> Somente com problema
        </label>
        <div style="margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <label style="font-size:12px;color:var(--text2)">Usuário</label>
          <input id="mon-db-user" value="SYSTEM" autocomplete="off" style="width:100px;font-size:13px;padding:4px 8px;border:1px solid var(--border);border-radius:6px">
          <input id="mon-db-pass" type="password" placeholder="Senha (fallback)" autocomplete="new-password" style="width:130px;font-size:13px;padding:4px 8px;border:1px solid var(--border);border-radius:6px">
          <select id="mon-intervalo" style="font-size:13px;padding:4px 8px;border:1px solid var(--border);border-radius:6px">
            <option value="0">Manual</option>
            <option value="60000">1 min</option>
            <option value="300000">5 min</option>
            <option value="600000">10 min</option>
            <option value="1800000">30 min</option>
          </select>
          <button class="btn btn-primary btn-sm" id="mon-btn-check"    onclick="_monChecar()">▶ Verificar Agora</button>
          <button class="btn btn-ghost   btn-sm" id="mon-btn-acomp"    onclick="_monToggleLog()">☰ Acompanhar</button>
          <button class="btn btn-danger  btn-sm" id="mon-btn-cancelar" onclick="_monCancelar()" style="display:none">✕ Cancelar</button>
        </div>
      </div>
      <div id="mon-progress" style="display:none;padding:6px 20px;border-top:1px solid var(--border);background:var(--surface2)">
        <div style="display:flex;align-items:center;gap:10px">
          <div class="spinner" style="flex-shrink:0"></div>
          <div style="flex:1;background:var(--border);border-radius:4px;height:4px">
            <div id="mon-progress-bar" style="background:var(--accent);height:100%;border-radius:4px;width:0%;transition:width .2s ease"></div>
          </div>
          <span id="mon-progress-text" style="font-size:12px;color:var(--text3);white-space:nowrap;min-width:80px;text-align:right">0 / 0</span>
        </div>
      </div>
      <div id="mon-log-panel" style="display:none;border-top:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 20px 4px">
          <span style="font-size:12px;font-weight:600;color:var(--text2)">Log de execução</span>
          <button class="btn btn-ghost btn-sm" onclick="_monLimparLog()">Limpar</button>
        </div>
        <div id="mon-log-body" style="font-family:var(--font-mono);font-size:11px;max-height:160px;overflow-y:auto;background:var(--surface2);margin:0 20px 8px;border-radius:6px;padding:8px 10px;line-height:1.7"></div>
      </div>
      <div id="mon-table">${loadingHtml(10)}</div>
    </div>`;

  document.getElementById('mon-ff-texto').addEventListener('input',   _monFiltrar);
  document.getElementById('mon-ff-empresa').addEventListener('change', _monFiltrar);
  document.getElementById('mon-ff-amb').addEventListener('change',    _monFiltrar);
  document.getElementById('mon-ff-problema').addEventListener('change', _monFiltrar);
  document.getElementById('mon-intervalo').addEventListener('change',  _monSetIntervalo);

  try {
    _monRows   = await api('/monitoracao/lista');
    _monStatus = {};
    _monRenderTabela();
  } catch(e) {
    document.getElementById('mon-table').innerHTML =
      '<div class="empty-state"><p>' + e.message + '</p></div>';
  }
}

function _monChipOM(v) {
  if (!v) return '<span class="chip chip-default">—</span>';
  var m = { 'READ WRITE': 'chip-y', 'READ ONLY': 'chip-tst', 'MOUNTED': 'chip-hml' };
  return '<span class="chip ' + (m[v] || 'chip-default') + '">' + v + '</span>';
}

function _monChipIS(v) {
  if (!v) return '<span class="chip chip-default">—</span>';
  var danger = { 'INACESSIVEL':1, 'CREDENCIAL_INVALIDA':1, 'SEM_LISTENER':1, 'TIMEOUT':1, 'TNS_INVALIDO':1, 'SEM_SENHA':1 };
  var warn   = { 'MOUNTED':1, 'STARTED':1 };
  var ok     = { 'OPEN':1 };
  var cls    = ok[v] ? 'chip-y' : warn[v] ? 'chip-hml' : danger[v] ? 'chip-prd' : 'chip-default';
  return '<span class="chip ' + cls + '">' + v + '</span>';
}

function _monRowStr(r) {
  var st = _monStatus[r.COD_INSTANCIA] || {};
  return '<td>' + (r.NOME_BANCO || '—') + '</td>' +
    '<td style="font-family:var(--font-mono);font-size:12px">' + (r.DB_UNIQUE_NAME || '—') + '</td>' +
    '<td>' + (r.EMPRESA || '—') + '</td>' +
    '<td>' + chipAmb(r.AMBIENTE) + '</td>' +
    '<td style="font-family:var(--font-mono);font-size:12px">' + (r.NOME_INSTANCIA || '—') + '</td>' +
    '<td>' + (r.NOME_SERVIDOR || '—') + '</td>' +
    '<td style="font-size:12px;color:var(--text3)">' + (r.IP || '—') + '</td>' +
    '<td style="font-size:12px">' + (r.SOFTWARE_DB || '—') + '</td>' +
    '<td id="mon-om-' + r.COD_INSTANCIA + '">' + _monChipOM(st.open_mode || '') + '</td>' +
    '<td id="mon-is-' + r.COD_INSTANCIA + '">' + _monChipIS(st.inst_status || '') + '</td>' +
    '<td id="mon-ts-' + r.COD_INSTANCIA + '" style="font-size:11px;color:var(--text3)">' + (st.ts || '—') + '</td>';
}

function _monFiltrarRows() {
  var texto      = ((document.getElementById('mon-ff-texto')    || {}).value || '').trim().toLowerCase();
  var empresa    = ((document.getElementById('mon-ff-empresa')  || {}).value || '').toLowerCase();
  var amb        = ((document.getElementById('mon-ff-amb')      || {}).value || '').toLowerCase();
  var soProblema = !!(document.getElementById('mon-ff-problema') || {}).checked;
  return _monRows.filter(function(r) {
    if (empresa && (r.EMPRESA || '').toLowerCase() !== empresa) return false;
    if (amb     && (r.AMBIENTE || '').toLowerCase() !== amb)    return false;
    if (soProblema) {
      var st = _monStatus[r.COD_INSTANCIA];
      if (!st || st.inst_status === 'OPEN') return false;
    }
    if (texto) {
      return (r.NOME_BANCO     || '').toLowerCase().includes(texto) ||
             (r.NOME_INSTANCIA || '').toLowerCase().includes(texto) ||
             (r.NOME_SERVIDOR  || '').toLowerCase().includes(texto) ||
             (r.DB_UNIQUE_NAME || '').toLowerCase().includes(texto);
    }
    return true;
  });
}

function _monRenderTabela() {
  var filtered = _monFiltrarRows();
  var counter  = document.getElementById('mon-counter');
  if (counter) counter.textContent = filtered.length + ' registro(s)';
  var tbl = document.getElementById('mon-table');
  if (!tbl) return;
  if (!filtered.length) {
    tbl.innerHTML = '<div class="empty-state"><div class="empty-icon">◎</div><p>Nenhum registro encontrado.</p></div>';
    return;
  }
  var headers = ['Banco','DB Unique Name','Empresa','Ambiente','Instância','Servidor','IP','Software DB','Open Mode','Status','Última Coleta'];
  var ths = headers.map(function(h){ return '<th>' + h + '</th>'; }).join('');
  var trs = filtered.map(function(r){ return '<tr>' + _monRowStr(r) + '</tr>'; }).join('');
  tbl.innerHTML = '<div class="table-wrap"><table><thead><tr>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table></div>';
}

function _monFiltrar() { _monRenderTabela(); }

function _monSetIntervalo() {
  if (_monTimer) { clearInterval(_monTimer); _monTimer = null; }
  var sel = document.getElementById('mon-intervalo');
  var ms  = sel ? parseInt(sel.value) : 0;
  _monInterval = ms;
  if (ms > 0) {
    _monTimer = setInterval(function() {
      if (currentPage !== 'monitoracao') { _monStop(); return; }
      _monChecar();
    }, ms);
  }
}

function _monCancelar() {
  if (_monAbortCtrl) _monAbortCtrl.abort();
}

function _monToggleLog() {
  var panel = document.getElementById('mon-log-panel');
  if (panel) panel.style.display = panel.style.display === 'none' ? '' : 'none';
}

function _monLimparLog() {
  _monLogEntradas = [];
  var body = document.getElementById('mon-log-body');
  if (body) body.innerHTML = '';
}

function _monAdicionarLog(evt) {
  _monLogEntradas.push(evt);
  var body = document.getElementById('mon-log-body');
  if (!body) return;
  var ts  = new Date().toLocaleTimeString('pt-BR');
  var cor = evt.inst_status === 'OPEN'
    ? 'var(--success)'
    : ({ 'INACESSIVEL':1,'TIMEOUT':1,'SEM_LISTENER':1,'CREDENCIAL_INVALIDA':1,'TNS_INVALIDO':1,'SEM_SENHA':1 }[evt.inst_status]
      ? 'var(--danger)' : 'var(--warn)');
  body.insertAdjacentHTML('beforeend',
    '<div><span style="color:var(--text3)">' + ts + '</span>  ' +
    '<span style="color:var(--text2)">' + (evt.nome_instancia || '') + '</span>  ' +
    '<span style="color:' + cor + '">' + (evt.inst_status || '') + '</span>' +
    (evt.open_mode ? '<span style="color:var(--text3)"> / ' + evt.open_mode + '</span>' : '') +
    '</div>');
  body.scrollTop = body.scrollHeight;
}

function _monAtualizarProgresso(feitos, total) {
  var progEl = document.getElementById('mon-progress');
  var barEl  = document.getElementById('mon-progress-bar');
  var txtEl  = document.getElementById('mon-progress-text');
  if (!progEl) return;
  progEl.style.display = '';
  var pct = total ? Math.round(feitos / total * 100) : 0;
  if (barEl) barEl.style.width = pct + '%';
  if (txtEl) txtEl.textContent = feitos + ' / ' + total;
}

function _monOcultarProgresso() {
  var progEl = document.getElementById('mon-progress');
  if (progEl) progEl.style.display = 'none';
}

async function _monChecar() {
  if (_monChecando) return;

  var filtradas = _monFiltrarRows();
  if (!filtradas.length) { toast('Nenhuma instância para verificar com o filtro atual.', 'error'); return; }

  var usuario = ((document.getElementById('mon-db-user') || {}).value || 'SYSTEM').trim();
  var senha   = ((document.getElementById('mon-db-pass') || {}).value || '').trim() || null;
  var ids     = filtradas.map(function(r) { return r.COD_INSTANCIA; });

  _monChecando = true;
  _monAbortCtrl = new AbortController();
  _monAtualizarProgresso(0, filtradas.length);

  var btnCheck = document.getElementById('mon-btn-check');
  var btnCanc  = document.getElementById('mon-btn-cancelar');
  if (btnCheck) { btnCheck.disabled = true; btnCheck.textContent = '⏳ Verificando…'; }
  if (btnCanc)  btnCanc.style.display = '';

  try {
    var resp = await fetch('/api/monitoracao/checar', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ usuario: usuario, senha: senha, instancias: ids }),
      signal:  _monAbortCtrl.signal
    });

    if (!resp.ok) {
      var errData = await resp.json().catch(function(){ return {}; });
      throw new Error(errData.error || resp.statusText);
    }

    var reader  = resp.body.getReader();
    var decoder = new TextDecoder();
    var buffer  = '';

    while (true) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      var linhas = buffer.split('\n');
      buffer = linhas.pop();
      for (var i = 0; i < linhas.length; i++) {
        var linha = linhas[i].trim();
        if (!linha.startsWith('data: ')) continue;
        var evt;
        try { evt = JSON.parse(linha.slice(6)); } catch(e) { continue; }

        if (evt.tipo === 'inicio') {
          _monAtualizarProgresso(0, evt.total);

        } else if (evt.tipo === 'resultado') {
          var agora = new Date().toLocaleTimeString('pt-BR');
          _monStatus[evt.cod_instancia] = { inst_status: evt.inst_status, open_mode: evt.open_mode, ts: agora };
          var omEl = document.getElementById('mon-om-' + evt.cod_instancia);
          var isEl = document.getElementById('mon-is-' + evt.cod_instancia);
          var tsEl = document.getElementById('mon-ts-' + evt.cod_instancia);
          if (omEl) omEl.innerHTML = _monChipOM(evt.open_mode);
          if (isEl) isEl.innerHTML = _monChipIS(evt.inst_status);
          if (tsEl) tsEl.textContent = agora;
          _monAtualizarProgresso(evt.feitos, evt.total);
          _monAdicionarLog(evt);

        } else if (evt.tipo === 'fim' || evt.tipo === 'cancelado') {
          var ultima = document.getElementById('mon-ultima');
          if (ultima) ultima.textContent = 'Última coleta: ' + new Date().toLocaleString('pt-BR');
          if (evt.tipo === 'cancelado') toast('Verificação cancelada.', '');

        } else if (evt.tipo === 'erro') {
          toast('Erro: ' + evt.mensagem, 'error');
        }
      }
    }
  } catch(e) {
    if (e.name !== 'AbortError') toast('Erro na verificação: ' + e.message, 'error');
  } finally {
    _monChecando = false;
    _monAbortCtrl = null;
    var b1 = document.getElementById('mon-btn-check');
    var b2 = document.getElementById('mon-btn-cancelar');
    if (b1) { b1.disabled = false; b1.textContent = '▶ Verificar Agora'; }
    if (b2) b2.style.display = 'none';
    _monOcultarProgresso();
  }
}

// ══════════════════════════════════════════════════════════════
// ASSISTENTE (chat com LLM local via POST /api/chat)
// ══════════════════════════════════════════════════════════════

let _chatEnviando = false;

function chat() {
  const page = document.getElementById('page');
  page.innerHTML = `
    <div class="card" style="display:flex;flex-direction:column;height:calc(100vh - 150px)">
      <div class="table-header">
        <h2>Assistente <span style="font-size:12px;font-weight:500;color:var(--text3)">· local · somente leitura</span></h2>
      </div>
      <div id="chat-log" style="flex:1;overflow-y:auto;padding:20px;display:flex;flex-direction:column;gap:14px"></div>
      <div style="border-top:1px solid var(--border);padding:12px 16px;display:flex;gap:10px;align-items:flex-end">
        <textarea id="chat-input" rows="1" placeholder="Pergunte sobre o inventário…  (Enter envia, Shift+Enter quebra linha)"
          style="flex:1;resize:none;max-height:120px;font-family:var(--font);font-size:14px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text)"></textarea>
        <button class="btn btn-primary" id="chat-send" onclick="_chatEnviar()">Enviar</button>
      </div>
    </div>`;

  _chatAdd('assistant',
    'Olá! Sou o assistente local do inventário. Posso localizar bancos e servidores e listar bancos por ambiente/empresa. Exemplos:' +
    '<br>• Em qual servidor está o EPP?' +
    '<br>• Liste os bancos de produção da Light SESA' +
    '<br>• Quais bancos há no servidor brptlmdb01?');

  const inp = document.getElementById('chat-input');
  inp.addEventListener('input', function() {
    inp.style.height = 'auto';
    inp.style.height = Math.min(inp.scrollHeight, 120) + 'px';
  });
  inp.addEventListener('keydown', function(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); _chatEnviar(); }
  });
  inp.focus();
}

// adiciona um balão ao log e rola para o fim; retorna o elemento do balão
function _chatAdd(role, html) {
  const log = document.getElementById('chat-log');
  if (!log) return null;
  const ehUser = role === 'user';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;' + (ehUser ? 'justify-content:flex-end' : 'justify-content:flex-start');
  const bubble = document.createElement('div');
  bubble.style.cssText =
    'max-width:88%;padding:10px 14px;border-radius:12px;font-size:13px;line-height:1.5;' +
    (ehUser
      ? 'background:var(--accent);color:#fff;border-bottom-right-radius:4px'
      : 'background:var(--surface2);color:var(--text);border:1px solid var(--border);border-bottom-left-radius:4px;' +
        // monoespaco + preservacao de espacos: mantem as colunas das tabelas alinhadas
        "white-space:pre-wrap;font-family:'Courier New',var(--font-mono),monospace;overflow-x:auto");
  bubble.innerHTML = html;
  row.appendChild(bubble);
  log.appendChild(row);
  log.scrollTop = log.scrollHeight;
  return bubble;
}

// escapa HTML e aplica um markdown mínimo (negrito e quebras de linha)
function _chatFmt(txt) {
  let s = String(txt == null ? '' : txt)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\n/g, '<br>');
  return s;
}

async function _chatEnviar() {
  if (_chatEnviando) return;
  const inp = document.getElementById('chat-input');
  const pergunta = (inp.value || '').trim();
  if (!pergunta) return;

  _chatEnviando = true;
  const send = document.getElementById('chat-send');
  if (send) send.disabled = true;
  inp.value = '';
  inp.style.height = 'auto';

  _chatAdd('user', _chatFmt(pergunta));
  const pensando = _chatAdd('assistant',
    '<span class="spinner" style="width:14px;height:14px;display:inline-block;vertical-align:middle"></span> ' +
    '<span style="color:var(--text3)">Consultando…</span>');

  try {
    const r = await fetch('/api/chat', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ pergunta })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
    if (pensando) {
      pensando.innerHTML = _chatFmt(data.resposta || '(resposta vazia)');
      if (data.correlationId) pensando.title = 'correlationId: ' + data.correlationId;
    }
  } catch (e) {
    if (pensando) pensando.innerHTML = '<span style="color:var(--danger)">⚠ ' + _chatFmt(e.message) + '</span>';
  } finally {
    _chatEnviando = false;
    if (send) send.disabled = false;
    const log = document.getElementById('chat-log');
    if (log) log.scrollTop = log.scrollHeight;
    if (inp) inp.focus();
  }
}

// ── field helpers ─────────────────────────────────────────────
function v(id)  { const el = document.getElementById(id); return el ? el.value.trim()||null : null; }
function vn(id) { const val = v(id); return val ? Number(val) : null; }
function dateVal(d) { if (!d) return ''; try { return new Date(d).toISOString().split('T')[0]; } catch { return ''; } }


// sem autenticação — iniciar direto
init();
