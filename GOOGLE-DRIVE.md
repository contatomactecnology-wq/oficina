# Google Drive — configuração

A Oficina sincroniza placas, reparos e fotos pelo Google Drive da conta
da oficina. Celulares e computador precisam entrar na **mesma conta
Google**.

No Drive fica assim:

```
Oficina/
  dados/   placa-<id>.json, reparo-<id>.json   (um arquivo por registro)
  fotos/   <id>.jpg                            (abrem direto no Drive)
```

O app usa só o escopo `drive.file`: ele enxerga apenas o que ele mesmo
criou. O resto do Drive da conta fica de fora.

## O que já está pronto

- **Projeto Google Cloud:** o mesmo do Fractal (`294020392329`).
- **Cliente Web:** o do Fractal, já em `js/config-drive.js`. Ele já
  autoriza a origem `https://mactecnology.com.br`, onde a Oficina fica
  publicada (`/os/`).

## O que falta fazer (uma vez)

### 1. Cliente Android da Oficina

Em <https://console.cloud.google.com/apis/credentials>, no projeto do
Fractal:

1. **Criar credenciais → ID do cliente OAuth → Android**.
2. Nome: `Oficina Android`.
3. Nome do pacote: `com.mauricioapcastro.oficina`
4. Impressão digital SHA-1 (chave de debug deste PC, a que assina o APK
   gerado por `build-oficina.ps1`):

   ```
   3A:35:9C:09:DA:E4:6A:FB:C9:D3:32:50:E3:DD:DE:8B:15:E9:45:44
   ```

O ID desse cliente **não** precisa ir para o código: o Google reconhece
o app pelo pacote + SHA-1.

> APK compilado em outro computador (ex.: Visual Studio do trabalho) é
> assinado com outra chave de debug. Nesse caso crie outro cliente
> Android com o SHA-1 daquela máquina, ou gere sempre por este PC.
> Para ver o SHA-1 de um APK:
>
> ```powershell
> & "$env:LOCALAPPDATA\FractalAndroid\tools\jdk\bin\keytool.exe" -printcert -jarfile caminho\do.apk
> ```

### 2. Tela de consentimento

Em **APIs e serviços → Tela de permissão OAuth**:

- O nome do app aparece na janela de login. Como o projeto agora serve
  vários apps, um nome como "MAC Tecnology" fica melhor que "Fractal".
- O escopo `.../auth/drive.file` precisa estar na lista (o Fractal já usa).
- Se o status de publicação estiver em **Teste**, a conta da oficina
  precisa estar em **Usuários de teste**.

### 3. Publicar o site em `mactecnology.com.br/os`

1. Criar o repositório **`os`** na conta `contatomactecnology-wq`.
2. Enviar este projeto para ele.
3. Em **Settings → Pages → Source**, escolher **GitHub Actions**. O
   workflow `.github/workflows/pages.yml` publica a pasta
   `Oficina/Resources/Raw/web` a cada push na `main`.

O domínio `mactecnology.com.br` já está configurado na conta (é o que
serve o `/fractal`), então o repositório `os` aparece em
`https://mactecnology.com.br/os/`.

## Como usar

- Toque na **nuvem** no topo da tela inicial → **Conectar** → entre com
  a conta da oficina.
- Na primeira conexão, tudo que já existe no aparelho sobe para o Drive.
- Depois sincroniza sozinho: ao abrir o app, depois de cada alteração,
  quando a internet volta e a cada 3 minutos com o app aberto.
- Ponto na nuvem: **verde** em dia, **azul** sincronizando, **laranja**
  precisa de atenção (toque para ver), **cinza** sem internet.
- Mesmo registro alterado em dois aparelhos: fica a alteração mais recente.

No computador, o login do Google vale por cerca de 1 hora. Depois disso
o ponto fica laranja e basta tocar na nuvem para entrar de novo (o
navegador só deixa abrir a janela do Google a partir de um clique). No
celular a renovação é automática.
