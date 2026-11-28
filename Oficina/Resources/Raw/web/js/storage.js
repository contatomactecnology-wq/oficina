'use strict';
document.documentElement.dataset.loadedstorage = '1';

/* ============================================================
 * Storage: IndexedDB.
 *
 *  - loja "placas":   chave = id da placa,   valor = ficha da placa
 *  - loja "reparos":  chave = id do reparo,  valor = entrada do histórico
 *  - loja "arquivos": chave = id da foto,    valor = Blob
 *  - loja "fila":     o que mudou aqui e ainda nao subiu para o Drive
 *                     (chave "placa:<id>", "reparo:<id>", "foto:<id>")
 *  - loja "meta":     estado da sincronizacao (ids no Drive, ultimo pull)
 *
 * Toda a aplicação fala com o app apenas por Repositorio.*. Cada
 * gravacao feita pela tela entra na fila na mesma transacao, e o
 * js/sync.js esvazia a fila no Google Drive. O que chega do Drive e
 * gravado por Repositorio.sync.*, que NAO entra na fila (senao o dado
 * voltaria para o Drive em eco).
 * ============================================================ */

const DB_NOME = 'oficina';
// v2: o indice de codigo deixou de ser unico (veja onupgradeneeded).
// v3: lojas "fila" e "meta" para a sincronizacao com o Google Drive.
const DB_VERSAO = 3;

let dbP = null;

function abrirDB() {
  if (dbP) return dbP;
  dbP = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NOME, DB_VERSAO);
    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains('placas')) {
        const s = db.createObjectStore('placas', { keyPath: 'id' });
        s.createIndex('codigo', 'codigo', { unique: false });
        s.createIndex('status', 'status', { unique: false });
        s.createIndex('modificadoEm', 'modificadoEm', { unique: false });
      } else {
        // Banco v1 tinha `codigo` unico: "Salvar mesmo assim" com codigo
        // repetido falhava calado, e restaurar backup de outro aparelho
        // (os dois com OS-0001) parava no meio. O app ja avisa ao repetir.
        const s = req.transaction.objectStore('placas');
        if (s.indexNames.contains('codigo') && s.index('codigo').unique) {
          s.deleteIndex('codigo');
          s.createIndex('codigo', 'codigo', { unique: false });
        }
      }

      if (!db.objectStoreNames.contains('reparos')) {
        const s = db.createObjectStore('reparos', { keyPath: 'id' });
        s.createIndex('placaId', 'placaId', { unique: false });
        s.createIndex('data', 'data', { unique: false });
      }

      if (!db.objectStoreNames.contains('arquivos')) {
        db.createObjectStore('arquivos');
      }

      if (!db.objectStoreNames.contains('fila')) {
        db.createObjectStore('fila', { keyPath: 'chave' });
      }

      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta');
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

/* Marca na fila que `tipo:id` mudou aqui. A mesma chave guarda so a
   ultima operacao: salvar e depois apagar vira so "apagar". */
function enfileirar(tx, tipo, id, op) {
  tx.objectStore('fila').put({ chave: tipo + ':' + id, tipo, id, op, em: new Date().toISOString() });
}

/* Avisa o sync.js que ha algo novo para subir. */
function avisarMudanca() {
  try { window.dispatchEvent(new Event('oficina:mudou')); } catch (e) { }
}

