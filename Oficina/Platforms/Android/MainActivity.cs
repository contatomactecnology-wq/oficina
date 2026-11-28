using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.OS;
using Android.Views;

namespace Oficina
{
    [Activity(Theme = "@style/Maui.SplashTheme", MainLauncher = true, LaunchMode = LaunchMode.SingleTop, WindowSoftInputMode = SoftInput.AdjustResize, ConfigurationChanges = ConfigChanges.ScreenSize | ConfigChanges.Orientation | ConfigChanges.UiMode | ConfigChanges.ScreenLayout | ConfigChanges.SmallestScreenSize | ConfigChanges.Density | ConfigChanges.KeyboardHidden)]
    public class MainActivity : MauiAppCompatActivity
    {
        protected override void OnActivityResult(int requestCode, Result resultCode, Intent? data)
        {
            base.OnActivityResult(requestCode, resultCode, data);
            // Devolve o arquivo escolhido ao <input type=file> do WebView.
            if (requestCode == Platforms.Android.OficinaWebView.FileRequestCode)
                Platforms.Android.OficinaWebView.EntregarArquivo(resultCode, data);
            // Volta da tela de consentimento do Google (Drive).
            else if (requestCode == Platforms.Android.GoogleDriveAuth.AuthRequestCode)
                Platforms.Android.GoogleDriveAuth.EntregarResultado(this, resultCode, data);
        }
    }
}
