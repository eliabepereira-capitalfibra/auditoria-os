/**
 * OS de SAC — Capital Fibra
 * App da web do Google Apps Script que lê as OS abertas direto da API do Hubsoft.
 *
 * Credenciais: Configurações do projeto → Propriedades do script
 *   HUBSOFT_HOST, HUBSOFT_CLIENT_ID, HUBSOFT_CLIENT_SECRET, HUBSOFT_USERNAME, HUBSOFT_PASSWORD
 * A lista inicial da equipe fica no arquivo Config.gs (SAC_PADRAO), fora deste repositório.
 */

const CFG_KEY = 'CFG_AUDITORIA_OS';
const MAPA_KEY = 'MAPA_ABERTURA_';           // memória de quem abriu cada OS (em partes)
const LIMITE_MS = 4.5 * 60 * 1000;           // para antes do limite de 6 min do Apps Script

function cfgPadrao_() {
  const sac = (typeof SAC_PADRAO !== 'undefined' ? SAC_PADRAO : []).map(n => ({ nome: n, ativo: true }));
  return { sac: sac, tipos: {}, diasAberta: 7, horasDup: 48, diasDup: 30, sin: {} };
}

/* ---------------- página ---------------- */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('OS de SAC')
    .setFaviconUrl('https://eliabepereira-capitalfibra.github.io/auditoria-os/assets/favicon-64.png')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------------- configuração compartilhada ---------------- */
function obterConfig() {
  const raw = PropertiesService.getScriptProperties().getProperty(CFG_KEY);
  const pad = cfgPadrao_();
  if (!raw) return pad;
  try { return Object.assign({}, pad, JSON.parse(raw)); } catch (e) { return pad; }
}
function salvarConfig(cfg) {
  if (!cfg || !Array.isArray(cfg.sac)) throw new Error('Configuração inválida.');
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try { PropertiesService.getScriptProperties().setProperty(CFG_KEY, JSON.stringify(cfg)); }
  finally { lock.releaseLock(); }
  return true;
}

/* ---------------- Hubsoft: autenticação e requisições ---------------- */
function cred_() {
  const p = PropertiesService.getScriptProperties();
  const pick = (...ks) => { for (const k of ks) { const v = p.getProperty(k); if (v) return v.trim(); } return ''; };
  const c = {
    host: pick('HUBSOFT_HOST', 'HUBSOFT_URL').replace(/\/+$/, ''),
    client_id: pick('HUBSOFT_CLIENT_ID'),
    client_secret: pick('HUBSOFT_CLIENT_SECRET'),
    username: pick('HUBSOFT_USERNAME'),
    password: pick('HUBSOFT_PASSWORD')
  };
  const falta = Object.keys(c).filter(k => !c[k]);
  if (falta.length) throw new Error('Faltam propriedades do script: ' + falta.join(', '));
  if (!/^https?:\/\//.test(c.host)) c.host = 'https://' + c.host;
  return c;
}
function token_(forcar) {
  const p = PropertiesService.getScriptProperties();
  if (!forcar) {
    const t = p.getProperty('_HS_TOKEN'), exp = +p.getProperty('_HS_TOKEN_EXP') || 0;
    if (t && Date.now() < exp) return t;
  }
  const c = cred_();
  const r = UrlFetchApp.fetch(c.host + '/oauth/token', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ grant_type: 'password', client_id: c.client_id, client_secret: c.client_secret, username: c.username, password: c.password })
  });
  if (r.getResponseCode() !== 200) throw new Error('Login no Hubsoft recusado (HTTP ' + r.getResponseCode() + ').');
  const j = JSON.parse(r.getContentText());
  const tok = (j.token_type || 'Bearer') + ' ' + j.access_token;
  p.setProperty('_HS_TOKEN', tok);
  p.setProperty('_HS_TOKEN_EXP', String(Date.now() + Math.max(60, (j.expires_in || 3600) - 3600) * 1000));
  return tok;
}
function req_(path, params) {
  const c = cred_();
  const qs = params ? '?' + Object.keys(params).filter(k => params[k] !== undefined && params[k] !== '').map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&') : '';
  return { url: c.host + path + qs, method: 'get', muteHttpExceptions: true, headers: { Accept: 'application/json' } };
}
/** Várias requisições em lotes (limite da API: 20 por segundo). Para se o prazo acabar. */
function fetchAll_(reqs, prazo) {
  const out = new Array(reqs.length), LOTE = 18;
  let tok = token_(false), renovou = false;
  for (let i = 0; i < reqs.length; i += LOTE) {
    if (prazo && Date.now() > prazo) break;
    const t0 = Date.now();
    const lote = reqs.slice(i, i + LOTE).map(r => Object.assign({}, r, { headers: Object.assign({}, r.headers, { Authorization: tok }) }));
    const resp = UrlFetchApp.fetchAll(lote);
    if (!renovou && resp.some(x => x.getResponseCode() === 401)) { tok = token_(true); renovou = true; i -= LOTE; continue; }
    resp.forEach((x, k) => {
      const code = x.getResponseCode();
      try { out[i + k] = code === 200 ? JSON.parse(x.getContentText()) : { __erro: code }; } catch (e) { out[i + k] = { __erro: 'json' }; }
    });
    const gasto = Date.now() - t0;
    if (i + LOTE < reqs.length && gasto < 1100) Utilities.sleep(1100 - gasto);
  }
  return out;
}
function get_(path, params) {
  const r = fetchAll_([req_(path, params)])[0];
  if (!r || r.__erro) throw new Error('Hubsoft respondeu erro ' + (r && r.__erro) + ' em ' + path);
  return r;
}

