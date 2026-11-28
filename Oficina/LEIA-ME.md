# Oficina — controle de manutenção de placas

App Android para registrar os reparos: fotos da placa, defeito, solução e
componentes usados. Cada placa ganha um código de etiqueta colado nela;
a tela de busca abre pelo número.

## Como compilar o APK

```powershell
powershell -ExecutionPolicy Bypass -File .\build-oficina.ps1
```

O APK sai em:
`%LOCALAPPDATA%\FractalAndroid\tools\build\oficina\Oficina\bin\Debug\net10.0-android\`

Para gerar a versão enxuta: `-Configuration Release`.

O script reaproveita o toolchain que já existe para o Fractal
(SDK do Android + JDK + .NET em `%LOCALAPPDATA%\FractalAndroid\tools`).
Para instalar no celular:

```powershell
adb install -r com.mauricioapcastro.oficina-Signed.apk
```

## Como funciona

**Busca (tela inicial).** É por ela que o app abre. Digite o número da
etiqueta e o Enter já abre a ficha. A busca também acha por cliente,
marca, modelo, nº de série e por texto dentro de defeito, diagnóstico,
solução ou componentes usados.

Detalhes que importam na bancada:

- o número pode vir sem os zeros (`os-1` acha `OS-0001`);
- busca só por número ignora texto livre, senão `1` casaria dentro de
  qualquer palavra e a lista viraria ruído;
- acento é ignorado: `clinica` acha `Clínica`, `pecas` acha `Peças`.

**Placa.** Cliente, aparelho (tipo/marca/modelo/série), acessórios
recebidos e observações de entrada. O status acompanha o reparo mais
recente (aberta → em andamento → aguardando peça → pronta → entregue).

**Reparo.** Data, defeito, diagnóstico, solução, componentes usados
(com quantidade), valores e fotos. Tudo isso vira histórico: a mesma
placa pode voltar mil vezes, e cada entrada é uma linha do tempo.

**Fotos.** O botão Câmera abre a câmera direto; Galeria abre o seletor.
Cada foto é reduzida para no máximo 1600px e recomprimida em JPEG antes
de ir para o banco — foto de celular crua passa de 4 MB e enche o
IndexedDB em poucos reparos.

**Etiqueta.** Tela com o código em corpo grande, pronta para imprimir
(ou conferir antes de colar na placa).

**Backup.** Botão Backup na tela de busca gera um `.json` com tudo,
fotos embutidas, e ele vai para `Download/Oficina`. Restaurar mescla:
o que já existir com o mesmo código é preservado.

## Onde ficam os dados

Tudo no aparelho, em IndexedDB — funciona sem internet. **Não há
sincronização entre aparelhos ainda**: são dois celulares, os dados não
se cruzam. Se usar só um aparelho e tirar backup de vez em quando,
resolve.

## Onde mexer

```
Oficina/
  Resources/Raw/web/          <- a aplicação inteira (é aqui que se muda)
    index.html                    as 6 telas
    css/styles.css                visual, tema escuro
    js/storage.js                 IndexedDB + backup
    js/modelo.js                  tipos, códigos de etiqueta, moeda, data
    js/imagens.js                 compressão de foto
    js/app.js                     telas, busca, formulários
  Platforms/Android/
    OficinaWebView.cs             WebView: câmera, download, links
    MainActivity.cs               devolve a foto escolhida ao input
  Views/WebOficinaPage.xaml.cs    aloja a web e o botão voltar
build-oficina.ps1              script de build
```

Só essa pasta acima é a aplicação; o resto é a casca do .NET MAUI.

### Testar sem compilar

Abra `Oficina\Resources\Raw\web\index.html` em um navegador. Tudo
funciona, menos câmera e gravação em Downloads.

## Cloud depois

A tela só conversa com os dados por `Repositorio.*`
(`js/storage.js`). Para plugar uma nuvem, troque o corpo dessas funções
por chamadas HTTP — as assinaturas continuam iguais e nenhuma tela muda.

## Avisos

- O APK de Debug tem ~84 MB por embutir as assemblies para as três
  arquiteturas de celular. Release sai bem menor.
- Ao reinstalar o app, o Android pode limpar os dados. Guarde backup.