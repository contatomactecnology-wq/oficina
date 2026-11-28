'use strict';

/* ============================================================
 * Sincronizacao com o Google Drive.
 *
 * No Drive da conta da oficina fica:
 *
 *   Oficina/
 *     dados/  placa-<id>.json, reparo-<id>.json  (um arquivo por registro)
 *     fotos/  <id>.jpg                           (as fotos, abriveis no Drive)
 *
 * Cada aparelho:
 *   1. baixa os arquivos de dados que mudaram desde a ultima vez;
 *   2. sobe o que esta na fila local (o que mudou aqui);
 *   3. baixa as fotos que faltam.
 *
 * Conflito (o mesmo registro mexido em dois aparelhos): fica o que tiver
 * `modificadoEm` mais recente. Excluir vira um arquivo "apagado" no
 * Drive, para os outros aparelhos saberem que tambem devem excluir.
 *
 * Login: na web, Google Identity Services (popup). No Android o Google
 * nao deixa logar dentro de WebView, entao o token vem do login nativo
 * pela ponte (oficinaBridge.googleToken).
 *
 * Escopo drive.file: o app so enxerga o que ele mesmo criou no Drive,
 * nada mais da conta.
 * ============================================================ */

const DRIVE = {
  ESCOPO: 'https://www.googleapis.com/auth/drive.file',
  API: 'https://www.googleapis.com/drive/v3',
  UPLOAD: 'https://www.googleapis.com/upload/drive/v3',
  PASTA: 'application/vnd.google-apps.folder',
  FORMATO: 'oficina-sync',
  CHAVE_CONECTADO: 'oficina.drive',
  CHAVE_TOKEN: 'oficina.drive.token',
  // Reprocessa um pouco antes do ultimo pull: arquivo gravado no mesmo
  // instante da listagem nao escapa. Aplicar de novo nao muda nada.
  MARGEM_PULL_MS: 2 * 60 * 1000,
  PARALELO: 4,
};

class ErroDrive extends Error {
  constructor(codigo, detalhe, status) {
    super(detalhe ? codigo + ': ' + detalhe : codigo);
    this.codigo = codigo;
    this.status = status || 0;
  }
}

const esperar = ms => new Promise(r => setTimeout(r, ms));

/* Roda `fn` sobre a lista com no maximo `n` ao mesmo tempo. */
async function emParalelo(lista, n, fn) {
  let i = 0;
  const trabalhadores = Array.from({ length: Math.min(n, lista.length) }, async () => {
    while (i < lista.length) {
      const item = lista[i++];
      await fn(item);
    }
  });
  await Promise.all(trabalhadores);
}

/* ============================================================
 * Token de acesso
 * ============================================================ */
