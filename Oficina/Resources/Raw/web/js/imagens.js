'use strict';

/* ============================================================
 * Imagens: compressão antes de guardar.
 *
 * Foto de celular vem com 3-8 MB e megapixels de sobra. Guardada
 * crua, enche o banco em poucos reparos. Aqui cada foto é reduzida
 * e recomprimida em JPEG, o que costuma baixar 200 KB por imagem
 * sem perda visível na tela.
 * ============================================================ */

const FOTOS = {
  LADO_MAX: 1600,     // lado maior da foto salva
  QUALIDADE: 0.82,
  MINHA: 320,         // lado maior da miniatura das listas
  MINHA_QUALIDADE: 0.7,
};

/* Decodifica respeitando a orientação EXIF (foto de celular vem
   deitada; sem isso a imagem sai girada no thumbnail). */
function decodificar(arquivo) {
  if (window.createImageBitmap) {
    return createImageBitmap(arquivo, { imageOrientation: 'from-image' })
      .catch(() => createImageBitmap(arquivo));
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(arquivo);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não foi possível ler a imagem.')); };
    img.src = url;
  });
}

function desenhar(origem, ladoMax, qualidade) {
  const larguraOrig = origem.width || origem.naturalWidth;
  const alturaOrig = origem.height || origem.naturalHeight;
  if (!larguraOrig || !alturaOrig) throw new Error('Imagem sem dimensões.');

  const escala = Math.min(1, ladoMax / Math.max(larguraOrig, alturaOrig));
  const w = Math.max(1, Math.round(larguraOrig * escala));
  const h = Math.max(1, Math.round(alturaOrig * escala));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(origem, 0, 0, w, h);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('Falha ao comprimir a foto.'))),
      'image/jpeg',
      qualidade
    );
  });
}

function fechar(origem) {
  if (origem && typeof origem.close === 'function') origem.close();
}

/* Reduz e recomprime. Devolve { blob, largura, altura }. */
async function comprimir(arquivo, ladoMax, qualidade) {
  const origem = await decodificar(arquivo);
  try {
    const blob = await desenhar(origem, ladoMax, qualidade);
    const larguraOrig = origem.width || origem.naturalWidth;
    const alturaOrig = origem.height || origem.naturalHeight;
    const escala = Math.min(1, ladoMax / Math.max(larguraOrig, alturaOrig));
    return {
      blob,
      largura: Math.round(larguraOrig * escala),
      altura: Math.round(alturaOrig * escala),
    };
  } finally {
    fechar(origem);
  }
}

/* ============================================================
 * Cache de object URLs.
 *
 * Cada foto guardada no IndexedDB vira uma Blob; sem cache, a
 * mesma foto é decodificada de novo a cada render e a tela fica
 * lenta conforme o histórico cresce.
 * ============================================================ */
const cacheUrls = new Map();

async function urlDaFoto(id) {
  if (cacheUrls.has(id)) return cacheUrls.get(id);
  const blob = await Repositorio.arquivos.pegar(id);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  cacheUrls.set(id, url);
  return url;
}

function invalidarUrl(id) {
  const url = cacheUrls.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    cacheUrls.delete(id);
  }
}

/* Carrega várias de uma vez (miniaturas da lista de reparos). */
async function urlsDeFotos(ids) {
  const pares = await Promise.all(
    (ids || []).map(async id => [id, await urlDaFoto(id)])
  );
  return pares;
}

async function apagarFoto(id) {
  invalidarUrl(id);
  await Repositorio.arquivos.apagar(id);
}

/* ============================================================
 * Entrada: photo do <input type="file"> — guarda a foto e devolve
 * o descritor que entra no reparo.
 * ============================================================ */
async function adicionarFotosDoInput(arquivos, reparoId) {
  const ACEITOS = ['image/jpeg', 'image/png', 'image/webp'];
  const novas = [];

  for (const arq of arquivos) {
    if (!arq.type || arq.type.indexOf('image/') !== 0) continue;
    const { blob, largura, altura } = await comprimir(arq, FOTOS.LADO_MAX, FOTOS.QUALIDADE);
    const id = novoId();
    await Repositorio.arquivos.guardar(id, blob);
    novas.push({
      id,
      nome: arq.name || 'foto.jpg',
      adicionado: new Date().toISOString(),
      largura,
      altura,
      tamanho: blob.size,
      mime: ACEITOS.indexOf(blob.type) >= 0 ? blob.type : 'image/jpeg',
    });
  }
  return novas;
}