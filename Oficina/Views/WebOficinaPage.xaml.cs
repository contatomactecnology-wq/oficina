using Microsoft.Maui.Devices;

namespace Oficina.Views;

/// <summary>
/// Linha Android: hospeda o oficina-web (Resources/Raw/web) num WebView local.
/// </summary>
public partial class WebOficinaPage : ContentPage
{
    private bool _carregado;

    public WebOficinaPage()
    {
        InitializeComponent();
        Web.Navigated += OnNavigated;
    }

    protected override void OnAppearing()
    {
        base.OnAppearing();
        if (_carregado) return;
        _carregado = true;
        Web.Source = DeviceInfo.Platform == DevicePlatform.Android
            ? "file:///android_asset/web/index.html"
            : "https://mauricioapcastro.github.io/oficina-web/";
    }

    private async void OnNavigated(object? sender, WebNavigatedEventArgs e)
    {
        Loading.IsVisible = false;
        Loading.IsRunning = false;
        // Redireciona download (Blob) e links http(s) da web para a ponte nativa.
        // Sem a ponte (fora do Android), o fluxo original segue intacto.
        const string patch = "(function(){if(window.__oficinaExt||!window.oficinaBridge)return;window.__oficinaExt=true;"
            + "if(window.baixarArquivo){var o=window.baixarArquivo;window.baixarArquivo=function(n,b){try{var r=new FileReader();r.onload=function(){try{window.oficinaBridge.onDownload(n,String(r.result).split(',')[1]);}catch(e){o(n,b);}};r.onerror=function(){o(n,b);};r.readAsDataURL(b);}catch(e){o(n,b);}};}"
            + "var w=window.open;window.open=function(u){try{if(typeof u==='string'){if(/^https?:\\/\\//i.test(u)){window.oficinaBridge.onOpenUrl(u);return null;}if(u.indexOf('blob:')===0){fetch(u).then(function(r){return r.blob();}).then(function(b){var fr=new FileReader();fr.onload=function(){try{window.oficinaBridge.onOpenBlob(String(fr.result),'');}catch(e){}};fr.onerror=function(){};fr.readAsDataURL(b);}).catch(function(){});return null;}}}catch(e){}return w?w.apply(window,arguments):null;};})();";
        try { await Web.EvaluateJavaScriptAsync(patch); }
        catch { /* ponte indisponível: segue o fluxo original */ }
    }

    protected override bool OnBackButtonPressed()
    {
        // Botão voltar do aparelho: delega para window.__oficinaVoltar da web
        // (uma tela por vez); na tela de busca, confirma antes de sair.
        _ = VoltarAsync();
        return true;
    }

    private async Task VoltarAsync()
    {
        var tratado = false;
        try
        {
            // EvaluateJavaScriptAsync precisa da thread principal no Android.
            var resultado = await Dispatcher.DispatchAsync(() =>
                Web.EvaluateJavaScriptAsync("window.__oficinaVoltar?window.__oficinaVoltar()?'1':'0':'0'"));
            tratado = resultado != null && resultado.Trim().Trim('"').Equals("1", StringComparison.Ordinal);
        }
        catch { /* página ainda carregando */ }
        if (tratado) return;

        bool sair;
        try
        {
            sair = await Dispatcher.DispatchAsync(() =>
                DisplayAlertAsync("Sair da Oficina", "Deseja realmente sair do programa?", "Sair", "Cancelar"));
        }
        catch { return; }
        if (sair)
            await Dispatcher.DispatchAsync(() => Application.Current?.Quit());
    }
}