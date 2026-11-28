'use strict';

/* ============================================================
 * Modelo de dados da Oficina (formato interno, camelCase).
 *
 *  Placa  { id, codigo, status, cliente, contato, tipo, marca,
 *           modelo, serie, cor, acessorios, observacoes,
 *           criadoEm, modificadoEm, entregueEm }
 *  Reparo { id, placaId, data, status, defeito, diagnostico,
 *           solucao, componentes[], valores{}, fotos[], observacoes,
 *           criadoEm, modificadoEm }
 * ============================================================ */

/* Ordem do fluxo de bancada. Os ids antigos (aberta, andamento,
   aguardando, pronta, entregue) continuam valendo: registros e backups
   ja gravados com eles abrem normalmente. */
const STATUS_PLACA = [
  { id: 'aberta', nome: 'Aberta' },
  { id: 'analise', nome: 'Em análise' },
  { id: 'orcamento', nome: 'Orçamento' },
  { id: 'aprovacao', nome: 'Aguardando aprovação' },
  { id: 'andamento', nome: 'Em andamento' },
  { id: 'aguardando', nome: 'Aguardando peça' },
  { id: 'revisao', nome: 'Revisão' },
  { id: 'pronta', nome: 'Pronta' },
  { id: 'entregue', nome: 'Entregue' },
];

const STATUS_REPARO = [
  { id: 'aberto', nome: 'Aberto' },
  { id: 'analise', nome: 'Em análise' },
  { id: 'orcamento', nome: 'Orçamento' },
  { id: 'aprovacao', nome: 'Aguardando aprovação' },
  { id: 'aguardando', nome: 'Aguardando peça' },
  { id: 'revisao', nome: 'Revisão' },
  { id: 'pronto', nome: 'Pronto' },
  { id: 'entregue', nome: 'Entregue' },
];

/* Status que a placa assume quando o reparo mais recente muda. */
const PLACA_PELO_REPARO = {
  aberto: 'andamento',
  analise: 'analise',
  orcamento: 'orcamento',
  aprovacao: 'aprovacao',
  aguardando: 'aguardando',
  revisao: 'revisao',
  pronto: 'pronta',
  entregue: 'entregue',
};

const TIPOS = ['TV', 'Monitor', 'Notebook', 'Display', 'Tablet', 'Audio', 'DVD/Player', 'Outro'];

const PREFIXO_PADRAO = 'OS';
const CONFIG_CHAVE = 'oficina.config';

/* ---------- texto ---------- */

/* O codigo da etiqueta e a chave de busca: sempre sem espacos
   sobrando e em maiusculas, senao "os-12" nao acha "OS-12". */
function normalizarCodigo(codigo) {
  return String(codigo == null ? '' : codigo).trim().toUpperCase();
}

function limpar(valor) {
  return String(valor == null ? '' : valor).trim();
}