const TokenDrive = (() => {
  let atual = null; // { token, expira (ms) }

  const naPonte = () => !!(window.oficinaBridge && typeof window.oficinaBridge.googleToken === 'function');

  function valido(t) {
    return t && t.token && t.expira - 60 * 1000 > Date.now();
  }

  function guardar(token, segundos) {
    atual = { token, expira: Date.now() + (Number(segundos) || 3600) * 1000 };
    // Na web o token sobrevive a um recarregar da pagina (vale ~1h).
    if (!naPonte()) {
      try { localStorage.setItem(DRIVE.CHAVE_TOKEN, JSON.stringify(atual)); } catch (e) { }
    }
    return token;
  }

  function salvo() {
    if (valido(atual)) return atual.token;
    try {
      const t = JSON.parse(localStorage.getItem(DRIVE.CHAVE_TOKEN) || 'null');
      if (valido(t)) { atual = t; return t.token; }
    } catch (e) { }
    return null;
  }

  /* ---------- Android: login nativo pela ponte ---------- */
  const pendentes = new Map();
  window.__oficinaGoogleToken = function (pedido, token, erro) {
    const p = pendentes.get(pedido);
    if (!p) return;
    pendentes.delete(pedido);
    clearTimeout(p.timer);
    if (token) p.resolve(guardar(token, 3000));
    else p.reject(new ErroDrive(erro === 'precisa_login' || erro === 'cancelado' ? erro : 'login_falhou', erro));
  };

  function pelaPonte(interativo) {
    return new Promise((resolve, reject) => {
      const pedido = novoId();
      const timer = setTimeout(() => {
        if (pendentes.delete(pedido)) reject(new ErroDrive('login_falhou', 'tempo esgotado'));
      }, interativo ? 5 * 60 * 1000 : 30 * 1000);
      pendentes.set(pedido, { resolve, reject, timer });
      try { window.oficinaBridge.googleToken(pedido, !!interativo); }
      catch (e) { pendentes.delete(pedido); clearTimeout(timer); reject(new ErroDrive('login_falhou', e.message)); }
    });
  }

  /* ---------- Web: Google Identity Services ---------- */
  let gisP = null;
  function carregarGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (gisP) return gisP;
    gisP = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { gisP = null; reject(new ErroDrive('sem_rede', 'script do Google')); };
      document.head.appendChild(s);
    });
    return gisP;
  }

  /* A janela de login do Google so abre a partir de um clique: o
     navegador bloqueia popup aberto sozinho. Sem clique, so serve o
     token que ja estiver guardado. */
  function pelaWeb(interativo) {
    const t = salvo();
    if (t) return Promise.resolve(t);
    if (!interativo) return Promise.reject(new ErroDrive('precisa_login'));
    if (!CONFIG_DRIVE.clientIdWeb) return Promise.reject(new ErroDrive('sem_config'));
    return carregarGis().then(() => new Promise((resolve, reject) => {
      const cliente = google.accounts.oauth2.initTokenClient({
        client_id: CONFIG_DRIVE.clientIdWeb,
        scope: DRIVE.ESCOPO,
        prompt: '',
        callback: r => {
          if (!r || r.error || !r.access_token) {
            reject(new ErroDrive('login_falhou', r && (r.error_description || r.error)));
            return;
          }
          if (google.accounts.oauth2.hasGrantedAllScopes &&
            !google.accounts.oauth2.hasGrantedAllScopes(r, DRIVE.ESCOPO)) {
            reject(new ErroDrive('sem_permissao'));
            return;
          }
          resolve(guardar(r.access_token, r.expires_in));
        },
        error_callback: e => reject(new ErroDrive(e && e.type === 'popup_closed' ? 'cancelado' : 'login_falhou', e && e.type)),
      });
      cliente.requestAccessToken();
    }));
  }

  return {
    naPonte,
    preparar() { if (!naPonte() && CONFIG_DRIVE.clientIdWeb) carregarGis().catch(() => { }); },
    obter(interativo) {
      if (naPonte()) {
        if (valido(atual)) return Promise.resolve(atual.token);
        return pelaPonte(interativo);
      }
      return pelaWeb(interativo);
    },
    /* Token recusado (401) ou desconectar: esquece aqui e no Play Services. */
    invalidar() {
      const t = atual && atual.token;
      atual = null;
      try { localStorage.removeItem(DRIVE.CHAVE_TOKEN); } catch (e) { }
      if (t && naPonte() && window.oficinaBridge.googleLimparToken) {
        try { window.oficinaBridge.googleLimparToken(t); } catch (e) { }
      }
      return t;
    },
    revogar() {
      const t = this.invalidar();
      if (t && !naPonte() && window.google && google.accounts && google.accounts.oauth2) {
        try { google.accounts.oauth2.revoke(t, () => { }); } catch (e) { }
      }
    },
  };
})();

/* ============================================================
 * Chamadas a API do Drive
 * ============================================================ */
async function driveFetch(url, opcoes, tentativa) {
  tentativa = tentativa || 0;
  const token = await TokenDrive.obter(false);
  let r;
  try {
    r = await fetch(url, Object.assign({}, opcoes, {
      headers: Object.assign({}, opcoes && opcoes.headers, { Authorization: 'Bearer ' + token }),
    }));
  } catch (e) {
    throw new ErroDrive('sem_rede', e && e.message);
  }
  if (r.status === 401 && tentativa < 1) {
    TokenDrive.invalidar();
    return driveFetch(url, opcoes, tentativa + 1);
  }
  if ((r.status === 429 || r.status >= 500 || r.status === 403) && tentativa < 3) {
    const texto = r.status === 403 ? await r.clone().text().catch(() => '') : '';
    if (r.status !== 403 || /rate|quota|limit/i.test(texto)) {
      await esperar(800 * Math.pow(2, tentativa));
      return driveFetch(url, opcoes, tentativa + 1);
    }
  }
  if (!r.ok) {
    const texto = await r.text().catch(() => '');
    throw new ErroDrive(r.status === 401 ? 'precisa_login' : 'http_' + r.status, texto.slice(0, 300), r.status);
  }
  return r;
}

