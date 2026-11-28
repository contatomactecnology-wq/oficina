'use strict';

/* ============================================================
 * Oficina — aplicacao.
 * Telas: busca (raiz), lista, placa, etiqueta, editor de placa,
 *        editor de reparo.
 * ============================================================ */

document.documentElement.dataset.loadedapp = '1';

/* ---------- atalhos ---------- */
const $ = id => document.getElementById(id);
const tela = id => $(id);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(valor) {
  return String(valor == null ? '' : valor).replace(/[&<>"']/g, c => ESCAPES[c]);
}

/* ---------- estado ---------- */
const Estado = {
  pilha: [],
  placas: [],
  reparos: [],
  reparosPorPlaca: new Map(),
  placaAtualId: null,
  placaEmEdicao: null,
  reparoEmEdicao: null,
  fotosOrfas: [],      // fotos novas, ainda nao salvas em nenhum reparo
  fotosRemovidas: [],  // fotos ja salvas que o usuario tirou; so somem ao salvar
  termoBusca: '',
  filtroLista: 'todas',
};

/* ---------- avisos ---------- */
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}

/* Um modal por vez. `recusarModal` fecha o que estiver aberto como
   "Cancelar" e solta os ouvintes. Sem isso, fechar pelo voltar do
   Android ou pelo Esc deixava a pergunta pendente com os ouvintes
   presos, e o OK do modal seguinte aceitava as duas de uma vez
   (ex.: um "Excluir placa?" esquecido era executado depois). */
let recusarModal = null;

function abrirModal(titulo, corpoHTML, rotuloOk, lerValor, valorRecusa) {
  if (recusarModal) recusarModal();
  return new Promise(resolve => {
    $('modal-titulo').textContent = titulo;
    $('modal-corpo').innerHTML = corpoHTML;
    const ok = $('modal-ok');
    const cancelar = $('modal-cancelar');
    ok.textContent = rotuloOk;

    function fechar(valor) {
      $('modal-overlay').hidden = true;
      ok.removeEventListener('click', aceitar);
      cancelar.removeEventListener('click', recusar);
      recusarModal = null;
      resolve(valor);
    }
    function aceitar() { fechar(lerValor()); }
    function recusar() { fechar(valorRecusa); }

    recusarModal = recusar;
    ok.addEventListener('click', aceitar);
    cancelar.addEventListener('click', recusar);
    $('modal-overlay').hidden = false;
  });
}

function confirmar(titulo, texto, rotuloOk) {
  return abrirModal(titulo, '<p>' + esc(texto) + '</p>', rotuloOk || 'Confirmar', () => true, false);
}

function perguntar(titulo, rotulo, valorInicial) {
  const promessa = abrirModal(titulo,
    '<p>' + esc(rotulo) + '</p><input id="modal-input" type="text" autocomplete="off">',
    'Salvar', () => $('modal-input').value.trim(), null);
  const campo = $('modal-input');
  campo.value = valorInicial || '';
  campo.addEventListener('keydown', e => { if (e.key === 'Enter') $('modal-ok').click(); });
  setTimeout(() => { campo.focus(); campo.select(); }, 60);
  return promessa;
}

function modalAberto() {
  return !$('modal-overlay').hidden;
}

/* ---------- navegacao ---------- */
/* `pilha` e o historico de telas; o voltar desempilha.
   irPara(nome)            empilha (ou volta ate `nome`, se ja estiver nela)
   irPara(nome, [..])      troca a pilha inteira pela lista dada */
function irPara(nome, pilhaNova) {
  if (Array.isArray(pilhaNova)) Estado.pilha = pilhaNova.slice();
  else {
    const i = Estado.pilha.lastIndexOf(nome);
    Estado.pilha = i >= 0 ? Estado.pilha.slice(0, i + 1) : Estado.pilha.concat(nome);
  }
  mostrarTela(nome);
}

function mostrarTela(nome) {
  ['busca', 'lista', 'placa', 'etiqueta', 'editar-placa', 'editar-reparo'].forEach(id => {
    tela('tela-' + id).classList.toggle('ativa', id === nome);
  });

  // Tira o foco ao sair da busca para o teclado nao cobrir a lista.
  if (nome !== 'busca' && document.activeElement === $('input-busca')) {
    $('input-busca').blur();
  }
}

/* Desempilha sem perder o resto do historico e redesenha a tela de
   destino, que pode ter mudado enquanto estava escondida. */
function voltar() {
  if (Estado.pilha.length <= 1) return false;
  Estado.pilha.pop();
  const atual = Estado.pilha[Estado.pilha.length - 1];
  mostrarTela(atual);
  if (atual === 'busca') renderBusca();
  else if (atual === 'lista') renderLista();
  else if (atual === 'placa') renderPlaca(Estado.placaAtualId);
  return true;
}

/* Chamado pelo botao voltar do Android (WebOficinaPage). */
window.__oficinaVoltar = function () {
  if (modalAberto()) {
    if (recusarModal) recusarModal();
    else $('modal-overlay').hidden = true;
    return true;
  }
  if (!$('visualizador').hidden) {
    fecharVisualizador();
    return true;
  }
  // Confirmacao antes de fechar um formulario em edicao.
  if (Estado.pilha[Estado.pilha.length - 1] === 'editar-reparo' && Estado.reparoEmEdicao) {
    confirmar('Descartar reparo?', 'As alterações não salvas serão perdidas.', 'Descartar').then(async ok => {
      if (ok) { await descartarEdicaoReparo(); voltar(); }
    });
    return true;
  }
  if (Estado.pilha[Estado.pilha.length - 1] === 'editar-placa' && Estado.placaEmEdicao) {
    Estado.placaEmEdicao = null;
    voltar();
    return true;
  }
  return voltar();
};

/* ---------- carga de dados ---------- */
async function carregarTudo() {
  const [placas, reparos] = await Promise.all([
    Repositorio.placas.todas(),
    Repositorio.reparos.todos(),
  ]);
  Estado.placas = placas || [];
  Estado.reparos = reparos || [];
  indexarReparos();
}

function indexarReparos() {
  Estado.reparosPorPlaca = new Map();
  for (const r of Estado.reparos) {
    if (!Estado.reparosPorPlaca.has(r.placaId)) Estado.reparosPorPlaca.set(r.placaId, []);
    Estado.reparosPorPlaca.get(r.placaId).push(r);
  }
  for (const lista of Estado.reparosPorPlaca.values()) {
    lista.sort((a, b) => (b.data || '').localeCompare(a.data || '') ||
      (b.criadoEm || '').localeCompare(a.criadoEm || ''));
  }
}

function reparosDaPlaca(placaId) {
  return Estado.reparosPorPlaca.get(placaId) || [];
}

function placaPorId(id) {
  return Estado.placas.find(p => p.id === id) || null;
}

/* ============================================================
 * BUSCA — a tela que abre o app.
 * O objetivo e achar a placa pelo numero da etiqueta em poucos toques.
 * ============================================================ */

function camposDeBuscaDaPlaca(p) {
  return [p.codigo, p.cliente, p.contato, p.tipo, p.marca, p.modelo, p.serie, p.cor, p.acessorios];
}

/* "OS-0001" vira "OS-1". A etiqueta impressa pode ter beeno
   digitada sem os zeros a esquerda ("OS-1"), e o usuario nao deve
   precisa lembrar a largura da numeracao. */
function codigoCompacto(codigo) {
  return normalizarCodigo(codigo).replace(/\d+$/, d => String(parseInt(d, 10)));
}

/* Devolve os reparos em que o termo aparece (defeito, solução, peças...). */
function reparosQueCasam(placaId, termos) {
  const achados = [];
  for (const r of reparosDaPlaca(placaId)) {
    const alvo = semAcento([
      r.defeito, r.diagnostico, r.solucao, r.observacoes, resumoComponentes(r),
    ].join(' '));
    if (termos.every(t => alvo.indexOf(t) >= 0)) achados.push(r);
  }
  return achados;
}

function buscar(termo) {
  const bruto = limpar(termo);
  if (!bruto) return [];

  const q = semAcento(bruto);
  const termos = q.split(/\s+/).filter(Boolean);
  // So numeros e o caso da etiqueta lida da placa: "42" acha "OS-0042".
  // Nesse modo a busca ignora texto livre, senao o numero casa dentro de
  // qualquer palavra ("1" dentro de "Philips") e a lista vira ruido.
  const soNumeros = /^\d+$/.test(q);
  const numeros = soNumeros ? [String(parseInt(q, 10))] : [];

  const achados = [];

  for (const p of Estado.placas) {
    const codigo = normalizarCodigo(p.codigo);
    const curto = codigoCompacto(codigo);
    // `termos` vem de semAcento(), ou seja, ja esta em minusculas.
    const codigoMinus = codigo.toLowerCase();
    const curtoMinus = curto.toLowerCase();

    let viaCodigo = false;
    if (soNumeros) {
      viaCodigo = numeros.some(n => curto.endsWith('-' + n));
    } else {
      viaCodigo = termos.every(t => codigoMinus.indexOf(t) >= 0 || curtoMinus.indexOf(t) >= 0);
    }

    let reparos = [];

    if (!viaCodigo) {
      if (soNumeros) continue;
      const alvo = semAcento(camposDeBuscaDaPlaca(p).join(' ') + ' ' + (p.observacoes || ''));
      if (!termos.every(t => alvo.indexOf(t) >= 0)) {
        reparos = reparosQueCasam(p.id, termos);
        if (!reparos.length) continue;
      }
    }

    // codigo exato primeiro, depois os mais recentes
    achados.push({
      placa: p,
      viaCodigo,
      reparos,
      peso: (codigo === normalizarCodigo(bruto) ? 0 : viaCodigo ? 1 : 2),
    });
  }

  achados.sort((a, b) => a.peso - b.peso ||
    String(b.placa.modificadoEm || '').localeCompare(String(a.placa.modificadoEm || '')));
  return achados;
}

function itemPlacaHTML(a, termo) {
  const p = a.placa;
  const reparos = reparosDaPlaca(p.id);
  const titulo = p.cliente || resumoAparelho(p) || 'Sem identificação';
  const sub = p.cliente ? resumoAparelho(p) : (p.contato || '');
  const recentes = reparos.slice(0, 1);
  const fotoId = recentes.length && recentes[0].fotos.length ? recentes[0].fotos[0].id : '';

  let extra = '';
  if (a.reparos && a.reparos.length) {
    const r = a.reparos[0];
    const partes = [r.defeito, r.solucao, resumoComponentes(r)].filter(Boolean).join(' · ');
    extra = '<div class="item-sub" style="color:var(--accent)">↳ ' + esc(destacar(partes, termo, 90)) + '</div>';
  }

  return '<div class="item-placa" data-ir="' + esc(p.id) + '">' +
    '<div class="item-codigo">' + esc(destacar(p.codigo || '---', termo)) + '</div>' +
    '<div class="item-info">' +
    '<div class="item-titulo">' + esc(destacar(titulo, termo)) + '</div>' +
    (sub ? '<div class="item-sub">' + esc(destacar(sub, termo)) + '</div>' : '') +
    extra +
    '</div>' +
    (fotoId ? '<img class="item-foto" data-foto="' + esc(fotoId) + '" alt="">' : '') +
    '<div class="item-dir"><span class="et-status et-' + esc(p.status) + '">' +
    esc(nomeStatus(STATUS_PLACA, p.status)) + '</span></div>' +
    '</div>';
}

/* Realça o termo encontrado, sem quebrar o HTML. */
function destacar(texto, termo, limite) {
  const original = String(texto == null ? '' : texto);
  if (!termo) return esc(original.slice(0, limite || 120));
  const q = semAcento(limpar(termo));
  if (!q) return esc(original.slice(0, limite || 120));

  const fonte = semAcento(original);
  const i = fonte.indexOf(q);
  if (i < 0) return esc(original.slice(0, limite || 120));

  const inicio = Math.max(0, i - 25);
  const fim = Math.min(original.length, i + q.length + 55);
  const trecho = original.slice(inicio, fim);
  return (inicio > 0 ? '…' : '') +
    esc(trecho.slice(0, i - inicio)) +
    '<mark>' + esc(trecho.slice(i - inicio, i - inicio + q.length)) + '</mark>' +
    esc(trecho.slice(i - inicio + q.length)) +
    (fim < original.length ? '…' : '');
}

function renderBusca() {
  const termo = Estado.termoBusca;
  const cont = $('busca-resultados');
  const vazio = $('busca-vazia');

  if (!limpar(termo)) {
    cont.innerHTML = renderAtividadeRecente();
    vazio.hidden = true;
    hidratarFotos(cont);
    return;
  }

  const achados = buscar(termo);
  if (!achados.length) {
    cont.innerHTML = '';
    vazio.hidden = false;
    return;
  }
  vazio.hidden = true;
  cont.innerHTML = achados.map(a => itemPlacaHTML(a, termo)).join('');
  hidratarFotos(cont);
}

/* Sem busca: mostra o que foi mexido por ultimo. */
function renderAtividadeRecente() {
  const ordenadas = Estado.placas.slice().sort((a, b) =>
    String(b.modificadoEm || '').localeCompare(String(a.modificadoEm || '')));
  if (!ordenadas.length) {
    return '<div class="vazio" style="min-height:220px">' +
      '<p class="vazio-titulo">Nenhuma placa ainda</p>' +
      '<p class="vazio-sub">Toque em "+ Nova placa" para registrar a primeira.</p></div>';
  }
  return '<div class="secao-titulo" style="padding-left:2px"><h3>Movimento recente</h3></div>' +
    ordenadas.slice(0, 25).map(p => {
      const reparos = reparosDaPlaca(p.id);
      const sub = p.cliente || resumoAparelho(p) || p.contato || '';
      const quando = tempoRelativo(p.modificadoEm);
      return '<div class="item-placa" data-ir="' + esc(p.id) + '">' +
        '<div class="item-codigo">' + esc(p.codigo || '---') + '</div>' +
        '<div class="item-info">' +
        '<div class="item-titulo">' + esc(sub) + '</div>' +
        '<div class="item-sub">' + esc(resumoAparelho(p) || 'sem dados do aparelho') +
        ' · ' + reparos.length + ' reparo' + (reparos.length === 1 ? '' : 's') + '</div>' +
        '</div>' +
        '<div class="item-dir"><span class="item-sub">' + esc(quando) + '</span>' +
        '<span class="et-status et-' + esc(p.status) + '">' +
        esc(nomeStatus(STATUS_PLACA, p.status)) + '</span></div>' +
        '</div>';
    }).join('');
}

/* Preenche os <img data-foto="..."> com o blob do IndexedDB. */
function hidratarFotos(raiz) {
  const imgs = (raiz || document).querySelectorAll('img[data-foto]:not([data-hidratado])');
  imgs.forEach(async img => {
    img.setAttribute('data-hidratado', '1');
    const url = await urlDaFoto(img.getAttribute('data-foto'));
    if (url) img.src = url;
    else img.style.display = 'none';
  });
}

/* ============================================================
 * LISTA
 * ============================================================ */

function renderFiltros() {
  const barra = $('barra-filtros');
  const opcoes = [{ id: 'todas', nome: 'Todas' }].concat(STATUS_PLACA);
  barra.innerHTML = opcoes.map(o =>
    '<button class="filtro' + (Estado.filtroLista === o.id ? ' ativo' : '') +
    '" data-filtro="' + esc(o.id) + '">' + esc(o.nome) + '</button>').join('');
}

function renderLista() {
  renderFiltros();
  const cont = $('lista-container');
  let placas = Estado.placas.slice();

  if (Estado.filtroLista !== 'todas') {
    placas = placas.filter(p => p.status === Estado.filtroLista);
  }
  placas.sort((a, b) => String(b.modificadoEm || '').localeCompare(String(a.modificadoEm || '')));

  if (!placas.length) {
    cont.innerHTML = '<div class="vazio" style="min-height:200px">' +
      '<p class="vazio-titulo">Nada por aqui</p>' +
      '<p class="vazio-sub">Nenhuma placa neste filtro.</p></div>';
    return;
  }

  cont.innerHTML = placas.map(p => {
    const reparos = reparosDaPlaca(p.id);
    const aparelho = resumoAparelho(p);
    const ultimo = reparos[0];
    const fotoId = ultimo && ultimo.fotos.length ? ultimo.fotos[0].id : '';
    // Linha 1: cliente (ou o aparelho, se ainda nao houver cliente).
    // Linha 2: aparelho + quantos reparos a placa ja passou.
    const titulo = p.cliente || aparelho || 'Sem identificação';
    const sub = [p.cliente ? aparelho : '', reparos.length + ' reparo' + (reparos.length === 1 ? '' : 's')]
      .filter(Boolean).join(' · ');
    return '<div class="item-placa" data-ir="' + esc(p.id) + '">' +
      '<div class="item-codigo">' + esc(p.codigo || '---') + '</div>' +
      '<div class="item-info">' +
      '<div class="item-titulo">' + esc(titulo) + '</div>' +
      (sub ? '<div class="item-sub">' + esc(sub) + '</div>' : '') +
      '</div>' +
      (fotoId ? '<img class="item-foto" data-foto="' + esc(fotoId) + '" alt="">' : '') +
      '<div class="item-dir"><span class="et-status et-' + esc(p.status) + '">' +
      esc(nomeStatus(STATUS_PLACA, p.status)) + '</span></div>' +
      '</div>';
  }).join('');
  hidratarFotos(cont);
}

/* ============================================================
 * DETALHE DA PLACA
 * ============================================================ */

function renderPlaca(id) {
  const p = placaPorId(id);
  if (!p) { toast('Placa não encontrada.'); voltar(); return; }

  Estado.placaAtualId = id;
  $('placa-titulo').textContent = p.codigo || 'Placa';

  const reparos = reparosDaPlaca(id);
  $('reparos-contador').textContent = reparos.length;

  $('placa-corpo').innerHTML =
    '<div class="cartao">' +
    '<div class="placa-codigo-grande">' + esc(p.codigo || 'sem código') + '</div>' +
    '<p class="placa-cliente">' + esc(p.cliente || 'Sem cliente informado') + '</p>' +
    '<p class="placa-aparelho">' + esc(resumoAparelho(p) || 'Dados do aparelho não preenchidos') + '</p>' +
    '<span class="et-status et-' + esc(p.status) + '">' +
    esc(nomeStatus(STATUS_PLACA, p.status)) + '</span>' +
    gradeDados([
      ['Contato', p.contato],
      ['Nº de série', p.serie],
      ['Tipo', p.tipo],
      ['Marca', p.marca],
      ['Modelo', p.modelo],
      ['Cor', p.cor],
      ['Acessórios', p.acessorios],
    ], [p.observacoes ? ['Observações de entrada', p.observacoes] : null]) +
    '</div>';

  const cont = $('reparos-container');
  if (!reparos.length) {
    cont.innerHTML = '<div class="vazio" style="min-height:160px">' +
      '<p class="vazio-titulo">Nenhum reparo ainda</p>' +
      '<p class="vazio-sub">Toque em "+" para registrar o primeiro reparo desta placa.</p></div>';
    return;
  }

  cont.innerHTML = reparos.map(r => {
    const pecas = resumoComponentes(r);
    const total = totalDoReparo(r);
    const fotos = r.fotos || [];
    return '<div class="item-reparo" data-reparo="' + esc(r.id) + '">' +
      '<div class="reparo-cabecalho">' +
      '<span class="reparo-data">' + esc(formatarData(r.data)) + '</span>' +
      (total > 0 ? '<span class="reparo-valor">' + esc(formatarMoeda(total)) + '</span>' : '') +
      '<span class="et-status et-' + esc(r.status) + '">' +
      esc(nomeStatus(STATUS_REPARO, r.status)) + '</span>' +
      '</div>' +
      (r.defeito ? '<p class="reparo-texto"><b>Defeito</b>' + esc(r.defeito) + '</p>' : '') +
      (r.solucao ? '<p class="reparo-texto"><b>Solução</b>' + esc(r.solucao) + '</p>' : '') +
      (pecas ? '<p class="reparo-texto"><b>Componentes</b>' + esc(pecas) + '</p>' : '') +
      (fotos.length
        ? '<div class="mini-fotos">' + fotos.slice(0, 6).map(f =>
          '<img data-foto="' + esc(f.id) + '" alt="" data-ver-foto="' + esc(f.id) + '">').join('') +
        (fotos.length > 6 ? '<div class="item-foto" style="display:grid;place-items:center;font-size:12px;color:var(--muted)">+' +
          (fotos.length - 6) + '</div>' : '') + '</div>'
        : '') +
      '</div>';
  }).join('');
  hidratarFotos(cont);
}

/* `pares` vai em duas colunas; `largos` ocupa a linha inteira
   (texto livre, que nao cabe estreito). */
function gradeDados(pares, largos) {
  const normais = (pares || []).filter(x => x && x[1]).map(x => [x[0], x[1], false]);
  const inteiros = (largos || []).filter(Boolean).map(x => [x[0], x[1], true]);
  const todos = normais.concat(inteiros);
  if (!todos.length) return '';
  return '<div class="grade-dados">' + todos.map(d => {
    const longo = d[2] || String(d[1]).length > 46;
    return '<div class="dado' + (longo ? ' dado-largo' : '') + '">' +
      '<div class="dado-rot">' + esc(d[0]) + '</div>' +
      '<div class="dado-val' + (longo ? ' livre' : '') + '">' + esc(d[1]) + '</div></div>';
  }).join('') + '</div>';
}

/* ============================================================
 * ETIQUETA
 * ============================================================ */

function renderEtiqueta(id) {
  const p = placaPorId(id);
  if (!p) return;
  $('etiqueta-area').innerHTML =
    '<div class="etiqueta-papel">' +
    '<div class="etiqueta-oficina">Oficina</div>' +
    '<div class="etiqueta-codigo">' + esc(p.codigo || 'SEM CODIGO') + '</div>' +
    '<div class="etiqueta-linha"></div>' +
    '<div class="etiqueta-sub">' + esc(resumoAparelho(p) || '') + '</div>' +
    '</div>' +
    '<p class="etiqueta-dica">Imprima ou copie este código e cole na placa. ' +
    'Depois é só abrir o app e digitar o número.</p>' +
    '<button class="btn btn-secundario" id="btn-imprimir">Imprimir etiqueta</button>';
  $('btn-imprimir').addEventListener('click', () => window.print());
}

/* ============================================================
 * EDITOR DE PLACA
 * ============================================================ */

/* Monta um grupo de "chips" (escolha unica).
   O ouvinte e preso uma vez so: o editor e reaberto muitas vezes e,
   se cada abertura adicionasse outro, o clique passaria a disparar
   N vezes conforme o uso do app. */
function montarChips(container, opcoes, selecionado, aoEscolher) {
  container.innerHTML = opcoes.map(o => {
    const id = typeof o === 'string' ? o : o.id;
    const nome = typeof o === 'string' ? o : o.nome;
    return '<button type="button" class="chip' + (id === selecionado ? ' ativo' : '') +
      '" data-valor="' + esc(id) + '">' + esc(nome) + '</button>';
  }).join('');

  if (container.dataset.ouvinte === '1') return;
  container.dataset.ouvinte = '1';
  container.addEventListener('click', ev => {
    const chip = ev.target.closest('.chip');
    if (!chip) return;
    container.querySelectorAll('.chip').forEach(c => c.classList.toggle('ativo', c === chip));
    if (container._aoEscolher) container._aoEscolher(chip.getAttribute('data-valor'));
  });
  container._aoEscolher = aoEscolher;
}

async function abrirEditorPlaca(id) {
  Estado.placaEmEdicao = id || null;

  if (id) {
    const p = placaPorId(id);
    if (!p) { toast('Placa não encontrada.'); return; }
    $('ep-titulo').textContent = 'Editar placa';
    $('ep-codigo').value = p.codigo;
    $('ep-cliente').value = p.cliente;
    $('ep-contato').value = p.contato;
    $('ep-marca').value = p.marca;
    $('ep-modelo').value = p.modelo;
    $('ep-serie').value = p.serie;
    $('ep-cor').value = p.cor;
    $('ep-acessorios').value = p.acessorios;
    $('ep-obs').value = p.observacoes;
    montarChips($('ep-status'), STATUS_PLACA, p.status);
    montarChips($('ep-tipo'), TIPOS, p.tipo);
    $('btn-ep-excluir').hidden = false;
  } else {
    $('ep-titulo').textContent = 'Nova placa';
    $('ep-codigo').value = await gerarProximoCodigo(Estado.placas);
    ['ep-cliente', 'ep-contato', 'ep-marca', 'ep-modelo', 'ep-serie', 'ep-cor', 'ep-acessorios', 'ep-obs']
      .forEach(c => { $(c).value = ''; });
    montarChips($('ep-status'), STATUS_PLACA, 'aberta');
    montarChips($('ep-tipo'), TIPOS, '');
    $('btn-ep-excluir').hidden = true;
  }

  irPara('editar-placa');
}

function lerFormPlaca() {
  const ativo = c => {
    const el = c.querySelector('.chip.ativo');
    return el ? el.getAttribute('data-valor') : '';
  };
  return {
    codigo: normalizarCodigo($('ep-codigo').value),
    status: ativo($('ep-status')) || 'aberta',
    cliente: limpar($('ep-cliente').value),
    contato: limpar($('ep-contato').value),
    tipo: ativo($('ep-tipo')),
    marca: limpar($('ep-marca').value),
    modelo: limpar($('ep-modelo').value),
    serie: limpar($('ep-serie').value),
    cor: limpar($('ep-cor').value),
    acessorios: limpar($('ep-acessorios').value),
    observacoes: limpar($('ep-obs').value),
  };
}

async function salvarPlaca() {
  const dados = lerFormPlaca();
  if (!dados.codigo) { toast('Informe o código da etiqueta.'); $('ep-codigo').focus(); return; }

  const editando = Estado.placaEmEdicao;
  const existente = placaPorId(editando);

  // Duas placas com o mesmo numero confundem a busca pela etiqueta:
  // avisa, mas deixa salvar (ex.: placa que voltou com etiqueta antiga).
  const outra = await Repositorio.placas.porCodigo(dados.codigo);
  if (outra && outra.id !== editando) {
    const seguir = await confirmar(
      'Código já existe',
      'A etiqueta ' + dados.codigo + ' já está na placa de ' +
      (outra.cliente || 'sem cliente') + '. Salvar mesmo assim?',
      'Salvar assim'
    );
    if (!seguir) return;
  }

  const placa = existente
    ? Object.assign({}, existente, dados, {
      modificadoEm: new Date().toISOString(),
      entregueEm: dados.status === 'entregue' ? (existente.entregueEm || new Date().toISOString()) : null,
    })
    : novaPlaca(dados);

  try {
    await Repositorio.placas.salvar(placa);
  } catch (e) {
    console.error(e);
    toast('Não foi possível salvar a placa.');
    return;
  }
  if (!existente) await registrarCodigoUsado(placa.codigo);
  Estado.placaEmEdicao = null;
  await carregarTudo();

  toast(existente ? 'Placa atualizada.' : 'Placa ' + placa.codigo + ' cadastrada.');
  voltarParaFicha(placa.id);
}

async function excluirPlaca(id) {
  const p = placaPorId(id);
  if (!p) return;
  const reparos = reparosDaPlaca(id);
  const fotos = reparos.reduce((n, r) => n + ((r.fotos || []).length), 0);
  const ok = await confirmar(
    'Excluir placa?',
    'A placa ' + p.codigo + ', seus ' + reparos.length + ' reparo(s) e ' + fotos +
    ' foto(s) serão apagados. Não dá para desfazer.',
    'Excluir'
  );
  if (!ok) return;

  for (const r of reparos) {
    for (const f of (r.fotos || [])) await apagarFoto(f.id);
    await Repositorio.reparos.apagar(r.id);
  }
  await Repositorio.placas.apagar(id);
  await carregarTudo();
  Estado.placaEmEdicao = null;
  toast('Placa excluída.');
  irPara('lista', ['busca', 'lista']);
  renderLista();
  renderBusca();
}

/* ============================================================
 * EDITOR DE REPARO
 * ============================================================ */

async function abrirEditorReparo(placaId, reparoId) {
  const p = placaPorId(placaId);
  if (!p) { toast('Placa não encontrada.'); return; }

  if (reparoId) {
    const r = await Repositorio.reparos.porId(reparoId);
    if (!r) { toast('Reparo não encontrado.'); return; }
    Estado.reparoEmEdicao = JSON.parse(JSON.stringify(r));
    Estado.fotosOrfas = [];
    Estado.fotosRemovidas = [];
    $('er-titulo').textContent = 'Editar reparo';
    $('btn-er-excluir').hidden = false;
  } else {
    Estado.reparoEmEdicao = novoReparo(placaId);
    Estado.fotosOrfas = [];
    Estado.fotosRemovidas = [];
    $('er-titulo').textContent = 'Novo reparo';
    $('btn-er-excluir').hidden = true;
  }

  const r = Estado.reparoEmEdicao;
  $('er-data').value = r.data || hojeISO();
  $('er-defeito').value = r.defeito || '';
  $('er-diagnostico').value = r.diagnostico || '';
  $('er-solucao').value = r.solucao || '';
  $('er-obs').value = r.observacoes || '';
  $('er-pecas').value = r.valores && r.valores.pecas ? formatarMoeda(r.valores.pecas) : '';
  $('er-maodeobra').value = r.valores && r.valores.maoDeObra ? formatarMoeda(r.valores.maoDeObra) : '';
  montarChips($('er-status'), STATUS_REPARO, r.status);

  renderComponentes();
  renderFotos();
  atualizarTotal();
  irPara('editar-reparo');
}

function renderComponentes() {
  const r = Estado.reparoEmEdicao;
  if (!r) return;
  const box = $('er-componentes');
  box.innerHTML = (r.componentes || []).map((c, i) =>
    '<div class="comp-linha" data-i="' + i + '">' +
    '<input type="text" placeholder="Componente (ex: SMPS 0605)" data-campo="nome" value="' + esc(c.nome || '') + '">' +
    '<input type="text" inputmode="numeric" placeholder="Qtd" data-campo="qtd" value="' + esc(c.qtd || '') + '">' +
    '<button type="button" class="comp-remover" data-remover="' + i + '" aria-label="Remover">&times;</button>' +
    '</div>').join('');
  $('er-componentes-vazio').hidden = (r.componentes || []).length > 0;
}

function renderFotos() {
  const r = Estado.reparoEmEdicao;
  if (!r) return;
  const box = $('er-fotos');
  const fotos = r.fotos || [];
  box.innerHTML = fotos.map(f =>
    '<div class="foto-item" data-ver-foto="' + esc(f.id) + '">' +
    '<img data-foto="' + esc(f.id) + '" alt="Foto do reparo">' +
    '<button type="button" class="foto-remover" data-remover-foto="' + esc(f.id) + '" aria-label="Remover foto">&times;</button>' +
    '</div>').join('');
  hidratarFotos(box);
}

function atualizarTotal() {
  const pecas = parseMoeda($('er-pecas').value);
  const mao = parseMoeda($('er-maodeobra').value);
  $('er-total').textContent = formatarMoeda(pecas + mao);
}

function abrirSeletorFotos(comCamera) {
  const input = $('input-foto');
  if (comCamera) input.setAttribute('capture', 'environment');
  else input.removeAttribute('capture');
  input.click();
}

async function adicionarFotos(lista) {
  const r = Estado.reparoEmEdicao;
  if (!r || !lista || !lista.length) return;
  try {
    toast('Processando foto...');
    const novas = await adicionarFotosDoInput(lista, r.placaId);
    if (!novas.length) { toast('Nenhuma foto válida.'); return; }
    r.fotos = (r.fotos || []).concat(novas);
    Estado.fotosOrfas = Estado.fotosOrfas.concat(novas.map(f => f.id));
    renderFotos();
    toast(novas.length + (novas.length === 1 ? ' foto adicionada.' : ' fotos adicionadas.'));
  } catch (e) {
    console.error(e);
    toast('Não foi possível processar a foto.');
  }
}

/* Foto nova (ainda nao salva) sai do banco na hora. Foto que ja era do
   reparo so e apagada quando o reparo for salvo: se o usuario cancelar a
   edicao, ela continua la. */
function removerFoto(id) {
  const r = Estado.reparoEmEdicao;
  if (!r) return;
  r.fotos = (r.fotos || []).filter(f => f.id !== id);
  if (Estado.fotosOrfas.indexOf(id) >= 0) {
    Estado.fotosOrfas = Estado.fotosOrfas.filter(x => x !== id);
    apagarFoto(id);
  } else {
    Estado.fotosRemovidas = Estado.fotosRemovidas.concat(id);
  }
  renderFotos();
}

async function descartarOrfas() {
  for (const id of Estado.fotosOrfas) {
    try { await apagarFoto(id); } catch (e) { }
  }
  Estado.fotosOrfas = [];
}

/* Sai do editor sem salvar: apaga as fotos novas e esquece as remocoes. */
async function descartarEdicaoReparo() {
  await descartarOrfas();
  Estado.fotosRemovidas = [];
  Estado.reparoEmEdicao = null;
}

function lerFormReparo() {
  const r = Estado.reparoEmEdicao;
  const ativo = c => {
    const el = c.querySelector('.chip.ativo');
    return el ? el.getAttribute('data-valor') : 'aberto';
  };
  r.data = $('er-data').value || hojeISO();
  r.status = ativo($('er-status'));
  r.defeito = limpar($('er-defeito').value);
  r.diagnostico = limpar($('er-diagnostico').value);
  r.solucao = limpar($('er-solucao').value);
  r.observacoes = limpar($('er-obs').value);
  r.valores = { pecas: parseMoeda($('er-pecas').value), maoDeObra: parseMoeda($('er-maodeobra').value) };
  r.componentes = (r.componentes || [])
    .filter(c => limpar(c.nome))
    .map(c => ({ nome: limpar(c.nome), qtd: String(c.qtd || '').trim() }));
  r.modificadoEm = new Date().toISOString();
  return r;
}

async function salvarReparo() {
  const r = lerFormReparo();
  if (!r.defeito && !r.diagnostico && !r.solucao && !(r.fotos || []).length) {
    toast('Descreva o defeito ou anexe uma foto.');
    return;
  }
  try {
    await Repositorio.reparos.salvar(r);
  } catch (e) {
    console.error(e);
    toast('Não foi possível salvar o reparo.');
    return;
  }
  // As fotos novas agora pertencem ao reparo salvo; as removidas saem de vez.
  for (const id of Estado.fotosRemovidas) {
    try { await apagarFoto(id); } catch (e) { }
  }
  Estado.fotosOrfas = [];
  Estado.fotosRemovidas = [];
  Estado.reparoEmEdicao = null;
  await carregarTudo();

  // A placa reflete o reparo mais recente. Editar um reparo antigo do
  // historico nao mexe no status atual da placa.
  const p = placaPorId(r.placaId);
  const maisRecente = reparosDaPlaca(r.placaId)[0];
  if (p && maisRecente && maisRecente.id === r.id) {
    const destino = PLACA_PELO_REPARO[r.status] || p.status;
    if (destino !== p.status) {
      p.status = destino;
      p.modificadoEm = new Date().toISOString();
      p.entregueEm = destino === 'entregue' ? (p.entregueEm || new Date().toISOString()) : null;
      await Repositorio.placas.salvar(p);
      await carregarTudo();
    }
  }

  toast('Reparo salvo.');
  voltarParaFicha(r.placaId);
}

async function excluirReparo(id) {
  const r = await Repositorio.reparos.porId(id);
  if (!r) return;
  const ok = await confirmar('Excluir reparo?',
    'O registro de ' + formatarData(r.data) + ' e suas fotos serão apagados.',
    'Excluir');
  if (!ok) return;

  for (const f of (r.fotos || [])) await apagarFoto(f.id);
  await Repositorio.reparos.apagar(id);
  await descartarEdicaoReparo();
  await carregarTudo();
  toast('Reparo excluído.');
  voltarParaFicha(r.placaId);
}

/* ---------- visualizador de foto ---------- */

async function abrirVisualizador(id) {
  const url = await urlDaFoto(id);
  if (!url) { toast('Foto não encontrada.'); return; }
  $('visualizador-img').src = url;
  $('visualizador').hidden = false;
}

function fecharVisualizador() {
  $('visualizador').hidden = true;
  $('visualizador-img').src = '';
}

/* ============================================================
 * BACKUP
 * ============================================================ */

async function exportarBackup() {
  try {
    const blob = await Repositorio.exportarTudo();
    const stamp = new Date().toISOString().slice(0, 10);
    baixarArquivo('oficina-backup-' + stamp + '.json', blob);
    toast('Backup gerado.');
  } catch (e) {
    console.error(e);
    toast('Falha ao gerar o backup.');
  }
}

/* Quantos codigos de etiqueta aparecem em mais de uma placa. */
function codigosRepetidos() {
  const vistos = new Map();
  for (const p of Estado.placas) {
    const c = normalizarCodigo(p.codigo);
    if (c) vistos.set(c, (vistos.get(c) || 0) + 1);
  }
  let n = 0;
  for (const qtd of vistos.values()) if (qtd > 1) n++;
  return n;
}

async function importarBackup(arquivo) {
  if (!arquivo) return;
  const texto = await arquivo.text();
  // A previa so conta; nada e gravado antes do "Restaurar".
  let previa;
  try { previa = await Repositorio.previaBackup(texto, 'mesclar'); }
  catch (e) { toast(e.message || 'Arquivo inválido.'); return; }

  const { total, novos } = previa;
  if (!total.placas && !total.reparos) { toast('Backup vazio.'); return; }
  if (!novos.placas && !novos.reparos) { toast('Tudo deste backup já está no aparelho.'); return; }

  const ok = await confirmar('Restaurar backup?',
    'O arquivo traz ' + total.placas + ' placa(s) e ' + total.reparos + ' reparo(s). ' +
    'Vão entrar ' + novos.placas + ' placa(s), ' + novos.reparos + ' reparo(s) e ' +
    novos.fotos + ' foto(s) novos. O que já existe no aparelho fica como está.',
    'Restaurar');
  if (!ok) return;

  try {
    await Repositorio.importarTudo(texto, 'mesclar');
    await carregarTudo();
    renderBusca();
    const repetidos = codigosRepetidos();
    toast(repetidos ? 'Backup restaurado. ' + repetidos + ' código(s) repetido(s): confira na busca.'
      : 'Backup restaurado.');
  } catch (e) {
    console.error(e);
    toast('Falha ao restaurar. Nada foi alterado.');
  }
}

/* ============================================================
 * GOOGLE DRIVE
 * ============================================================ */

function textoDoDrive(e) {
  const quando = e.ultimoOk ? ' (' + formatarDataHora(e.ultimoOk) + ')' : '';
  const fila = e.pendentes ? ' ' + e.pendentes + ' alteração(ões) esperando para subir.' : '';
  switch (e.fase) {
    case 'sem_config': return ['Google Drive não configurado', 'Falta o ID do cliente Google neste app (veja GOOGLE-DRIVE.md).'];
    case 'desligado': return ['Google Drive desconectado', 'Os dados estão só neste aparelho.'];
    case 'conectado': return ['Google Drive conectado', 'Sincronizando em instantes.'];
    case 'sincronizando': return ['Sincronizando...', 'Enviando e recebendo alterações.'];
    case 'ok': return ['Sincronizado' + quando, 'Tudo em dia com o Google Drive.'];
    case 'offline': return ['Sem internet', 'As alterações ficam guardadas e sobem quando a conexão voltar.' + fila];
    case 'precisa_login': return ['Entrar de novo no Google', 'O acesso ao Drive expirou ou foi recusado. Toque para entrar.' + fila];
    default: return ['Falha ao sincronizar', 'Vai tentar de novo sozinho.' + fila + (e.detalhe ? ' (' + e.detalhe.slice(0, 120) + ')' : '')];
  }
}

function renderDrive(e) {
  const b = $('btn-drive');
  if (!b) return;
  b.setAttribute('data-fase', e.fase);
  const t = textoDoDrive(e);
  b.title = t[0];
  b.setAttribute('aria-label', 'Google Drive: ' + t[0]);
}

async function abrirDrive() {
  const e = Sync.estado();

  if (e.fase === 'sem_config') { toast('Google Drive ainda não configurado neste app.'); return; }

  if (e.fase === 'desligado') {
    const ok = await confirmar('Conectar ao Google Drive?',
      'Entre com a conta Google da oficina. Placas, reparos e fotos vão para a pasta ' +
      '"Oficina" no Drive e aparecem nos outros celulares e no computador conectados à mesma conta.',
      'Conectar');
    if (!ok) return;
    toast('Abrindo o login do Google...');
    const conectou = await Sync.conectar();
    if (conectou) toast('Google Drive conectado.');
    return;
  }

  // Login vencido: o toque ja e o clique que o Google exige para abrir a janela.
  if (e.fase === 'precisa_login') {
    await Sync.sincronizar();
    return;
  }

  const t = textoDoDrive(e);
  const corpo = '<p class="drive-status"><b>' + esc(t[0]) + '</b></p>' +
    '<p class="drive-sub">' + esc(t[1]) + '</p>' +
    '<button type="button" class="btn btn-perigo btn-pequeno drive-desconectar" id="btn-drive-sair">' +
    'Desconectar este aparelho</button>';
  const promessa = abrirModal('Google Drive', corpo, 'Sincronizar agora', () => 'sincronizar', null);
  $('btn-drive-sair').addEventListener('click', async () => {
    if (recusarModal) recusarModal();
    const sair = await confirmar('Desconectar do Drive?',
      'Este aparelho para de sincronizar. Nada é apagado: os dados continuam aqui e no Drive.',
      'Desconectar');
    if (!sair) return;
    await Sync.desconectar();
    toast('Google Drive desconectado.');
  });
  if (await promessa === 'sincronizar') {
    toast('Sincronizando...');
    await Sync.sincronizar();
    const fim = Sync.estado();
    toast(fim.fase === 'ok' ? 'Sincronizado.' : textoDoDrive(fim)[0]);
  }
}

/* Chegou alteracao de outro aparelho: recarrega e redesenha a tela
   aberta. Editores ficam como estao (o que o usuario digitou nao some). */
async function aoReceberDoDrive() {
  await carregarTudo();
  const atual = Estado.pilha[Estado.pilha.length - 1];
  if (atual === 'busca') renderBusca();
  else if (atual === 'lista') renderLista();
  else if (atual === 'placa') {
    if (placaPorId(Estado.placaAtualId)) renderPlaca(Estado.placaAtualId);
    else { toast('Esta placa foi excluída em outro aparelho.'); irPara('busca', ['busca']); renderBusca(); }
  }
}

/* ============================================================
 * EVENTOS
 * ============================================================ */

function ligarEventos() {

  /* ---- busca ---- */
  const input = $('input-busca');
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      Estado.termoBusca = input.value;
      renderBusca();
    }, 90);
  });

  // Enter abre o primeiro resultado: atalho para a etiqueta colada na placa.
  input.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    const primeiro = $('busca-resultados').querySelector('[data-ir]');
    if (primeiro) abrirPlaca(primeiro.getAttribute('data-ir'));
  });

  $('btn-abrir-lista').addEventListener('click', () => {
    Estado.filtroLista = 'todas';
    irPara('lista');
    renderLista();
  });

  $('btn-nova-placa-busca').addEventListener('click', () => abrirEditorPlaca(null));
  $('btn-busca-nova').addEventListener('click', () => {
    const codigo = normalizarCodigo(Estado.termoBusca);
    abrirEditorPlaca(null).then(() => {
      // Sugere o numero digitado: se a etiqueta ja existir na placa
      // fisica, o cadastro nasce com o codigo certo.
      if (codigo) $('ep-codigo').value = codigo;
    });
  });
  // Opcional: um index.html antigo em cache (sem o botao) nao pode travar o app.
  if ($('btn-drive')) $('btn-drive').addEventListener('click', abrirDrive);
  $('btn-exportar').addEventListener('click', exportarBackup);
  $('btn-importar').addEventListener('click', () => $('input-importar').click());
  $('input-importar').addEventListener('change', ev => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    importarBackup(f);
  });

  /* ---- lista ---- */
  $('btn-lista-voltar').addEventListener('click', voltar);
  $('btn-nova-placa').addEventListener('click', () => abrirEditorPlaca(null));
  $('barra-filtros').addEventListener('click', ev => {
    const b = ev.target.closest('[data-filtro]');
    if (!b) return;
    Estado.filtroLista = b.getAttribute('data-filtro');
    renderLista();
  });

  /* ---- detalhe da placa ---- */
  $('btn-placa-voltar').addEventListener('click', voltar);
  $('btn-editar-placa').addEventListener('click', () => abrirEditorPlaca(Estado.placaAtualId));
  $('btn-novo-reparo').addEventListener('click', () => abrirEditorReparo(Estado.placaAtualId, null));
  $('btn-etiqueta').addEventListener('click', () => {
    irPara('etiqueta');
    renderEtiqueta(Estado.placaAtualId);
  });
  $('btn-etiqueta-voltar').addEventListener('click', voltar);

  /* ---- editor de placa ---- */
  $('btn-ep-voltar').addEventListener('click', () => { Estado.placaEmEdicao = null; voltar(); });
  $('btn-ep-cancelar').addEventListener('click', () => { Estado.placaEmEdicao = null; voltar(); });
  $('btn-ep-salvar').addEventListener('click', salvarPlaca);
  $('btn-ep-salvar2').addEventListener('click', salvarPlaca);
  $('btn-ep-excluir').addEventListener('click', () => excluirPlaca(Estado.placaEmEdicao));

  /* ---- editor de reparo ---- */
  $('btn-er-voltar').addEventListener('click', cancelarReparo);
  $('btn-er-cancelar').addEventListener('click', cancelarReparo);
  $('btn-er-salvar').addEventListener('click', salvarReparo);
  $('btn-er-salvar2').addEventListener('click', salvarReparo);
  $('btn-er-excluir').addEventListener('click', () => {
    if (Estado.reparoEmEdicao) excluirReparo(Estado.reparoEmEdicao.id);
  });

  $('btn-add-componente').addEventListener('click', () => {
    const r = Estado.reparoEmEdicao;
    if (!r) return;
    r.componentes = (r.componentes || []).concat([{ nome: '', qtd: '' }]);
    renderComponentes();
    const ultima = $('er-componentes').querySelector('.comp-linha:last-child input');
    if (ultima) ultima.focus();
  });

  $('er-componentes').addEventListener('input', ev => {
    const campo = ev.target.getAttribute('data-campo');
    if (!campo) return;
    const linha = ev.target.closest('.comp-linha');
    const i = Number(linha.getAttribute('data-i'));
    const r = Estado.reparoEmEdicao;
    if (r && r.componentes[i]) r.componentes[i][campo] = ev.target.value;
  });

  $('er-componentes').addEventListener('click', ev => {
    const b = ev.target.closest('[data-remover]');
    if (!b) return;
    const r = Estado.reparoEmEdicao;
    r.componentes.splice(Number(b.getAttribute('data-remover')), 1);
    renderComponentes();
  });

  $('er-pecas').addEventListener('input', atualizarTotal);
  $('er-maodeobra').addEventListener('input', atualizarTotal);

  /* ---- fotos ---- */
  // `capture` faz o Android abrir a camera direto em vez da galeria;
  // sem ele o seletor de arquivos aparece com as duas opcoes misturadas.
  $('btn-foto-camera').addEventListener('click', () => abrirSeletorFotos(true));
  $('btn-foto-galeria').addEventListener('click', () => abrirSeletorFotos(false));
  $('input-foto').addEventListener('change', ev => {
    const lista = Array.from(ev.target.files || []);
    ev.target.value = '';
    adicionarFotos(lista);
  });

  $('er-fotos').addEventListener('click', ev => {
    const remover = ev.target.closest('[data-remover-foto]');
    if (remover) {
      ev.stopPropagation();
      removerFoto(remover.getAttribute('data-remover-foto'));
      return;
    }
    const ver = ev.target.closest('[data-ver-foto]');
    if (ver) abrirVisualizador(ver.getAttribute('data-ver-foto'));
  });

  $('visualizador-fechar').addEventListener('click', fecharVisualizador);
  $('visualizador').addEventListener('click', ev => {
    if (ev.target.id === 'visualizador') fecharVisualizador();
  });

  /* ---- cliques genericos: abrir placa / reparo ---- */
  document.addEventListener('click', ev => {
    const alvoPlaca = ev.target.closest('[data-ir]');
    if (alvoPlaca) { abrirPlaca(alvoPlaca.getAttribute('data-ir')); return; }

    const alvoReparo = ev.target.closest('[data-reparo]');
    if (alvoReparo) {
      const foto = ev.target.closest('[data-ver-foto]');
      if (foto) { abrirVisualizador(foto.getAttribute('data-ver-foto')); return; }
      abrirEditorReparo(Estado.placaAtualId, alvoReparo.getAttribute('data-reparo'));
      return;
    }

    const fotoSolta = ev.target.closest('[data-ver-foto]');
    if (fotoSolta) { abrirVisualizador(fotoSolta.getAttribute('data-ver-foto')); }
  });

  /* ---- atalhos de teclado (util no desktop) ---- */
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      if (!$('visualizador').hidden) return fecharVisualizador();
      if (modalAberto() && recusarModal) return void recusarModal();
    }
  });
}