/* Busca ignora acento: digitar "tv" acha "TV", "display" acha "Display". */
function semAcento(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/* ---------- dinheiro ---------- */

function parseMoeda(texto) {
  const limpo = String(texto == null ? '' : texto)
    .replace(/[^\d,.-]/g, '')
    .replace(/\.(?=\d{3}(\D|$))/g, '')
    .replace(',', '.');
  const n = parseFloat(limpo);
  return isFinite(n) && n >= 0 ? n : 0;
}

function formatarMoeda(valor) {
  const n = Number(valor) || 0;
  return 'R$ ' + n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function totalDoReparo(r) {
  const v = (r && r.valores) || {};
  return (Number(v.pecas) || 0) + (Number(v.maoDeObra) || 0);
}

/* ---------- data ---------- */

function dataDe(d) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function hojeISO() {
  return dataDe(new Date());
}

function formatarData(iso) {
  if (!iso) return '';
  const p = String(iso).slice(0, 10).split('-');
  if (p.length !== 3) return String(iso);
  return p[2] + '/' + p[1] + '/' + p[0];
}

function formatarDataHora(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = n => String(n).padStart(2, '0');
  return formatarData(dataDe(d)) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/* "ha 3 dias" - usado na lista para achar rapido o que e recente. */
function tempoRelativo(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const dias = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (dias <= 0) return 'hoje';
  if (dias === 1) return 'ontem';
  if (dias < 7) return dias + ' dias atras';
  if (dias < 30) return Math.floor(dias / 7) + ' sem atras';
  if (dias < 365) return Math.floor(dias / 30) + ' meses atras';
  return Math.floor(dias / 365) + ' anos atras';
}

/* ---------- codigos de etiqueta ---------- */

async function carregarConfig() {
  try {
    const r = localStorage.getItem(CONFIG_CHAVE);
    const cfg = r ? JSON.parse(r) : {};
    return {
      prefixo: cfg.prefixo || PREFIXO_PADRAO,
      proximo: typeof cfg.proximo === 'number' && cfg.proximo > 0 ? cfg.proximo : 1,
      tam: cfg.tam || 4,
    };
  } catch (e) {
    return { prefixo: PREFIXO_PADRAO, proximo: 1, tam: 4 };
  }
}

async function salvarConfig(cfg) {
  try { localStorage.setItem(CONFIG_CHAVE, JSON.stringify(cfg)); } catch (e) { }
}

function regexDoPrefixo(prefixo) {
  const alvo = normalizarCodigo(prefixo).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('^' + alvo + '-(\\d+)$');
}

/* Proximo codigo livre do tipo "OS-0007".
   Olha as placas ja cadastradas para nao repetir numero mesmo se o
   contador local for perdido ou restaurado de outro aparelho.
   So sugere: o contador anda em registrarCodigoUsado(), quando a placa
   e salva. Abrir "Nova placa" e cancelar nao queima numero. */
async function gerarProximoCodigo(placas) {
  const cfg = await carregarConfig();
  const re = regexDoPrefixo(cfg.prefixo);

  let maior = 0;
  for (const p of placas || []) {
    const m = re.exec(normalizarCodigo(p.codigo));
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (isFinite(n) && n > maior) maior = n;
  }

  const n = Math.max(maior + 1, cfg.proximo);
  return montarCodigo(cfg.prefixo, n, cfg.tam);
}

async function registrarCodigoUsado(codigo) {
  const cfg = await carregarConfig();
  const m = regexDoPrefixo(cfg.prefixo).exec(normalizarCodigo(codigo));
  if (!m) return;
  const n = parseInt(m[1], 10);
  if (isFinite(n) && n + 1 > cfg.proximo) await salvarConfig({ ...cfg, proximo: n + 1 });
}

function montarCodigo(prefixo, numero, tamanho) {
  return normalizarCodigo(prefixo) + '-' + String(numero).padStart(tamanho || 4, '0');
}

/* ---------- fabricas ---------- */

function novaPlaca(extra) {
  return Object.assign({
    id: novoId(),
    codigo: '',
    status: 'aberta',
    cliente: '',
    contato: '',
    tipo: '',
    marca: '',
    modelo: '',
    serie: '',
    cor: '',
    acessorios: '',
    observacoes: '',
    criadoEm: new Date().toISOString(),
    modificadoEm: new Date().toISOString(),
    entregueEm: null,
  }, extra || {});
}

function novoReparo(placaId, extra) {
  return Object.assign({
    id: novoId(),
    placaId: placaId,
    data: hojeISO(),
    status: 'aberto',
    defeito: '',
    diagnostico: '',
    solucao: '',
    componentes: [],
    valores: { pecas: 0, maoDeObra: 0 },
    fotos: [],
    observacoes: '',
    criadoEm: new Date().toISOString(),
    modificadoEm: new Date().toISOString(),
  }, extra || {});
}

/* ---------- rotulos ---------- */

function nomeStatus(lista, id) {
  const s = (lista || []).find(x => x.id === id);
  return s ? s.nome : (id || '');
}

function resumoAparelho(p) {
  return [p.tipo, p.marca, p.modelo].filter(Boolean).join(' - ');
}

function resumoComponentes(r) {
  return (r.componentes || [])
    .map(c => {
      const nome = limpar(c.nome);
      if (!nome) return '';
      const qtd = String(c.qtd || '').trim();
      return qtd && qtd !== '1' ? nome + ' (' + qtd + ')' : nome;
    })
    .filter(Boolean)
    .join(', ');
}