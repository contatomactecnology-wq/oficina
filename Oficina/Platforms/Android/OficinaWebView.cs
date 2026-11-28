using Android.App;
using Android.Content;
using Android.OS;
using Android.Provider;
using Android.Webkit;
using Android.Widget;
using AndroidX.Core.Content;
using Java.Interop;

namespace Oficina.Platforms.Android;

/// <summary>
/// Suporte Android da linha WebView (Oficina-web local):
/// storage p/ IndexedDB, file chooser p/ Importar/anexos e ponte de download.
/// </summary>
public static class OficinaWebView
{
    public const int FileRequestCode = 4371;
    public static IValueCallback? PendingFileCallback { get; set; }

    public static void Configure(Microsoft.Maui.Handlers.IWebViewHandler handler)
    {
        var wv = (global::Android.Webkit.WebView)handler.PlatformView!;
        wv.Settings.DomStorageEnabled = true;
        wv.Settings.DatabaseEnabled = true;
        wv.Settings.JavaScriptEnabled = true;
        wv.Settings.AllowFileAccess = true;
        // A pagina roda em file:// (origem "null"). Sem isto o CORS barra as
        // chamadas a API do Google Drive. So conteudo do proprio APK e
        // carregado aqui; links externos vao para o navegador.
#pragma warning disable CA1422 // obsoleto, mas e a unica chave para file://
        wv.Settings.AllowUniversalAccessFromFileURLs = true;
#pragma warning restore CA1422
        wv.Settings.MediaPlaybackRequiresUserGesture = false;
        // A pinça é 100% do app.js (ponto focal próprio): o zoom do browser
        // brigaria pelo mesmo gesto e descentrava os círculos.
        wv.Settings.BuiltInZoomControls = false;
        wv.Settings.DisplayZoomControls = false;

        var ctx = handler.MauiContext?.Context ?? wv.Context;
        wv.AddJavascriptInterface(new OficinaJsBridge(ctx!, wv), "oficinaBridge");

        var activity = Microsoft.Maui.ApplicationModel.Platform.CurrentActivity;
        wv.SetWebChromeClient(new OficinaWebChromeClient(activity));
    }

    public static void EntregarArquivo(Result resultCode, Intent? data)
    {
        var cb = PendingFileCallback;
        PendingFileCallback = null;
        try { cb?.OnReceiveValue(WebChromeClient.FileChooserParams.ParseResult((int)resultCode, data)); }
        catch { cb?.OnReceiveValue(null); }
    }