function consulta(params) {
  return Object.keys(params)
    .filter(k => params[k] != null)
    .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k]))
    .join('&');
}

async function listarTodos(q, campos) {
  const arquivos = [];
  let pageToken = null;
  do {
    const r = await driveFetch(DRIVE.API + '/files?' + consulta({
      q, pageSize: 1000, pageToken,
      fields: 'nextPageToken, files(' + campos + ')',
      spaces: 'drive',
    }));
    const j = await r.json();
    arquivos.push.apply(arquivos, j.files || []);
    pageToken = j.nextPageToken || null;
  } while (pageToken);
  return arquivos;
}

/* Corpo multipart/related: metadados + conteudo numa chamada so. */
function multipart(metadados, blob, mime) {
  const limite = 'oficina' + Math.random().toString(36).slice(2);
  const corpo = new Blob([
    '--' + limite + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
    JSON.stringify(metadados),
    '\r\n--' + limite + '\r\nContent-Type: ' + mime + '\r\n\r\n',
    blob,
    '\r\n--' + limite + '--',
  ]);
  return { corpo, tipo: 'multipart/related; boundary=' + limite };
}

/* ============================================================
 * Pastas e arquivos
 * ============================================================ */
async function acharOuCriarPasta(nome, papel, paiId) {
  const chaveMeta = 'pasta:' + papel;
  const guardado = await Repositorio.sync.lerMeta(chaveMeta);
  if (guardado) return guardado;

  let q = "mimeType='" + DRIVE.PASTA + "' and trashed=false and " +
    "appProperties has { key='oficina' and value='" + papel + "' }";
  if (paiId) q += " and '" + paiId + "' in parents";
  // Se dois aparelhos criaram a pasta ao mesmo tempo, todos usam a mais antiga.
  const r = await driveFetch(DRIVE.API + '/files?' + consulta({
    q, orderBy: 'createdTime', pageSize: 1, fields: 'files(id)', spaces: 'drive',
  }));
  const achada = ((await r.json()).files || [])[0];
  let id = achada && achada.id;
  if (!id) {
    const criada = await driveFetch(DRIVE.API + '/files?fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: nome, mimeType: DRIVE.PASTA,
        parents: paiId ? [paiId] : undefined,
        appProperties: { oficina: papel },
      }),
    });
    id = (await criada.json()).id;
  }
  await Repositorio.sync.gravarMeta(chaveMeta, id);
  return id;
}

async function garantirPastas() {
  const raiz = await acharOuCriarPasta('Oficina', 'raiz', null);
  const [dados, fotos] = await Promise.all([
    acharOuCriarPasta('dados', 'dados', raiz),
    acharOuCriarPasta('fotos', 'fotos', raiz),
  ]);
  return { raiz, dados, fotos };
}

/* Pasta apagada no Drive (ou de outra conta): esquece os ids guardados
   para a proxima rodada procurar/criar de novo. */
async function esquecerPastas() {
  await Promise.all(['pasta:raiz', 'pasta:dados', 'pasta:fotos']
    .map(k => Repositorio.sync.apagarMeta(k)));
}

async function idNoDrive(chave, pasta, nome) {
  const guardado = await Repositorio.sync.lerMeta('arq:' + chave);
  if (guardado) return guardado;
  const q = "name='" + nome + "' and '" + pasta + "' in parents and trashed=false";
  const r = await driveFetch(DRIVE.API + '/files?' + consulta({ q, pageSize: 1, fields: 'files(id)', spaces: 'drive' }));
  const f = ((await r.json()).files || [])[0];
  if (f) await Repositorio.sync.gravarMeta('arq:' + chave, f.id);
  return f ? f.id : null;
}

