'use strict';
document.documentElement.dataset.loadedstorage = '1';

/* ============================================================
 * Storage: IndexedDB.
 *
 *  - loja "placas":   chave = id da placa,   valor = ficha da placa
 *  - loja "reparos":  chave = id do reparo,  valor = entrada do histórico
 *  - loja "arquivos": chave = id da foto,    valor = Blob
 *
 * Toda a aplicação fala com o app apenas por Repositorio.*.
 * Para plugar uma nuvem no futuro (Supabase, Firebase, sua API),
 * troque o corpo das funções abaixo por chamadas HTTP e mantenha
 * as mesmas assinaturas — nenhuma tela precisa mudar.
 * ============================================================ */

const DB_NOME = 'oficina';
const DB_VERSAO = 1;

let dbP = null;

function abrirDB() {
  if (dbP) return dbP;
  dbP = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NOME, DB_VERSAO);
    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains('placas')) {
        const s = db.createObjectStore('placas', { keyPath: 'id' });
        s.createIndex('codigo', 'codigo', { unique: true });
        s.createIndex('status', 'status', { unique: false });
        s.createIndex('modificadoEm', 'modificadoEm', { unique: false });
      }

      if (!db.objectStoreNames.contains('reparos')) {
        const s = db.createObjectStore('reparos', { keyPath: 'id' });
        s.createIndex('placaId', 'placaId', { unique: false });
        s.createIndex('data', 'data', { unique: false });
      }

      if (!db.objectStoreNames.contains('arquivos')) {
        db.createObjectStore('arquivos');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Banco bloqueado por outra aba.'));
  });
  return dbP;
}

function transacionar(nomes, modo, fn) {
  return abrirDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(nomes, modo);
    let pedido;
    try {
      pedido = fn(tx);
    } catch (e) {
      try { tx.abort(); } catch (_) { }
      return reject(e);
    }
    tx.oncomplete = () => {
      resolve(pedido && typeof pedido === 'object' && 'result' in pedido ? pedido.result : undefined);
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transação cancelada.'));
  }));
}

function novoId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/* ============================================================
 * Repositório — única porta de entrada dos dados.
 * ============================================================ */
const Repositorio = (() => {

  /* ---------- placas ---------- */
  const placas = {
    todas: () => transacionar(['placas'], 'readonly', tx => tx.objectStore('placas').getAll()),
    porId: id => transacionar(['placas'], 'readonly', tx => tx.objectStore('placas').get(id)),
    porCodigo: codigo => transacionar(['placas'], 'readonly', tx =>
      tx.objectStore('placas').index('codigo').get(normalizarCodigo(codigo))),
    salvar: placa => transacionar(['placas'], 'readwrite', tx => tx.objectStore('placas').put(placa)),
    apagar: id => transacionar(['placas'], 'readwrite', tx => tx.objectStore('placas').delete(id)),
  };

  /* ---------- reparos ---------- */
  const reparos = {
    todos: () => transacionar(['reparos'], 'readonly', tx => tx.objectStore('reparos').getAll()),
    porId: id => transacionar(['reparos'], 'readonly', tx => tx.objectStore('reparos').get(id)),
    daPlaca: placaId => transacionar(['reparos'], 'readonly', tx =>
      tx.objectStore('reparos').index('placaId').getAll(placaId)),
    salvar: reparo => transacionar(['reparos'], 'readwrite', tx => tx.objectStore('reparos').put(reparo)),
    apagar: id => transacionar(['reparos'], 'readwrite', tx => tx.objectStore('reparos').delete(id)),
  };

  /* ---------- fotos (Blob) ---------- */
  const arquivos = {
    guardar: (id, blob) => transacionar(['arquivos'], 'readwrite', tx => tx.objectStore('arquivos').put(blob, id)),
    pegar: id => transacionar(['arquivos'], 'readonly', tx => tx.objectStore('arquivos').get(id)),
    apagar: id => transacionar(['arquivos'], 'readwrite', tx => tx.objectStore('arquivos').delete(id)),
  };

  /* ---------- backup ---------- */
  async function exportarTudo() {
    const [ps, rs] = await Promise.all([placas.todas(), reparos.todos()]);
    const fotos = {};
    for (const r of rs) {
      for (const f of (r.fotos || [])) {
        if (fotos[f.id]) continue;
        const blob = await arquivos.pegar(f.id);
        if (!blob) continue;
        fotos[f.id] = 'data:' + (blob.type || 'image/jpeg') + ';base64,' + paraBase64(await blob.arrayBuffer());
      }
    }
    const doc = {
      Formato: 'oficina',
      Versao: DB_VERSAO,
      Exportado: new Date().toISOString(),
      Placas: ps,
      Reparos: rs,
      Fotos: fotos,
    };
    return new Blob([JSON.stringify(doc)], { type: 'application/json' });
  }

  async function importarTudo(texto, modo) {
    const doc = typeof texto === 'string' ? JSON.parse(texto) : texto;
    if (!doc || (doc.Formato && doc.Formato !== 'oficina')) {
      throw new Error('Arquivo não é um backup da Oficina.');
    }
    const ps = Array.isArray(doc.Placas) ? doc.Placas : [];
    const rs = Array.isArray(doc.Reparos) ? doc.Reparos : [];
    const fotos = doc.Fotos && typeof doc.Fotos === 'object' ? doc.Fotos : {};

    // As fotos entram antes das referências: um reparo sem blob fica sem imagem
    // em vez de quebrar a tela inteira.
    for (const [id, dataUrl] of Object.entries(fotos)) {
      await arquivos.guardar(id, dataURIParaBlob(dataUrl));
    }

    for (const r of rs) {
      if (modo === 'mesclar') {
        const atual = await reparos.porId(r.id);
        if (atual) continue;
      }
      await reparos.salvar(r);
    }
    for (const p of ps) {
      if (modo === 'mesclar') {
        const atual = await placas.porId(p.id);
        if (atual) continue;
      }
      await placas.salvar(p);
    }

    return { placas: ps.length, reparos: rs.length, fotos: Object.keys(fotos).length };
  }

  return { placas, reparos, arquivos, exportarTudo, importarTudo };
})();

/* ============================================================
 * Utilidades de arquivo
 * ============================================================ */

function paraBase64(buffer) {
  let bin = '';
  const bytes = new Uint8Array(buffer);
  const pedaco = 0x8000;
  for (let i = 0; i < bytes.length; i += pedaco) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + pedaco));
  }
  return btoa(bin);
}

function dataURIParaBlob(dataURI) {
  const parte = String(dataURI).split(',');
  const mime = (parte[0].match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(parte[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/* Salva o blob pelo navegador; no Android a ponte nativa assume e
   grava em Downloads/Oficina. */
function baixarArquivo(nome, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ============================================================
 * PWA
 * ============================================================ */
function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { });
  });
}