function gravarComFila(loja, tipo, id, op, fn) {
  return transacionar([loja, 'fila'], 'readwrite', tx => {
    const pedido = fn(tx.objectStore(loja));
    enfileirar(tx, tipo, id, op);
    return pedido;
  }).then(r => { avisarMudanca(); return r; });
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
    salvar: placa => gravarComFila('placas', 'placa', placa.id, 'salvar', s => s.put(placa)),
    apagar: id => gravarComFila('placas', 'placa', id, 'apagar', s => s.delete(id)),
  };

  /* ---------- reparos ---------- */
  const reparos = {
    todos: () => transacionar(['reparos'], 'readonly', tx => tx.objectStore('reparos').getAll()),
    porId: id => transacionar(['reparos'], 'readonly', tx => tx.objectStore('reparos').get(id)),
    daPlaca: placaId => transacionar(['reparos'], 'readonly', tx =>
      tx.objectStore('reparos').index('placaId').getAll(placaId)),
    salvar: reparo => gravarComFila('reparos', 'reparo', reparo.id, 'salvar', s => s.put(reparo)),
    apagar: id => gravarComFila('reparos', 'reparo', id, 'apagar', s => s.delete(id)),
  };

  /* ---------- fotos (Blob) ---------- */
  const arquivos = {
    guardar: (id, blob) => gravarComFila('arquivos', 'foto', id, 'salvar', s => s.put(blob, id)),
    pegar: id => transacionar(['arquivos'], 'readonly', tx => tx.objectStore('arquivos').get(id)),
    apagar: id => gravarComFila('arquivos', 'foto', id, 'apagar', s => s.delete(id)),
  };

  /* ---------- sincronizacao (usado so pelo js/sync.js) ----------
     Grava o que veio do Drive sem entrar na fila. */
  const LOJA_DO_TIPO = { placa: 'placas', reparo: 'reparos', foto: 'arquivos' };
  const sync = {
    fila: () => transacionar(['fila'], 'readonly', tx => tx.objectStore('fila').getAll()),
    itemDaFila: chave => transacionar(['fila'], 'readonly', tx => tx.objectStore('fila').get(chave)),
    /* Tira da fila so se ninguem mexeu de novo enquanto subia
       (`em` e a marca de quando o item foi lido para subir). */
    concluir: (chave, em) => transacionar(['fila'], 'readwrite', tx => {
      const s = tx.objectStore('fila');
      const pedido = s.get(chave);
      pedido.onsuccess = () => {
        if (pedido.result && pedido.result.em === em) s.delete(chave);
      };
    }),
    descartarDaFila: chave => transacionar(['fila'], 'readwrite', tx => tx.objectStore('fila').delete(chave)),
    lerMeta: chave => transacionar(['meta'], 'readonly', tx => tx.objectStore('meta').get(chave)),
    gravarMeta: (chave, valor) => transacionar(['meta'], 'readwrite', tx => tx.objectStore('meta').put(valor, chave)),
    apagarMeta: chave => transacionar(['meta'], 'readwrite', tx => tx.objectStore('meta').delete(chave)),
    limparMeta: () => transacionar(['meta'], 'readwrite', tx => tx.objectStore('meta').clear()),
    pegar: (tipo, id) => transacionar([LOJA_DO_TIPO[tipo]], 'readonly', tx =>
      tx.objectStore(LOJA_DO_TIPO[tipo]).get(id)),
    aplicar: (tipo, registro) => transacionar([LOJA_DO_TIPO[tipo]], 'readwrite', tx =>
      tx.objectStore(LOJA_DO_TIPO[tipo]).put(registro)),
    remover: (tipo, id) => transacionar([LOJA_DO_TIPO[tipo]], 'readwrite', tx =>
      tx.objectStore(LOJA_DO_TIPO[tipo]).delete(id)),
    guardarFoto: (id, blob) => transacionar(['arquivos'], 'readwrite', tx =>
      tx.objectStore('arquivos').put(blob, id)),
    /* Primeira conexao: tudo que ja existe aqui precisa subir. */
    enfileirarTudo: () => transacionar(['placas', 'reparos', 'arquivos', 'fila'], 'readwrite', tx => {
      const marcar = (loja, tipo) => {
        const pedido = tx.objectStore(loja).getAllKeys();
        pedido.onsuccess = () => {
          for (const id of pedido.result) {
            const chave = tipo + ':' + id;
            const f = tx.objectStore('fila');
            const atual = f.get(chave);
            atual.onsuccess = () => { if (!atual.result) enfileirar(tx, tipo, id, 'salvar'); };
          }
        };
      };
      marcar('placas', 'placa');
      marcar('reparos', 'reparo');
      marcar('arquivos', 'foto');
    }),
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

  function lerDocBackup(texto) {
    let doc;
    try { doc = typeof texto === 'string' ? JSON.parse(texto) : texto; }
    catch (e) { throw new Error('Arquivo não é um backup da Oficina.'); }
    if (!doc || typeof doc !== 'object' || (doc.Formato && doc.Formato !== 'oficina')) {
      throw new Error('Arquivo não é um backup da Oficina.');
    }
    return {
      placas: (Array.isArray(doc.Placas) ? doc.Placas : []).filter(p => p && p.id),
      reparos: (Array.isArray(doc.Reparos) ? doc.Reparos : []).filter(r => r && r.id),
      fotos: doc.Fotos && typeof doc.Fotos === 'object' ? doc.Fotos : {},
    };
  }

  const chaves = loja => transacionar([loja], 'readonly', tx => tx.objectStore(loja).getAllKeys());

  /* Separa o que entra do que ja existe (mesclar = o que existe fica). */
  async function planejarImportacao(texto, modo) {
    const b = lerDocBackup(texto);
    const mesclar = modo === 'mesclar';
    const [idsPlacas, idsReparos] = mesclar
      ? await Promise.all([chaves('placas'), chaves('reparos')])
      : [[], []];
    const temPlaca = new Set(idsPlacas);
    const temReparo = new Set(idsReparos);
    const ps = b.placas.filter(p => !temPlaca.has(p.id));
    const rs = b.reparos.filter(r => !temReparo.has(r.id));
    // So as fotos dos reparos que entram; as dos que ja existem ja estao aqui.
    const fotos = {};
    for (const r of rs) {
      for (const f of (r.fotos || [])) {
        if (f && b.fotos[f.id]) fotos[f.id] = b.fotos[f.id];
      }
    }
    return {
      ps, rs, fotos,
      total: { placas: b.placas.length, reparos: b.reparos.length, fotos: Object.keys(b.fotos).length },
      novos: { placas: ps.length, reparos: rs.length, fotos: Object.keys(fotos).length },
    };
  }

  /* Conta o que o backup traz sem gravar nada. */
  async function previaBackup(texto, modo) {
    const plano = await planejarImportacao(texto, modo);
    return { total: plano.total, novos: plano.novos };
  }

  /* Grava tudo numa transacao so: ou o backup entra inteiro, ou nada muda. */
  async function importarTudo(texto, modo) {
    const plano = await planejarImportacao(texto, modo);
    const blobs = Object.entries(plano.fotos).map(([id, dataUrl]) => [id, dataURIParaBlob(dataUrl)]);
    await transacionar(['placas', 'reparos', 'arquivos', 'fila'], 'readwrite', tx => {
      const sa = tx.objectStore('arquivos');
      for (const [id, blob] of blobs) { sa.put(blob, id); enfileirar(tx, 'foto', id, 'salvar'); }
      const sr = tx.objectStore('reparos');
      for (const r of plano.rs) { sr.put(r); enfileirar(tx, 'reparo', r.id, 'salvar'); }
      const sp = tx.objectStore('placas');
      for (const p of plano.ps) { sp.put(p); enfileirar(tx, 'placa', p.id, 'salvar'); }
    });
    avisarMudanca();
    return plano.novos;
  }

  return { placas, reparos, arquivos, sync, exportarTudo, previaBackup, importarTudo };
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