async function gravarArquivo(chave, pasta, nome, blob, mime, props) {
  let fid = await idNoDrive(chave, pasta, nome);
  if (fid) {
    try {
      await driveFetch(DRIVE.UPLOAD + '/files/' + fid + '?uploadType=media&fields=id', {
        method: 'PATCH', headers: { 'Content-Type': mime }, body: blob,
      });
      return fid;
    } catch (e) {
      if (e.status !== 404) throw e;
      await Repositorio.sync.apagarMeta('arq:' + chave);
    }
  }
  const m = multipart({ name: nome, parents: [pasta], mimeType: mime, appProperties: props }, blob, mime);
  const r = await driveFetch(DRIVE.UPLOAD + '/files?uploadType=multipart&fields=id', {
    method: 'POST', headers: { 'Content-Type': m.tipo }, body: m.corpo,
  });
  fid = (await r.json()).id;
  await Repositorio.sync.gravarMeta('arq:' + chave, fid);
  return fid;
}

const nomeDoArquivo = (tipo, id) => tipo === 'foto' ? id + '.jpg' : tipo + '-' + id + '.json';

/* ============================================================
 * Subir: esvazia a fila local
 * ============================================================ */
async function subirItem(item, pastas) {
  const { chave, tipo, id, op, em } = item;
  const nome = nomeDoArquivo(tipo, id);

  if (tipo === 'foto') {
    if (op === 'salvar') {
      const blob = await Repositorio.arquivos.pegar(id);
      if (blob) {
        await gravarArquivo(chave, pastas.fotos, nome, blob, blob.type || 'image/jpeg',
          { oficina: 'foto', oficinaId: id });
      }
    } else {
      const fid = await idNoDrive(chave, pastas.fotos, nome);
      if (fid) {
        try {
          await driveFetch(DRIVE.API + '/files/' + fid + '?fields=id', {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trashed: true }),
          });
        } catch (e) { if (e.status !== 404) throw e; }
      }
      await Repositorio.sync.apagarMeta('arq:' + chave);
    }
  } else if (tipo === 'placa' || tipo === 'reparo') {
    let doc = null;
    if (op === 'salvar') {
      const registro = await Repositorio.sync.pegar(tipo, id);
      if (registro) doc = { formato: DRIVE.FORMATO, versao: 1, tipo, registro };
      // Sumiu daqui depois de entrar na fila: a exclusao vem na fila depois.
    } else {
      doc = { formato: DRIVE.FORMATO, versao: 1, tipo, id, apagado: true, modificadoEm: em };
    }
    if (doc) {
      const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' });
      await gravarArquivo(chave, pastas.dados, nome, blob, 'application/json', { oficina: tipo, oficinaId: id });
    }
  }
  await Repositorio.sync.concluir(chave, em);
}

async function subirFila(pastas, aoAndar) {
  const fila = await Repositorio.sync.fila();
  // Fotos antes dos reparos: o outro aparelho nao recebe reparo apontando
  // para foto que ainda nao existe no Drive.
  const ordem = { foto: 0, placa: 1, reparo: 2 };
  fila.sort((a, b) => (ordem[a.tipo] - ordem[b.tipo]) || String(a.em).localeCompare(String(b.em)));
  let feitos = 0;
  await emParalelo(fila, DRIVE.PARALELO, async item => {
    await subirItem(item, pastas);
    feitos++;
    if (aoAndar) aoAndar(feitos, fila.length);
  });
  return fila.length;
}

/* ============================================================
 * Baixar: aplica o que outros aparelhos mudaram
 * ============================================================ */

/* Decide se o registro do Drive substitui o daqui. Devolve true se mudou algo. */
async function aplicarRemoto(doc) {
  if (!doc || doc.formato !== DRIVE.FORMATO) return false;
  const tipo = doc.tipo;
  if (tipo !== 'placa' && tipo !== 'reparo') return false;
  const id = doc.apagado ? doc.id : doc.registro && doc.registro.id;
  if (!id) return false;

  const chave = tipo + ':' + id;
  const [local, pendente] = await Promise.all([
    Repositorio.sync.pegar(tipo, id),
    Repositorio.sync.itemDaFila(chave),
  ]);
  const quandoRemoto = String((doc.apagado ? doc.modificadoEm : doc.registro.modificadoEm) || '');
  const quandoLocal = String(
    pendente && pendente.op === 'apagar' ? pendente.em : (local && local.modificadoEm) || '');

  if (doc.apagado) {
    if (!local) {
      if (pendente) await Repositorio.sync.descartarDaFila(chave);
      return false;
    }
    if (pendente && quandoLocal > quandoRemoto) return false; // editado aqui depois
    await Repositorio.sync.remover(tipo, id);
    if (pendente) await Repositorio.sync.descartarDaFila(chave);
    if (tipo === 'reparo') {
      for (const f of (local.fotos || [])) {
        invalidarUrl(f.id);
        await Repositorio.sync.remover('foto', f.id);
      }
    }
    return true;
  }

  if (pendente) {
    // Mexido aqui e la: fica o mais recente. Empate fica com o daqui.
    if (quandoLocal >= quandoRemoto) return false;
    await Repositorio.sync.descartarDaFila(chave);
  } else if (local && String(local.modificadoEm || '') >= quandoRemoto) {
    return false;
  }
  await Repositorio.sync.aplicar(tipo, doc.registro);
  return true;
}

