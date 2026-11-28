param(
    [ValidateSet("Debug","Release")]
    [string]$Configuration = "Debug"
)

$ErrorActionPreference = "Stop"

$Repo = Split-Path -Parent $MyInvocation.MyCommand.Path

# Portatil entre maquinas: procura um toolchain ja instalado. O SDK e o JDK
# sao pesados e servem aos dois apps, entao o que ja existe para o Fractal
# tambem vale aqui. Nenhuma linha do aplicativo (Oficina\) e alterada aqui.
$Compartilhado = Join-Path $env:LOCALAPPDATA "FractalAndroid\tools"
$Dedicated = Join-Path $env:LOCALAPPDATA "OficinaAndroid\tools"
$candidatos = @(
    @{ Sdk = Join-Path $Dedicated "android-sdk"; Java = Join-Path $Dedicated "jdk"; Dotnet = Join-Path $Dedicated "dotnet"; Destino = Join-Path $Dedicated "build\oficina" },
    @{ Sdk = Join-Path $Compartilhado "android-sdk"; Java = Join-Path $Compartilhado "jdk"; Dotnet = Join-Path $Compartilhado "dotnet"; Destino = Join-Path $Compartilhado "build\oficina" },
    @{ Sdk = "C:\Program Files (x86)\Android\android-sdk"; Java = "C:\Program Files\Android\openjdk\jdk-21.0.8"; Dotnet = "C:\Program Files\dotnet"; Destino = "C:\build\oficina" }
)

$escolhido = $null
foreach ($c in $candidatos) {
    if ((Test-Path $c.Sdk) -and (Test-Path $c.Java) -and (Test-Path $c.Dotnet)) {
        $escolhido = $c
        break
    }
}
if ($escolhido -eq $null) {
    foreach ($falta in @($candidatos[0].Sdk, $candidatos[0].Java, $candidatos[0].Dotnet)) {
        if (-not (Test-Path $falta)) {
            Write-Host "Ferramenta nao encontrada: $falta" -ForegroundColor Red
        }
    }
    Write-Host "Instale o .NET SDK 10, o JDK 21 e o Android SDK, ou ajuste os" -ForegroundColor Red
    Write-Host "caminhos acima para a sua maquina." -ForegroundColor Red
    exit 1
}
$Sdk = $escolhido.Sdk
$Java = $escolhido.Java
$Dotnet = Join-Path $escolhido.Dotnet "dotnet.exe"
$Destino = $escolhido.Destino

$env:Path = "$(Split-Path $Dotnet);$Java\bin;$Sdk\platform-tools;$env:Path"

Write-Host "Espelhando origem para caminho curto: $Destino"
robocopy $Repo $Destino /MIR /XD bin obj .git .vs /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { exit $LASTEXITCODE }

$env:ANDROID_HOME = $Sdk
$env:ANDROID_SDK_ROOT = $Sdk
$env:JAVA_HOME = $Java

Write-Host "Compilando Oficina ($Configuration) para android..."
# O csproj tambem declara iOS, MacCatalyst e Windows. O restore do .NET percorre
# todos os alvos declarados e falha pedindo workloads que nao estao instalados
# neste PC, entao o alvo e fixado em android.
& $Dotnet build "$Destino\Oficina\Oficina.csproj" -c $Configuration `
    -p:TargetFrameworks=net10.0-android `
    -p:AndroidSdkDirectory=$Sdk -p:JavaSdkDirectory=$Java

if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$saida = Join-Path $Destino ("Oficina\bin\" + $Configuration + "\net10.0-android")
Write-Host ""
Write-Host "APK gerados em:" -ForegroundColor Green
Get-ChildItem $saida -Filter *.apk -ErrorAction SilentlyContinue | ForEach-Object {
    "  {0}  {1} MB  {2}" -f $_.Name, [math]::Round($_.Length / 1MB, 2), $_.LastWriteTime
}

exit 0