async function cancelarReparo() {
  if (Estado.reparoEmEdicao && Estado.fotosOrfas.length) {
    const ok = await confirmar('Descartar reparo?',
    'As ' + Estado.fotosOrfas.length + ' foto(s) adicionadas serão apagadas.', 'Descartar');
    if (!ok) return;
  }
  await descartarEdicaoReparo();
  voltar();
}

function abrirPlaca(id) {
  Estado.placaAtualId = id;
  irPara('placa');
  renderPlaca(id);
}

/* Volta para a ficha da placa depois de salvar/excluir, deixando o
   "voltar" do aparelho apontando para a busca. */
function voltarParaFicha(placaId) {
  Estado.placaAtualId = placaId;
  irPara('placa', ['busca', 'placa']);
  renderPlaca(placaId);
  renderBusca();
}

/* ============================================================
 * BOOT
 * ============================================================ */

(async function iniciar() {
  ligarEventos();
  registrarServiceWorker();
  try {
    await carregarTudo();
  } catch (e) {
    console.error(e);
    toast('Erro ao abrir o banco de dados.');
  }
  irPara('busca', ['busca']);
  renderBusca();
  setTimeout(() => { try { $('input-busca').focus(); } catch (e) { } }, 250);

  Sync.aoMudarEstado(renderDrive);
  Sync.aoMudarDados(aoReceberDoDrive);
  Sync.iniciar();
})();