async function baixarDados(pastas) {
  const desde = await Repositorio.sync.lerMeta('ultimoPull');
  let q = "'" + pastas.dados + "' in parents and trashed=false";
  if (desde) {
    const corte = new Date(new Date(desde).getTime() - DRIVE.MARGEM_PULL_MS).toISOString();
    q += " and modifiedTime > '" + corte + "'";
  }
  const arquivos = await listarTodos(q, 'id, name, modifiedTime');
  let maior = desde || '';
  let mudou = 0;

  await emParalelo(arquivos, DRIVE.PARALELO, async f => {
    const r = await driveFetch(DRIVE.API + '/files/' + f.id + '?alt=media');
    let doc = null;
    try { doc = await r.json(); } catch (e) { return; }
    if (await aplicarRemoto(doc)) mudou++;
    const id = doc && (doc.apagado ? doc.id : doc.registro && doc.registro.id);
    if (id && doc.tipo) await Repositorio.sync.gravarMeta('arq:' + doc.tipo + ':' + id, f.id);
    if (f.modifiedTime > maior) maior = f.modifiedTime;
  });

  if (maior && maior !== desde) await Repositorio.sync.gravarMeta('ultimoPull', maior);
  return mudou;
}

/* Fotos citadas nos reparos daqui que ainda nao estao no aparelho. */
async function baixarFotosFaltando(pastas) {
  const [reparos, temAqui] = await Promise.all([
    Repositorio.reparos.todos(),
    transacionar(['arquivos'], 'readonly', tx => tx.objectStore('arquivos').getAllKeys()),
  ]);
  const existentes = new Set(temAqui);
  const faltando = [];
  for (const r of reparos) {
    for (const f of (r.fotos || [])) if (f && f.id && !existentes.has(f.id)) faltando.push(f.id);
  }
  let baixadas = 0;
  await emParalelo(faltando.slice(0, 60), DRIVE.PARALELO, async id => {
    const fid = await idNoDrive('foto:' + id, pastas.fotos, nomeDoArquivo('foto', id));
    if (!fid) return;
    const blob = await (await driveFetch(DRIVE.API + '/files/' + fid + '?alt=media')).blob();
    await Repositorio.sync.guardarFoto(id, blob);
    invalidarUrl(id);
    baixadas++;
  });
  return baixadas;
}

/* ============================================================
 * Orquestracao
 * ============================================================ */
