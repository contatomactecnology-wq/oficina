using Microsoft.Extensions.Logging;

namespace Oficina
{
    public static class MauiProgram
    {
        public static MauiApp CreateMauiApp()
        {
            var builder = MauiApp.CreateBuilder();
            builder
                .UseMauiApp<App>()
                .ConfigureFonts(fonts =>
                {
                    fonts.AddFont("OpenSans-Regular.ttf", "OpenSansRegular");
                    fonts.AddFont("OpenSans-Semibold.ttf", "OpenSansSemibold");
                });

#if ANDROID
            // Linha Android: WebView com storage, file chooser (câmera/galeria) e ponte de download.
            Microsoft.Maui.Handlers.WebViewHandler.Mapper.AppendToMapping("OficinaWeb",
                (handler, view) => Platforms.Android.OficinaWebView.Configure(handler));
#endif

#if DEBUG
            builder.Logging.AddDebug();
#endif

            return builder.Build();
        }
    }
}