    /// <summary>Abre links http(s) no app externo (navegador, YouTube, Drive...).</summary>
    public static void AbrirUrl(Context? ctx, string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return;
        var u = url.Trim();
        if (!u.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
            !u.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return;
        var contexto = ctx ?? Microsoft.Maui.ApplicationModel.Platform.AppContext;
        try
        {
            var intent = new Intent(Intent.ActionView, global::Android.Net.Uri.Parse(u));
            intent.AddFlags(ActivityFlags.NewTask);
            contexto.StartActivity(intent);
        }
        catch
        {
            try
            {
                new Handler(Looper.MainLooper!).Post(() =>
                    Toast.MakeText(contexto, "Não foi possível abrir o link.", ToastLength.Short)!.Show());
            }
            catch { }
        }
    }

    private sealed class OficinaWebChromeClient : WebChromeClient
    {
        private readonly Activity? _activity;

        public OficinaWebChromeClient(Activity? activity) => _activity = activity;

        public override bool OnShowFileChooser(
            global::Android.Webkit.WebView? webView, IValueCallback? filePathCallback, FileChooserParams? fileChooserParams)
        {
            if (_activity == null || fileChooserParams == null) return false;
            try
            {
                PendingFileCallback?.OnReceiveValue(null);
                PendingFileCallback = filePathCallback;
                var intent = fileChooserParams.CreateIntent();
                _activity.StartActivityForResult(
                    Intent.CreateChooser(intent, "Escolher arquivo"), FileRequestCode);
                return true;
            }
            catch
            {
                PendingFileCallback = null;
                return false;
            }
        }

        public override bool OnCreateWindow(
            global::Android.Webkit.WebView? view, bool isDialog, bool isUserGesture, Message? resultMsg)
        {
            // window.open(): a WebView não abre _blank sozinha — captura a URL
            // e delega ao app externo.
            try
            {
                var transport = resultMsg?.Obj as global::Android.Webkit.WebView.WebViewTransport;
                if (transport == null || view?.Context == null) return false;
                var temp = new global::Android.Webkit.WebView(view.Context);
                temp.SetWebViewClient(new ExternalLinkClient());
                transport.WebView = temp;
                resultMsg?.SendToTarget();
                return true;
            }
            catch { return false; }
        }
    }

    private sealed class ExternalLinkClient : WebViewClient
    {
        public override bool ShouldOverrideUrlLoading(global::Android.Webkit.WebView? view, string? url)
            => TratarUrl(view, url);

        public override bool ShouldOverrideUrlLoading(global::Android.Webkit.WebView? view, IWebResourceRequest? request)
            => TratarUrl(view, request?.Url?.ToString());

        private static bool TratarUrl(global::Android.Webkit.WebView? view, string? url)
        {
            var ctx = view?.Context;
            try { view?.Destroy(); } catch { }
            AbrirUrl(ctx, url);
            return true;
        }
    }

    private sealed class OficinaJsBridge : Java.Lang.Object
    {
        private readonly Context _ctx;
        private readonly WeakReference<global::Android.Webkit.WebView> _web;

        public OficinaJsBridge(Context ctx, global::Android.Webkit.WebView web)
        {
            _ctx = ctx;
            _web = new WeakReference<global::Android.Webkit.WebView>(web);
        }

        /// <summary>
        /// Pede um token do Google Drive. A resposta volta assincrona em
        /// window.__oficinaGoogleToken(pedido, token, erro).
        /// </summary>
        [JavascriptInterface]
        [Export("googleToken")]
        public void GoogleToken(string pedido, bool interativo)
        {
            new Handler(Looper.MainLooper!).Post(() =>
            {
                var activity = Microsoft.Maui.ApplicationModel.Platform.CurrentActivity;
                if (activity == null) { ResponderToken(pedido, null, "sem_activity"); return; }
                GoogleDriveAuth.ObterToken(activity, interativo, (token, erro) => ResponderToken(pedido, token, erro));
            });
        }

        [JavascriptInterface]
        [Export("googleLimparToken")]
        public void GoogleLimparToken(string token) => GoogleDriveAuth.LimparToken(_ctx, token);

        private void ResponderToken(string pedido, string? token, string? erro)
        {
            // Texto vira literal JS seguro (aspas, barras e quebras escapadas).
            static string Js(string? v) => v == null
                ? "null"
                : System.Text.Json.JsonSerializer.Serialize(v);
            var script = "window.__oficinaGoogleToken&&window.__oficinaGoogleToken(" +
                Js(pedido) + "," + Js(token) + "," + Js(erro) + ")";
            new Handler(Looper.MainLooper!).Post(() =>
            {
                try { if (_web.TryGetTarget(out var wv)) wv.EvaluateJavascript(script, null); } catch { }
            });
        }

        [JavascriptInterface]
        [Export("onDownload")]
        public void OnDownload(string filename, string base64)
        {
            try
            {
                var bytes = Convert.FromBase64String(base64 ?? "");
                var name = string.IsNullOrWhiteSpace(filename) ? "oficina.json" : filename;
                SalvarEmDownloads(name, bytes);
                Avisar("Exportado: " + name);
            }
            catch
            {
                Avisar("Falha ao exportar.");
            }
        }

        [JavascriptInterface]
        [Export("onOpenUrl")]
        public void OnOpenUrl(string url) => AbrirUrl(_ctx, url);

        /// <summary>Abre anexo local (imagem, vídeo, arquivo): dataURL → temp → viewer.</summary>
        [JavascriptInterface]
        [Export("onOpenBlob")]
        public void OnOpenBlob(string dataUrl, string filename)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(dataUrl)) throw new InvalidOperationException("vazio");
                var parte = dataUrl.Split(',', 2);
                if (parte.Length != 2) throw new InvalidOperationException("formato");
                var mime = "application/octet-stream";
                var m = System.Text.RegularExpressions.Regex.Match(parte[0], @"data:([^;,]+)");
                if (m.Success) mime = m.Groups[1].Value;
                var bytes = Convert.FromBase64String(parte[1]);
                var base0 = string.IsNullOrWhiteSpace(filename)
                    ? "anexo"
                    : Path.GetFileNameWithoutExtension(filename);
                if (string.IsNullOrWhiteSpace(base0)) base0 = "anexo";
                var dir = new Java.IO.File(_ctx.CacheDir, "oficina-share");
                dir.Mkdirs();
                try { foreach (var antigo in dir.ListFiles() ?? []) { try { antigo.Delete(); } catch { } } }
                catch { }
                var dest = new Java.IO.File(dir, base0 + ExtensaoDe(mime));
                File.WriteAllBytes(dest.AbsolutePath, bytes);
                var uri = AndroidX.Core.Content.FileProvider.GetUriForFile(_ctx, _ctx.PackageName + ".fileprovider", dest);
                var intent = new Intent(Intent.ActionView);
                intent.SetDataAndType(uri, mime);
                intent.AddFlags(ActivityFlags.NewTask | ActivityFlags.GrantReadUriPermission);
                _ctx.StartActivity(intent);
            }
            catch { Avisar("Não foi possível abrir o anexo."); }
        }

        private static string ExtensaoDe(string mime) => mime.ToLowerInvariant() switch
        {
            "image/jpeg" => ".jpg",
            "image/png" => ".png",
            "image/gif" => ".gif",
            "image/webp" => ".webp",
            "image/bmp" => ".bmp",
            "video/mp4" => ".mp4",
            "video/quicktime" => ".mov",
            "video/x-msvideo" => ".avi",
            "video/x-matroska" => ".mkv",
            "video/mpeg" => ".mpeg",
            "application/pdf" => ".pdf",
            _ => ".bin",
        };

        private void SalvarEmDownloads(string name, byte[] bytes)
        {
            // IsAndroidVersionAtLeast e a guarda que o analisador CA1416
            // reconhece; comparar Build.VERSION.SdkInt nao silencia o aviso.
            if (OperatingSystem.IsAndroidVersionAtLeast(29))
            {
                var values = new ContentValues();
                values.Put(MediaStore.IMediaColumns.DisplayName, name);
                values.Put(MediaStore.IMediaColumns.MimeType, "application/json");
                values.Put(MediaStore.IMediaColumns.RelativePath, "Download/Oficina");
                var resolver = _ctx.ContentResolver!;
                var uri = resolver.Insert(MediaStore.Downloads.ExternalContentUri, values)
                    ?? throw new InvalidOperationException("MediaStore indisponível.");
                using var stream = resolver.OpenOutputStream(uri)
                    ?? throw new InvalidOperationException("Sem escrita.");
                stream.Write(bytes, 0, bytes.Length);
                return;
            }

            // Android 9 e anteriores: escrita direta na pasta publica.
#pragma warning disable CA1422, CA1416 // APIs legadas p/ Android < 10
            var dir = new Java.IO.File(
                global::Android.OS.Environment.GetExternalStoragePublicDirectory(global::Android.OS.Environment.DirectoryDownloads),
                "Oficina");
            dir.Mkdirs();
            var dest = new Java.IO.File(dir, name);
            File.WriteAllBytes(dest.AbsolutePath, bytes);
#pragma warning restore CA1422, CA1416
        }

        private void Avisar(string msg)
        {
            try
            {
                new Handler(Looper.MainLooper!).Post(() =>
                    Toast.MakeText(_ctx, msg, ToastLength.Short)!.Show());
            }
            catch { }
        }
    }
}