const Sync = (() => {
  const estado = {
    fase: 'desligado',   // desligado | sem_config | conectado | precisa_login | sincronizando | ok | offline | erro
    ultimoOk: null,
    detalhe: '',
    pendentes: 0,
  };
  let rodando = null;
  let deNovo = false;
  let timer = null;
  const ouvintes = { estado: [], dados: [] };

  function conectado() {
    try { return localStorage.getItem(DRIVE.CHAVE_CONECTADO) === '1'; } catch (e) { return false; }
  }

  function configurado() {
    return TokenDrive.naPonte() || !!CONFIG_DRIVE.clientIdWeb;
  }

  function mudarFase(fase, detalhe) {
    estado.fase = fase;
    estado.detalhe = detalhe || '';
    if (fase === 'ok') estado.ultimoOk = new Date().toISOString();
    ouvintes.estado.forEach(f => { try { f(Object.assign({}, estado)); } catch (e) { } });
  }

  function faseDoErro(e) {
    const c = e && e.codigo;
    if (c === 'precisa_login' || c === 'cancelado' || c === 'sem_permissao') return 'precisa_login';
    if (c === 'sem_config') return 'sem_config';
    if (c === 'sem_rede' || (typeof navigator !== 'undefined' && navigator.onLine === false)) return 'offline';
    return 'erro';
  }

  async function contarPendentes() {
    try { estado.pendentes = (await Repositorio.sync.fila()).length; } catch (e) { }
  }

  async function rodada(interativo) {
    mudarFase('sincronizando');
    await TokenDrive.obter(!!interativo);
    let pastas;
    try {
      pastas = await garantirPastas();
    } catch (e) {
      if (e.status === 404) await esquecerPastas();
      throw e;
    }
    let mudou = 0;
    try {
      mudou += await baixarDados(pastas);
      await subirFila(pastas);
      mudou += await baixarFotosFaltando(pastas);
    } catch (e) {
      // Pasta guardada que nao existe mais (apagada no Drive).
      if (e.status === 404) await esquecerPastas();
      throw e;
    }
    await contarPendentes();
    mudarFase('ok');
    if (mudou) ouvintes.dados.forEach(f => { try { f(); } catch (e) { } });
  }

  function sincronizar(opcoes) {
    const interativo = !!(opcoes && opcoes.interativo);
    if (!conectado() && !interativo) return Promise.resolve();
    if (rodando) { deNovo = true; return rodando; }
    rodando = rodada(interativo)
      .catch(async e => {
        console.warn('[sync]', e);
        await contarPendentes();
        mudarFase(faseDoErro(e), e && e.message);
      })
      .finally(() => {
        rodando = null;
        if (deNovo) { deNovo = false; agendar(1500); }
      });
    return rodando;
  }

  /* Junta varios pedidos seguidos numa rodada so. */
  function agendar(ms) {
    if (!conectado()) return;
    if (estado.fase === 'precisa_login' || estado.fase === 'sem_config') return;
    clearTimeout(timer);
    timer = setTimeout(() => sincronizar(), ms == null ? 3000 : ms);
  }

  /* Chamado no clique "Conectar": abre o login do Google. */
  async function conectar() {
    if (!configurado()) { mudarFase('sem_config'); return false; }
    try {
      await TokenDrive.obter(true);
    } catch (e) {
      mudarFase(faseDoErro(e), e && e.message);
      return false;
    }
    const primeiraVez = !conectado();
    try { localStorage.setItem(DRIVE.CHAVE_CONECTADO, '1'); } catch (e) { }
    if (primeiraVez) await Repositorio.sync.enfileirarTudo();
    await sincronizar();
    return estado.fase === 'ok';
  }

  /* Para de sincronizar. Os dados do aparelho e do Drive ficam como estao. */
  async function desconectar() {
    clearTimeout(timer);
    try { localStorage.removeItem(DRIVE.CHAVE_CONECTADO); } catch (e) { }
    TokenDrive.revogar();
    await Repositorio.sync.limparMeta();
    mudarFase('desligado');
  }

  function iniciar() {
    // Os gatilhos ficam ligados sempre; agendar() ignora enquanto o
    // Drive nao estiver conectado.
    window.addEventListener('oficina:mudou', () => agendar(3000));
    window.addEventListener('online', () => agendar(1000));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') agendar(500);
    });
    // Puxa o que os outros aparelhos mudaram mesmo sem mexer em nada aqui.
    setInterval(() => {
      if (document.visibilityState !== 'hidden') agendar(0);
    }, 3 * 60 * 1000);

    if (!configurado()) { mudarFase('sem_config'); return; }
    // Na web, carrega o script do Google ja: o clique em "Conectar" precisa
    // abrir a janela de login na hora, senao o navegador bloqueia o popup.
    TokenDrive.preparar();
    if (!conectado()) { mudarFase('desligado'); return; }
    mudarFase('conectado');
    agendar(1200);
  }

  return {
    estado: () => Object.assign({}, estado),
    conectado,
    configurado,
    iniciar,
    conectar,
    desconectar,
    sincronizar: () => sincronizar({ interativo: true }),
    agendar,
    aoMudarEstado: f => ouvintes.estado.push(f),
    aoMudarDados: f => ouvintes.dados.push(f),
  };
})();
