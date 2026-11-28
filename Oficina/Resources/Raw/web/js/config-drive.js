'use strict';

/* ============================================================
 * Configuracao do Google Drive.
 *
 * clientIdWeb: o "ID do cliente" OAuth do tipo "Aplicativo da Web",
 * criado no Google Cloud Console (passo a passo em GOOGLE-DRIVE.md).
 * Termina em ".apps.googleusercontent.com". Nao e segredo: pode ficar
 * no codigo publicado.
 *
 * No Android o login usa o cliente do tipo "Android" (pacote + SHA-1),
 * que nao precisa aparecer aqui.
 *
 * Mesmo projeto Google Cloud do Fractal (294020392329): o cliente Web
 * dele ja autoriza a origem https://mactecnology.com.br, onde a Oficina
 * e publicada (https://mactecnology.com.br/os/).
 * ============================================================ */
const CONFIG_DRIVE = {
  clientIdWeb: '294020392329-vei375320terek71auhtm50vge5o1u7f.apps.googleusercontent.com',
};