/* ---------------- utilidades ---------------- */
const ymd_ = d => Utilities.formatDate(d, 'America/Sao_Paulo', 'yyyy-MM-dd');
const pd_ = s => {
  if (!s) return null; s = String(s);
  let m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(+m[3], m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  return null;
};
const iso_ = d => d ? Utilities.formatDate(d, 'America/Sao_Paulo', "yyyy-MM-dd'T'HH:mm:ss") : '';
function cliente_(o) {
  const d = o.dados_cliente;
  if (d && typeof d === 'object' && (d.codigo_cliente || d.id_cliente)) return { id: String(d.id_cliente || ''), cod: String(d.codigo_cliente || ''), nome: d.nome_razaosocial || '' };
  const c = o.cliente;
  if (c && typeof c === 'object') return { id: String(c.id_cliente || ''), cod: String(c.codigo_cliente || ''), nome: c.nome_razaosocial || '' };
  const m = String(c || '').match(/^\((\d+)\)\s*(.*)$/);
  return m ? { id: '', cod: m[1], nome: m[2] } : { id: '', cod: '', nome: String(c || '') };
}
const tecs_ = t => (Array.isArray(t) ? t : []).map(x => (x && (x.name || x.nome)) || '').filter(Boolean).map(s => s.trim());

/* memória de quem abriu: { n: [nomes], m: { idOS: índice } } guardada em partes de 8 KB */
function lerMapa_() {
  const p = PropertiesService.getScriptProperties(), n = +p.getProperty(MAPA_KEY + 'n') || 0;
  let s = ''; for (let i = 0; i < n; i++) s += p.getProperty(MAPA_KEY + i) || '';
  try { return s ? JSON.parse(s) : { n: [], m: {} }; } catch (e) { return { n: [], m: {} }; }
}
function gravarMapa_(mapa) {
  const p = PropertiesService.getScriptProperties(), s = JSON.stringify(mapa), antes = +p.getProperty(MAPA_KEY + 'n') || 0;
  const partes = {}, n = Math.ceil(s.length / 8000);
  for (let i = 0; i < n; i++) partes[MAPA_KEY + i] = s.slice(i * 8000, (i + 1) * 8000);
  partes[MAPA_KEY + 'n'] = String(n);
  p.setProperties(partes);
  for (let i = n; i < antes; i++) p.deleteProperty(MAPA_KEY + i);
}

/* ---------------- dados ---------------- */
function buscarOsAbertas_() {
  const hoje = new Date(), lista = [];
  const base = { itens_por_pagina: 500, data_inicio: '2023-01-01', data_fim: ymd_(new Date(hoje.getFullYear() + 1, 11, 31)), tipo_data: 'data_inicio_programado', status: 'pendente,aguardando_agendamento', relacoes: 'tecnicos' };
  let pagina = 0, ultima = 0;
  do {
    const r = get_('/api/v1/integracao/ordem_servico/todos', Object.assign({ pagina: pagina }, base));
    (r.ordens_servico || []).forEach(o => lista.push(o));
    const pg = r.paginacao || {};
    ultima = pg.ultima_pagina != null ? +pg.ultima_pagina : pagina;
    pagina++;
  } while (pagina <= ultima && pagina < 40);
  return lista;
}

/** Dados para a página. Em cache por 10 minutos; forcar=true busca de novo. */
function carregarDados(forcar) {
  const inicio = Date.now(), cache = CacheService.getScriptCache();
  if (!forcar) { const c = lerCache_(cache, 'dados_os_v4'); if (c) return c; }

  const os = buscarOsAbertas_().map(o => {
    const c = cliente_(o);
    return {
      id: o.id_ordem_servico, numero: String(o.numero || ''), tipo: o.tipo || '', status: o.status || '',
      cad: iso_(pd_(o.data_cadastro)), prog: iso_(pd_(o.data_inicio_programado)), desc: o.descricao_abertura || '', descServ: o.descricao_servico || '',
      cliId: c.id, cliCod: c.cod, cliNome: c.nome, servId: String((o.dados_servico && o.dados_servico.id_cliente_servico) || (o.servico && o.servico.id_cliente_servico) || ''), tecnicos: tecs_(o.tecnicos), protocolo: (o.atendimento && o.atendimento.protocolo) || '', abertoPor: ''
    };
  });

  // Quem abriu: usa a memória e só consulta os clientes com OS ainda sem identificação.
  const mapa = lerMapa_(), idx = {}; mapa.n.forEach((n, i) => idx[n] = i);
  const sem = os.filter(o => mapa.m[o.id] == null && o.cliCod);
  const avisos = [];
  if (sem.length) {
    // 1º pelo protocolo do atendimento (exato e traz o usuário de abertura); sem protocolo, pelo cliente.
    // data_fim é amanhã: com data_fim = hoje a API não devolve os atendimentos abertos hoje.
    const amanha = ymd_(new Date(Date.now() + 864e5));
    const protos = [...new Set(sem.map(o => o.protocolo).filter(Boolean))];
    const porCli = {};
    sem.filter(o => !o.protocolo).forEach(o => { const d = new Date(o.cad); if (!porCli[o.cliCod] || d < porCli[o.cliCod]) porCli[o.cliCod] = d; });
    const clientes = Object.keys(porCli);
    const reqs = protos.map(pr => req_('/api/v1/integracao/cliente/atendimento', { busca: 'protocolo', termo_busca: pr, limit: 5 }))
      .concat(clientes.map(cod => req_('/api/v1/integracao/cliente/atendimento', {
        busca: 'codigo_cliente', termo_busca: cod, limit: 100,
        data_inicio: ymd_(new Date(porCli[cod].getTime() - 3 * 864e5)), data_fim: amanha
      })));
    const res = fetchAll_(reqs, inicio + LIMITE_MS);
    res.forEach(r => (r && r.atendimentos || []).forEach(a => (a.ordens_servico || []).forEach(x => {
      const nome = String(x.usuario_abertura || a.usuario_abertura || '').trim();
      if (!nome) return;
      if (idx[nome] == null) { idx[nome] = mapa.n.length; mapa.n.push(nome); }
      mapa.m[x.id_ordem_servico] = idx[nome];
    })));
    const faltam = res.filter(r => r === undefined).length;
    if (faltam) avisos.push('Ainda falta identificar quem abriu ' + faltam + ' OS ou clientes. Clique em Atualizar para continuar.');
    if (res.some(r => r && r.__erro)) avisos.push('Algumas consultas ao Hubsoft falharam.');
  }
  // mantém na memória só as OS que continuam abertas
  const abertas = {}; os.forEach(o => abertas[o.id] = 1);
  Object.keys(mapa.m).forEach(k => { if (!abertas[k]) delete mapa.m[k]; });
  gravarMapa_(mapa);
  os.forEach(o => { const i = mapa.m[o.id]; if (i != null) o.abertoPor = mapa.n[i]; });

  const dados = { os: os, geradoEm: iso_(new Date()), avisos: avisos };
  if (!avisos.length) gravarCache_(cache, 'dados_os_v4', dados, 600);
  return dados;
}

/* ---------------- conexão do serviço e CPE (aba Sem conexão × online) ---------------- */
/** lista: [{id, cliCod, servId}] → situação da conexão (RADIUS) e da CPE de cada OS */
function verificarConexoes(lista) {
  const prazo = Date.now() + 4 * 60 * 1000, out = {};
  const clientes = [...new Set((lista || []).map(x => String(x.cliCod || '')).filter(Boolean))];
  const r1 = fetchAll_(clientes.map(c => req_('/api/v1/integracao/cliente', { busca: 'codigo_cliente', termo_busca: c, ultima_conexao: 'sim', limit: 5 })), prazo);
  const servs = {};
  r1.forEach((r, i) => {
    if (!r || r.__erro) return;
    const cls = r.clientes || [], cl = cls.find(x => String(x.codigo_cliente) === clientes[i]) || cls[0];
    servs[clientes[i]] = cl ? (cl.servicos || []) : [];
  });
  const phys = new Set();
  (lista || []).forEach(x => {
    const ss = servs[String(x.cliCod || '')];
    if (!ss) { out[x.id] = { erro: 'Não foi possível consultar o cliente' }; return; }
    const s = ss.find(s => String(s.id_cliente_servico) === String(x.servId)) || ss.find(s => s.status_prefixo === 'servico_habilitado') || ss[0];
    if (!s) { out[x.id] = { erro: 'Cliente sem serviço ativo' }; return; }
    const u = s.ultima_conexao && !Array.isArray(s.ultima_conexao) ? s.ultima_conexao : null;
    const o = {
      servId: s.id_cliente_servico, login: s.login || '', plano: s.nome || '', statusServ: s.status || '',
      conectado: u ? !!u.conectado : null,
      conectadoDesde: u && u.ultima_conexao_datetime ? iso_(pd_(u.ultima_conexao_datetime)) : '',
      desconectadoEm: u && u.ultima_desconexao_datetime ? iso_(pd_(u.ultima_desconexao_datetime)) : '',
      ipv4: u ? (u.ultimo_ipv4 || '') : '',
      phy: String(s.phy_addr || '').trim()
    };
    if (o.phy) phys.add(o.phy);
    out[x.id] = o;
  });
  const pl = [...phys];
  const r2 = fetchAll_(pl.map(p => req_('/api/v1/integracao/rede/cpe/todos', { pagina: 0, itens_por_pagina: 20, busca: 'phy_addr', termo_busca: p })), prazo);
  const cpe = {};
  r2.forEach((r, i) => {
    if (!r || r.__erro) return;
    const l = r.cpes || [], c = l.find(c => String(c.phy_addr).toUpperCase() === pl[i].toUpperCase()) || null;
    if (!c) { cpe[pl[i]] = { semCpe: true }; return; }
    // Online = a última verificação do Hubsoft gravou leitura de sinal. Quando a CPE está fora do ar,
    // a data de atualização avança mas nenhuma leitura nova entra no histórico de parâmetros.
    const upd = pd_(c.data_ultima_atualizacao);
    const leituras = (Array.isArray(c.historico_parametros) ? c.historico_parametros : [])
      .map(h => h && h.created_at ? new Date(h.created_at) : null).filter(d => d && !isNaN(d));
    const ult = leituras.length ? new Date(Math.max.apply(null, leituras)) : null;
    const online = !!(upd && ult && Math.abs(upd - ult) <= 15 * 60 * 1000);
    cpe[pl[i]] = { serial: c.phy_addr, visto: iso_(upd), leitura: ult ? iso_(ult) : '', online: online };
  });
  Object.keys(out).forEach(k => { const o = out[k]; if (o.phy) o.cpe = cpe[o.phy] || null; else if (!o.erro) o.cpe = { semCpe: true }; });
  return { res: out, em: iso_(new Date()), incompleto: r1.some(r => r === undefined) || r2.some(r => r === undefined) };
}

/* cache em partes (limite de 100 KB por chave) */
function gravarCache_(cache, k, obj, seg) {
  const s = JSON.stringify(obj), partes = {}, n = Math.ceil(s.length / 90000);
  for (let i = 0; i < n; i++) partes[k + '_' + i] = s.slice(i * 90000, (i + 1) * 90000);
  partes[k + '_n'] = String(n);
  try { cache.putAll(partes, seg); } catch (e) { }
}
function lerCache_(cache, k) {
  const n = +cache.get(k + '_n'); if (!n) return null;
  const ks = []; for (let i = 0; i < n; i++) ks.push(k + '_' + i);
  const v = cache.getAll(ks); let s = '';
  for (const kk of ks) { if (v[kk] == null) return null; s += v[kk]; }
  try { return JSON.parse(s); } catch (e) { return null; }
}

/* ---------------- teste (rode no editor) ---------------- */
function testarConexao() {
  const c = cred_();
  Logger.log('Host: ' + c.host + ' · usuário: ' + c.username);
  token_(true); Logger.log('Login OK.');
  const r = get_('/api/v1/integracao/ordem_servico/todos', { pagina: 0, itens_por_pagina: 2, data_inicio: ymd_(new Date(Date.now() - 7 * 864e5)), data_fim: ymd_(new Date(Date.now() + 30 * 864e5)), status: 'pendente,aguardando_agendamento', relacoes: 'tecnicos' });
  Logger.log('Paginação: ' + JSON.stringify(r.paginacao));
}

/* teste da aba Sem conexão × online (rode no editor): cliente 37708, serviço 43657 */
/* ---------------- financeiro: faturas vencidas e bloqueio ---------------- */
// Recebe códigos de cliente. Devolve, por cliente: quantas faturas vencidas e em aberto, o valor,
// o vencimento mais antigo e o status de cada serviço (suspenso_debito = bloqueado).
function verificarFinanceiro(codigos) {
  const prazo = Date.now() + 4 * 60 * 1000, out = {};
  const todos = [...new Set((codigos || []).map(String).filter(Boolean))];
  // guarda o resultado de cada cliente por 30 min: a consulta de faturas do Hubsoft é lenta (~1 s por cliente)
  const cache = CacheService.getScriptCache(), hit = cache.getAll(todos.map(c => 'fin_' + c)) || {};
  todos.forEach(c => { const v = hit['fin_' + c]; if (v) try { out[c] = JSON.parse(v); } catch (e) {} });
  const cods = todos.filter(c => !out[c]);
  const ontem = ymd_(new Date(Date.now() - 864e5));
  const r = fetchAll_(cods.map(c => req_('/api/v1/integracao/cliente/financeiro', {
    busca: 'codigo_cliente', termo_busca: c, apenas_pendente: 'sim', data_fim: ontem, limit: 50 })), prazo);
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  let falt = 0; const novos = {};
  r.forEach((x, i) => {
    const cod = cods[i];
    if (!x || x.__erro) { falt++; out[cod] = { erro: (x && x.__erro) || 'não consultado' }; return; }
    let venc = 0, valor = 0, mais = null; const servicos = {};
    (x.faturas || []).forEach(f => {
      const s = f.cliente && f.cliente.servico;
      if (s && s.id_cliente_servico) servicos[s.id_cliente_servico] = s.status_prefixo || '';
      if (f.quitado) return;
      const m = String(f.data_vencimento || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
      if (!m) return;
      const d = new Date(+m[3], m[2] - 1, +m[1]);
      if (d >= hoje) return;
      venc++; valor += +f.valor || 0; if (!mais || d < mais) mais = d;
    });
    const bloqueado = Object.values(servicos).some(v => /^suspenso_(debito|parcialmente)$/.test(v));
    out[cod] = { vencidas: venc, valor: Math.round(valor * 100) / 100, maisAntiga: mais ? iso_(mais) : '', servicos, bloqueado };
    novos['fin_' + cod] = JSON.stringify(out[cod]);
  });
  try { if (Object.keys(novos).length) cache.putAll(novos, 1800); } catch (e) {}
  return { res: out, em: iso_(new Date()), incompleto: falt > 0 };
}
function testarVerificarFinanceiro() { Logger.log(JSON.stringify(verificarFinanceiro(['27079', '32308']))); }

function testarVerificarConexoes() {
  Logger.log(JSON.stringify(verificarConexoes([{ id: 1, cliCod: '37708', servId: '43657' }])));
}
